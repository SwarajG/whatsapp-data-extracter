import * as path from 'path';
import { CleanMessage } from './types';
import { MediaParseResult } from './mediaTypes';
import { stripSurrogates } from '../utils/sanitizeText';

/**
 * Localized variants of "<Media omitted>" across WhatsApp languages.
 * Used to detect media placeholder messages beyond the English default.
 */
const MEDIA_OMITTED_PATTERNS: RegExp[] = [
  /^<Media omitted>$/i,
  /^image omitted$/i,
  /^video omitted$/i,
  /^audio omitted$/i,
  /^document omitted$/i,
  /^sticker omitted$/i,
  /^GIF omitted$/i,
  // Localized variants
  /^<Medio omitido>$/i,       // Spanish
  /^<Mídia oculta>$/i,        // Portuguese
  /^<Media weggelaten>$/i,    // Dutch
  /^<Medien ausgeschlossen>$/i, // German
  /^<Médias omis>$/i,         // French
  /^<Media non inclusi>$/i,   // Italian
  /^<मीडिया छोड़ा गया>$/,      // Hindi
  /^<मीडिया शामिल नहीं किया गया>$/, // Hindi alt
  /^<Medya dahil edilmedi>$/i, // Turkish
  /^<Файл не прикреплён>$/i,  // Russian
  /^<الوسائط غير مستلمة>$/,    // Arabic
];

/** Inline filename references, e.g. "Swapnil: BOQ_Nabinagar.pdf (file attached)" */
const INLINE_FILE_REGEX = /(\S+\.\w{2,5})\s*\(file attached\)/i;

/** Android media filename: IMG-20250418-WA0023.jpg, DOC-20250418-WA0001.pdf */
const ANDROID_FILENAME_REGEX = /^(?:IMG|DOC|VID|AUD|STK|PTT)-(\d{4})(\d{2})(\d{2})-WA(\d+)\.\w+$/i;

/** iOS media filename: 00000023-PHOTO-2025-04-18-10-23-45.jpg */
const IOS_FILENAME_REGEX = /^\d+-(?:PHOTO|VIDEO|AUDIO|DOC)-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})\.\w+$/i;

/** Result of linking media to messages */
export interface LinkedMedia {
  /** The parse result for this media file */
  parseResult: MediaParseResult;
  /** The message this media was linked to (null = unlinked) */
  linkedMessage: CleanMessage | null;
  /** How the link was established */
  linkMethod: 'inline_filename' | 'ios_timestamp' | 'android_day_sequence' | 'mtime' | 'unlinked';
}

/**
 * Check if a message is a media omitted placeholder.
 * Supports multiple languages.
 */
export function isMediaOmitted(content: string): boolean {
  const trimmed = content.trim();
  return MEDIA_OMITTED_PATTERNS.some((p) => p.test(trimmed));
}

/**
 * Link parsed media results to their corresponding chat messages.
 *
 * Strategy (in priority order):
 * 1. Check if any message references the filename inline
 * 2. Parse iOS timestamp from filename, match within 60s window
 * 3. Parse Android date from filename, match by day + sequence
 * 4. Fall back to unlinked
 */
export function linkMediaToMessages(
  messages: CleanMessage[],
  parseResults: MediaParseResult[],
): LinkedMedia[] {
  // Collect all media_omitted messages (not yet matched)
  const mediaMessages = messages.filter(
    (m) => m.messageType === 'media_omitted' || isMediaOmitted(m.content)
  );
  const usedMessageIds = new Set<string>();
  const linked: LinkedMedia[] = [];

  for (const result of parseResults) {
    const fileName = result.fileName;

    // Strategy 1: Inline filename reference
    const inlineMatch = findInlineFilenameMatch(messages, fileName);
    if (inlineMatch && !usedMessageIds.has(inlineMatch.messageId)) {
      usedMessageIds.add(inlineMatch.messageId);
      linked.push({ parseResult: result, linkedMessage: inlineMatch, linkMethod: 'inline_filename' });
      continue;
    }

    // Strategy 2: iOS timestamp match
    const iosTs = parseIosTimestamp(fileName);
    if (iosTs) {
      const match = findClosestMessage(mediaMessages, iosTs, 60_000, usedMessageIds);
      if (match) {
        usedMessageIds.add(match.messageId);
        linked.push({ parseResult: result, linkedMessage: match, linkMethod: 'ios_timestamp' });
        continue;
      }
    }

    // Strategy 3: Android day + sequence match
    const androidInfo = parseAndroidFilename(fileName);
    if (androidInfo) {
      const match = findAndroidMatch(mediaMessages, androidInfo, usedMessageIds);
      if (match) {
        usedMessageIds.add(match.messageId);
        linked.push({ parseResult: result, linkedMessage: match, linkMethod: 'android_day_sequence' });
        continue;
      }
    }

    // Strategy 4: Unlinked
    linked.push({ parseResult: result, linkedMessage: null, linkMethod: 'unlinked' });
  }

  return linked;
}

/** Find a message that references this filename inline */
function findInlineFilenameMatch(messages: CleanMessage[], fileName: string): CleanMessage | null {
  const baseName = path.basename(fileName);
  for (const msg of messages) {
    // Check raw content for filename reference
    if (msg.rawContent.includes(baseName) || msg.content.includes(baseName)) {
      return msg;
    }
    // Check for "(file attached)" pattern
    const match = INLINE_FILE_REGEX.exec(msg.rawContent);
    if (match && match[1] === baseName) {
      return msg;
    }
  }
  return null;
}

/** Parse timestamp from iOS filename format */
function parseIosTimestamp(fileName: string): Date | null {
  const match = IOS_FILENAME_REGEX.exec(path.basename(fileName));
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match;
  return new Date(+y, +mo - 1, +d, +h, +mi, +s);
}

/** Parse date info from Android filename format */
function parseAndroidFilename(fileName: string): { date: Date; sequence: number } | null {
  const match = ANDROID_FILENAME_REGEX.exec(path.basename(fileName));
  if (!match) return null;
  const [, y, mo, d, seq] = match;
  return {
    date: new Date(+y, +mo - 1, +d),
    sequence: parseInt(seq, 10),
  };
}

/** Find the closest media_omitted message to a given timestamp within a window */
function findClosestMessage(
  messages: CleanMessage[],
  target: Date,
  windowMs: number,
  usedIds: Set<string>,
): CleanMessage | null {
  let best: CleanMessage | null = null;
  let bestDiff = Infinity;

  for (const msg of messages) {
    if (usedIds.has(msg.messageId)) continue;
    const diff = Math.abs(msg.timestamp.getTime() - target.getTime());
    if (diff <= windowMs && diff < bestDiff) {
      bestDiff = diff;
      best = msg;
    }
  }
  return best;
}

/** Find Android media match: same day, ordered by sequence number */
function findAndroidMatch(
  messages: CleanMessage[],
  info: { date: Date; sequence: number },
  usedIds: Set<string>,
): CleanMessage | null {
  // Get all unmatched media messages on the same day
  const sameDayMsgs = messages.filter((msg) => {
    if (usedIds.has(msg.messageId)) return false;
    const d = msg.timestamp;
    return d.getFullYear() === info.date.getFullYear()
      && d.getMonth() === info.date.getMonth()
      && d.getDate() === info.date.getDate();
  });

  // Sort by timestamp, pick by sequence order
  sameDayMsgs.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

  // The sequence number roughly corresponds to the Nth media on that day
  if (info.sequence < sameDayMsgs.length) {
    return sameDayMsgs[info.sequence];
  }

  // Fall back to the closest available
  return sameDayMsgs[0] ?? null;
}

/**
 * Inject small document content inline into matched messages.
 * Returns synthetic messages for large documents.
 */
export function injectAndCreateSynthetic(
  messages: CleanMessage[],
  linkedMedia: LinkedMedia[],
  inlineThresholdWords: number,
): { updatedMessages: CleanMessage[]; syntheticMessages: CleanMessage[] } {
  const syntheticMessages: CleanMessage[] = [];

  for (const { parseResult, linkedMessage, linkMethod } of linkedMedia) {
    const wordCount = parseResult.text.split(/\s+/).length;
    const isSmall = wordCount <= inlineThresholdWords;

    const sanitizedText = stripSurrogates(parseResult.text);

    if (linkedMessage && isSmall) {
      // Inject inline: replace <Media omitted> with extracted content
      linkedMessage.content = sanitizedText;
      linkedMessage.messageType = 'normal';
      linkedMessage.hasMedia = false;
    } else {
      // Create synthetic message(s) for large docs or unlinked media
      const baseTimestamp = linkedMessage?.timestamp ?? new Date(0);
      const baseSender = linkedMessage?.sender ?? 'unknown';

      // For multi-result files (e.g., multi-sheet Excel, multi-page PDF),
      // each result becomes its own synthetic message
      const synth: CleanMessage = {
        messageId: `synthetic_${parseResult.fileName}_${Date.now()}`,
        timestamp: new Date(baseTimestamp.getTime() + 1), // 1ms after parent
        sender: baseSender,
        content: sanitizedText,
        messageType: 'normal',
        isDeleted: false,
        isEdited: false,
        hasMedia: false,
        hasUrl: false,
        mentionedSenders: [],
        rawContent: sanitizedText,
      };

      syntheticMessages.push(synth);

      // If there was a linked message, update it to reference the document
      if (linkedMessage) {
        linkedMessage.content = `[Shared document: ${parseResult.fileName}]`;
        linkedMessage.messageType = 'normal';
        linkedMessage.hasMedia = false;
      }
    }
  }

  return { updatedMessages: messages, syntheticMessages };
}
