import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.fn();
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));

import {
  createCardViewLogger,
  deckPreloadBatch,
  deckRefillThreshold,
  deckSkips,
  applyPendingDeckMode,
  buildDeckExclusions,
  rememberServedCards,
  resetServedCardsForTests,
  DECK_EXCLUDE_CAP,
  fetchDiscoverDeck,
  getDeckModeNow,
  isDripPick,
  mapDeck,
  refreshDeckMode,
  reasonFor,
  resetCardViewLogging,
  serverDeckActive,
  resetDeckModeForTests,
  imageMetaRows,
  LOG_BACKOFF_MAX_MS,
  LOG_BACKOFF_START_MS,
  sendCardViews,
  swipeMetaOf,
  type ViewRow,
} from '../deckV2';

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  });
  resetDeckModeForTests();
  resetCardViewLogging();
  rpc.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('deck mode (stale-while-revalidate: nobody waits)', () => {
  const KEY = 'driplove_deck_mode_u1';

  it('answers at once, without touching the network (legacy when nothing is saved)', () => {
    rpc.mockReturnValue(new Promise(() => undefined)); // would never answer
    expect(getDeckModeNow('u1')).toBe('legacy');
    expect(rpc).not.toHaveBeenCalled();
    expect(getDeckModeNow(undefined)).toBe('legacy');
  });

  it('uses the mode saved on this device immediately, per user', () => {
    store.set(KEY, 'v2');
    expect(getDeckModeNow('u1')).toBe('v2');
    expect(getDeckModeNow('u2')).toBe('legacy');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('ignores a garbage saved value and survives blocked storage', () => {
    store.set(KEY, 'banana');
    expect(getDeckModeNow('u1')).toBe('legacy');
    resetDeckModeForTests();
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
    expect(getDeckModeNow('u1')).toBe('legacy');
  });

  it('the background refresh saves the fresh answer but does NOT change the mode in use', async () => {
    store.set(KEY, 'legacy');
    expect(getDeckModeNow('u1')).toBe('legacy');
    rpc.mockResolvedValue({ data: 'v2', error: null });
    expect(await refreshDeckMode('u1')).toBe('v2');
    expect(rpc.mock.calls[0][0]).toBe('deck_mode');
    expect(store.get(KEY)).toBe('v2');
    expect(getDeckModeNow('u1')).toBe('legacy'); // the session keeps its deck as is
  });

  it('a changed answer is applied at the next refill, once', async () => {
    store.set(KEY, 'legacy');
    getDeckModeNow('u1');
    rpc.mockResolvedValue({ data: 'v2', error: null });
    await refreshDeckMode('u1');
    expect(getDeckModeNow('u1')).toBe('legacy');
    expect(applyPendingDeckMode('u1')).toBe('v2');
    expect(getDeckModeNow('u1')).toBe('v2');
    expect(applyPendingDeckMode('u1')).toBe('v2');
  });

  it('...or at the next session (the saved copy is read again)', async () => {
    getDeckModeNow('u1');
    rpc.mockResolvedValue({ data: 'v2', error: null });
    await refreshDeckMode('u1');
    resetDeckModeForTests(); // a new session
    expect(getDeckModeNow('u1')).toBe('v2');
  });

  it('an answer equal to the one in use leaves nothing pending', async () => {
    store.set(KEY, 'v2');
    getDeckModeNow('u1');
    rpc.mockResolvedValue({ data: 'v2', error: null });
    await refreshDeckMode('u1');
    store.set(KEY, 'legacy'); // (unrelated write must not be applied by a refill)
    expect(applyPendingDeckMode('u1')).toBe('v2');
  });

  it('errors and slow answers keep the saved mode and write nothing', async () => {
    vi.useFakeTimers();
    store.set(KEY, 'v2');
    getDeckModeNow('u1');
    rpc.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'boom' } });
    expect(await refreshDeckMode('u1')).toBe('v2');
    expect(store.get(KEY)).toBe('v2');
    vi.setSystemTime(Date.now() + 61_000);
    rpc.mockReturnValueOnce(new Promise(() => undefined));
    const slow = refreshDeckMode('u1');
    await vi.advanceTimersByTimeAsync(2600);
    expect(await slow).toBe('v2');
    expect(store.get(KEY)).toBe('v2');
  });

  it('a missing function is saved as legacy', async () => {
    store.set(KEY, 'v2');
    getDeckModeNow('u1');
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.deck_mode' } });
    await refreshDeckMode('u1');
    expect(store.get(KEY)).toBe('legacy');
    expect(applyPendingDeckMode('u1')).toBe('legacy');
  });

  it('asks the server at most once a minute and shares the question', async () => {
    rpc.mockResolvedValue({ data: 'legacy', error: null });
    await Promise.all([refreshDeckMode('u1'), refreshDeckMode('u1')]);
    await refreshDeckMode('u1');
    expect(rpc).toHaveBeenCalledTimes(1);
    await refreshDeckMode('u2');
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});

describe('get_discover_deck', () => {
  const okDeck = { deck_id: 'd1', cards: [{ position: 1, slot: 'best_fit', profile: { id: 'a' } }] };

  it('sends only the exclusions (deduped) and the size; nothing about countries or distance', async () => {
    rpc.mockResolvedValue({ data: okDeck, error: null });
    const r = await fetchDiscoverDeck('me', { excludedIds: ['x', 'y', 'x', ''] });
    expect(r.kind).toBe('ok');
    expect(rpc).toHaveBeenCalledWith('get_discover_deck', { p_excluded_ids: ['x', 'y'], p_limit: 50 });
  });

  it("'deck_v2_off' switches this member to the old deck", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'deck_v2_off' } });
    expect(await fetchDiscoverDeck('me', { excludedIds: [] })).toEqual({ kind: 'off' });
    expect(getDeckModeNow('me')).toBe('legacy');
    expect(store.get('driplove_deck_mode_me')).toBe('legacy');
  });

  it('a missing function is the old deck for the session', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } });
    expect(await fetchDiscoverDeck('me', { excludedIds: [] })).toEqual({ kind: 'off' });
    expect(getDeckModeNow('me')).toBe('legacy');
    expect(store.get('driplove_deck_mode_me')).toBe('legacy');
  });

  it('errors, bad shapes and slow answers (> 3 s) all mean "use the old path for this call"', async () => {
    vi.useFakeTimers();
    rpc.mockResolvedValueOnce({ data: null, error: { code: '500', message: 'boom' } });
    expect(await fetchDiscoverDeck('me', { excludedIds: [] })).toEqual({ kind: 'error' });
    rpc.mockResolvedValueOnce({ data: { nope: true }, error: null });
    expect(await fetchDiscoverDeck('me', { excludedIds: [] })).toEqual({ kind: 'error' });
    rpc.mockReturnValueOnce(new Promise(() => undefined));
    const slow = fetchDiscoverDeck('me', { excludedIds: [] });
    await vi.advanceTimersByTimeAsync(3100);
    expect(await slow).toEqual({ kind: 'error' });
  });
});

describe('what is sent as p_excluded_ids', () => {
  beforeEach(() => resetServedCardsForTests());
  const NOW = 10_000_000_000;
  const old = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `old${i}`, at: NOW - 3 * 3600_000 - i }));

  it('a member with 5,000 remembered swipes sends at most 300 ids, and none of the old ones', () => {
    const recent = Array.from({ length: 12 }, (_, i) => ({ id: `new${i}`, at: NOW - i * 1000 }));
    const ids = buildDeckExclusions({ deck: ['d1', 'd2'], pending: ['p1'], swipes: [...old(5000), ...recent], now: NOW });
    expect(ids.length).toBeLessThanOrEqual(DECK_EXCLUDE_CAP);
    expect(ids.some((id) => id.startsWith('old'))).toBe(false);
    expect(ids).toEqual(expect.arrayContaining(['d1', 'd2', 'p1', 'new0', 'new11']));
    // newest swipes first
    expect(ids.indexOf('new0')).toBeLessThan(ids.indexOf('new11'));
  });

  it('a very busy last 15 minutes is still capped (newest first), the deck always makes it in', () => {
    const busy = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}`, at: NOW - i * 100 }));
    const ids = buildDeckExclusions({ deck: ['d1'], pending: [], swipes: busy, now: NOW });
    expect(ids).toHaveLength(DECK_EXCLUDE_CAP);
    expect(ids[0]).toBe('d1');
    expect(ids).toContain('r0');
    expect(ids).not.toContain('r999');
  });

  it('a refill never re-requests served cards: the deck and earlier decks of this session stay excluded', () => {
    rememberServedCards(['s1', 's2', 's3']);
    rememberServedCards(['s4', 's2']); // s2 served again: newest
    const ids = buildDeckExclusions({ deck: ['cur1', 'cur2'], pending: [], swipes: old(2000), now: NOW });
    expect(ids).toEqual(expect.arrayContaining(['cur1', 'cur2', 's1', 's2', 's3', 's4']));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 2)).toEqual(['cur1', 'cur2']);
  });

  it('swipes older than 15 minutes are left to the server', () => {
    const ids = buildDeckExclusions({ deck: [], pending: [], swipes: [{ id: 'x', at: NOW - 16 * 60_000 }, { id: 'y', at: NOW - 14 * 60_000 }], now: NOW });
    expect(ids).toEqual(['y']);
  });
});

describe('mapDeck', () => {
  it('keeps the server order and attaches slot / position / reason / chance / deck to every card', () => {
    const cards = mapDeck({
      deck_id: 'dk',
      cards: [
        { position: 1, slot: 'drip_pick', reason: ' Mutual pick ', reason_key: 'likes_you', reason_n: null, chance_shown: 0.4, distance_km: 3.2, images: ['i1', 'i2'], image_meta: [{ url: 'i1', label: 'Beach', caption: 'Ghana' }, { url: 'i2', label: null, caption: null }, { url: '' }], profile: { id: 'a', first_name: 'A' } },
        { position: 2, slot: 'best_fit', reason: '   ', chance_shown: 0.9, images: null, profile: { id: 'b' } },
        { position: 3, slot: 'boost', reason: 'Active today', profile: { id: 'c' } },
      ],
    });
    expect(cards.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(cards[0].meta).toEqual({ slot: 'drip_pick', position: 1, reason: 'Mutual pick', reasonKey: 'likes_you', reasonN: null, chance: 0.4, deckId: 'dk' });
    expect(cards[0].imageMeta).toEqual([{ image_url: 'i1', label: 'Beach', caption: 'Ghana' }, { image_url: 'i2', label: null, caption: null }]);
    expect(imageMetaRows(cards)).toEqual([{ image_url: 'i1', label: 'Beach', caption: 'Ghana' }]);
    expect(cards[0].images).toEqual(['i1', 'i2']);
    expect(cards[0].distanceKm).toBe(3.2);
    expect(cards[1].meta.reason).toBeNull();
    expect(cards[1].images).toEqual([]);
    expect(cards[1].distanceKm).toBeNull();
  });

  it('drops me, repeats and cards without a profile id', () => {
    const cards = mapDeck(
      { cards: [{ profile: { id: 'me' } }, { profile: { id: 'a' } }, { profile: { id: 'a' } }, { profile: null }, { profile: {} }, { profile: { id: 'z' } }] },
      { selfId: 'me' }
    );
    expect(cards.map((c) => c.id)).toEqual(['a', 'z']);
    expect(cards[1].meta.position).toBe(6); // falls back to its place in the list
    expect(cards[0].meta.slot).toBe('best_fit');
  });
});

describe('what the server deck switches off', () => {
  it('v2 skips every client mechanism that would reorder or add to the server deck', () => {
    const s = deckSkips('v2');
    expect(s).toEqual({
      likeBackReveals: true, rescue: true, boostLayout: true, compatWeighting: true,
      archivedMixin: true, savedOrder: true, avoidOtherTabsTop: true, idleBackgroundPreload: true,
    });
  });
  it('legacy (and "not known yet") skips nothing', () => {
    for (const m of ['legacy', null, undefined] as const) {
      expect(Object.values(deckSkips(m)).every((v) => v === false)).toBe(true);
    }
  });
  it('v2 builds the next 50 with 10 cards left; legacy keeps 25 / 14', () => {
    expect(deckRefillThreshold('v2', false)).toBe(10);
    expect(deckRefillThreshold('v2', true)).toBe(10);
    expect(deckRefillThreshold('legacy', false)).toBe(25);
    expect(deckRefillThreshold('legacy', true)).toBe(14);
    expect(deckRefillThreshold(null, false)).toBe(25);
  });
  it('v2 preloads the card on screen plus the next 3 on every platform; legacy unchanged', () => {
    expect(deckPreloadBatch('v2', false)).toBe(4);
    expect(deckPreloadBatch('v2', true)).toBe(4);
    expect(deckPreloadBatch('legacy', false)).toBe(10);
    expect(deckPreloadBatch('legacy', true)).toBe(5);
  });
});

describe('serverDeckActive (v2 rules only for cards that really came from the server deck)', () => {
  const server = { deckMeta: { slot: 'best_fit', position: 1, reason: null, chance: null, deckId: 'd' } };
  it('v2 + For You + server cards, or no cards yet: on', () => {
    expect(serverDeckActive('v2', 'mine', server)).toBe(true);
    expect(serverDeckActive('v2', 'mine', undefined)).toBe(true);
  });
  it('old-path cards in a v2 session (the deck call failed): off, so like-back / boost layout / rescue run for them', () => {
    expect(serverDeckActive('v2', 'mine', {})).toBe(false);
  });
  it('other tabs and legacy members: off', () => {
    expect(serverDeckActive('v2', 'signMatch', server)).toBe(false);
    expect(serverDeckActive('v2', 'energy', undefined)).toBe(false);
    expect(serverDeckActive('legacy', 'mine', server)).toBe(false);
    expect(serverDeckActive(null, 'mine', undefined)).toBe(false);
  });
});

describe('card facts', () => {
  const meta = (slot: string, reasonKey: string | null, reasonN: number | null = null) => ({
    deckMeta: { slot, position: 4, reason: reasonKey ? 'English' : null, reasonKey, reasonN, chance: 0.5, deckId: 'd' },
  });
  it('swipeMetaOf is empty for an old-path card', () => {
    expect(swipeMetaOf({})).toBeUndefined();
    expect(swipeMetaOf(null)).toBeUndefined();
    expect(swipeMetaOf(meta('fair_share', null))).toEqual({ slot: 'fair_share', position: 4, chance: 0.5, deckId: 'd' });
  });
  it('the reason comes from the server key (translatable), never raw English', () => {
    expect(reasonFor(meta('best_fit', 'active_today'), false)).toEqual({ key: 'discover.reason.activeToday', fallback: 'Active today' });
    expect(reasonFor(meta('best_fit', 'new_here'), false)?.key).toBe('discover.reason.newHere');
    expect(reasonFor(meta('best_fit', 'shared_interests', 3), false)).toMatchObject({ key: 'discover.reason.sharedInterests', count: 3 });
    expect(reasonFor(meta('best_fit', 'shared_interests', null), false)).toBeNull();
    expect(reasonFor(meta('best_fit', 'something_new', 2), false)).toBeNull(); // unknown key: nothing
    expect(reasonFor({ deckMeta: { slot: 'best_fit', position: 1, reason: 'Only English', chance: null, deckId: null } }, true)).toBeNull();
    expect(reasonFor(meta('best_fit', null), true)).toBeNull();
    expect(reasonFor({}, true)).toBeNull();
  });
  it('never on a Boost card', () => {
    expect(reasonFor(meta('boost', 'active_today'), true)).toBeNull();
  });
  it('a liked-you hint follows the Premium rule', () => {
    expect(reasonFor(meta('liked_you', 'likes_you'), false)).toBeNull();
    expect(reasonFor(meta('liked_you', 'likes_you'), true)?.key).toBe('discover.reason.likesYou');
  });
  it('card 1 label only for the drip pick slot', () => {
    expect(isDripPick(meta('drip_pick', null))).toBe(true);
    expect(isDripPick(meta('best_fit', null))).toBe(false);
    expect(isDripPick({})).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('on-screen logger', () => {
  const setup = (over: Partial<Parameters<typeof createCardViewLogger>[0]> = {}) => {
    let t = 1_000_000;
    const sent: Array<{ deckId: string | null; rows: ViewRow[] }> = [];
    let tickFn: (() => void) | null = null;
    let cleared = 0;
    const listeners: Record<string, () => void> = {};
    const doc = {
      hidden: false,
      addEventListener: (n: string, fn: () => void) => { listeners[n] = fn; },
      removeEventListener: (n: string) => { delete listeners[n]; },
    };
    const winListeners: Record<string, () => void> = {};
    const win = {
      addEventListener: (n: string, fn: () => void) => { winListeners[n] = fn; },
      removeEventListener: (n: string) => { delete winListeners[n]; },
    };
    const log = createCardViewLogger({
      send: async (deckId, rows) => { sent.push({ deckId, rows }); },
      now: () => t,
      setIntervalFn: (fn) => { tickFn = fn; return 1; },
      clearIntervalFn: () => { cleared += 1; tickFn = null; },
      doc: doc as never,
      win: win as never,
      ...over,
    });
    log.start();
    return {
      log, sent, doc, listeners, winListeners,
      advance: (ms: number) => { t += ms; },
      tick: () => tickFn?.(),
      hasTimer: () => tickFn !== null,
      cleared: () => cleared,
    };
  };
  const card = (id: string, deckId: string | null = 'd1', position = 1, slot: string | null = 'best_fit') => ({ shownId: id, position, slot, deckId });

  it('a card under one second never counts (flicked past)', () => {
    const h = setup();
    h.log.setTop(card('a'));
    h.advance(999);
    h.log.setTop(card('b'));
    h.advance(400);
    h.log.setTop(null);
    h.log.flush();
    expect(h.sent).toEqual([]);
  });

  it('a card on screen for a second or more counts once, with its own time, slot and position', () => {
    const h = setup();
    h.log.setTop(card('a', 'd1', 7, 'boost'));
    h.advance(2500);
    h.log.setTop(card('b'));
    h.log.flush();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].deckId).toBe('d1');
    const row = h.sent[0].rows[0];
    expect(row).toMatchObject({ shown_id: 'a', position: 7, slot: 'boost', on_screen_ms: 2500 });
    expect(typeof row.shown_at).toBe('string');
    expect(Number.isNaN(Date.parse(row.shown_at))).toBe(false);
  });

  it('the same card set again does not restart or double count', () => {
    const h = setup();
    h.log.setTop(card('a'));
    h.advance(600);
    h.log.setTop(card('a'));
    h.advance(600);
    h.log.setTop(null);
    h.log.flush();
    expect(h.sent[0].rows).toHaveLength(1);
    expect(h.sent[0].rows[0].on_screen_ms).toBe(1200);
  });

  it('nothing counts while the tab is not in front, and the time before and after adds up', () => {
    const h = setup();
    h.log.setTop(card('a'));
    h.advance(500);
    h.log.setTabVisible(false);
    h.advance(60_000); // another tab: not on screen
    h.log.setTabVisible(true);
    h.advance(600);
    h.log.setTop(null);
    h.log.flush();
    expect(h.sent[0].rows[0].on_screen_ms).toBe(1100);
  });

  it('a card that becomes top while the tab is hidden does not count until it is shown', () => {
    const h = setup();
    h.log.setTabVisible(false);
    h.log.setTop(card('a'));
    h.advance(30_000);
    h.log.setTop(card('b')); // a was never on screen
    h.log.flush();
    expect(h.sent).toEqual([]);
    h.log.setTabVisible(true);
    h.advance(1500);
    h.log.setTop(null);
    h.log.flush();
    expect(h.sent[0].rows.map((r) => r.shown_id)).toEqual(['b']);
  });

  it('hiding the page sends what is waiting at once and stops the clock', () => {
    const h = setup();
    h.log.setTop(card('a'));
    h.advance(3000);
    h.doc.hidden = true;
    h.listeners.visibilitychange();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].rows[0]).toMatchObject({ shown_id: 'a', on_screen_ms: 3000 });
    h.advance(120_000);
    h.doc.hidden = false;
    h.listeners.visibilitychange();
    h.advance(500);
    h.log.setTop(null); // already counted: no second row for the same card
    h.log.flush();
    expect(h.sent).toHaveLength(1);
  });

  it('flushes every 20 items', () => {
    const h = setup();
    for (let i = 0; i < 20; i += 1) {
      h.log.setTop(card(`c${i}`));
      h.advance(1100);
    }
    // c0..c18 have left the screen and are waiting; c19 is still on it
    expect(h.sent).toHaveLength(0);
    expect(h.log.queued()).toBe(19);
    h.log.setTop(card('c20')); // c19 leaves: the 20th item -> sent at once
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].rows).toHaveLength(20);
    expect(h.log.queued()).toBe(0);
  });

  it('the 10 s tick sends the queue and counts a card that has been on screen a long time', () => {
    const h = setup();
    h.log.setTop(card('a'));
    h.advance(10_000);
    h.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0].rows[0]).toMatchObject({ shown_id: 'a', on_screen_ms: 10_000 });
    h.advance(5000);
    h.log.setTop(card('b')); // a was already counted: nothing more for it
    h.log.flush();
    expect(h.sent).toHaveLength(1);
  });

  it('one call per deck, at most 100 rows per call', () => {
    const h = setup({ maxBatch: 1000, maxQueue: 1000 });
    for (let i = 0; i < 120; i += 1) {
      h.log.setTop(card(`x${i}`, 'dA'));
      h.advance(1100);
    }
    h.log.setTop(card('y', 'dB'));
    h.advance(1100);
    h.log.setTop(null);
    h.log.flush();
    const a = h.sent.filter((s) => s.deckId === 'dA');
    const b = h.sent.filter((s) => s.deckId === 'dB');
    expect(a.map((s) => s.rows.length)).toEqual([100, 20]);
    expect(b.map((s) => s.rows.length)).toEqual([1]);
  });

  it('a failing send is dropped silently and never throws', async () => {
    const h = setup({ send: async () => { throw new Error('offline'); } });
    h.log.setTop(card('a'));
    h.advance(2000);
    expect(() => { h.log.setTop(null); h.log.flush(); }).not.toThrow();
    await Promise.resolve();
    expect(h.log.queued()).toBe(0);
  });

  it('stop() counts what is on screen and sends it; the timer stops when nothing is left to do', () => {
    const h = setup();
    h.log.setTop(card('a'));
    expect(h.hasTimer()).toBe(true);
    h.advance(1500);
    h.log.stop();
    expect(h.sent[0].rows[0]).toMatchObject({ shown_id: 'a', on_screen_ms: 1500 });
    h.log.setTop(null);
    expect(h.hasTimer()).toBe(false);
    expect(h.listeners.visibilitychange).toBeUndefined();
  });

  it('old-path cards (no slot, no deck) are reported plainly', () => {
    const h = setup();
    h.log.setTop({ shownId: 'a', position: null, slot: null, deckId: null });
    h.advance(1200);
    h.log.setTop(null);
    h.log.flush();
    expect(h.sent[0].deckId).toBeNull();
    expect(h.sent[0].rows[0]).toMatchObject({ shown_id: 'a', position: null, slot: null });
  });
});

describe('pagehide', () => {
  it('is listened to on the window (not the document) and sends what is on screen', () => {
    const sent: ViewRow[][] = [];
    let t = 1000;
    const docL: Record<string, () => void> = {};
    const winL: Record<string, () => void> = {};
    const log = createCardViewLogger({
      send: async (_d, rows) => { sent.push(rows); },
      now: () => t,
      setIntervalFn: () => 1,
      clearIntervalFn: () => undefined,
      doc: { hidden: false, addEventListener: (n: string, f: () => void) => { docL[n] = f; }, removeEventListener: () => undefined } as never,
      win: { addEventListener: (n: string, f: () => void) => { winL[n] = f; }, removeEventListener: () => undefined } as never,
    });
    log.start();
    expect(docL.pagehide).toBeUndefined();
    expect(typeof winL.pagehide).toBe('function');
    log.setTop({ shownId: 'a', position: 1, slot: null, deckId: null });
    t += 2000;
    winL.pagehide();
    expect(sent).toHaveLength(1);
    expect(sent[0][0]).toMatchObject({ shown_id: 'a', on_screen_ms: 2000 });
  });
});

describe('log_card_views sender', () => {
  const row: ViewRow = { shown_id: 'a', position: 1, slot: 'best_fit', on_screen_ms: 1500, shown_at: new Date().toISOString() };
  it('calls the RPC with the deck and rows (a null deck for the old deck)', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await sendCardViews('d1', [row]);
    expect(rpc).toHaveBeenCalledWith('log_card_views', { p_deck_id: 'd1', p_views: [row] });
    await sendCardViews(null, [row]);
    expect(rpc).toHaveBeenLastCalledWith('log_card_views', { p_deck_id: null, p_views: [row] });
  });
  it('stops for good only when the function is missing (PGRST202 / 42883 / 404)', async () => {
    for (const err of [{ code: 'PGRST202', message: 'Could not find the function' }, { code: '42883', message: 'x' }, { status: 404, message: 'Not Found' }]) {
      resetCardViewLogging();
      rpc.mockReset();
      rpc.mockResolvedValue({ data: null, error: err });
      await sendCardViews('d1', [row]);
      await sendCardViews('d1', [row]);
      expect(rpc).toHaveBeenCalledTimes(1);
    }
  });
  it('after 3 failures in a row it pauses 2 minutes, doubling each time up to 30, and one success resets it', async () => {
    vi.useFakeTimers();
    rpc.mockRejectedValue(new Error('offline'));
    for (let i = 0; i < 3; i += 1) await sendCardViews('d1', [row]);
    expect(rpc).toHaveBeenCalledTimes(3);
    await sendCardViews('d1', [row]); // paused: dropped, not sent
    expect(rpc).toHaveBeenCalledTimes(3);
    vi.setSystemTime(Date.now() + LOG_BACKOFF_START_MS + 1000);
    await sendCardViews('d1', [row]); // probe fails -> paused again, twice as long
    expect(rpc).toHaveBeenCalledTimes(4);
    vi.setSystemTime(Date.now() + LOG_BACKOFF_START_MS + 1000);
    await sendCardViews('d1', [row]);
    expect(rpc).toHaveBeenCalledTimes(4); // still paused (4 min)
    vi.setSystemTime(Date.now() + LOG_BACKOFF_START_MS * 2);
    rpc.mockResolvedValue({ data: null, error: null });
    await sendCardViews('d1', [row]);
    expect(rpc).toHaveBeenCalledTimes(5);
    // success reset everything: three new failures are needed to pause again
    rpc.mockRejectedValue(new Error('offline'));
    await sendCardViews('d1', [row]);
    await sendCardViews('d1', [row]);
    expect(rpc).toHaveBeenCalledTimes(7);
    expect(LOG_BACKOFF_MAX_MS).toBe(30 * 60_000);
  });
});
