import { CleanMessage } from '../parser/types';

export type ChunkSourceType = 'chat' | 'document' | 'image';

export interface ChunkMetadata {
  chunkId: string;            // deterministic sha256-based UUID
  sourceFile: string;
  startTimestamp: Date;
  endTimestamp: Date;
  messageCount: number;
  senders: string[];          // unique senders in this chunk
  topicTags: string[];        // populated by extractor
  topicThread: string | null; // dominant entity name (project or company); populated by topicThreadAssigner
  chunkLevel: 0 | 1;         // 0 = raw message chunk, 1 = digest summary
  parentChunkId: string | null; // for digest chunks: first source raw chunk ID
  projectNames: string[];     // populated by extractor
  companyNames: string[];     // populated by extractor
  monetaryValues: string[];   // e.g. ["2800 Cr", "4461 Cr"]
  hasMedia: boolean;
  hasDeletions: boolean;
  // Media parsing metadata
  sourceType: ChunkSourceType;        // what kind of content this chunk contains
  extractedFrom: string | null;       // original media filename (e.g., "BOQ_Nabinagar.xlsx#Summary")
  extractionConfidence: number | null; // 0-1 from OCR/parse quality
}

export interface Chunk {
  metadata: ChunkMetadata;
  messages: CleanMessage[];
  text: string;               // formatted text for embedding + LLM context
}
