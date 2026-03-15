export type IngestPhase =
  | 'PENDING'
  | 'PARSING'
  | 'CHUNKING'
  | 'ENTITY_DISCOVERY'
  | 'TOPIC_THREADING'
  | 'EMBEDDING'
  | 'INDEXING'
  | 'BM25_BUILD'
  | 'COMPLETE'
  | 'FAILED';

export interface IngestResult {
  sourceFile: string;
  chatId: string;
  messagesParsed: number;
  systemMessagesRemoved: number;
  chunksCreated: number;
  processingTimeMs: number;
}

export interface IngestJob {
  jobId: string;
  chatId: string;
  sourceFile: string;
  status: IngestPhase;
  progress: number;     // 0–100
  result?: IngestResult;
  error?: string;
  createdAt: number;
  updatedAt: number;
}
