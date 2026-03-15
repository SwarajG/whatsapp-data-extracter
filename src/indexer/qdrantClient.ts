import { QdrantClient } from '@qdrant/js-client-rest';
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

  // Create payload indexes for filterable fields
  const keywordFields = [
    PAYLOAD_FIELDS.chunkId,
    PAYLOAD_FIELDS.sourceFile,
    PAYLOAD_FIELDS.senders,
    PAYLOAD_FIELDS.topicTags,
    PAYLOAD_FIELDS.projectNames,
    PAYLOAD_FIELDS.companyNames,
  ];

  for (const field of keywordFields) {
    await qdrant.createPayloadIndex(COLLECTION_NAME, {
      field_name: field,
      field_schema: 'keyword',
    });
  }

  // Numeric indexes for timestamp range filtering
  for (const field of [PAYLOAD_FIELDS.startTs, PAYLOAD_FIELDS.endTs]) {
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
export async function upsertChunks(
  chunks: Chunk[],
  embeddings: number[][]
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
      id: chunkIdToInt(chunk.metadata.chunkId),
      vector: batchEmbeddings[idx],
      payload: {
        [PAYLOAD_FIELDS.chunkId]: chunk.metadata.chunkId,
        [PAYLOAD_FIELDS.sourceFile]: chunk.metadata.sourceFile,
        [PAYLOAD_FIELDS.startTimestamp]: chunk.metadata.startTimestamp.toISOString(),
        [PAYLOAD_FIELDS.endTimestamp]: chunk.metadata.endTimestamp.toISOString(),
        [PAYLOAD_FIELDS.startTs]: chunk.metadata.startTimestamp.getTime(),
        [PAYLOAD_FIELDS.endTs]: chunk.metadata.endTimestamp.getTime(),
        [PAYLOAD_FIELDS.messageCount]: chunk.metadata.messageCount,
        [PAYLOAD_FIELDS.senders]: chunk.metadata.senders,
        [PAYLOAD_FIELDS.topicTags]: chunk.metadata.topicTags,
        [PAYLOAD_FIELDS.projectNames]: chunk.metadata.projectNames,
        [PAYLOAD_FIELDS.companyNames]: chunk.metadata.companyNames,
        [PAYLOAD_FIELDS.monetaryValues]: chunk.metadata.monetaryValues,
        [PAYLOAD_FIELDS.hasMedia]: chunk.metadata.hasMedia,
        [PAYLOAD_FIELDS.hasDeletions]: chunk.metadata.hasDeletions,
        [PAYLOAD_FIELDS.text]: chunk.text,
        // Store serialized messages for BM25 reconstruction
        messages: chunk.messages.map((m) => ({
          messageId: m.messageId,
          timestamp: m.timestamp.toISOString(),
          sender: m.sender,
          content: m.content,
          messageType: m.messageType,
        })),
      },
    }));

    await qdrant.upsert(COLLECTION_NAME, { points });
  }
}

/**
 * Vector similarity search with optional metadata filters.
 */
export async function searchByVector(
  queryVector: number[],
  filter?: object,
  limit: number = 20
): Promise<Array<{ chunkId: string; score: number; payload: Record<string, unknown> }>> {
  const qdrant = getQdrantClient();

  const results = await qdrant.search(COLLECTION_NAME, {
    vector: queryVector,
    limit,
    with_payload: true,
    filter: filter as Parameters<typeof qdrant.search>[1]['filter'],
  });

  return results.map((r) => ({
    chunkId: r.payload?.[PAYLOAD_FIELDS.chunkId] as string,
    score: r.score,
    payload: r.payload as Record<string, unknown>,
  }));
}

/**
 * Scrolls all points from the collection (for BM25 index building).
 * Returns all payloads including chunk text.
 */
export async function scrollAll(): Promise<
  Array<{ chunkId: string; text: string; payload: Record<string, unknown> }>
> {
  const qdrant = getQdrantClient();
  const all: Array<{ chunkId: string; text: string; payload: Record<string, unknown> }> = [];
  let offset: string | number | null = null;

  do {
    const result = await qdrant.scroll(COLLECTION_NAME, {
      limit: 100,
      with_payload: true,
      with_vector: false,
      offset: offset ?? undefined,
    });

    for (const point of result.points) {
      const payload = point.payload as Record<string, unknown>;
      all.push({
        chunkId: payload[PAYLOAD_FIELDS.chunkId] as string,
        text: payload[PAYLOAD_FIELDS.text] as string,
        payload,
      });
    }

    offset = result.next_page_offset ?? null;
  } while (offset !== null);

  return all;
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
 * Converts a UUID string to a deterministic 64-bit integer for Qdrant point IDs.
 * Qdrant requires integer or UUID point IDs.
 */
function chunkIdToInt(chunkId: string): string {
  // Qdrant also accepts UUID strings directly as point IDs
  return chunkId;
}
