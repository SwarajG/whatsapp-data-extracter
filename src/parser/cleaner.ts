import { RawMessage, CleanMessage, MessageType } from './types';
import { detectDateFormat, parseTimestamp } from './whatsappParser';

// Unicode direction markers to strip from sender names
const UNICODE_MARKERS = /[\u200e\u200f\u202a\u202b\u202c\u202d\u202e]/g;

// Regex to split timestamp - sender - content on the first line
// Captures: (date) (time) (sender_and_rest)
const FIRST_LINE_REGEX =
  /^(\d{1,2}\/\d{1,2}\/\d{2,4}), (\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp][Mm])?) - (.+)/;

// System message content patterns (no sender colon present)
const SYSTEM_CONTENT_PATTERNS = [
  /Messages and calls are end-to-end encrypted/i,
  /Your security code with .+ changed/i,
  /changed the group name/i,
  /changed this group's icon/i,
  /changed the subject/i,
  /added you/i,
  /\badded\b.+\bto the group\b/i,
  /\bremoved\b/i,
  /\bleft\b/i,
  /\bcreated group\b/i,
  /\bcreated this group\b/i,
  /\bjoined using this group's invite link\b/i,
  /\bdisappearing messages\b/i,
  /\bpinned a message\b/i,
  /\bchanged the group description\b/i,
  /\bYou\b.+\bdeleted this message\b/i,
  /\bWaiting for this message\b/i,
];

// URL detection
const URL_REGEX = /https?:\/\/\S+/;

// @-mention detection (phone number mentions)
const MENTION_REGEX = /@(\d{10,15})/g;

// Optional: configurable sender alias map (can be overridden)
export const SENDER_ALIAS_MAP: Record<string, string> = {};

/**
 * Cleans and structures all raw messages.
 * Caller should pass the format detected by detectDateFormat().
 */
export function cleanMessages(
  rawMessages: RawMessage[],
  format?: 'DMY' | 'MDY'
): CleanMessage[] {
  const dateFormat = format ?? detectDateFormat(rawMessages);
  return rawMessages
    .map((raw) => cleanMessage(raw, dateFormat))
    .filter((msg): msg is CleanMessage => msg !== null);
}

function cleanMessage(
  raw: RawMessage,
  dateFormat: 'DMY' | 'MDY'
): CleanMessage | null {
  const firstLine = raw.lines[0];
  const match = FIRST_LINE_REGEX.exec(firstLine);
  if (!match) return null;

  const [, datePart, timePart, rest] = match;
  const timestamp = parseTimestamp(datePart, timePart, dateFormat);
  if (isNaN(timestamp.getTime())) return null;

  // Determine if this is a normal message (has "sender: content") or system message
  // Heuristic: a colon not preceded by URL-like chars separates sender from content
  const colonIdx = findSenderColon(rest);

  let sender: string;
  let rawContent: string;
  let isSystemFallback = false;

  if (colonIdx === -1) {
    // No sender colon → system message
    sender = 'system';
    rawContent = rest;
    isSystemFallback = true;
  } else {
    sender = rest.slice(0, colonIdx).trim();
    rawContent = rest.slice(colonIdx + 1).trim();
  }

  // Append continuation lines
  if (raw.lines.length > 1) {
    const continuation = raw.lines.slice(1).join('\n');
    rawContent = rawContent + (rawContent ? '\n' : '') + continuation;
  }

  // Normalize sender
  sender = normalizeSender(sender);

  // Classify message type
  const { messageType, content, isDeleted, isEdited } = classifyContent(
    rawContent,
    isSystemFallback
  );

  const messageId = `${timestamp.toISOString()}_${raw.startLineNumber}`;

  return {
    messageId,
    timestamp,
    sender,
    content,
    messageType,
    isDeleted,
    isEdited,
    hasMedia: messageType === 'media_omitted',
    hasUrl: URL_REGEX.test(content),
    mentionedSenders: extractMentions(content),
    rawContent,
  };
}

/**
 * Finds the index of the colon that separates sender from message content.
 * Skips colons that appear in URLs (e.g., "https://").
 */
function findSenderColon(rest: string): number {
  // A sender name typically appears before the first ": " that isn't part of a URL
  // Sender names don't contain "://"
  const colonIdx = rest.indexOf(': ');
  if (colonIdx === -1) return -1;

  const before = rest.slice(0, colonIdx);
  // If the part before contains "://", it's likely a URL, not a sender
  if (before.includes('://')) return -1;

  // Sender names are usually short (< 50 chars) and don't have newlines
  if (before.length > 50) return -1;

  return colonIdx;
}

function normalizeSender(sender: string): string {
  // Strip Unicode direction markers
  let normalized = sender.replace(UNICODE_MARKERS, '').trim();
  // Apply alias map
  return SENDER_ALIAS_MAP[normalized] ?? normalized;
}

function classifyContent(
  rawContent: string,
  isSystemFallback: boolean
): {
  messageType: MessageType;
  content: string;
  isDeleted: boolean;
  isEdited: boolean;
} {
  const trimmed = rawContent.trim();

  // System messages
  if (isSystemFallback) {
    return { messageType: 'system', content: trimmed, isDeleted: false, isEdited: false };
  }

  // Check against system content patterns
  for (const pattern of SYSTEM_CONTENT_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { messageType: 'system', content: trimmed, isDeleted: false, isEdited: false };
    }
  }

  // Deleted messages
  if (
    trimmed === 'This message was deleted' ||
    trimmed === 'You deleted this message' ||
    /^This message was deleted$/i.test(trimmed)
  ) {
    return { messageType: 'deleted', content: trimmed, isDeleted: true, isEdited: false };
  }

  // Media omitted
  if (trimmed === '<Media omitted>' || trimmed === 'image omitted' || trimmed === 'video omitted' || trimmed === 'audio omitted' || trimmed === 'document omitted' || trimmed === 'sticker omitted' || trimmed === 'GIF omitted') {
    return { messageType: 'media_omitted', content: trimmed, isDeleted: false, isEdited: false };
  }

  // Edited messages
  if (trimmed.endsWith(' (edited)') || trimmed.endsWith('\u00a0(edited)')) {
    const content = trimmed.replace(/\s*\(edited\)$/, '').trim();
    return { messageType: 'edited', content, isDeleted: false, isEdited: true };
  }

  return { messageType: 'normal', content: trimmed, isDeleted: false, isEdited: false };
}

function extractMentions(content: string): string[] {
  const mentions: string[] = [];
  let match: RegExpExecArray | null;
  const re = new RegExp(MENTION_REGEX.source, 'g');
  while ((match = re.exec(content)) !== null) {
    mentions.push(match[1]);
  }
  return mentions;
}
