// Mirrors backend types — no cross-package import

export interface TenderInfo {
  projectName: string;
  capacity?: string | null;
  client?: string | null;
  estimatedValue?: string | null;
  status: string;
  winner?: string | null;
  l1Value?: string | null;
  keyNotes: string[];
  bidDeadline?: string | null;
  pqCriteria?: string | null;
}

export interface TimelineEvent {
  date: string;
  event: string;
  sender?: string | null;
}

export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface AnswerResponse {
  query: string;
  summary: string;
  tenders: TenderInfo[];
  timeline: TimelineEvent[];
  patterns: string[];
  gaps: string[];
  sourceChunks: string[];
  confidence: Confidence;
  lowConfidenceClaims: string[];
}

export interface IngestResult {
  status: 'success';
  sourceFile: string;
  messagesParsed: number;
  systemMessagesRemoved: number;
  chunksCreated: number;
  processingTimeMs: number;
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
  answer: AnswerResponse;
  timestamp: Date;
}
