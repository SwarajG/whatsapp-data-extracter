import * as fs from 'fs';
import * as path from 'path';
import { scrollAll } from '../indexer/qdrantClient';
import { config } from '../config';

// wink-bm25-text-search v3
// eslint-disable-next-line @typescript-eslint/no-require-imports
const winkBM25 = require('wink-bm25-text-search');

export interface BM25SearchResult {
  chunkId: string;
  score: number;
}

interface IndexState {
  chunkIds: string[];
  count: number;
}

// Common English stop words for lightweight token filtering
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'it', 'in', 'on', 'at', 'to', 'for', 'of', 'and',
  'or', 'but', 'not', 'with', 'this', 'that', 'are', 'was', 'be', 'by', 'as',
  'from', 'has', 'have', 'had', 'we', 'they', 'he', 'she', 'you', 'i', 'do',
  'did', 'will', 'can', 'could', 'would', 'should', 'may', 'also', 'any',
]);

/**
 * Simple tokenizer: lowercase, split on non-alphanumeric, remove stop words + short tokens.
 * Used as the single prep task for the BM25 engine.
 */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let engine: any = null;
let indexState: IndexState | null = null;

/**
 * Builds (or rebuilds) the BM25 index from all chunks in Qdrant.
 * Persists the chunk ID list to disk for restart recovery.
 */
export async function buildBM25Index(): Promise<void> {
  console.log('Building BM25 index...');

  const allChunks = await scrollAll();
  if (allChunks.length === 0) {
    console.warn('No chunks found in Qdrant — BM25 index will be empty.');
    return;
  }

  engine = winkBM25();

  // v3 API: defineConfig BEFORE definePrepTasks
  engine.defineConfig({ fldWeights: { text: 1 } });
  engine.definePrepTasks([tokenize]);

  const chunkIds: string[] = [];

  for (const chunk of allChunks) {
    const docId = chunkIds.length;
    engine.addDoc({ text: chunk.text }, docId);
    chunkIds.push(chunk.chunkId);
  }

  engine.consolidate();

  indexState = { chunkIds, count: allChunks.length };

  persistIndexState(indexState);

  console.log(`BM25 index built with ${allChunks.length} documents.`);
}

/**
 * Searches the BM25 index. Returns scored results sorted descending.
 * v3 search() returns [[docId, score], ...] tuples.
 */
export function searchBM25(query: string, topK: number = 20): BM25SearchResult[] {
  if (!engine || !indexState) {
    console.warn('BM25 index not built — returning empty results.');
    return [];
  }

  const results: Array<[number, number]> = engine.search(query, topK);

  return results
    .map(([docId, score]: [number, number]) => ({
      chunkId: indexState!.chunkIds[docId] ?? '',
      score,
    }))
    .filter((r) => r.chunkId !== '');
}

/**
 * Returns the number of documents in the current BM25 index.
 */
export function getBM25IndexSize(): number {
  return indexState?.count ?? 0;
}

/**
 * Loads the persisted index state from disk (chunk ID list).
 * Returns true if successfully loaded.
 */
export function loadIndexState(): boolean {
  try {
    if (!fs.existsSync(config.bm25IndexPath)) return false;
    const raw = fs.readFileSync(config.bm25IndexPath, 'utf8');
    indexState = JSON.parse(raw) as IndexState;
    return true;
  } catch {
    return false;
  }
}

function persistIndexState(state: IndexState): void {
  try {
    const dir = path.dirname(config.bm25IndexPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(config.bm25IndexPath, JSON.stringify(state), 'utf8');
  } catch (err) {
    console.warn('Failed to persist BM25 index state:', err);
  }
}
