import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  prefs: { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true, min_enabled: 2 } as Record<string, unknown>,
  missing: false,
  calls: [] as Array<{ fn: string; args?: Record<string, unknown> }>,
  failNext: null as null | { message: string; code?: string },
  delayMs: 0,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      server.calls.push({ fn, args });
      if (server.delayMs) await new Promise((r) => setTimeout(r, server.delayMs));
      if (server.missing) return { data: null, error: { message: 'Could not find the function public.' + fn, code: 'PGRST202' } };
      if (fn === 'get_my_notification_prefs') return { data: { ...server.prefs }, error: null };
      if (fn === 'set_my_notification_pref') {
        if (server.failNext) {
          const e = server.failNext;
          server.failNext = null;
          return { data: null, error: e };
        }
        server.prefs = { ...server.prefs, [String(args?.p_key)]: args?.p_on };
        return { data: { ...server.prefs }, error: null };
      }
      return { data: null, error: null };
    }),
    auth: { onAuthStateChange: vi.fn() },
  },
}));

import {
  NOTIFICATION_KEYS,
  bannerGroupFor,
  enabledCount,
  ensureNotificationPrefs,
  getNotificationPrefsSnapshot,
  isNotificationGroupEnabled,
  loadNotificationPrefs,
  lockedKeys,
  notificationGroupFor,
  parseNotificationPrefs,
  resetNotificationPrefs,
  setNotificationPref,
  subscribeNotificationPrefs,
  type NotificationPrefs,
} from '../notificationPrefs';

const allOn = (): NotificationPrefs => ({ messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true });
const only = (...on: string[]): NotificationPrefs => {
  const p = allOn();
  for (const k of NOTIFICATION_KEYS) p[k] = on.includes(k);
  return p;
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
  beforeEach(() => {
    resetNotificationPrefs();
    server.prefs = { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true, min_enabled: 2 };
    server.missing = false;
    server.calls = [];
    server.failNext = null;
    server.delayMs = 0;
  });

  it('loads once and answers from memory after that', async () => {
    expect(getNotificationPrefsSnapshot().status).toBe('idle');
    const first = await loadNotificationPrefs();
    expect(first).toEqual(allOn());
    await loadNotificationPrefs();
    await loadNotificationPrefs();
    expect(server.calls.filter((c) => c.fn === 'get_my_notification_prefs')).toHaveLength(1);
    expect(getNotificationPrefsSnapshot().status).toBe('ready');
  });

  it('shares one request between callers who ask at the same moment', async () => {
    server.delayMs = 10;
    await Promise.all([loadNotificationPrefs(), loadNotificationPrefs(), loadNotificationPrefs()]);
    expect(server.calls.filter((c) => c.fn === 'get_my_notification_prefs')).toHaveLength(1);
  });

  it('degrades silently when the RPC does not exist yet: unavailable, never an error, everything counts as on', async () => {
    server.missing = true;
    await expect(loadNotificationPrefs()).resolves.toBeNull();
    expect(getNotificationPrefsSnapshot().status).toBe('unavailable');
    expect(getNotificationPrefsSnapshot().prefs).toBeNull();
    for (const key of NOTIFICATION_KEYS) expect(isNotificationGroupEnabled(key)).toBe(true);
    await expect(setNotificationPref('news', false)).resolves.toEqual({ ok: false, error: 'FAILED' });
  });

  it('answers whether a group is on from what the member chose', async () => {
    server.prefs = { ...server.prefs, boost: false };
    await loadNotificationPrefs();
    expect(isNotificationGroupEnabled('boost')).toBe(false);
    expect(isNotificationGroupEnabled('messages')).toBe(true);
  });

  it('switches at once, then holds what the server confirms', async () => {
    await loadNotificationPrefs();
    const seen: boolean[] = [];
    const off = subscribeNotificationPrefs(() => seen.push(getNotificationPrefsSnapshot().prefs?.news ?? true));
    server.delayMs = 5;
    const pending = setNotificationPref('news', false);
    expect(getNotificationPrefsSnapshot().prefs?.news).toBe(false); // optimistic, before the server answered
    await expect(pending).resolves.toEqual({ ok: true });
    expect(getNotificationPrefsSnapshot().prefs?.news).toBe(false);
    expect(server.calls.at(-1)).toEqual({ fn: 'set_my_notification_pref', args: { p_key: 'news', p_on: false } });
    expect(seen[0]).toBe(false);
    off();
  });

  it('moves back when the server refuses the last two, and says why', async () => {
    server.prefs = { ...server.prefs, ...only('messages', 'matches'), min_enabled: 2 };
    await loadNotificationPrefs();
    server.failNext = { message: 'AT_LEAST_TWO_NOTIFICATIONS', code: '23514' };
    const result = await setNotificationPref('messages', false);
    expect(result).toEqual({ ok: false, error: 'AT_LEAST_TWO' });
    expect(getNotificationPrefsSnapshot().prefs?.messages).toBe(true); // back where it was
    expect(enabledCount(getNotificationPrefsSnapshot().prefs as NotificationPrefs)).toBe(2);
  });

  it('moves back on any other failure and calls it a failure', async () => {
    await loadNotificationPrefs();
    server.failNext = { message: 'network down' };
    await expect(setNotificationPref('games', false)).resolves.toEqual({ ok: false, error: 'FAILED' });
    expect(getNotificationPrefsSnapshot().prefs?.games).toBe(true);
  });

  it('applies quick taps one after the other, each judged on its own', async () => {
    await loadNotificationPrefs();
    server.delayMs = 5;
    const a = setNotificationPref('games', false);
    const b = setNotificationPref('news', false);
    const c = setNotificationPref('games', true);
    await Promise.all([a, b, c]);
    const sets = server.calls.filter((x) => x.fn === 'set_my_notification_pref').map((x) => `${x.args?.p_key}:${x.args?.p_on}`);
    expect(sets).toEqual(['games:false', 'news:false', 'games:true']);
    expect(getNotificationPrefsSnapshot().prefs).toEqual({ ...allOn(), news: false });
  });

  it('a tap that changes nothing costs no request', async () => {
    await loadNotificationPrefs();
    server.calls = [];
    await expect(setNotificationPref('news', true)).resolves.toEqual({ ok: true });
    expect(server.calls).toHaveLength(0);
  });

  it('forgets everything when the member signs out or another signs in', async () => {
    server.prefs = { ...server.prefs, news: false };
    await loadNotificationPrefs();
    expect(isNotificationGroupEnabled('news')).toBe(false);
    resetNotificationPrefs();
    expect(getNotificationPrefsSnapshot().status).toBe('idle');
    expect(isNotificationGroupEnabled('news')).toBe(true);
  });

  it('ensureNotificationPrefs never holds the banner up for longer than it was told', async () => {
    server.delayMs = 300;
    const started = Date.now();
    await ensureNotificationPrefs(40);
    expect(Date.now() - started).toBeLessThan(250);
    expect(isNotificationGroupEnabled('news')).toBe(true); // not loaded yet: shown
  });
});
