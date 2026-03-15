import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseFile, detectDateFormat, parseTimestamp } from '../../src/parser/whatsappParser';
import { cleanMessages } from '../../src/parser/cleaner';

// Helper: write a temp .txt file and return its path
function writeTempChat(content: string): string {
  const p = path.join(os.tmpdir(), `test_chat_${Date.now()}.txt`);
  fs.writeFileSync(p, content, 'utf8');
  return p;
}

describe('WhatsApp Parser', () => {
  describe('parseFile', () => {
    it('parses a standard single-line message', () => {
      const chat = '18/04/2025, 10:23 - Swapnil: TKIL-Gaja JV won at 3820 Cr\n';
      const file = writeTempChat(chat);
      const msgs = parseFile(file);
      expect(msgs).toHaveLength(1);
      expect(msgs[0].lines[0]).toContain('Swapnil');
    });

    it('handles multi-line messages (continuation lines)', () => {
      const chat = [
        '18/04/2025, 10:23 - Swapnil: First line',
        'Second line of same message',
        'Third line',
        '18/04/2025, 10:25 - Jay: New message',
      ].join('\n');
      const file = writeTempChat(chat);
      const msgs = parseFile(file);
      expect(msgs).toHaveLength(2);
      expect(msgs[0].lines).toHaveLength(3);
      expect(msgs[1].lines).toHaveLength(1);
    });

    it('handles media omitted marker', () => {
      const chat = '18/04/2025, 10:23 - Swapnil: <Media omitted>\n';
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      const msgs = cleanMessages(raw);
      expect(msgs[0].messageType).toBe('media_omitted');
      expect(msgs[0].hasMedia).toBe(true);
    });

    it('handles deleted messages', () => {
      const chat = '18/04/2025, 10:23 - Swapnil: This message was deleted\n';
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      const msgs = cleanMessages(raw);
      expect(msgs[0].messageType).toBe('deleted');
      expect(msgs[0].isDeleted).toBe(true);
    });

    it('handles edited message marker', () => {
      const chat = '18/04/2025, 10:23 - Jay: Some content (edited)\n';
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      const msgs = cleanMessages(raw);
      expect(msgs[0].messageType).toBe('edited');
      expect(msgs[0].isEdited).toBe(true);
      expect(msgs[0].content).toBe('Some content');
    });

    it('handles system message (group join notification)', () => {
      const chat =
        '18/04/2025, 10:23 - Messages and calls are end-to-end encrypted. No one outside of this chat, not even WhatsApp, can read or listen to them.\n';
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      const msgs = cleanMessages(raw);
      expect(msgs[0].messageType).toBe('system');
    });

    it('strips Unicode direction markers from sender name', () => {
      const chat = `18/04/2025, 10:23 - \u200eSwapnil\u200e: Hello\n`;
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      const msgs = cleanMessages(raw);
      expect(msgs[0].sender).toBe('Swapnil');
    });

    it('parses 12-hour format (am/pm)', () => {
      const chat = '18/04/2025, 10:23 AM - Swapnil: morning message\n';
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      expect(raw).toHaveLength(1);
      const msgs = cleanMessages(raw);
      expect(msgs[0].timestamp.getHours()).toBe(10);
    });

    it('handles BOM (byte order mark) at file start', () => {
      const chat = '\uFEFF18/04/2025, 10:23 - Swapnil: Hello\n';
      const file = writeTempChat(chat);
      const raw = parseFile(file);
      expect(raw).toHaveLength(1);
    });
  });

  describe('detectDateFormat', () => {
    it('detects DMY format when first part > 12', () => {
      const msgs = [{ lines: ['18/04/2025, 10:23 - X: msg'], startLineNumber: 1 }];
      expect(detectDateFormat(msgs)).toBe('DMY');
    });

    it('detects MDY format when second part > 12', () => {
      const msgs = [{ lines: ['04/18/2025, 10:23 - X: msg'], startLineNumber: 1 }];
      expect(detectDateFormat(msgs)).toBe('MDY');
    });

    it('defaults to DMY when ambiguous', () => {
      const msgs = [{ lines: ['04/05/2025, 10:23 - X: msg'], startLineNumber: 1 }];
      expect(detectDateFormat(msgs)).toBe('DMY');
    });
  });

  describe('parseTimestamp', () => {
    it('parses DMY format correctly', () => {
      const d = parseTimestamp('18/04/2025', '10:23', 'DMY');
      expect(d.getFullYear()).toBe(2025);
      expect(d.getMonth()).toBe(3); // April = 3 (0-indexed)
      expect(d.getDate()).toBe(18);
      expect(d.getHours()).toBe(10);
      expect(d.getMinutes()).toBe(23);
    });

    it('handles 12PM correctly', () => {
      const d = parseTimestamp('18/04/2025', '12:00 PM', 'DMY');
      expect(d.getHours()).toBe(12);
    });

    it('handles 12AM (midnight) correctly', () => {
      const d = parseTimestamp('18/04/2025', '12:00 AM', 'DMY');
      expect(d.getHours()).toBe(0);
    });
  });
});
