import * as path from 'path';
import { parseFile, detectDateFormat } from '../parser/whatsappParser';
import { cleanMessages } from '../parser/cleaner';
import { createChunks } from '../chunker/timeWindowChunker';
import { extractEntities, initExtractor } from '../extractor/entityExtractor';
import { tagTopics, initTopicTagger } from '../extractor/topicTagger';
import { discoverEntities, ChatEntityConfig } from '../extractor/entityDiscovery';
import { assignTopicThreads } from '../chunker/topicThreadAssigner';
import { createCollection, upsertChunks, chatIdFromSourceFile } from '../indexer/qdrantClient';
import { embedTexts } from '../indexer/embedder';
import { buildBM25IndexForChat } from '../retriever/bm25Index';
import { Chunk } from '../chunker/types';
import { IngestResult } from './types';

export { IngestResult };

/**
 * Full ingest pipeline:
 * parse → clean → chunk → extract entities/topics → embed → upsert to Qdrant → rebuild BM25
 */
export async function runIngest(
  filepath: string,
  sourceFileName?: string,
  onProgress?: (phase: string, progress: number) => void,
  userContext?: Partial<ChatEntityConfig>
): Promise<IngestResult> {
  const startTime = Date.now();
  const fileName = sourceFileName ?? path.basename(filepath);
  const chatId = chatIdFromSourceFile(fileName);

  const progress = (phase: string, pct: number) => {
    if (onProgress) onProgress(phase, pct);
  };

  console.log(`\n[Ingest] Starting: ${fileName} (chatId: ${chatId})`);

  // 1. Parse
  progress('PARSING', 5);
  console.log('[Ingest] Parsing file...');
  const rawMessages = parseFile(filepath);
  const dateFormat = detectDateFormat(rawMessages);
  console.log(`[Ingest] Parsed ${rawMessages.length} raw messages (format: ${dateFormat})`);

  // 2. Clean
  progress('CHUNKING', 15);
  console.log('[Ingest] Cleaning messages...');
  const cleaned = cleanMessages(rawMessages, dateFormat);
  const systemCount = cleaned.filter((m) => m.messageType === 'system').length;
  const nonSystem = cleaned.filter((m) => m.messageType !== 'system');
  console.log(
    `[Ingest] Cleaned: ${cleaned.length} total, ${systemCount} system removed, ${nonSystem.length} remaining`
  );

  // 3. Chunk
  const chunks = createChunks(nonSystem, fileName);
  console.log(`[Ingest] Created ${chunks.length} chunks`);

  if (chunks.length === 0) {
    console.warn('[Ingest] No chunks created — check chat format and message count.');
    return {
      sourceFile: fileName,
      chatId,
      messagesParsed: cleaned.length,
      systemMessagesRemoved: systemCount,
      chunksCreated: 0,
      processingTimeMs: Date.now() - startTime,
    };
  }

  // 4. Auto-discover entities (LLM call on a sample of chunks)
  progress('ENTITY_DISCOVERY', 30);
  console.log('[Ingest] Discovering entities...');
  const entityConfig = await discoverEntities(chunks, chatId, userContext);
  initExtractor(entityConfig);
  initTopicTagger(entityConfig.topics);

  enrichChunks(chunks);

  // 4b. Assign topic threads
  progress('TOPIC_THREADING', 40);
  console.log('[Ingest] Assigning topic threads...');
  assignTopicThreads(chunks, entityConfig);

  // 5. Ensure collection exists
  await createCollection();

  // 6. Embed
  progress('EMBEDDING', 50);
  console.log('[Ingest] Generating embeddings...');
  const texts = chunks.map((c) => c.text);
  const embeddings = await embedTexts(texts);
  console.log(`[Ingest] Generated ${embeddings.length} embeddings`);

  // 7. Upsert to Qdrant
  progress('INDEXING', 75);
  console.log('[Ingest] Upserting to Qdrant...');
  await upsertChunks(chunks, embeddings, chatId);
  console.log(`[Ingest] Upserted ${chunks.length} chunks`);

  // 8. Rebuild BM25 index for this chatId
  progress('BM25_BUILD', 90);
  console.log('[Ingest] Rebuilding BM25 index...');
  await buildBM25IndexForChat(chatId);

  progress('COMPLETE', 100);
  const processingTimeMs = Date.now() - startTime;
  console.log(`[Ingest] Done in ${processingTimeMs}ms\n`);

  return {
    sourceFile: fileName,
    chatId,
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
