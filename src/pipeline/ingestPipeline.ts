import * as path from 'path';
import pLimit from 'p-limit';
import { parseFile, detectDateFormat } from '../parser/whatsappParser';
import { cleanMessages } from '../parser/cleaner';
import { createChunks } from '../chunker/timeWindowChunker';
import { subChunkAll } from '../chunker/textSubChunker';
import { extractEntities, initExtractor } from '../extractor/entityExtractor';
import { tagTopics, initTopicTagger } from '../extractor/topicTagger';
import { discoverEntities } from '../extractor/entityDiscovery';
import { assignTopicThreads } from '../chunker/topicThreadAssigner';
import { createCollection, upsertChunks, chatIdFromSourceFile, ensurePayloadIndexes } from '../indexer/qdrantClient';
import { embedTexts } from '../indexer/embedder';
import { buildBM25IndexForChat } from '../retriever/bm25Index';
import { parseMediaFileSandboxed } from '../parser/mediaParserSandbox';
import { linkMediaToMessages, injectAndCreateSynthetic } from '../parser/mediaLinker';
import { Chunk } from '../chunker/types';
import { config } from '../config';
import { IngestResult, IngestFormat, MediaStats, MediaProgress, FailedFile } from './types';
import type { MediaParseResult, MediaParseError } from '../parser/mediaTypes';

export { IngestResult };

/** Optional context when ingesting a ZIP with media files */
export interface MediaIngestContext {
  format: IngestFormat;
  mediaFiles: string[];
}

/**
 * Full ingest pipeline:
 * parse → clean → [media extract → media link] → chunk → entity discovery → embed → upsert → BM25
 */
export async function runIngest(
  filepath: string,
  sourceFileName?: string,
  onProgress?: (phase: string, progress: number, mediaProgress?: MediaProgress) => void,
  mediaContext?: MediaIngestContext
): Promise<IngestResult> {
  const startTime = Date.now();
  const fileName = sourceFileName ?? path.basename(filepath);
  const chatId = chatIdFromSourceFile(fileName);
  const format = mediaContext?.format ?? 'txt';

  const progress = (phase: string, pct: number, mediaProgress?: MediaProgress) => {
    if (onProgress) onProgress(phase, pct, mediaProgress);
  };

  console.log(`\n[Ingest] Starting: ${fileName} (chatId: ${chatId}, format: ${format})`);

  // 1. Parse
  progress('PARSING', 5);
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

  // 3. Media extraction & linking (only for ZIP uploads with media files)
  let mediaStats: MediaStats | undefined;
  if (mediaContext && mediaContext.mediaFiles.length > 0) {
    const mediaResult = await extractAndLinkMedia(
      nonSystem,
      mediaContext.mediaFiles,
      progress,
    );
    mediaStats = mediaResult.stats;

    // Add synthetic messages (from large docs) into the message list
    if (mediaResult.syntheticMessages.length > 0) {
      nonSystem.push(...mediaResult.syntheticMessages);
      // Re-sort by timestamp so synthetic messages are in chronological order
      nonSystem.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
      console.log(`[Ingest] Added ${mediaResult.syntheticMessages.length} synthetic messages from media`);
    }
  }

  // 4. Chunk
  progress('CHUNKING', 30);
  const chunks = createChunks(nonSystem, fileName);
  console.log(`[Ingest] Created ${chunks.length} chunks`);

  if (chunks.length === 0) {
    console.warn('[Ingest] No chunks created — check chat format and message count.');
    return {
      sourceFile: fileName, chatId, format,
      messagesParsed: cleaned.length, systemMessagesRemoved: systemCount,
      chunksCreated: 0, processingTimeMs: Date.now() - startTime, mediaStats,
    };
  }

  // 5. Auto-discover entities (filter document/image chunks from sampling)
  progress('ENTITY_DISCOVERY', 40);
  console.log('[Ingest] Discovering entities...');
  const chatOnlyChunks = chunks.filter((c) => c.metadata.sourceType === 'chat');
  const entityConfig = await discoverEntities(
    chatOnlyChunks.length > 0 ? chatOnlyChunks : chunks,
    chatId,
  );
  initExtractor(entityConfig);
  initTopicTagger(entityConfig.topics);

  enrichChunks(chunks);

  // 5b. Assign topic threads
  progress('TOPIC_THREADING', 50);
  console.log('[Ingest] Assigning topic threads...');
  assignTopicThreads(chunks, entityConfig);

  // 6. Sub-chunk long texts to prevent embedder truncation
  const finalChunks = subChunkAll(chunks);
  if (finalChunks.length !== chunks.length) {
    console.log(`[Ingest] Sub-chunked: ${chunks.length} → ${finalChunks.length} chunks`);
  }

  // 7. Ensure collection + indexes exist
  await createCollection();
  await ensurePayloadIndexes();

  // 8. Embed
  progress('EMBEDDING', 60);
  console.log('[Ingest] Generating embeddings...');
  const texts = finalChunks.map((c) => c.text);
  const embeddings = await embedTexts(texts);
  console.log(`[Ingest] Generated ${embeddings.length} embeddings`);

  // 9. Upsert to Qdrant
  progress('INDEXING', 80);
  console.log('[Ingest] Upserting to Qdrant...');
  await upsertChunks(finalChunks, embeddings, chatId);
  console.log(`[Ingest] Upserted ${finalChunks.length} chunks`);

  // 10. Rebuild BM25 index for this chatId
  progress('BM25_BUILD', 90);
  console.log('[Ingest] Rebuilding BM25 index...');
  await buildBM25IndexForChat(chatId);

  progress('COMPLETE', 100);
  const processingTimeMs = Date.now() - startTime;
  console.log(`[Ingest] Done in ${processingTimeMs}ms\n`);

  return {
    sourceFile: fileName, chatId, format,
    messagesParsed: cleaned.length, systemMessagesRemoved: systemCount,
    chunksCreated: finalChunks.length, processingTimeMs, mediaStats,
  };
}

// ── Media extraction helpers ────────────────────────────────────────────────

import { CleanMessage } from '../parser/types';

// ── Resilience helpers ───────────────────────────────────────────────────────

async function withRetry<T>(fn: () => Promise<T>, attempts = 3, delayMs = 1000): Promise<T> {
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); }
    catch (err) {
      if (i === attempts - 1) throw err;
      console.warn(`[Ingest] Retry ${i + 1}/${attempts - 1} after error: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise(r => setTimeout(r, delayMs * Math.pow(2, i)));
    }
  }
  throw new Error('unreachable');
}

// ── Media extraction helpers ────────────────────────────────────────────────

interface MediaExtractionResult {
  syntheticMessages: CleanMessage[];
  stats: MediaStats;
}

async function extractAndLinkMedia(
  messages: CleanMessage[],
  mediaFiles: string[],
  progress: (phase: string, pct: number, mediaProgress?: MediaProgress) => void,
): Promise<MediaExtractionResult> {
  // Phase: Extract content from media files
  const totalFiles = mediaFiles.length;
  let completedFiles = 0;
  let failedCount = 0;

  const reportMediaProgress = (currentFile?: string) => {
    const pct = Math.round(15 + (completedFiles / Math.max(totalFiles, 1)) * 10); // 15–25%
    progress('MEDIA_EXTRACTION', pct, {
      total: totalFiles,
      completed: completedFiles,
      failed: failedCount,
      currentFile,
    });
  };

  reportMediaProgress();
  console.log(`[Ingest] Extracting content from ${totalFiles} media files...`);

  const allResults: MediaParseResult[] = [];
  const allErrors: MediaParseError[] = [];
  let visionCallsUsed = 0;

  // Separate images from text docs for type-specific concurrency
  const imageExts = new Set(['.jpg', '.jpeg', '.png', '.webp']);
  const imageFiles = mediaFiles.filter((f) => imageExts.has(path.extname(f).toLowerCase()));
  const textFiles = mediaFiles.filter((f) => !imageExts.has(path.extname(f).toLowerCase()));

  // Parse text documents (concurrency: 5)
  const textLimit = pLimit(config.mediaConcurrencyText);
  const textPromises = textFiles.map((f) => textLimit(async () => {
    const fileName = path.basename(f);
    reportMediaProgress(fileName);
    try {
      const outcome = await withRetry(
        () => parseMediaFileSandboxed(f),
        2, 1000,
      );
      if (outcome.ok) {
        allResults.push(...outcome.results);
      } else {
        failedCount++;
        allErrors.push(outcome.error);
        console.warn(`[Ingest] Media parse failed: ${outcome.error.fileName} — ${outcome.error.error}`);
      }
    } catch (err) {
      failedCount++;
      allErrors.push({ filePath: f, fileName, error: String(err) });
      console.warn(`[Ingest] Media parse error: ${fileName} — ${err}`);
    } finally {
      completedFiles++;
      reportMediaProgress();
    }
  }));

  // Parse images (concurrency: 2, capped by vision call limit)
  const imageLimit = pLimit(config.mediaConcurrencyImage);
  const imagePromises = imageFiles.map((f) => imageLimit(async () => {
    const fileName = path.basename(f);
    if (visionCallsUsed >= config.maxVisionCallsPerIngest) {
      failedCount++;
      allErrors.push({ filePath: f, fileName, error: 'Vision call limit reached' });
      completedFiles++;
      reportMediaProgress();
      return;
    }
    visionCallsUsed++;
    reportMediaProgress(fileName);
    try {
      const outcome = await withRetry(
        () => parseMediaFileSandboxed(f),
        2, 1000,
      );
      if (outcome.ok) {
        allResults.push(...outcome.results);
      } else {
        failedCount++;
        allErrors.push(outcome.error);
        console.warn(`[Ingest] Media parse failed: ${outcome.error.fileName} — ${outcome.error.error}`);
      }
    } catch (err) {
      failedCount++;
      allErrors.push({ filePath: f, fileName, error: String(err) });
      console.warn(`[Ingest] Media parse error: ${fileName} — ${err}`);
    } finally {
      completedFiles++;
      reportMediaProgress();
    }
  }));

  await Promise.allSettled([...textPromises, ...imagePromises]);

  console.log(
    `[Ingest] Media extraction: ${allResults.length} results from ${mediaFiles.length} files ` +
    `(${allErrors.length} failed, ${visionCallsUsed} vision calls)`
  );

  // Phase: Link media to messages
  progress('MEDIA_LINKING', 25);
  console.log('[Ingest] Linking media to messages...');

  const linkedMedia = linkMediaToMessages(messages, allResults);
  const { syntheticMessages } = injectAndCreateSynthetic(
    messages,
    linkedMedia,
    config.mediaInlineThresholdWords,
  );

  const linkStats = {
    inline: linkedMedia.filter((l) => l.linkMethod === 'inline_filename').length,
    ios: linkedMedia.filter((l) => l.linkMethod === 'ios_timestamp').length,
    android: linkedMedia.filter((l) => l.linkMethod === 'android_day_sequence').length,
    unlinked: linkedMedia.filter((l) => l.linkMethod === 'unlinked').length,
  };
  console.log(
    `[Ingest] Media linking: ${linkedMedia.length} total ` +
    `(inline: ${linkStats.inline}, iOS: ${linkStats.ios}, Android: ${linkStats.android}, unlinked: ${linkStats.unlinked})`
  );

  const failedFiles: FailedFile[] = allErrors.map((e) => ({
    fileName: e.fileName,
    reason: e.error,
  }));

  return {
    syntheticMessages,
    stats: {
      totalMediaFiles: mediaFiles.length,
      parsed: allResults.length,
      skipped: 0,
      failed: allErrors.length,
      failedFiles,
      visionCallsUsed,
      duplicatesDetected: 0,
    },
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
