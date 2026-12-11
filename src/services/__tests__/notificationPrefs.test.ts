import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---- a stand-in server that enforces the same "at least two" rule, and records every call ---------------------------
const server = vi.hoisted(() => ({
  prefs: { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true } as Record<string, boolean>,
  min: 2,
  missing: false,
  calls: [] as string[],
  /** how many of the eight were on after each successful set (the sync must never take this below the minimum) */
  countsAfterSet: [] as number[],
  failNext: null as null | { message: string; code?: string },
  failFrom: -1, // fail every set call from this index on (network down mid-sync)
  failGet: false, // the first call fails with a plain error (offline), not "function missing"
  delayMs: 0,
  profileSuggestions: undefined as boolean | undefined,
  columnWrites: [] as unknown[],
  userId: 'u1' as string | null,
}));
const enabled = (p: Record<string, boolean>) => Object.values(p).filter((v) => v !== false).length;

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      if (server.delayMs) await new Promise((r) => setTimeout(r, server.delayMs));
      if (fn === 'get_my_notification_prefs') {
        server.calls.push('get');
        if (server.failGet) return { data: null, error: { message: 'Failed to fetch' } };
        if (server.missing) return { data: null, error: { message: 'Could not find the function public.' + fn, code: 'PGRST202' } };
        return { data: { ...server.prefs, min_enabled: server.min }, error: null };
      }
      if (fn === 'set_my_notification_pref') {
        server.calls.push(`${args?.p_key}=${args?.p_on}`);
        if (server.missing) return { data: null, error: { message: 'Could not find the function public.' + fn, code: 'PGRST202' } };
        if (server.failFrom >= 0 && server.calls.filter((c) => c !== 'get').length > server.failFrom) return { data: null, error: { message: 'network down' } };
        if (server.failNext) {
          const e = server.failNext;
          server.failNext = null;
          return { data: null, error: e };
        }
        const key = String(args?.p_key);
        if (args?.p_on === false && server.prefs[key] !== false && enabled(server.prefs) <= server.min) {
          return { data: null, error: { message: 'AT_LEAST_TWO_NOTIFICATIONS', code: '23514' } };
        }
        server.prefs = { ...server.prefs, [key]: Boolean(args?.p_on) };
        server.countsAfterSet.push(enabled(server.prefs));
        return { data: { ...server.prefs, min_enabled: server.min }, error: null };
      }
      return { data: null, error: null };
    }),
    from: vi.fn(() => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: server.profileSuggestions === undefined ? null : { smart_suggestions_enabled: server.profileSuggestions } });
      q.update = (v: unknown) => {
        server.columnWrites.push(v);
        return q;
      };
      q.then = (resolve: (r: { error: null }) => void) => resolve({ error: null });
      return q;
    }),
    auth: {
      onAuthStateChange: vi.fn(),
      getSession: vi.fn(async () => ({ data: { session: server.userId ? { user: { id: server.userId } } : null } })),
    },
  },
}));

// ---- the phone's storage (no DOM in this test environment) ---------------------------------------------------------------
const mem = new Map<string, string>();
const storageStub = { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
vi.stubGlobal('localStorage', storageStub);

import {
  NOTIFICATION_KEYS,
  bannerGroupFor,
  bindNotificationPrefsUser,
  enabledCount,
  ensureNotificationPrefs,
  getNotificationPrefsSnapshot,
  initialNotificationPrefs,
  isNotificationGroupEnabled,
  loadNotificationPrefs,
  lockedKeys,
  notificationGroupFor,
  parseNotificationPrefs,
  resetNotificationPrefs,
  scheduleNotificationPrefsLoad,
  setNotificationPref,
  subscribeNotificationPrefs,
  turnAllNotificationPrefsOn,
  type NotificationPrefs,
} from '../notificationPrefs';

const allOn = (): NotificationPrefs => ({ messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true });
const only = (...on: string[]): NotificationPrefs => {
  const p = allOn();
  for (const k of NOTIFICATION_KEYS) p[k] = on.includes(k);
  return p;
};
const KEY = (uid: string) => `dl_notification_prefs_v1:${uid}`;
const stored = (uid = 'u1') => JSON.parse(mem.get(KEY(uid)) ?? 'null') as { v: number; prefs: Record<string, boolean>; dirty: string[] } | null;
/** Puts a member's choices on the phone, as if they had been made earlier. */
const seedPhone = (prefs: Partial<NotificationPrefs>, dirty: string[] = [], uid = 'u1') => mem.set(KEY(uid), JSON.stringify({ v: 1, prefs, dirty }));
const serverCalls = () => server.calls.filter((c) => c !== 'get');
const gets = () => server.calls.filter((c) => c === 'get').length;
/** Moves the clock forward (only Date is faked, so promises and timers behave normally). */
const advance = (ms: number) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(Date.now() + ms));
};

describe('which switch a notification belongs to (mirrors push_eligibility)', () => {
  // [category, kind, expected] - every kind that has really been sent, plus the edges
  const table: Array<[string | undefined, string | undefined, string | null]> = [
    ['event', 'message', 'messages'],
    ['event', 'icebreaker', 'messages'],
    ['event', 'match', 'matches'],
    ['recommendation', 'match_nudge', 'matches'],
    ['event', 'like', 'likes'],
    ['event', 'like_group', 'likes'],
    ['like_reminder', 'like_reminder', 'likes'],
    ['event', 'profile_view', 'likes'],
    ['event', 'boost_started', 'boost'],
    ['recommendation', 'boost_nudge', 'boost'], // category recommendation, but a Boost: the order of the rules decides
    ['recommendation', 'boost_ended', 'boost'],
    ['engagement', 'streak_reminder', 'streak'],
    ['engagement', 'streak_ended', 'streak'],
    ['engagement', 'game', 'games'],
    ['recommendation', 'recommended', 'suggestions'],
    ['recommendation', 'similar', 'suggestions'],
    ['recommendation', 'smart_suggestion', 'suggestions'],
    ['broadcast', 'broadcast', 'news'],
    ['engagement', 'reengagement', 'news'],
    ['engagement', 'system', 'news'],
    ['transactional', 'welcome', null],
    ['transactional', 'image_rejected', null],
    ['transactional', 'test', null],
    [undefined, 'unknown_thing', null],
    [undefined, undefined, null],
  ];
  it.each(table)('category %s / kind %s -> %s', (category, kind, expected) => {
    expect(notificationGroupFor({ category, kind })).toBe(expected);
  });

  it('is case and space tolerant, like the server (which lower-cases the kind)', () => {
    expect(notificationGroupFor({ category: ' Event ', kind: ' MESSAGE ' })).toBe('messages');
    expect(notificationGroupFor({ category: 'RECOMMENDATION', kind: 'Boost_Nudge' })).toBe('boost');
  });

  it('falls back to the type when no kind is given, as send-push-notification does (kind = kind || type)', () => {
    expect(notificationGroupFor({ type: 'message' })).toBe('messages');
    expect(notificationGroupFor({ type: 'match' })).toBe('matches');
    expect(notificationGroupFor({ type: 'like' })).toBe('likes');
    expect(notificationGroupFor({ type: 'image_rejected' })).toBeNull();
    expect(notificationGroupFor({ kind: 'match', type: 'message' })).toBe('matches'); // the kind wins
  });

  it('a notification that is only a category still lands where the server puts it', () => {
    expect(notificationGroupFor({ category: 'like_reminder' })).toBe('likes');
    expect(notificationGroupFor({ category: 'recommendation' })).toBe('suggestions');
    expect(notificationGroupFor({ category: 'broadcast' })).toBe('news');
    expect(notificationGroupFor({ category: 'engagement' })).toBe('news');
    expect(notificationGroupFor({ category: 'transactional' })).toBeNull();
    expect(notificationGroupFor({ category: 'event' })).toBeNull();
  });

  it('every one of the eight switches has at least one kind that lands in it', () => {
    const reached = new Set(table.map(([, , g]) => g).filter(Boolean));
    expect([...reached].sort()).toEqual([...NOTIFICATION_KEYS].sort());
  });
});

describe('bannerGroupFor (a push that arrives with the app open has a type and an action, not a category or kind)', () => {
  it('uses the exact answer when there is one', () => {
    expect(bannerGroupFor({ type: 'message' })).toBe('messages');
    expect(bannerGroupFor({ category: 'recommendation', kind: 'boost_nudge', action: 'open_discover' })).toBe('boost');
  });
  it('reads the action when the kind is missing or only "system"', () => {
    expect(bannerGroupFor({ type: 'system', action: 'open_boost' })).toBe('boost');
    expect(bannerGroupFor({ type: 'system', action: 'open_games' })).toBe('games');
    expect(bannerGroupFor({ type: 'system', action: 'open_suggestion' })).toBe('suggestions');
    expect(bannerGroupFor({ type: 'system', action: 'open_liked_me' })).toBe('likes');
    expect(bannerGroupFor({ type: 'system', action: 'open_profile', hasCampaign: true })).toBe('news');
  });
  it('shows what it does not recognise, and never files an essential as a choice', () => {
    expect(bannerGroupFor({ type: 'system', action: 'open_profile' })).toBeNull();
    expect(bannerGroupFor({ type: 'system' })).toBeNull();
    expect(bannerGroupFor({ category: 'transactional', kind: 'welcome', action: 'open_games' })).toBeNull();
    expect(bannerGroupFor({ kind: 'welcome', action: 'open_boost' })).toBeNull();
  });
});

describe('the "at least two" rule', () => {
  it('counts what is on', () => {
    expect(enabledCount(allOn())).toBe(8);
    expect(enabledCount(only('messages', 'matches'))).toBe(2);
    expect(enabledCount(only())).toBe(0);
  });
  it('locks nothing while more than two are on', () => {
    expect(lockedKeys(allOn())).toEqual([]);
    expect(lockedKeys(only('messages', 'matches', 'likes'))).toEqual([]);
  });
  it('locks exactly the two that are left on', () => {
    expect(lockedKeys(only('messages', 'matches'))).toEqual(['messages', 'matches']);
    expect(lockedKeys(only('boost', 'news'))).toEqual(['boost', 'news']);
  });
  it('locks whatever is on if the server somehow holds fewer than two, and follows the server\'s own minimum', () => {
    expect(lockedKeys(only('games'))).toEqual(['games']);
    expect(lockedKeys(only('messages', 'matches', 'likes'), 3)).toEqual(['messages', 'matches', 'likes']);
  });
});

describe('parsing what the server sends', () => {
  it('missing keys are on, the minimum is read, junk is "not available"', () => {
    expect(parseNotificationPrefs({ messages: false })?.prefs).toEqual({ ...allOn(), messages: false });
    expect(parseNotificationPrefs({ min_enabled: 3 })?.minEnabled).toBe(3);
    expect(parseNotificationPrefs({ min_enabled: 99 })?.minEnabled).toBe(2);
    expect(parseNotificationPrefs({ messages: 'no' })?.prefs.messages).toBe(true);
    expect(parseNotificationPrefs([{ news: false }])?.prefs.news).toBe(false); // a one-row table result
    expect(parseNotificationPrefs(null)).toBeNull();
    expect(parseNotificationPrefs('x')).toBeNull();
    expect(parseNotificationPrefs([])).toBeNull();
  });
});

describe('the store', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  beforeEach(() => {
    resetNotificationPrefs();
    mem.clear();
    server.prefs = { ...allOn() };
    server.min = 2;
    server.missing = false;
    server.calls = [];
    server.countsAfterSet = [];
    server.failNext = null;
    server.failFrom = -1;
    server.failGet = false;
    server.delayMs = 0;
    server.profileSuggestions = undefined;
    server.columnWrites = [];
    server.userId = 'u1';
  });

  describe('the server answering', () => {
    it('loads once and answers from memory after that', async () => {
      bindNotificationPrefsUser('u1');
      const first = await loadNotificationPrefs();
      expect(first).toEqual(allOn());
      await loadNotificationPrefs();
      await loadNotificationPrefs();
      expect(server.calls.filter((c) => c === 'get')).toHaveLength(1);
      expect(getNotificationPrefsSnapshot().status).toBe('ready');
    });

    it('shares one request between callers who ask at the same moment', async () => {
      bindNotificationPrefsUser('u1');
      server.delayMs = 10;
      await Promise.all([loadNotificationPrefs(), loadNotificationPrefs(), loadNotificationPrefs()]);
      expect(server.calls.filter((c) => c === 'get')).toHaveLength(1);
    });

    it('answers whether a group is on from what the server says', async () => {
      bindNotificationPrefsUser('u1');
      server.prefs = { ...server.prefs, boost: false };
      await loadNotificationPrefs();
      expect(isNotificationGroupEnabled('boost')).toBe(false);
      expect(isNotificationGroupEnabled('messages')).toBe(true);
    });

    it('switches at once, then holds what the server confirms, and keeps it on the phone', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      const seen: boolean[] = [];
      const off = subscribeNotificationPrefs(() => seen.push(getNotificationPrefsSnapshot().prefs?.news ?? true));
      server.delayMs = 5;
      const pending = setNotificationPref('news', false);
      expect(getNotificationPrefsSnapshot().prefs?.news).toBe(false); // before the server answered
      await expect(pending).resolves.toEqual({ ok: true });
      expect(getNotificationPrefsSnapshot().prefs?.news).toBe(false);
      expect(serverCalls()).toEqual(['news=false']);
      expect(seen[0]).toBe(false);
      expect(stored()?.prefs.news).toBe(false);
      expect(stored()?.dirty).toEqual([]);
      off();
    });

    it('moves back when the server refuses the last two, and says why', async () => {
      server.prefs = { ...only('messages', 'matches') };
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.failNext = { message: 'AT_LEAST_TWO_NOTIFICATIONS', code: '23514' };
      await expect(setNotificationPref('messages', false)).resolves.toEqual({ ok: false, error: 'AT_LEAST_TWO' });
      expect(getNotificationPrefsSnapshot().prefs?.messages).toBe(true);
      expect(enabledCount(getNotificationPrefsSnapshot().prefs as NotificationPrefs)).toBe(2);
    });

    it('moves back on any other failure and calls it a failure', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.failNext = { message: 'network down' };
      await expect(setNotificationPref('games', false)).resolves.toEqual({ ok: false, error: 'FAILED' });
      expect(getNotificationPrefsSnapshot().prefs?.games).toBe(true);
    });

    it('applies quick taps one after the other, each judged on its own', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.delayMs = 5;
      const a = setNotificationPref('games', false);
      const b = setNotificationPref('news', false);
      const c = setNotificationPref('games', true);
      await Promise.all([a, b, c]);
      expect(serverCalls()).toEqual(['games=false', 'news=false', 'games=true']);
      expect(getNotificationPrefsSnapshot().prefs).toEqual({ ...allOn(), news: false });
    });

    it('a tap that changes nothing costs no request', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.calls = [];
      await expect(setNotificationPref('news', true)).resolves.toEqual({ ok: true });
      expect(server.calls).toHaveLength(0);
    });

    it('"Turn everything on" switches on every switch that is off', async () => {
      server.prefs = { ...allOn(), boost: false, games: false, news: false };
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      await turnAllNotificationPrefsOn();
      expect(getNotificationPrefsSnapshot().prefs).toEqual(allOn());
      expect(server.prefs).toEqual(allOn());
      expect(serverCalls().sort()).toEqual(['boost=true', 'games=true', 'news=true']);
    });
  });

  describe('without the server (not set up yet, or offline): the list is still complete and works', () => {
    it('always has all eight choices to show, from the very first frame', () => {
      const first = initialNotificationPrefs('u1');
      expect(Object.keys(first).sort()).toEqual([...NOTIFICATION_KEYS].sort());
      expect(first).toEqual(allOn());
      seedPhone({ news: false, games: false });
      expect(initialNotificationPrefs('u1')).toEqual({ ...allOn(), news: false, games: false });
    });

    it('answers "unavailable" with the phone\'s own full set and status local - never an empty list', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      const prefs = await loadNotificationPrefs();
      expect(prefs).toEqual(allOn());
      expect(getNotificationPrefsSnapshot().status).toBe('local');
      expect(getNotificationPrefsSnapshot().prefs).toEqual(allOn());
    });

    it('a tap applies at once, is kept on the phone, is marked as waiting for the server, and sends nothing', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.calls = [];
      await expect(setNotificationPref('boost', false)).resolves.toEqual({ ok: true });
      expect(getNotificationPrefsSnapshot().prefs?.boost).toBe(false);
      expect(stored()).toEqual({ v: 1, prefs: { ...allOn(), boost: false }, dirty: ['boost'] });
      expect(serverCalls()).toEqual([]);
    });

    it('applies to the in-app banner immediately', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(isNotificationGroupEnabled('games')).toBe(true);
      await setNotificationPref('games', false);
      expect(isNotificationGroupEnabled('games')).toBe(false);
      expect(bannerGroupFor({ type: 'system', action: 'open_games' })).toBe('games');
    });

    it('keeps honouring Smart suggestions at once, as the old switch did: the profiles column is written straight away', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      await setNotificationPref('suggestions', false);
      expect(server.columnWrites).toEqual([{ smart_suggestions_enabled: false }]);
      await setNotificationPref('news', false);
      expect(server.columnWrites).toHaveLength(1); // only that one switch has a column of its own
    });

    it('enforces "at least two" itself: with two on, a tap that would turn one off is refused and changes nothing', async () => {
      server.missing = true;
      seedPhone(only('messages', 'matches'));
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      const before = mem.get(KEY('u1'));
      await expect(setNotificationPref('messages', false)).resolves.toEqual({ ok: false, error: 'AT_LEAST_TWO' });
      expect(getNotificationPrefsSnapshot().prefs).toEqual(only('messages', 'matches'));
      expect(mem.get(KEY('u1'))).toBe(before);
      expect(lockedKeys(getNotificationPrefsSnapshot().prefs as NotificationPrefs)).toEqual(['messages', 'matches']);
      // turning one on is always fine, and unlocks them
      await expect(setNotificationPref('news', true)).resolves.toEqual({ ok: true });
      expect(lockedKeys(getNotificationPrefsSnapshot().prefs as NotificationPrefs)).toEqual([]);
    });

    it('keeps each member\'s choices apart, and forgets the previous member when another signs in', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      await setNotificationPref('news', false);
      bindNotificationPrefsUser('u2');
      expect(getNotificationPrefsSnapshot().prefs).toEqual(allOn()); // u1's choice is not u2's
      expect(stored('u2')).toBeNull();
      bindNotificationPrefsUser('u1');
      expect(getNotificationPrefsSnapshot().prefs).toEqual({ ...allOn(), news: false }); // and comes back for u1
    });

    it('survives a damaged or blocked phone storage', async () => {
      mem.set(KEY('u1'), '{not json');
      server.missing = true;
      bindNotificationPrefsUser('u1');
      expect(getNotificationPrefsSnapshot().prefs).toEqual(allOn());
      mem.set(KEY('u1'), JSON.stringify({ v: 1, prefs: only('games'), dirty: [] })); // fewer than two on: not trusted
      bindNotificationPrefsUser(null);
      bindNotificationPrefsUser('u1');
      expect(getNotificationPrefsSnapshot().prefs).toEqual(allOn());
      const real = storageStub.getItem;
      storageStub.getItem = () => {
        throw new Error('blocked');
      };
      bindNotificationPrefsUser(null);
      expect(() => bindNotificationPrefsUser('u1')).not.toThrow();
      expect(getNotificationPrefsSnapshot().prefs).toEqual(allOn());
      storageStub.getItem = real;
    });

    it('starts "Smart suggestions" from the profiles column when the phone has no choice of its own yet', async () => {
      server.missing = true;
      server.profileSuggestions = false;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(getNotificationPrefsSnapshot().prefs?.suggestions).toBe(false);
      expect(stored()?.dirty).toEqual([]); // it is the server's own value, not a pending change
    });

    it('never overrides a choice the phone already has for it', async () => {
      server.missing = true;
      server.profileSuggestions = false;
      seedPhone({ suggestions: true });
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(getNotificationPrefsSnapshot().prefs?.suggestions).toBe(true);
    });

    it('a tap before anything is bound is not lost when the member is found', async () => {
      server.missing = true;
      await setNotificationPref('news', false); // nothing bound yet
      await loadNotificationPrefs();
      expect(getNotificationPrefsSnapshot().prefs?.news).toBe(false);
      expect(stored()?.dirty).toEqual(['news']);
    });
  });

  describe('syncing the phone\'s choices to the server (server wins, except for what was changed on the phone)', () => {
    it('pushes what was changed on the phone as soon as the server answers, and the phone then shows the server\'s state', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      await setNotificationPref('games', false);
      await setNotificationPref('news', false);
      expect(serverCalls()).toEqual([]);
      server.missing = false; // the migration got applied...
      advance(16 * 60_000); // ...and the one retry (every 15 minutes) comes round
      await loadNotificationPrefs(true);
      expect(serverCalls()).toEqual(['games=false', 'news=false']);
      expect(server.prefs).toEqual({ ...allOn(), games: false, news: false });
      expect(getNotificationPrefsSnapshot().status).toBe('ready');
      expect(stored()).toEqual({ v: 1, prefs: { ...allOn(), games: false, news: false }, dirty: [] });
    });

    it('goes ON first, then OFF, so the count never dips below the minimum on the way', async () => {
      // The server has exactly two on (Messages, Games). On the phone the member turned Boost ON and Games OFF.
      // Games off FIRST would leave one on: the server would refuse. Boost on first makes it three, then Games off is fine.
      server.prefs = only('messages', 'games');
      seedPhone(only('messages', 'boost'), ['boost', 'games']);
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(serverCalls()).toEqual(['boost=true', 'games=false']);
      expect(server.countsAfterSet).toEqual([3, 2]);
      expect(server.prefs).toEqual(only('messages', 'boost'));
      expect(getNotificationPrefsSnapshot().prefs).toEqual(only('messages', 'boost'));
      expect(stored()?.dirty).toEqual([]);
    });

    it('if the phone had the order the other way round it would have been refused (the stand-in server really enforces the rule)', async () => {
      server.prefs = only('messages', 'games');
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.calls = [];
      server.failNext = null;
      // a raw "games off" with only two on is refused by the stand-in, exactly like the real function
      await expect(setNotificationPref('games', false)).resolves.toEqual({ ok: false, error: 'AT_LEAST_TWO' });
    });

    it('the server wins for everything the phone did not change', async () => {
      server.prefs = { ...allOn(), likes: false, streak: false }; // changed from another phone
      seedPhone({ ...allOn(), games: false }, ['games']);
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(serverCalls()).toEqual(['games=false']);
      expect(getNotificationPrefsSnapshot().prefs).toEqual({ ...allOn(), likes: false, streak: false, games: false });
    });

    it('a change the server already agrees with is simply settled (no call)', async () => {
      server.prefs = { ...allOn(), news: false };
      seedPhone({ ...allOn(), news: false }, ['news']);
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(serverCalls()).toEqual([]);
      expect(stored()?.dirty).toEqual([]);
    });

    it('the rule wins over a tap: an "off" that would leave fewer than two on is dropped, the server\'s value stays', async () => {
      server.prefs = only('news', 'games'); // another phone left only two on
      seedPhone({ ...allOn(), games: false }, ['games']); // this phone turned Games off, not knowing that
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(serverCalls()).toEqual([]);
      expect(getNotificationPrefsSnapshot().prefs).toEqual(only('news', 'games'));
      expect(stored()?.dirty).toEqual([]);
    });

    it('a refusal during the sync is adopted, and the rest still goes through', async () => {
      server.prefs = { ...allOn() };
      seedPhone({ ...allOn(), boost: false, streak: false }, ['boost', 'streak']);
      server.failNext = { message: 'AT_LEAST_TWO_NOTIFICATIONS', code: '23514' }; // the first push is refused
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(serverCalls()).toEqual(['boost=false', 'streak=false']);
      expect(server.prefs).toEqual({ ...allOn(), streak: false }); // boost: refused, the server's value stays
      expect(getNotificationPrefsSnapshot().prefs).toEqual({ ...allOn(), streak: false });
      expect(stored()?.dirty).toEqual([]);
    });

    it('a network failure mid-sync leaves the rest waiting (still shown as the member chose), and the next sync finishes', async () => {
      seedPhone({ ...allOn(), boost: false, streak: false, games: false }, ['boost', 'streak', 'games']);
      server.failFrom = 1; // the first push works, then the network goes
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(server.prefs.boost).toBe(false);
      expect(getNotificationPrefsSnapshot().prefs).toEqual({ ...allOn(), boost: false, streak: false, games: false }); // what they chose
      expect(stored()?.dirty).toEqual(['streak', 'games']);
      server.failFrom = -1;
      server.calls = [];
      advance(61_000); // a plain failure backs off for a minute
      await loadNotificationPrefs(true);
      expect(serverCalls()).toEqual(['streak=false', 'games=false']);
      expect(server.prefs).toEqual({ ...allOn(), boost: false, streak: false, games: false });
      expect(stored()?.dirty).toEqual([]);
    });

    it('syncing twice sends nothing the second time', async () => {
      seedPhone({ ...allOn(), news: false }, ['news']);
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      server.calls = [];
      await loadNotificationPrefs(true);
      expect(serverCalls()).toEqual([]);
    });

    it('the server\'s own minimum is respected (it may ask for more than two)', async () => {
      server.min = 3;
      server.prefs = only('messages', 'matches', 'likes');
      seedPhone({ ...allOn(), likes: false }, ['likes']);
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(serverCalls()).toEqual([]); // 3 on is the minimum: turning one off would break it
      expect(getNotificationPrefsSnapshot().prefs).toEqual(only('messages', 'matches', 'likes'));
      expect(getNotificationPrefsSnapshot().minEnabled).toBe(3);
    });
  });

  describe('no background noise: a server without these functions is asked about once, not on every open', () => {
    it('remembers "not there" for the session: opens and returns to the app call nothing, and the phone stays fully functional', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(gets()).toBe(1);
      for (let i = 0; i < 5; i++) await loadNotificationPrefs(true); // five more "opens"
      await ensureNotificationPrefs(50);
      expect(gets()).toBe(1);
      expect(getNotificationPrefsSnapshot().status).toBe('local');
      // and local mode works as ever, with no calls at all
      await expect(setNotificationPref('games', false)).resolves.toEqual({ ok: true });
      expect(serverCalls()).toEqual([]);
      expect(getNotificationPrefsSnapshot().prefs?.games).toBe(false);
    });

    it('retries ONCE after 15 minutes, and if it is still missing, waits another 15', async () => {
      server.missing = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      advance(14 * 60_000);
      await loadNotificationPrefs(true);
      expect(gets()).toBe(1); // 14 minutes: not yet
      advance(2 * 60_000); // 16 minutes in
      await loadNotificationPrefs(true);
      expect(gets()).toBe(2); // exactly one retry
      await loadNotificationPrefs(true);
      await loadNotificationPrefs(true);
      expect(gets()).toBe(2); // blocked again for another 15
    });

    it('any other failure (offline) backs off for a minute, not 15', async () => {
      server.failGet = true;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      await loadNotificationPrefs(true);
      expect(gets()).toBe(1);
      server.failGet = false;
      advance(61_000);
      await loadNotificationPrefs(true);
      expect(gets()).toBe(2);
      expect(getNotificationPrefsSnapshot().status).toBe('ready');
    });

    it('the summary reads only this phone: binding the member and drawing the first frame make no calls', () => {
      seedPhone({ ...allOn(), news: false });
      bindNotificationPrefsUser('u1');
      expect(initialNotificationPrefs('u1')).toEqual({ ...allOn(), news: false });
      expect(enabledCount(getNotificationPrefsSnapshot().prefs as NotificationPrefs)).toBe(7);
      expect(server.calls).toEqual([]);
    });

    it('if the functions vanish while the server was answering, a tap is kept on the phone (no error, no revert)', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(getNotificationPrefsSnapshot().status).toBe('ready');
      server.missing = true;
      await expect(setNotificationPref('boost', false)).resolves.toEqual({ ok: true });
      expect(getNotificationPrefsSnapshot().prefs?.boost).toBe(false);
      expect(getNotificationPrefsSnapshot().status).toBe('local');
      expect(stored()?.dirty).toEqual(['boost']);
      server.calls = [];
      await loadNotificationPrefs(true);
      await setNotificationPref('news', false);
      expect(server.calls).toEqual([]); // and nothing is asked again for 15 minutes
    });

    it('the app\'s one load at start is deferred (idle time / a few seconds), not run immediately', async () => {
      vi.useFakeTimers();
      bindNotificationPrefsUser('u1');
      scheduleNotificationPrefsLoad();
      expect(server.calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(3100);
      expect(gets()).toBe(1);
      vi.useRealTimers();
    });
  });

  it('ensureNotificationPrefs never holds the banner up for longer than it was told, and is instant once the phone has choices', async () => {
    server.delayMs = 300;
    const started = Date.now();
    await ensureNotificationPrefs(40);
    expect(Date.now() - started).toBeLessThan(250);
    expect(isNotificationGroupEnabled('news')).toBe(true); // nothing known yet: shown
    server.missing = true;
    server.delayMs = 0;
    bindNotificationPrefsUser('u1');
    await loadNotificationPrefs();
    const t0 = Date.now();
    await ensureNotificationPrefs(400);
    expect(Date.now() - t0).toBeLessThan(50);
  });

  it('forgets the member\'s in-memory choices on sign-out (the phone keeps them for next time)', async () => {
    server.missing = true;
    bindNotificationPrefsUser('u1');
    await loadNotificationPrefs();
    await setNotificationPref('news', false);
    resetNotificationPrefs();
    expect(getNotificationPrefsSnapshot().status).toBe('idle');
    expect(isNotificationGroupEnabled('news')).toBe(true);
    expect(stored()?.prefs.news).toBe(false);
  });
});
