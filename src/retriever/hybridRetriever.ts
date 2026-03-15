import { embedQuery } from '../indexer/embedder';
import { searchByVector } from '../indexer/qdrantClient';
import { searchBM25ForChat } from './bm25Index';
import { SearchQuery } from './queryParser';
import { PAYLOAD_FIELDS } from '../indexer/schema';
import { config } from '../config';

export interface RetrievedChunk {
  chunkId: string;
  vectorScore: number;
  bm25Score: number;
  fusedScore: number;
  rank: number;
  payload: Record<string, unknown>;
}

/**
 * Performs hybrid search combining vector similarity (α=0.7) and BM25 (α=0.3).
 * chatId is mandatory for tenant isolation.
 *
 * Steps:
 * 1. Embed the query
 * 2. Build Qdrant metadata filter from detected entities/dates
 * 3. Vector search (top 20) — chatId filter applied inside searchByVector
 * 4. BM25 search (top 20) — per-chatId LRU-cached index
 * 5. Normalize both score lists to [0,1]
 * 6. Fuse: 0.7 * vectorScore + 0.3 * bm25Score
 * 7. Sort and return top topK
 */
export async function hybridSearch(query: SearchQuery, chatId: string): Promise<RetrievedChunk[]> {
  const [queryEmbedding, bm25Results] = await Promise.all([
    embedQuery(query.rawText),
    searchBM25ForChat(query.rawText, chatId, 20),
  ]);

  const filter = buildQdrantFilter(query);
  const vectorResults = await searchByVector(queryEmbedding, chatId, filter, 20);

  // Build score maps: chunkId → raw score
  const vectorMap = new Map<string, { score: number; payload: Record<string, unknown> }>();
  for (const r of vectorResults) {
    vectorMap.set(r.chunkId, { score: r.score, payload: r.payload });
  }

  const bm25Map = new Map<string, number>();
  for (const r of bm25Results) {
    if (r.chunkId) bm25Map.set(r.chunkId, r.score);
  }

  // Union of all chunk IDs from both searches
  const allIds = new Set([...vectorMap.keys(), ...bm25Map.keys()]);
  const idList = [...allIds];
  const vectorScores = idList.map((id) => vectorMap.get(id)?.score ?? 0);
  const bm25Scores = idList.map((id) => bm25Map.get(id) ?? 0);

  const normVector = normalizeScores(idList, vectorScores);
  const normBm25 = normalizeScores(idList, bm25Scores);

  const alpha = config.hybridAlpha;
  const fused: RetrievedChunk[] = idList.map((id) => {
    const vs = normVector.get(id) ?? 0;
    const bs = normBm25.get(id) ?? 0;
    const entry = vectorMap.get(id);
    return {
      chunkId: id,
      vectorScore: vs,
      bm25Score: bs,
      fusedScore: alpha * vs + (1 - alpha) * bs,
      rank: 0,
      payload: entry?.payload ?? {},
    };
  });

  // Sort by fused score descending, assign ranks, slice to topK
  fused.sort((a, b) => b.fusedScore - a.fusedScore);
  return fused.slice(0, query.topK).map((r, i) => ({ ...r, rank: i + 1 }));
}

function normalizeScores(ids: string[], scores: number[]): Map<string, number> {
  const min = scores.reduce((m, v) => Math.min(m, v), 0);
  const max = scores.reduce((m, v) => Math.max(m, v), 0);
  const range = max - min;
  const result = new Map<string, number>();
  ids.forEach((id, i) => {
    result.set(id, range === 0 ? 0 : (scores[i] - min) / range);
  });
  return result;
}

/**
 * Builds a Qdrant filter object from query entities, date range, and sender filter.
 * Returns undefined (no additional filter) if no constraints were detected.
 * chatId is always applied separately by searchByVector.
 */
function buildQdrantFilter(query: SearchQuery): object | undefined {
  const must: object[] = [];

  if (query.detectedProjects.length > 0) {
    must.push({
      key: PAYLOAD_FIELDS.projectNames,
      match: { any: query.detectedProjects },
    });
  }

  if (query.detectedCompanies.length > 0) {
    must.push({
      key: PAYLOAD_FIELDS.companyNames,
      match: { any: query.detectedCompanies },
    });
  }

  if (query.detectedTopics.length > 0) {
    must.push({
      key: PAYLOAD_FIELDS.topicTags,
      match: { any: query.detectedTopics },
    });
  }

  if (query.filterSender) {
    must.push({
      key: PAYLOAD_FIELDS.senders,
      match: { any: [query.filterSender] },
    });
  }

  if (query.dateFrom !== null) {
    must.push({
      key: PAYLOAD_FIELDS.startTs,
      range: { gte: query.dateFrom.getTime() },
    });
  }

  if (query.dateTo !== null) {
    must.push({
      key: PAYLOAD_FIELDS.endTs,
      range: { lte: query.dateTo.getTime() },
    });
  }

  if (must.length === 0) return undefined;

  return { must };
}
