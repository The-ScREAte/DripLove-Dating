import { beforeEach, describe, expect, it, vi } from 'vitest';

// A stand-in server for the two choices that are not among the eight: Offers and news (an opt-in) and Discreet mode.
const server = vi.hoisted(() => ({
  prefs: { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true } as Record<string, boolean>,
  /** the name this server gives the switch argument ('p_on' is what has been live; 'p_value' is the newer contract) */
  argName: 'p_on' as 'p_on' | 'p_value',
  /** an older server refuses any key but the eight */
  knowsExtras: true,
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    rpc: vi.fn(async (fn: string, args?: Record<string, unknown>) => {
      if (fn === 'get_my_notification_prefs') return { data: { ...server.prefs, min_enabled: 2 }, error: null };
      if (fn === 'set_my_notification_pref') {
        server.calls.push({ ...(args ?? {}) });
        if (!(server.argName in (args ?? {}))) return { data: null, error: { message: 'Could not find the function public.set_my_notification_pref', code: 'PGRST202' } };
        const key = String(args?.p_key);
        const eight = ['messages', 'matches', 'likes', 'suggestions', 'boost', 'streak', 'games', 'news'];
        if (args?.[server.argName] === false && eight.includes(key) && server.prefs[key] !== false && eight.filter((k) => server.prefs[k] !== false).length <= 2) {
          return { data: null, error: { message: 'AT_LEAST_TWO_NOTIFICATIONS', code: '23514' } };
        }
        if (!server.knowsExtras && (key === 'offers' || key === 'discreet')) return { data: null, error: { message: 'UNKNOWN_NOTIFICATION_KEY', code: '22023' } };
        server.prefs = { ...server.prefs, [key]: Boolean(args?.[server.argName]) };
        return { data: { ...server.prefs, min_enabled: 2 }, error: null };
      }
      return { data: null, error: null };
    }),
    from: vi.fn(() => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq']) q[m] = () => q;
      q.maybeSingle = async () => ({ data: null });
      q.update = () => q;
      q.then = (resolve: (r: { error: null }) => void) => resolve({ error: null });
      return q;
    }),
    auth: { onAuthStateChange: vi.fn(), getSession: vi.fn(async () => ({ data: { session: { user: { id: 'u1' } } } })) },
  },
}));

const mem = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => (mem.has(k) ? (mem.get(k) as string) : null), setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });

import {
  EXTRA_PREF_KEYS,
  NOTIFICATION_KEYS,
  OFFERS_CONSENT_TEXT,
  areOffersEnabled,
  bindNotificationPrefsUser,
  chooseDiscreetDuringSignup,
  enabledCount,
  getNotificationPrefsSnapshot,
  initialNotificationPrefs,
  isCountedKey,
  isDiscreetChosenDuringSignup,
  isDiscreetEnabled,
  isOfferNotification,
  loadNotificationPrefs,
  lockedKeys,
  parseNotificationPrefs,
  prefValue,
  resetNotificationPrefs,
  setNotificationPref,
  turnAllNotificationPrefsOn,
} from '../notificationPrefs';

const stored = (uid = 'u1') => JSON.parse(mem.get(`dl_notification_prefs_v1:${uid}`) ?? 'null') as { prefs: Record<string, boolean>; dirty: string[] } | null;

describe('Offers and news and Discreet mode', () => {
  beforeEach(() => {
    resetNotificationPrefs();
    mem.clear();
    server.prefs = { messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true };
    server.argName = 'p_on';
    server.knowsExtras = true;
    server.calls = [];
  });

  describe('what they are', () => {
    it('are two extra choices that are not among the eight', () => {
      expect([...EXTRA_PREF_KEYS]).toEqual(['offers', 'discreet']);
      expect(NOTIFICATION_KEYS).toHaveLength(8);
      for (const key of EXTRA_PREF_KEYS) expect(isCountedKey(key)).toBe(false);
      for (const key of NOTIFICATION_KEYS) expect(isCountedKey(key)).toBe(true);
    });

    it('are OFF until chosen (the eight are on until switched off)', () => {
      expect(prefValue({ messages: true } as never, 'offers')).toBe(false);
      expect(prefValue({ messages: true } as never, 'discreet')).toBe(false);
      expect(prefValue({ offers: true } as never, 'offers')).toBe(true);
      expect(prefValue({} as never, 'messages')).toBe(true);
      expect(initialNotificationPrefs('nobody').offers).toBeUndefined();
      expect(areOffersEnabled()).toBe(false);
      expect(isDiscreetEnabled()).toBe(false);
    });

    it('carry the consent text the App Store asks for', () => {
      expect(OFFERS_CONSENT_TEXT).toBe('Get Premium offers and DripLove news as notifications. You can switch this off any time.');
    });

    it('never count towards "at least two", and never lock', () => {
      const prefs = { messages: true, matches: true, likes: false, suggestions: false, boost: false, streak: false, games: false, news: false, offers: true, discreet: true };
      expect(enabledCount(prefs)).toBe(2); // Offers and Discreet are on, but only the eight count
      expect(lockedKeys(prefs)).toEqual(['messages', 'matches']); // and they are never among the locked
      expect(enabledCount({ ...prefs, messages: false, matches: false })).toBe(0);
    });
  });

  describe('reading the server', () => {
    it('takes offers / discreet when it sends them, and leaves them off when it does not (an older server)', () => {
      expect(parseNotificationPrefs({ offers: true, discreet: true })?.prefs).toMatchObject({ offers: true, discreet: true });
      expect(parseNotificationPrefs({ messages: false })?.prefs.offers).toBeUndefined();
      expect(parseNotificationPrefs({ offers: 'yes' })?.prefs.offers).toBeUndefined(); // junk is not a choice
    });
  });

  describe('switching them', () => {
    it('writes them through the same call as the others, and reads the answer', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(await setNotificationPref('offers', true)).toEqual({ ok: true });
      expect(server.calls).toEqual([{ p_key: 'offers', p_on: true }]);
      expect(areOffersEnabled()).toBe(true);
      expect(await setNotificationPref('discreet', true)).toEqual({ ok: true });
      expect(isDiscreetEnabled()).toBe(true);
      expect(stored()?.prefs).toMatchObject({ offers: true, discreet: true });
    });

    it('turning Offers off works even with only two of the eight on (it is not one of them)', async () => {
      server.prefs = { messages: true, matches: true, likes: false, suggestions: false, boost: false, streak: false, games: false, news: false, offers: true };
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(await setNotificationPref('offers', false)).toEqual({ ok: true });
      expect(areOffersEnabled()).toBe(false);
      expect(await setNotificationPref('messages', false)).toEqual({ ok: false, error: 'AT_LEAST_TWO' }); // the rule itself is unchanged
    });

    it('finds out once which name the server gives the switch argument (p_on today, p_value in the newer contract) and keeps using it', async () => {
      server.argName = 'p_value';
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(await setNotificationPref('offers', true)).toEqual({ ok: true });
      expect(server.prefs.offers).toBe(true);
      server.calls = [];
      expect(await setNotificationPref('discreet', true)).toEqual({ ok: true });
      expect(server.calls).toEqual([{ p_key: 'discreet', p_value: true }]); // straight to the right name this time
    });

    it('on a server that does not know the two yet: the choice stays on the phone, waiting, and nothing else is held up', async () => {
      server.knowsExtras = false;
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      expect(await setNotificationPref('offers', true)).toEqual({ ok: true });
      expect(areOffersEnabled()).toBe(true); // what the member chose is what they see
      expect(stored()?.dirty).toContain('offers');
      // the eight still sync normally
      expect(await setNotificationPref('games', false)).toEqual({ ok: true });
      expect(server.prefs.games).toBe(false);
      // a later load does not lose the choice either
      await loadNotificationPrefs(true);
      expect(areOffersEnabled()).toBe(true);
    });

    it('"Turn everything on" never switches Offers and news on', async () => {
      server.prefs = { ...server.prefs, boost: false, news: false };
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      await turnAllNotificationPrefsOn();
      expect(areOffersEnabled()).toBe(false);
      expect(getNotificationPrefsSnapshot().prefs?.news).toBe(true);
    });
  });

  describe('discreet mode chosen while signing up', () => {
    it('waits for the account, then is adopted by the first member who signs in on this phone', async () => {
      chooseDiscreetDuringSignup(true);
      expect(isDiscreetChosenDuringSignup()).toBe(true);
      bindNotificationPrefsUser('u1');
      expect(isDiscreetEnabled()).toBe(true);
      expect(isDiscreetChosenDuringSignup()).toBe(false); // taken
      expect(stored()?.dirty).toContain('discreet'); // and sent to the server with the next sync
      await loadNotificationPrefs();
      expect(server.prefs.discreet).toBe(true);
    });

    it('can be switched off again before there is an account', () => {
      chooseDiscreetDuringSignup(true);
      chooseDiscreetDuringSignup(false);
      expect(isDiscreetChosenDuringSignup()).toBe(false);
      bindNotificationPrefsUser('u1');
      expect(isDiscreetEnabled()).toBe(false);
    });

    it('with a member already signed in it applies at once', async () => {
      bindNotificationPrefsUser('u1');
      await loadNotificationPrefs();
      chooseDiscreetDuringSignup(true);
      await new Promise((r) => setTimeout(r, 0));
      expect(isDiscreetEnabled()).toBe(true);
    });

    it('is forgotten when it is two days old', () => {
      chooseDiscreetDuringSignup(true);
      const key = 'dl_pending_discreet_v1';
      mem.set(key, String(Date.now() - 3 * 24 * 60 * 60_000));
      expect(isDiscreetChosenDuringSignup()).toBe(false);
      bindNotificationPrefsUser('u1');
      expect(isDiscreetEnabled()).toBe(false);
    });
  });

  describe('a promotion that arrives while the app is open', () => {
    it.each([
      [{ kind: 'premium_offer' }, true],
      [{ kind: 'offer' }, true],
      [{ category: 'offer', kind: 'x' }, true],
      [{ category: 'promotion' }, true],
      [{ kind: 'message' }, false],
      [{ category: 'broadcast', kind: 'broadcast' }, false], // broadcasts stay with their own switch
      [{ type: 'like' }, false],
      [{}, false],
    ])('%j -> offer: %s', (input, expected) => {
      expect(isOfferNotification(input)).toBe(expected);
    });
  });
});
