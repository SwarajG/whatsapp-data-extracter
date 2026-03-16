import { createHash } from 'crypto';
import { Chunk, ChunkMetadata } from './types';

/**
 * Target size for sub-chunks. The embedder truncates at 6000 chars,
 * so we split at 4000 to leave room for overlap context.
 */
const TARGET_CHARS = 4000;
const OVERLAP_CHARS = 200;

/**
 * Split a chunk into sub-chunks if its text exceeds TARGET_CHARS.
 * Uses semantic-aware splitting: paragraph > line > sentence > word boundary.
 * Each sub-chunk inherits the parent's metadata with sourceType, extractedFrom, etc.
 *
 * Returns the original chunk unchanged if it's already small enough.
 */
export function subChunkIfNeeded(chunk: Chunk): Chunk[] {
  if (chunk.text.length <= TARGET_CHARS) return [chunk];

  const segments = splitText(chunk.text, TARGET_CHARS, OVERLAP_CHARS);
  if (segments.length <= 1) return [chunk];

  return segments.map((text, i) => ({
    metadata: {
      ...chunk.metadata,
      chunkId: deterministicSubChunkId(chunk.metadata.chunkId, i),
      parentChunkId: chunk.metadata.parentChunkId ?? chunk.metadata.chunkId,
    },
    messages: chunk.messages,
    text,
  }));
}

/**
 * Split a batch of chunks, flattening any sub-chunks into the result.
 */
export function subChunkAll(chunks: Chunk[]): Chunk[] {
  return chunks.flatMap(subChunkIfNeeded);
}

/**
 * Split text into segments of ~targetChars with overlap.
 * Tries to split at paragraph breaks, then line breaks, then sentence boundaries.
 */
function splitText(text: string, targetChars: number, overlapChars: number): string[] {
  const segments: string[] = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + targetChars, text.length);

    if (end < text.length) {
      // Try to find a good break point
      end = findBreakPoint(text, start + Math.floor(targetChars * 0.8), end);
    }

    segments.push(text.slice(start, end));

    // Next segment starts with overlap from the end of this one
    start = Math.max(start + 1, end - overlapChars);
  }

  return segments;
}

/**
 * Find the best break point between minPos and maxPos.
 * Priority: paragraph break > line break > sentence end > word boundary.
 */
function findBreakPoint(text: string, minPos: number, maxPos: number): number {
  const region = text.slice(minPos, maxPos);

  // Paragraph break (double newline)
  const paraIdx = region.lastIndexOf('\n\n');
  if (paraIdx !== -1) return minPos + paraIdx + 2;

  // Line break
  const lineIdx = region.lastIndexOf('\n');
  if (lineIdx !== -1) return minPos + lineIdx + 1;

  // Sentence boundary (. ! ? followed by space)
  const sentenceMatch = region.match(/.*[.!?]\s/s);
  if (sentenceMatch) return minPos + sentenceMatch[0].length;

  // Word boundary
  const spaceIdx = region.lastIndexOf(' ');
  if (spaceIdx !== -1) return minPos + spaceIdx + 1;

  // Give up, split at maxPos
  return maxPos;
}

function deterministicSubChunkId(parentId: string, index: number): string {
  const hash = createHash('sha256').update(`${parentId}|sub${index}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
}
