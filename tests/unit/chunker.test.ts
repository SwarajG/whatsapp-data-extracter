import { createChunks } from '../../src/chunker/timeWindowChunker';
import { CleanMessage } from '../../src/parser/types';

function makeMsg(
  minutesOffset: number,
  sender = 'Alice',
  content = 'Hello',
  baseDate = new Date('2025-04-18T10:00:00Z')
): CleanMessage {
  const ts = new Date(baseDate.getTime() + minutesOffset * 60 * 1000);
  return {
    messageId: `msg_${minutesOffset}`,
    timestamp: ts,
    sender,
    content,
    messageType: 'normal',
    isDeleted: false,
    isEdited: false,
    hasMedia: false,
    hasUrl: false,
    mentionedSenders: [],
    rawContent: content,
  };
}

function makeSystemMsg(minutesOffset: number): CleanMessage {
  return { ...makeMsg(minutesOffset), messageType: 'system', sender: 'system' };
}

describe('Time Window Chunker', () => {
  it('groups messages within the 2-hour window into a single chunk', () => {
    const messages = [
      makeMsg(0),
      makeMsg(30),
      makeMsg(60),
      makeMsg(90),
      makeMsg(115), // still within 2 hours of previous
    ];
    const chunks = createChunks(messages, 'test.txt');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].messages.length).toBeGreaterThanOrEqual(5);
  });

  it('splits on a 2-hour gap between messages', () => {
    // Window 1: 0, 20, 40 min (3 msgs, meets MIN_CHUNK_MESSAGES)
    // Gap: 165-40 = 125 min > 2 hours → new window
    // Window 2: 165, 185, 205 min (3 msgs, meets MIN_CHUNK_MESSAGES)
    const messages = [
      makeMsg(0),
      makeMsg(20),
      makeMsg(40),
      makeMsg(165),
      makeMsg(185),
      makeMsg(205),
    ];
    const chunks = createChunks(messages, 'test.txt');
    expect(chunks).toHaveLength(2);
  });

  it('filters out system messages', () => {
    const messages = [
      makeMsg(0),
      makeSystemMsg(5),
      makeMsg(10),
      makeMsg(20),
    ];
    const chunks = createChunks(messages, 'test.txt');
    expect(chunks).toHaveLength(1);
    // System message should not be in the chunk
    const allSenders = chunks[0].messages.map((m) => m.sender);
    expect(allSenders).not.toContain('system');
  });

  it('discards chunks with fewer than MIN_CHUNK_MESSAGES (3)', () => {
    const messages = [
      makeMsg(0),
      makeMsg(5),
      // Only 2 messages in this window → should be discarded
      makeMsg(200), // new window starts here, but only 1 message → also discarded
    ];
    const chunks = createChunks(messages, 'test.txt');
    expect(chunks).toHaveLength(0);
  });

  it('adds overlap from previous chunk', () => {
    // Two separate windows, each with enough messages
    const window1 = Array.from({ length: 5 }, (_, i) => makeMsg(i * 10));
    const window2 = Array.from({ length: 5 }, (_, i) =>
      makeMsg(200 + i * 10) // > 2hr gap
    );
    const messages = [...window1, ...window2];
    const chunks = createChunks(messages, 'test.txt');
    expect(chunks).toHaveLength(2);
    // Second chunk should have overlap from first (CHUNK_OVERLAP_MESSAGES=4)
    // So second chunk message count > 5
    expect(chunks[1].messages.length).toBeGreaterThan(5);
  });

  it('assembles text with [timestamp] sender: content format', () => {
    const messages = [makeMsg(0, 'Swapnil', 'BOP tender update'), makeMsg(5, 'Jay', 'Noted'), makeMsg(10, 'Swapnil', 'Deadline extended')];
    const chunks = createChunks(messages, 'test.txt');
    expect(chunks.length).toBeGreaterThan(0);
    const text = chunks[0].text;
    expect(text).toMatch(/\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] Swapnil: BOP tender update/);
    expect(text).toContain('Jay: Noted');
  });

  it('sets hasMedia=true when chunk contains media_omitted message', () => {
    const msgs = [
      makeMsg(0),
      makeMsg(5),
      { ...makeMsg(10), messageType: 'media_omitted' as const, hasMedia: true },
    ];
    const chunks = createChunks(msgs, 'test.txt');
    expect(chunks[0].metadata.hasMedia).toBe(true);
  });

  it('sets hasDeletions=true when chunk contains deleted message', () => {
    const msgs = [
      makeMsg(0),
      makeMsg(5),
      { ...makeMsg(10), messageType: 'deleted' as const, isDeleted: true },
    ];
    const chunks = createChunks(msgs, 'test.txt');
    expect(chunks[0].metadata.hasDeletions).toBe(true);
  });
});
