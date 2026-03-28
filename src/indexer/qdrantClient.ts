import { QdrantClient } from '@qdrant/js-client-rest';
import { createHash } from 'crypto';
import { config } from '../config';
import { Chunk } from '../chunker/types';
import { COLLECTION_NAME, VECTOR_CONFIG, PAYLOAD_FIELDS } from './schema';

let client: QdrantClient | null = null;

export function getQdrantClient(): QdrantClient {
  if (!client) {
    client = new QdrantClient({
      host: config.qdrantHost,
      port: config.qdrantPort,
      checkCompatibility: false,
    });
  }
  return client;
}

/**
 * Derives a stable chatId from a source filename.
 * Same filename → same chatId (intentional upsert behavior for re-ingest).
 */
export function chatIdFromSourceFile(sourceFile: string): string {
  return createHash('sha256').update(sourceFile).digest('hex').slice(0, 16);
}

/**
 * Creates the Qdrant collection with payload indexes if it doesn't exist.
 */
export async function createCollection(): Promise<void> {
  const qdrant = getQdrantClient();

  try {
    await qdrant.getCollection(COLLECTION_NAME);
    console.log(`Collection "${COLLECTION_NAME}" already exists — skipping creation.`);
    return;
  } catch {
    // Collection doesn't exist yet — proceed to create it
  }

  await qdrant.createCollection(COLLECTION_NAME, {
    vectors: VECTOR_CONFIG,
  });

  // Create keyword payload indexes for filterable fields
  const keywordFields = [
    PAYLOAD_FIELDS.chunkId,
    PAYLOAD_FIELDS.chatId,
    PAYLOAD_FIELDS.sourceFile,
    PAYLOAD_FIELDS.senders,
    PAYLOAD_FIELDS.topicTags,
    PAYLOAD_FIELDS.topicThread,
    PAYLOAD_FIELDS.projectNames,
    PAYLOAD_FIELDS.companyNames,
  ];

  for (const field of keywordFields) {
    await qdrant.createPayloadIndex(COLLECTION_NAME, {
      field_name: field,
      field_schema: 'keyword',
    });
  }

  // Numeric indexes for timestamp range filtering and chunkLevel
  for (const field of [PAYLOAD_FIELDS.startTs, PAYLOAD_FIELDS.endTs, PAYLOAD_FIELDS.chunkLevel]) {
    await qdrant.createPayloadIndex(COLLECTION_NAME, {
      field_name: field,
      field_schema: 'integer',
    });
  }

  console.log(`Collection "${COLLECTION_NAME}" created with payload indexes.`);
}

/**
 * Upserts chunks into Qdrant. Chunks are processed in batches of 50.
 */
/** Strip lone UTF-16 surrogates that break JSON serialization */
function sanitizeString(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

export async function upsertChunks(
  chunks: Chunk[],
  embeddings: number[][],
  chatId: string
): Promise<void> {
  if (chunks.length !== embeddings.length) {
    throw new Error(
      `chunks.length (${chunks.length}) !== embeddings.length (${embeddings.length})`
    );
  }

  const qdrant = getQdrantClient();
  const BATCH = 50;

  for (let i = 0; i < chunks.length; i += BATCH) {
    const batchChunks = chunks.slice(i, i + BATCH);
    const batchEmbeddings = embeddings.slice(i, i + BATCH);

    const points = batchChunks.map((chunk, idx) => ({
      id: chunk.metadata.chunkId,
      vector: batchEmbeddings[idx],
      payload: {
        [PAYLOAD_FIELDS.chunkId]: chunk.metadata.chunkId,
        [PAYLOAD_FIELDS.chatId]: chatId,
        [PAYLOAD_FIELDS.sourceFile]: chunk.metadata.sourceFile,
        [PAYLOAD_FIELDS.startTimestamp]: chunk.metadata.startTimestamp.toISOString(),
        [PAYLOAD_FIELDS.endTimestamp]: chunk.metadata.endTimestamp.toISOString(),
        [PAYLOAD_FIELDS.startTs]: chunk.metadata.startTimestamp.getTime(),
        [PAYLOAD_FIELDS.endTs]: chunk.metadata.endTimestamp.getTime(),
        [PAYLOAD_FIELDS.messageCount]: chunk.metadata.messageCount,
        [PAYLOAD_FIELDS.senders]: chunk.metadata.senders,
        [PAYLOAD_FIELDS.topicTags]: chunk.metadata.topicTags,
        [PAYLOAD_FIELDS.topicThread]: chunk.metadata.topicThread ?? null,
        [PAYLOAD_FIELDS.chunkLevel]: chunk.metadata.chunkLevel ?? 0,
        [PAYLOAD_FIELDS.projectNames]: chunk.metadata.projectNames,
        [PAYLOAD_FIELDS.companyNames]: chunk.metadata.companyNames,
        [PAYLOAD_FIELDS.monetaryValues]: chunk.metadata.monetaryValues,
        [PAYLOAD_FIELDS.hasMedia]: chunk.metadata.hasMedia,
        [PAYLOAD_FIELDS.hasDeletions]: chunk.metadata.hasDeletions,
        [PAYLOAD_FIELDS.sourceType]: chunk.metadata.sourceType,
        [PAYLOAD_FIELDS.extractedFrom]: chunk.metadata.extractedFrom,
        [PAYLOAD_FIELDS.extractionConfidence]: chunk.metadata.extractionConfidence,
        [PAYLOAD_FIELDS.text]: sanitizeString(chunk.text),
        messages: chunk.messages.map((m) => ({
          messageId: m.messageId,
          timestamp: m.timestamp.toISOString(),
          sender: sanitizeString(m.sender),
          content: sanitizeString(m.content),
          messageType: m.messageType,
        })),
      },
    }));

    await qdrant.upsert(COLLECTION_NAME, { points });
  }
}

/**
 * Vector similarity search. chatId is mandatory for tenant isolation.
 * Pass additional filters via the filter parameter — they are merged with the chatId clause.
 */
export async function searchByVector(
  queryVector: number[],
  chatId: string,
  filter?: object,
  limit: number = 20
): Promise<Array<{ chunkId: string; score: number; payload: Record<string, unknown> }>> {
  const qdrant = getQdrantClient();

  const tenantClause = { key: PAYLOAD_FIELDS.chatId, match: { value: chatId } };
  const mergedFilter: object = filter
    ? { must: [tenantClause, ...((filter as { must?: object[] }).must ?? [filter])] }
    : { must: [tenantClause] };

  const results = await qdrant.search(COLLECTION_NAME, {
    vector: queryVector,
    limit,
    with_payload: true,
    filter: mergedFilter as Parameters<typeof qdrant.search>[1]['filter'],
  });

  return results.map((r) => ({
    chunkId: r.payload?.[PAYLOAD_FIELDS.chunkId] as string,
    score: r.score,
    payload: r.payload as Record<string, unknown>,
  }));
}

/**
 * Scrolls all raw chunks for a specific chatId — used to build the per-chat BM25 index.
 * Only fetches the fields needed for BM25 (text, chunkId, chunkLevel).
 */
export async function scrollAllForChat(
  chatId: string
): Promise<Array<{ chunkId: string; text: string }>> {
  const qdrant = getQdrantClient();
  const all: Array<{ chunkId: string; text: string }> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let offset: any = null;

  do {
    const result = await qdrant.scroll(COLLECTION_NAME, {
      limit: 500,
      with_payload: [PAYLOAD_FIELDS.chunkId, PAYLOAD_FIELDS.text, PAYLOAD_FIELDS.chunkLevel],
      with_vector: false,
      offset: offset ?? undefined,
      filter: {
        must: [
          { key: PAYLOAD_FIELDS.chatId, match: { value: chatId } },
          { key: PAYLOAD_FIELDS.chunkLevel, match: { value: 0 } }, // raw chunks only
        ],
      },
    });

    for (const point of result.points) {
      const payload = point.payload as Record<string, unknown>;
      all.push({
        chunkId: payload[PAYLOAD_FIELDS.chunkId] as string,
        text: payload[PAYLOAD_FIELDS.text] as string,
      });
    }

    offset = result.next_page_offset ?? null;
  } while (offset !== null);

  return all;
}

/**
 * Returns distinct chatIds from the collection (for GET /chats and BM25 warmup).
 */
export async function getDistinctChatIds(): Promise<string[]> {
  const qdrant = getQdrantClient();
  const chatIds = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let offset: any = null;

  do {
    const result = await qdrant.scroll(COLLECTION_NAME, {
      limit: 500,
      with_payload: [PAYLOAD_FIELDS.chatId, PAYLOAD_FIELDS.sourceFile],
      with_vector: false,
      offset: offset ?? undefined,
    });

    for (const point of result.points) {
      const payload = point.payload as Record<string, unknown>;
      const id = payload[PAYLOAD_FIELDS.chatId] as string;
      if (id) chatIds.add(id);
    }

    offset = result.next_page_offset ?? null;
  } while (offset !== null);

  return [...chatIds];
}

/**
 * Returns chat metadata for GET /chats endpoint.
 */
export async function getChatList(): Promise<
  Array<{ chatId: string; sourceFile: string; chunksIndexed: number; dateFrom: string; dateTo: string }>
> {
  const qdrant = getQdrantClient();
  const chatMap = new Map<
    string,
    { sourceFile: string; count: number; dateFrom: number; dateTo: number }
  >();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let offset: any = null;

  do {
    const result = await qdrant.scroll(COLLECTION_NAME, {
      limit: 500,
      with_payload: [
        PAYLOAD_FIELDS.chatId,
        PAYLOAD_FIELDS.sourceFile,
        PAYLOAD_FIELDS.startTs,
        PAYLOAD_FIELDS.endTs,
        PAYLOAD_FIELDS.chunkLevel,
      ],
      with_vector: false,
      offset: offset ?? undefined,
      filter: { must: [{ key: PAYLOAD_FIELDS.chunkLevel, match: { value: 0 } }] },
    });

    for (const point of result.points) {
      const p = point.payload as Record<string, unknown>;
      const id = p[PAYLOAD_FIELDS.chatId] as string;
      if (!id) continue;
      const existing = chatMap.get(id);
      const startTs = p[PAYLOAD_FIELDS.startTs] as number ?? 0;
      const endTs = p[PAYLOAD_FIELDS.endTs] as number ?? 0;
      if (!existing) {
        chatMap.set(id, {
          sourceFile: p[PAYLOAD_FIELDS.sourceFile] as string ?? '',
          count: 1,
          dateFrom: startTs,
          dateTo: endTs,
        });
      } else {
        existing.count++;
        if (startTs < existing.dateFrom) existing.dateFrom = startTs;
        if (endTs > existing.dateTo) existing.dateTo = endTs;
      }
    }

    offset = result.next_page_offset ?? null;
  } while (offset !== null);

  return [...chatMap.entries()].map(([chatId, info]) => ({
    chatId,
    sourceFile: info.sourceFile,
    chunksIndexed: info.count,
    dateFrom: new Date(info.dateFrom).toISOString(),
    dateTo: new Date(info.dateTo).toISOString(),
  }));
}

/**
 * Returns the total number of indexed points.
 */
export async function getChunkCount(): Promise<number> {
  const qdrant = getQdrantClient();
  try {
    const info = await qdrant.getCollection(COLLECTION_NAME);
    return info.points_count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Checks if the Qdrant server is reachable.
 */
export async function healthCheck(): Promise<boolean> {
  try {
    const qdrant = getQdrantClient();
    await qdrant.getCollections();
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensures all payload indexes exist on an existing collection.
 * Idempotent — safe to call at startup. createPayloadIndex is a no-op if the index already exists.
 */
export async function ensurePayloadIndexes(): Promise<void> {
  const qdrant = getQdrantClient();

  try {
    await qdrant.getCollection(COLLECTION_NAME);
  } catch {
    // Collection doesn't exist yet, nothing to index
    return;
  }

  const keywordFields = [
    PAYLOAD_FIELDS.chunkId,
    PAYLOAD_FIELDS.chatId,
    PAYLOAD_FIELDS.sourceFile,
    PAYLOAD_FIELDS.senders,
    PAYLOAD_FIELDS.topicTags,
    PAYLOAD_FIELDS.topicThread,
    PAYLOAD_FIELDS.projectNames,
    PAYLOAD_FIELDS.companyNames,
    PAYLOAD_FIELDS.sourceType,
    PAYLOAD_FIELDS.extractedFrom,
  ];

  for (const field of keywordFields) {
    try {
      await qdrant.createPayloadIndex(COLLECTION_NAME, {
        field_name: field,
        field_schema: 'keyword',
      });
    } catch {
      // Index already exists or field not present — safe to ignore
    }
  }

  const integerFields = [
    PAYLOAD_FIELDS.startTs,
    PAYLOAD_FIELDS.endTs,
    PAYLOAD_FIELDS.chunkLevel,
  ];

  for (const field of integerFields) {
    try {
      await qdrant.createPayloadIndex(COLLECTION_NAME, {
        field_name: field,
        field_schema: 'integer',
      });
    } catch {
      // Already exists
    }
  }

  console.log('[Qdrant] Payload indexes ensured.');
}

/**
 * Delete all chunks for a given chatId. Used for clean re-ingest.
 */
export async function deleteChunksByChatId(chatId: string): Promise<number> {
  const qdrant = getQdrantClient();

  try {
    const result = await qdrant.delete(COLLECTION_NAME, {
      filter: {
        must: [{ key: PAYLOAD_FIELDS.chatId, match: { value: chatId } }],
      },
    });

    const status = result?.status;
    console.log(`[Qdrant] Deleted chunks for chatId=${chatId}, status=${status}`);
    return 0; // Qdrant doesn't return count on delete
  } catch (err) {
    console.error(`[Qdrant] Failed to delete chunks for chatId=${chatId}:`, err);
    throw err;
  }
}
