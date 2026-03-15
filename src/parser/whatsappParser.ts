import * as fs from 'fs';
import { RawMessage } from './types';

// Primary regex: matches lines that start a new WhatsApp message
// Handles: DD/MM/YYYY or M/D/YY or M/D/YYYY, 12hr (am/pm) and 24hr formats
// Examples:
//   "18/04/2025, 10:23 - Swapnil: message"
//   "4/18/2025, 10:23 am - Swapnil: message"
const MSG_START_REGEX =
  /^(\d{1,2}\/\d{1,2}\/\d{2,4}), (\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp][Mm])?) - (.+)/;

/**
 * Reads a WhatsApp .txt export and returns an array of RawMessage objects.
 * Each RawMessage contains all lines belonging to one message (first line +
 * any continuation lines).
 */
export function parseFile(filepath: string): RawMessage[] {
  // Read with utf-8-sig to strip BOM if present
  const raw = fs.readFileSync(filepath, 'utf8').replace(/^\uFEFF/, '');
  const lines = raw.split(/\r\n|\r|\n/);

  const rawMessages: RawMessage[] = [];
  let currentLines: string[] = [];
  let currentLineNumber = 1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (MSG_START_REGEX.test(line)) {
      if (currentLines.length > 0) {
        rawMessages.push({ lines: currentLines, startLineNumber: currentLineNumber });
      }
      currentLines = [line];
      currentLineNumber = i + 1;
    } else if (currentLines.length > 0) {
      // Continuation line of the current message
      currentLines.push(line);
    }
    // Lines before the first message are ignored (BOM artifacts, empty lines)
  }

  if (currentLines.length > 0) {
    rawMessages.push({ lines: currentLines, startLineNumber: currentLineNumber });
  }

  return rawMessages;
}

/**
 * Detects the date format used in the export by sampling the first 10 messages.
 * Returns 'DMY' (DD/MM/YYYY) or 'MDY' (MM/DD/YYYY).
 */
export function detectDateFormat(rawMessages: RawMessage[]): 'DMY' | 'MDY' {
  const sample = rawMessages.slice(0, 10);
  for (const msg of sample) {
    const match = MSG_START_REGEX.exec(msg.lines[0]);
    if (!match) continue;
    const datePart = match[1]; // e.g. "18/04/2025" or "4/18/2025"
    const parts = datePart.split('/');
    if (parts.length === 3) {
      const first = parseInt(parts[0], 10);
      const second = parseInt(parts[1], 10);
      // If first part > 12, it must be a day → DMY
      if (first > 12) return 'DMY';
      // If second part > 12, it must be a day → MDY
      if (second > 12) return 'MDY';
    }
  }
  // Default to DMY (most common for international WhatsApp)
  return 'DMY';
}

/**
 * Parses a date+time string into a Date object.
 * Tries both DMY and MDY formats, and handles 12hr/24hr time.
 */
export function parseTimestamp(
  datePart: string,
  timePart: string,
  format: 'DMY' | 'MDY'
): Date {
  // Normalize time: remove am/pm and handle 12hr
  const timeClean = timePart.trim();
  const is12hr = /[AaPp][Mm]$/.test(timeClean);
  const timeDigits = timeClean.replace(/\s?[AaPp][Mm]$/, '').trim();
  const isPM = /[Pp][Mm]$/.test(timeClean);
  const isAM = /[Aa][Mm]$/.test(timeClean);

  const dateParts = datePart.split('/').map((p) => parseInt(p, 10));
  if (dateParts.length !== 3) return new Date(NaN);

  let day: number, month: number, year: number;
  if (format === 'DMY') {
    [day, month, year] = dateParts;
  } else {
    [month, day, year] = dateParts;
  }

  // Handle 2-digit years
  if (year < 100) year += 2000;

  const timeParts = timeDigits.split(':').map((p) => parseInt(p, 10));
  let hours = timeParts[0] ?? 0;
  const minutes = timeParts[1] ?? 0;

  if (is12hr) {
    if (isPM && hours !== 12) hours += 12;
    if (isAM && hours === 12) hours = 0;
  }

  return new Date(year, month - 1, day, hours, minutes, 0, 0);
}
