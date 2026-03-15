import { LRUCache } from 'lru-cache';
import { scrollAllForChat, getDistinctChatIds } from '../indexer/qdrantClient';

// wink-bm25-text-search v3
// eslint-disable-next-line @typescript-eslint/no-require-imports
const winkBM25 = require('wink-bm25-text-search');

export interface BM25SearchResult {
  chunkId: string;
  score: number;
}

// Common English stop words for lightweight token filtering
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'it', 'in', 'on', 'at', 'to', 'for', 'of', 'and',
  'or', 'but', 'not', 'with', 'this', 'that', 'are', 'was', 'be', 'by', 'as',
  'from', 'has', 'have', 'had', 'we', 'they', 'he', 'she', 'you', 'i', 'do',
  'did', 'will', 'can', 'could', 'would', 'should', 'may', 'also', 'any',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

interface CachedIndex {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  engine: any;
  chunkIds: string[];
}

// LRU cache: max 25 chatIds (~5 MB each = ~125 MB max heap)
const bm25Cache = new LRUCache<string, CachedIndex>({ max: 25 });

// Mutex: prevents duplicate parallel rebuilds for the same chatId
const inFlightBuilds = new Map<string, Promise<void>>();

/**
 * Builds (or rebuilds) the BM25 index for a specific chatId.
 * Thread-safe: concurrent calls for the same chatId await the same build promise.
 */
export async function buildBM25IndexForChat(chatId: string): Promise<void> {
  const existing = inFlightBuilds.get(chatId);
  if (existing) return existing;

  const buildPromise = (async () => {
    console.log(`[BM25] Building index for chatId ${chatId}...`);
    const chunks = await scrollAllForChat(chatId);

    if (chunks.length === 0) {
      console.warn(`[BM25] No chunks found for chatId ${chatId} — index will be empty.`);
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const engine: any = winkBM25();
    engine.defineConfig({ fldWeights: { text: 1 } });
    engine.definePrepTasks([tokenize]);

    const chunkIds: string[] = [];
    for (const chunk of chunks) {
      engine.addDoc({ text: chunk.text }, chunkIds.length);
      chunkIds.push(chunk.chunkId);
    }

    engine.consolidate();
    bm25Cache.set(chatId, { engine, chunkIds });
    console.log(`[BM25] Index built for chatId ${chatId}: ${chunks.length} documents.`);
  })();

  inFlightBuilds.set(chatId, buildPromise);
  try {
    await buildPromise;
  } finally {
    inFlightBuilds.delete(chatId);
  }
}

/**
 * Searches the BM25 index for a specific chatId.
 * Triggers a rebuild if the index is not cached (e.g., evicted by LRU).
 */
export async function searchBM25ForChat(
  query: string,
  chatId: string,
  topK: number = 20
): Promise<BM25SearchResult[]> {
  if (!bm25Cache.has(chatId)) {
    await buildBM25IndexForChat(chatId);
  }

  const cached = bm25Cache.get(chatId);
  if (!cached) {
    console.warn(`[BM25] No index available for chatId ${chatId} — returning empty.`);
    return [];
  }

  const results: Array<[number, number]> = cached.engine.search(query, topK);
  return results
    .map(([docId, score]: [number, number]) => ({
      chunkId: cached.chunkIds[docId] ?? '',
      score,
    }))
    .filter((r) => r.chunkId !== '');
}

/**
 * Returns the number of documents in the BM25 index for a chatId.
 */
export function getBM25IndexSize(chatId: string): number {
  return bm25Cache.get(chatId)?.chunkIds.length ?? 0;
}

/**
 * Warms the BM25 cache for all known chatIds at startup.
 * Builds 4 indexes in parallel to avoid thundering herd.
 */
export async function warmBM25Cache(): Promise<void> {
  const chatIds = await getDistinctChatIds();
  if (chatIds.length === 0) return;

  console.log(`[BM25] Warming cache for ${chatIds.length} chat(s)...`);
  const CONCURRENCY = 4;
  for (let i = 0; i < chatIds.length; i += CONCURRENCY) {
    await Promise.all(chatIds.slice(i, i + CONCURRENCY).map((id) => buildBM25IndexForChat(id)));
  }
  console.log('[BM25] Cache warm-up complete.');
}
