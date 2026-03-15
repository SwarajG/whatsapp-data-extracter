import { CleanMessage } from '../parser/types';

export interface ChunkMetadata {
  chunkId: string;            // uuid v4
  sourceFile: string;
  startTimestamp: Date;
  endTimestamp: Date;
  messageCount: number;
  senders: string[];          // unique senders in this chunk
  topicTags: string[];        // populated by extractor
  projectNames: string[];     // populated by extractor
  companyNames: string[];     // populated by extractor
  monetaryValues: string[];   // e.g. ["2800 Cr", "4461 Cr"]
  hasMedia: boolean;
  hasDeletions: boolean;
}

export interface Chunk {
  metadata: ChunkMetadata;
  messages: CleanMessage[];
  text: string;               // formatted text for embedding + LLM context
}
