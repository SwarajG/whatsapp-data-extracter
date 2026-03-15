import * as path from 'path';
import { parseFile, detectDateFormat } from '../parser/whatsappParser';
import { cleanMessages } from '../parser/cleaner';
import { createChunks } from '../chunker/timeWindowChunker';
import { extractEntities } from '../extractor/entityExtractor';
import { tagTopics } from '../extractor/topicTagger';
import { createCollection, upsertChunks } from '../indexer/qdrantClient';
import { embedTexts } from '../indexer/embedder';
import { buildBM25Index } from '../retriever/bm25Index';
import { Chunk } from '../chunker/types';

export interface IngestResult {
  sourceFile: string;
  messagesParsed: number;
  systemMessagesRemoved: number;
  chunksCreated: number;
  processingTimeMs: number;
}

/**
 * Full ingest pipeline:
 * parse → clean → chunk → extract entities/topics → embed → upsert to Qdrant → rebuild BM25
 */
export async function runIngest(
  filepath: string,
  sourceFileName?: string
): Promise<IngestResult> {
  const startTime = Date.now();
  const fileName = sourceFileName ?? path.basename(filepath);

  console.log(`\n[Ingest] Starting: ${fileName}`);

  // 1. Parse
  console.log('[Ingest] Parsing file...');
  const rawMessages = parseFile(filepath);
  const dateFormat = detectDateFormat(rawMessages);
  console.log(`[Ingest] Parsed ${rawMessages.length} raw messages (format: ${dateFormat})`);

  // 2. Clean
  console.log('[Ingest] Cleaning messages...');
  const cleaned = cleanMessages(rawMessages, dateFormat);
  const systemCount = cleaned.filter((m) => m.messageType === 'system').length;
  const nonSystem = cleaned.filter((m) => m.messageType !== 'system');
  console.log(
    `[Ingest] Cleaned: ${cleaned.length} total, ${systemCount} system removed, ${nonSystem.length} remaining`
  );

  // 3. Chunk
  console.log('[Ingest] Chunking...');
  const chunks = createChunks(nonSystem, fileName);
  console.log(`[Ingest] Created ${chunks.length} chunks`);

  if (chunks.length === 0) {
    console.warn('[Ingest] No chunks created — check chat format and message count.');
    return {
      sourceFile: fileName,
      messagesParsed: cleaned.length,
      systemMessagesRemoved: systemCount,
      chunksCreated: 0,
      processingTimeMs: Date.now() - startTime,
    };
  }

  // 4. Extract entities + topics
  console.log('[Ingest] Extracting entities and topics...');
  enrichChunks(chunks);

  // 5. Ensure collection exists
  await createCollection();

  // 6. Embed
  console.log('[Ingest] Generating embeddings...');
  const texts = chunks.map((c) => c.text);
  const embeddings = await embedTexts(texts);
  console.log(`[Ingest] Generated ${embeddings.length} embeddings`);

  // 7. Upsert to Qdrant
  console.log('[Ingest] Upserting to Qdrant...');
  await upsertChunks(chunks, embeddings);
  console.log(`[Ingest] Upserted ${chunks.length} chunks`);

  // 8. Rebuild BM25 index
  console.log('[Ingest] Rebuilding BM25 index...');
  await buildBM25Index();

  const processingTimeMs = Date.now() - startTime;
  console.log(`[Ingest] Done in ${processingTimeMs}ms\n`);

  return {
    sourceFile: fileName,
    messagesParsed: cleaned.length,
    systemMessagesRemoved: systemCount,
    chunksCreated: chunks.length,
    processingTimeMs,
  };
}

/**
 * Enriches chunk metadata with extracted entities and topic tags.
 */
function enrichChunks(chunks: Chunk[]): void {
  for (const chunk of chunks) {
    const entities = extractEntities(chunk.text);
    const topics = tagTopics(chunk.text);

    chunk.metadata.projectNames = entities.projectNames;
    chunk.metadata.companyNames = entities.companyNames;
    chunk.metadata.monetaryValues = entities.monetaryValues;
    chunk.metadata.topicTags = topics;
  }
}
