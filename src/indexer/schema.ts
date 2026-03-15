/**
 * Qdrant collection configuration constants.
 */

export const COLLECTION_NAME = 'whatsapp_chunks';

export const VECTOR_CONFIG = {
  size: 1536, // text-embedding-3-small output dimensions
  distance: 'Cosine' as const,
};

/**
 * Payload field names — used consistently across upsert and filter operations.
 * Keeping these as constants prevents typo bugs in filter queries.
 */
export const PAYLOAD_FIELDS = {
  chunkId: 'chunkId',
  sourceFile: 'sourceFile',
  startTimestamp: 'startTimestamp', // ISO string stored as keyword for range filtering
  endTimestamp: 'endTimestamp',
  messageCount: 'messageCount',
  senders: 'senders',
  topicTags: 'topicTags',
  projectNames: 'projectNames',
  companyNames: 'companyNames',
  monetaryValues: 'monetaryValues',
  hasMedia: 'hasMedia',
  hasDeletions: 'hasDeletions',
  text: 'text',            // full chunk text — used for BM25 fallback
  startTs: 'startTs',      // Unix timestamp (ms) for numeric range filtering
  endTs: 'endTs',
} as const;
