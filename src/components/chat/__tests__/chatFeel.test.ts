import { describe, it, expect } from 'vitest';
import {
  ENTRANCE_WINDOW_MS,
  NO_LIVE_MESSAGES,
  SYSTEM_SENDER_ID,
  claimOnce,
  isFirstReplyToHello,
  isLiveIncoming,
  markLive,
  nowMs,
  shouldPlayEntrance,
} from '../chatFeel';

const ME = 'user-me';
const THEM = 'user-them';
const live = { currentUserId: ME, onScreen: true, alreadyShown: false };

describe('isLiveIncoming (what is felt and heard)', () => {
  it('is true for the other person\'s new message while the conversation is open and in front of me', () => {
    expect(isLiveIncoming(THEM, live)).toBe(true);
  });

  it('is false for my own messages (they were felt when I sent them)', () => {
    expect(isLiveIncoming(ME, live)).toBe(false);
  });

  it('is false while the Chat tab is not on screen, or the app / tab is hidden', () => {
    expect(isLiveIncoming(THEM, { ...live, onScreen: false })).toBe(false);
  });

  it('is false for a message that is already in the thread (duplicate delivery, or a fetch that got there first)', () => {
    expect(isLiveIncoming(THEM, { ...live, alreadyShown: true })).toBe(false);
  });

  it('is false for the app\'s own system messages and for a message without a sender', () => {
    expect(isLiveIncoming(SYSTEM_SENDER_ID, live)).toBe(false);
    expect(isLiveIncoming('', live)).toBe(false);
  });
});

describe('claimOnce (once per message)', () => {
  it('lets an id through the first time only', () => {
    const seen = new Set<string>();
    expect(claimOnce(seen, 'a')).toBe(true);
    expect(claimOnce(seen, 'a')).toBe(false);
    expect(claimOnce(seen, 'b')).toBe(true);
  });

  it('stays bounded by forgetting the oldest id', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) claimOnce(seen, `m${i}`, 3);
    expect(seen.size).toBe(3);
    expect([...seen]).toEqual(['m2', 'm3', 'm4']);
    // the forgotten id is claimable again; a remembered one is not
    expect(claimOnce(seen, 'm0', 3)).toBe(true);
    expect(claimOnce(seen, 'm4', 3)).toBe(false);
  });
});

describe('markLive', () => {
  it('flags the id with the time it arrived and never mutates the map it was given', () => {
    const next = markLive(NO_LIVE_MESSAGES, 'a', 100);
    expect(next.get('a')).toBe(100);
    expect(NO_LIVE_MESSAGES.size).toBe(0);
    const after = markLive(next, 'b', 200);
    expect(after.get('a')).toBe(100);
    expect(after.get('b')).toBe(200);
    expect(next.has('b')).toBe(false);
  });

  it('drops entries that can no longer animate, so the map does not grow for the whole session', () => {
    const a = markLive(NO_LIVE_MESSAGES, 'old', 0);
    const b = markLive(a, 'fresh', ENTRANCE_WINDOW_MS + 1);
    expect(b.has('old')).toBe(false);
    expect(b.has('fresh')).toBe(true);
  });

  it('keeps only the most recent entries when a burst arrives', () => {
    let m = NO_LIVE_MESSAGES;
    for (let i = 0; i < 60; i++) m = markLive(m, `m${i}`, i);
    expect(m.size).toBeLessThanOrEqual(24);
    expect(m.has('m59')).toBe(true);
    expect(m.has('m0')).toBe(false);
  });

  it('refreshes the time when the same id is flagged again', () => {
    const a = markLive(NO_LIVE_MESSAGES, 'x', 10);
    const b = markLive(a, 'x', 500);
    expect(b.get('x')).toBe(500);
    expect(b.size).toBe(1);
  });
});

describe('shouldPlayEntrance (new bubbles pop in once; history and scrolled-back rows never do)', () => {
  it('plays for a message that arrived live and mounts right away', () => {
    expect(shouldPlayEntrance(1000, 1000, false)).toBe(true);
    expect(shouldPlayEntrance(1000, 1000 + ENTRANCE_WINDOW_MS, false)).toBe(true);
  });

  it('never plays for history (it was never flagged live)', () => {
    expect(shouldPlayEntrance(undefined, 5000, false)).toBe(false);
  });

  it('does not replay when the same bubble mounts again (the virtualized list remounts rows scrolled back into view)', () => {
    expect(shouldPlayEntrance(1000, 1100, true)).toBe(false);
  });

  it('does not play for a live message that is only now scrolling into view long after it arrived', () => {
    expect(shouldPlayEntrance(1000, 1000 + ENTRANCE_WINDOW_MS + 1, false)).toBe(false);
  });

  it('treats a clock that read earlier than the flag as not playable instead of animating forever', () => {
    expect(shouldPlayEntrance(2000, 1000, false)).toBe(false);
  });
});

describe('nowMs', () => {
  it('is a number that does not go backwards', () => {
    const a = nowMs();
    const b = nowMs();
    expect(typeof a).toBe('number');
    expect(b).toBeGreaterThanOrEqual(a);
  });
});

describe('isFirstReplyToHello (the reply that turns a hello into a match)', () => {
  const hello = { matchId: 'm1', pending: true, mine: false };
  it('celebrates the first reply to a hello that was sent to me', () => {
    expect(isFirstReplyToHello(hello, 'm1')).toBe(true);
  });
  it('does not for a hello I sent myself', () => {
    expect(isFirstReplyToHello({ ...hello, mine: true }, 'm1')).toBe(false);
  });
  it('does not once the hello was already answered (later messages)', () => {
    expect(isFirstReplyToHello({ ...hello, pending: false }, 'm1')).toBe(false);
  });
  it('does not for an ordinary match or when nothing is known', () => {
    expect(isFirstReplyToHello(null, 'm1')).toBe(false);
    expect(isFirstReplyToHello(undefined, 'm1')).toBe(false);
  });
  it('does not when the snapshot belongs to another conversation (switched threads)', () => {
    expect(isFirstReplyToHello(hello, 'm2')).toBe(false);
  });
});
