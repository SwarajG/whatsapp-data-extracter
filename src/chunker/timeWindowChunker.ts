import { createHash } from 'crypto';
import { CleanMessage } from '../parser/types';
import { Chunk, ChunkMetadata } from './types';
import { config } from '../config';
import { stripSurrogates } from '../utils/sanitizeText';

const TIME_WINDOW_MS = config.chunkTimeWindowHours * 60 * 60 * 1000;
const MAX_MSGS = config.maxChunkMessages;
const MIN_MSGS = config.minChunkMessages;
const OVERLAP = config.chunkOverlapMessages;

/**
 * Splits a list of CleanMessages into overlapping Chunk objects.
 *
 * Strategy:
 * 1. Remove system messages (keep media_omitted and deleted — they mark gaps).
 * 2. Split on 2-hour time gaps between consecutive messages.
 * 3. Sub-divide large windows (> MAX_MSGS) every 20 messages.
 * 4. Discard chunks smaller than MIN_MSGS.
 * 5. Add OVERLAP messages from end of chunk N to start of chunk N+1.
 * 6. Assemble chunk.text with "[timestamp] sender: content" per line.
 */
export function createChunks(messages: CleanMessage[], sourceFile: string): Chunk[] {
  // Step 1: Filter system messages
  const filtered = messages.filter((m) => m.messageType !== 'system');

  if (filtered.length === 0) return [];

  // Step 2: Split into windows by time gap
  const windows = splitByTimeGap(filtered, TIME_WINDOW_MS);

  // Step 3: Sub-divide large windows
  const rawChunks: CleanMessage[][] = [];
  for (const window of windows) {
    if (window.length > MAX_MSGS) {
      for (let i = 0; i < window.length; i += 20) {
        rawChunks.push(window.slice(i, i + 20));
      }
    } else {
      rawChunks.push(window);
    }
  }

  // Step 4: Discard too-small chunks
  const sizedChunks = rawChunks.filter((c) => c.length >= MIN_MSGS);

  if (sizedChunks.length === 0) return [];

  // Step 5 & 6: Add overlap and build Chunk objects
  const chunks: Chunk[] = [];
  for (let i = 0; i < sizedChunks.length; i++) {
    const coreMessages = sizedChunks[i];
    const overlapFromPrev =
      i > 0 ? sizedChunks[i - 1].slice(-OVERLAP) : [];

    // The full message list for this chunk (overlap prepended for context)
    const allMessages = [...overlapFromPrev, ...coreMessages];

    chunks.push(buildChunk(allMessages, sourceFile));
  }

  return chunks;
}

function splitByTimeGap(
  messages: CleanMessage[],
  gapMs: number
): CleanMessage[][] {
  if (messages.length === 0) return [];

  const windows: CleanMessage[][] = [];
  let current: CleanMessage[] = [messages[0]];

  for (let i = 1; i < messages.length; i++) {
    const prev = messages[i - 1];
    const curr = messages[i];
    const gap = curr.timestamp.getTime() - prev.timestamp.getTime();

    if (gap > gapMs) {
      windows.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }

  if (current.length > 0) windows.push(current);

  return windows;
}

/**
 * Produces a deterministic UUID-format chunk ID from stable time-window boundaries.
 * Using timestamps (not content hash) ensures stability even if text format changes.
 * Re-ingesting the same file produces the same IDs → safe Qdrant upserts (no duplicates).
 */
function deterministicChunkId(
  sourceFile: string,
  startTimestamp: Date,
  endTimestamp: Date,
  messageCount: number
): string {
  const input = `${sourceFile}|${startTimestamp.toISOString()}|${endTimestamp.toISOString()}|${messageCount}`;
  const hash = createHash('sha256').update(input).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}

function buildChunk(messages: CleanMessage[], sourceFile: string): Chunk {
  const senders = [...new Set(messages.map((m) => m.sender).filter((s) => s !== 'system'))];
  const startTimestamp = messages[0].timestamp;
  const endTimestamp = messages[messages.length - 1].timestamp;

  const metadata: ChunkMetadata = {
    chunkId: deterministicChunkId(sourceFile, startTimestamp, endTimestamp, messages.length),
    sourceFile,
    startTimestamp,
    endTimestamp,
    messageCount: messages.length,
    senders,
    topicTags: [],        // populated later by extractor
    topicThread: null,    // populated later by topicThreadAssigner
    chunkLevel: 0,        // raw message chunk
    parentChunkId: null,
    projectNames: [],
    companyNames: [],
    monetaryValues: [],
    hasMedia: messages.some((m) => m.hasMedia),
    hasDeletions: messages.some((m) => m.isDeleted),
    sourceType: 'chat',
    extractedFrom: null,
    extractionConfidence: null,
  };

  const text = assembleText(messages);

  return { metadata, messages, text };
}

/**
 * Assembles the chunk text in a format that embeds sender + timestamp,
 * so the LLM can generate accurate source citations.
 *
 * Format per message:
 *   [2025-04-18 10:23] Swapnil: message content
 */
function assembleText(messages: CleanMessage[]): string {
  const text = messages
    .map((m) => {
      const ts = formatTimestamp(m.timestamp);
      const senderLabel = m.sender === 'system' ? '[System]' : m.sender;
      return `[${ts}] ${senderLabel}: ${m.content}`;
    })
    .join('\n');
  return stripSurrogates(text);
}

function formatTimestamp(date: Date): string {
  const y = date.getFullYear();
  const mo = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const h = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${d} ${h}:${mi}`;
}
