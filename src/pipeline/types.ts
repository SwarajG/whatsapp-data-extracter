export type IngestPhase =
  | 'PENDING'
  | 'EXTRACTING_ZIP'
  | 'PARSING'
  | 'MEDIA_EXTRACTION'
  | 'MEDIA_LINKING'
  | 'CHUNKING'
  | 'ENTITY_DISCOVERY'
  | 'TOPIC_THREADING'
  | 'EMBEDDING'
  | 'INDEXING'
  | 'BM25_BUILD'
  | 'COMPLETE'
  | 'FAILED';

/** Whether the ingest source is a plain .txt or a .zip with media */
export type IngestFormat = 'txt' | 'zip';

export interface MediaProgress {
  total: number;
  completed: number;
  failed: number;
  currentFile?: string;
}

export interface FailedFile {
  fileName: string;
  reason: string;
}

export interface MediaStats {
  totalMediaFiles: number;
  parsed: number;
  skipped: number;
  failed: number;
  failedFiles: FailedFile[];
  visionCallsUsed: number;
  duplicatesDetected: number;
}

export interface IngestResult {
  sourceFile: string;
  chatId: string;
  format: IngestFormat;
  messagesParsed: number;
  systemMessagesRemoved: number;
  chunksCreated: number;
  processingTimeMs: number;
  mediaStats?: MediaStats;
}

export interface IngestJob {
  jobId: string;
  chatId: string;
  sourceFile: string;
  status: IngestPhase;
  progress: number;     // 0–100
  result?: IngestResult;
  error?: string;
  mediaProgress?: MediaProgress;
  createdAt: number;
  updatedAt: number;
}
