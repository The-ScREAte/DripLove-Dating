import { describe, expect, it } from 'vitest';
import { CHAT_PREFILL_TTL_MS, setChatPrefill, takeChatPrefill } from '../chatPrefill';

describe('a line waiting for a conversation to open', () => {
  it('is handed over exactly once', () => {
    setChatPrefill('m1', '  Hi there  ');
    expect(takeChatPrefill('m1')).toBe('Hi there');
    expect(takeChatPrefill('m1')).toBeNull();
  });

  it('is kept per conversation (or per person when the conversation was not known)', () => {
    setChatPrefill('m1', 'one');
    setChatPrefill('person-9', 'two');
    expect(takeChatPrefill('m2')).toBeNull();
    expect(takeChatPrefill('person-9')).toBe('two');
    expect(takeChatPrefill('m1')).toBe('one');
  });

  it('ignores empty text and empty keys', () => {
    setChatPrefill('m3', '   ');
    setChatPrefill('', 'x');
    expect(takeChatPrefill('m3')).toBeNull();
    expect(takeChatPrefill('')).toBeNull();
  });

  it('is forgotten after a few minutes, so an old line never shows up in a chat opened much later', () => {
    setChatPrefill('m4', 'old', 1_000);
    expect(takeChatPrefill('m4', 1_000 + CHAT_PREFILL_TTL_MS + 1)).toBeNull();
    setChatPrefill('m5', 'fresh', 1_000);
    expect(takeChatPrefill('m5', 1_000 + CHAT_PREFILL_TTL_MS - 1)).toBe('fresh');
  });
});
