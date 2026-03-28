// Mirrors backend types — no cross-package import

export interface CurrentState {
  phase: string | null;
  last_updated: string | null;
  key_facts: string[];
}

export interface TimelineEvent {
  date: string;
  event: string;
  sender?: string | null;
}

export interface OpenIssue {
  issue: string;
  raised_by: string | null;
  raised_on: string | null;
  status: 'Open' | 'Resolved' | 'Escalated';
  is_blocker?: boolean;
  owner?: string | null;
}

export interface OwnershipEntry {
  person: string;
  responsibility: string;
}

export interface MarketContext {
  sourced_from: 'web_search' | 'chat_only';
  points: string[];
}

export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type Intent = 'PROJECT_STATE' | 'BLOCKERS' | 'TIMELINE' | 'OWNERSHIP' | 'MARKET' | 'GENERAL';

export interface LLMResponse {
  summary: string;
  intent: Intent;
  current_state: CurrentState;
  timeline: TimelineEvent[];
  open_issues: OpenIssue[];
  ownership: OwnershipEntry[];
  market_context: MarketContext;
  confidence: Confidence;
  confidence_reason?: string;
  gaps: string[];
  low_confidence_claims: string[];
}

export interface QueryResult {
  query: string;
  chatId: string;
  response: LLMResponse;
  sourceChunks: string[];
  retrievedAt: string;
}

// Async ingest job
export interface IngestJobStarted {
  jobId: string;
  chatId: string;
}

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

export interface IngestJob {
  jobId: string;
  chatId: string;
  sourceFile: string;
  status: IngestPhase;
  progress: number;
  result?: IngestResult;
  error?: string;
  mediaProgress?: MediaProgress;
  createdAt: number;
  updatedAt: number;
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

export interface HealthStatus {
  status: string;
  qdrant: 'connected' | 'disconnected';
  chunksIndexed: number;
  bm25IndexSize: number;
  timestamp: string;
}

export interface HistoryEntry {
  id: string;
  query: string;
  answer: QueryResult;
  timestamp: Date;
}
