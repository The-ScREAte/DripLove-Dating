// The server-built deck ("deck v2") - client side.
//
// Everything here is OPT-IN and fails back to the old behaviour: deck_mode() says 'legacy' (or is missing, or slow,
// or errors) -> the app runs exactly as before. Nothing in this file may ever block the UI or throw into it.
//
//  1. getDeckMode()        which deck this member gets, asked once per session (per user) and remembered.
//  2. fetchDiscoverDeck()  get_discover_deck: 50 cards in server order, each with the slot that filled it.
//  3. mapDeck()            server cards -> plain records the page turns into its normal PotentialMatch cards.
//  4. cardViews            the on-screen logger: a card counts only while it is ACTUALLY the top card of a visible
//                          screen for at least one second; batches go to log_card_views, failures are dropped.
//  5. deckSkips() etc.     small pure rules the page reads (what v2 switches off, refill / preload sizes).
import { supabase } from '@/integrations/supabase/client';

type RpcError = { code?: string; message?: string } | null;
type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: RpcError }>;
const rpc: Rpc = (fn, args) => (supabase as unknown as { rpc: Rpc }).rpc(fn, args);

export type DeckMode = 'v2' | 'legacy';

/** Per-card facts that travel with the card (PotentialMatch.deckMeta). */
export interface DeckCardMeta {
  slot: string;
  position: number;
  reason: string | null;
  /** The server's language-free reason ('active_today', 'shared_interests', ...) and its number (shared interests). */
  reasonKey?: string | null;
  reasonN?: number | null;
  chance: number | null;
  deckId: string | null;
}

export const isMissingRpc = (e: RpcError | undefined): boolean =>
  !!e && ((e as { status?: number }).status === 404 || e.code === 'PGRST202' || e.code === '42883' || /could not find the function|does not exist/i.test(e.message || ''));

const withTimeout = <T,>(p: PromiseLike<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('deck timeout')), ms);
    Promise.resolve(p).then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });

// ---------------------------------------------------------------------------------------------------------------
// 1) Mode
// ---------------------------------------------------------------------------------------------------------------

/** deck_mode() is a tiny call run in the BACKGROUND; if it is slower than this the stored answer simply stays. */
export const DECK_MODE_TIMEOUT_MS = 2500;
/** The deck itself: past this the old path takes over (the server has its own 300 ms fallback deck well before). */
export const DECK_FETCH_TIMEOUT_MS = 3000;
/** The background check is not repeated more often than this. */
const MODE_REFRESH_MIN_MS = 60_000;

// Stale-while-revalidate: nobody ever WAITS for deck_mode().
//   - the mode IN USE this session comes from the copy saved on this device for this member (legacy if none);
//   - deck_mode() is asked in the background (at app / login start) and its answer is SAVED for next time;
//   - if the fresh answer differs from the one in use, the current session keeps what it has: the new mode is applied
//     at the next deck refill (applyPendingDeckMode) or at the next session - never in the middle of a deck.
const MODE_STORAGE_PREFIX = 'driplove_deck_mode_';
let inUse: { userId: string; mode: DeckMode } | null = null;
let pending: { userId: string; mode: DeckMode } | null = null;
let refreshState: { userId: string; at: number; promise: Promise<DeckMode> } | null = null;

const readStoredMode = (userId: string): DeckMode | null => {
  try {
    const v = localStorage.getItem(MODE_STORAGE_PREFIX + userId);
    return v === 'v2' || v === 'legacy' ? v : null;
  } catch {
    return null;
  }
};
const writeStoredMode = (userId: string, mode: DeckMode): void => {
  try {
    localStorage.setItem(MODE_STORAGE_PREFIX + userId, mode);
  } catch {
    // storage blocked: the next session just starts on the old deck
  }
};

/** Test helper: forget everything remembered in memory (the saved copy on the device is left alone). */
export const resetDeckModeForTests = (): void => {
  inUse = null;
  pending = null;
  refreshState = null;
};

/** The mode this session uses, RIGHT NOW (saved copy for this member, else legacy). Never waits, never asks the network. */
export const getDeckModeNow = (userId: string | undefined | null): DeckMode => {
  if (!userId) return 'legacy';
  if (inUse && inUse.userId === userId) return inUse.mode;
  inUse = { userId, mode: readStoredMode(userId) ?? 'legacy' };
  return inUse.mode;
};

/** Switch to a newly learned mode at a safe moment (a deck refill, or a server refusal): returns the mode now in use. */
export const applyPendingDeckMode = (userId: string | undefined | null): DeckMode => {
  const current = getDeckModeNow(userId);
  if (userId && pending && pending.userId === userId && pending.mode !== current) {
    inUse = { userId, mode: pending.mode };
  }
  if (pending && pending.userId === userId) pending = null;
  return getDeckModeNow(userId);
};

/** The server told us right now (e.g. 'deck_v2_off'): use and save it at once. */
const forceMode = (userId: string, mode: DeckMode) => {
  inUse = { userId, mode };
  pending = null;
  writeStoredMode(userId, mode);
};

/**
 * Ask deck_mode() in the background and save the answer. Fire-and-forget (never on the critical path); repeated calls
 * within a minute share the answer. Does NOT change the mode in use: a different answer waits for the next refill.
 */
export const refreshDeckMode = (userId: string | undefined | null): Promise<DeckMode> => {
  if (!userId) return Promise.resolve('legacy');
  if (refreshState && refreshState.userId === userId && Date.now() - refreshState.at < MODE_REFRESH_MIN_MS) return refreshState.promise;
  const promise = (async (): Promise<DeckMode> => {
    const current = getDeckModeNow(userId);
    try {
      const { data, error } = await withTimeout(rpc('deck_mode'), DECK_MODE_TIMEOUT_MS);
      let fresh: DeckMode;
      if (error) {
        if (!isMissingRpc(error)) return current; // a hiccup: keep what we have
        fresh = 'legacy';
      } else {
        fresh = data === 'v2' ? 'v2' : 'legacy';
      }
      writeStoredMode(userId, fresh);
      pending = fresh !== getDeckModeNow(userId) ? { userId, mode: fresh } : null;
      return fresh;
    } catch {
      return current;
    }
  })();
  refreshState = { userId, at: Date.now(), promise };
  return promise;
};

// ---------------------------------------------------------------------------------------------------------------
// 2) The deck
// ---------------------------------------------------------------------------------------------------------------

export interface ServerDeckCard {
  position?: number;
  slot?: string;
  reason?: string | null;
  reason_key?: string | null;
  reason_n?: number | null;
  chance_shown?: number | null;
  rank?: number | null;
  mutual_fit?: number | null;
  distance_km?: number | null;
  images?: string[] | null;
  /** The first 3 cards carry each photo's label and caption. */
  image_meta?: Array<{ url?: string; label?: string | null; caption?: string | null }> | null;
  profile?: Record<string, unknown> | null;
}

export interface ServerDeck {
  deck_id?: string | null;
  mode?: string;
  built_ms?: number;
  fallback?: boolean;
  exhausted?: boolean;
  cards?: ServerDeckCard[] | null;
  drip_pick?: { id: string; expires_at?: string } | null;
}

export type DeckFetch = { kind: 'ok'; deck: ServerDeck } | { kind: 'off' } | { kind: 'error' };

export const DECK_SIZE = 50;

/**
 * Ask the server for the next deck. `excludedIds` = what this device already knows it must not see again (its swipe
 * memory and the cards still waiting in the deck); the server applies every other hard rule itself, so nothing else
 * (countries, distance, gender) is sent from here - the server uses the member's own saved settings.
 * 'off' = the member is not on the new deck (any more); 'error' = use the old path for this call.
 */
export async function fetchDiscoverDeck(
  userId: string,
  args: { excludedIds: string[]; limit?: number; deckId?: string | null }
): Promise<DeckFetch> {
  try {
    const params: Record<string, unknown> = {
      p_excluded_ids: Array.from(new Set(args.excludedIds.filter(Boolean))),
      p_limit: args.limit ?? DECK_SIZE,
    };
    if (args.deckId) params.p_deck_id = args.deckId;
    const { data, error } = await withTimeout(rpc('get_discover_deck', params), DECK_FETCH_TIMEOUT_MS);
    if (error) {
      const msg = String(error.message || '');
      if (/deck_v2_off/i.test(msg)) {
        forceMode(userId, 'legacy');
        return { kind: 'off' };
      }
      if (isMissingRpc(error)) {
        forceMode(userId, 'legacy');
        return { kind: 'off' };
      }
      return { kind: 'error' };
    }
    const deck = data && typeof data === 'object' ? (data as ServerDeck) : null;
    if (!deck || !Array.isArray(deck.cards)) return { kind: 'error' };
    return { kind: 'ok', deck };
  } catch {
    return { kind: 'error' };
  }
}

// What goes in p_excluded_ids. The server already excludes every like, recent pass, match, block, cooldown and pending
// icebreaker, so the phone sends ONLY what the server cannot know yet - never its whole swipe memory (thousands of ids
// made the server build slow):
//   (a) cards already served to this session (the deck now and earlier decks) - needed so a refill never repeats them,
//   (b) people swiped in the last 15 minutes (their write may not be committed yet),
//   (c) pending icebreaker targets the phone tracks.
// Newest first, at most 300; the cards in the current deck always make it in first.
export const DECK_EXCLUDE_CAP = 300;
export const DECK_RECENT_SWIPE_MS = 15 * 60_000;
const SERVED_HISTORY_MAX = 500;
let servedHistory: string[] = [];

/** Remember cards the server just handed out (oldest dropped past 500). */
export const rememberServedCards = (ids: string[]): void => {
  if (ids.length === 0) return;
  const fresh = new Set(ids);
  servedHistory = [...servedHistory.filter((id) => !fresh.has(id)), ...ids].slice(-SERVED_HISTORY_MAX);
};
export const resetServedCardsForTests = (): void => { servedHistory = []; };

export const buildDeckExclusions = (input: {
  /** cards in the deck right now plus any ids the caller must keep out (a refill's deck ids) */
  deck: string[];
  pending: string[];
  /** local swipe memory with timestamps (ms) */
  swipes: Array<{ id: string; at: number }>;
  now?: number;
  cap?: number;
}): string[] => {
  const now = input.now ?? Date.now();
  const cap = input.cap ?? DECK_EXCLUDE_CAP;
  const recent = input.swipes
    .filter((s) => now - s.at < DECK_RECENT_SWIPE_MS)
    .sort((a, b) => b.at - a.at)
    .map((s) => s.id);
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (ids: string[]) => {
    for (const id of ids) {
      if (out.length >= cap) return;
      if (id && !seen.has(id)) { seen.add(id); out.push(id); }
    }
  };
  add(input.deck);
  add(input.pending);
  add(recent);
  add(servedHistory.slice().reverse());
  return out;
};

export interface MappedDeckCard {
  id: string;
  profile: Record<string, unknown>;
  distanceKm: number | null;
  images: string[];
  imageMeta: Array<{ image_url: string; label: string | null; caption: string | null }>;
  meta: DeckCardMeta;
}

/** Photo labels / captions of mapped cards, in the shape the page's caption store takes (only photos that have one). */
export const imageMetaRows = (cards: MappedDeckCard[]): Array<{ image_url: string; label: string | null; caption: string | null }> =>
  cards.flatMap((c) => c.imageMeta.filter((m) => m.label || m.caption));

/**
 * Server cards -> plain records, in the SERVER's order (that order is the deck). Cards without a profile id, the
 * viewer themself and repeats are dropped; nothing is re-sorted or re-weighted.
 */
export function mapDeck(deck: ServerDeck, opts: { selfId?: string | null } = {}): MappedDeckCard[] {
  const out: MappedDeckCard[] = [];
  const seen = new Set<string>();
  const deckId = typeof deck.deck_id === 'string' ? deck.deck_id : null;
  (deck.cards || []).forEach((card, index) => {
    const profile = card?.profile;
    const id = profile && typeof profile.id === 'string' ? profile.id : null;
    if (!profile || !id || id === opts.selfId || seen.has(id)) return;
    seen.add(id);
    const images = Array.isArray(card.images) ? card.images.filter((u): u is string => typeof u === 'string' && u.length > 0) : [];
    out.push({
      id,
      profile,
      distanceKm: typeof card.distance_km === 'number' && Number.isFinite(card.distance_km) ? card.distance_km : null,
      images,
      imageMeta: Array.isArray(card.image_meta)
        ? card.image_meta
            .filter((m): m is { url: string; label?: string | null; caption?: string | null } => !!m && typeof m.url === 'string' && m.url.length > 0)
            .map((m) => ({ image_url: m.url, label: m.label ?? null, caption: m.caption ?? null }))
        : [],
      meta: {
        slot: typeof card.slot === 'string' && card.slot ? card.slot : 'best_fit',
        position: typeof card.position === 'number' ? card.position : index + 1,
        reason: typeof card.reason === 'string' && card.reason.trim() ? card.reason.trim() : null,
        reasonKey: typeof card.reason_key === 'string' && card.reason_key ? card.reason_key : null,
        reasonN: typeof card.reason_n === 'number' ? card.reason_n : null,
        chance: typeof card.chance_shown === 'number' ? card.chance_shown : null,
        deckId,
      },
    });
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// 3) Small rules the page reads
// ---------------------------------------------------------------------------------------------------------------

/** What the server deck makes unnecessary: the server order IS the order, so nothing on the phone may reorder it. */
export interface DeckSkips {
  likeBackReveals: boolean;
  rescue: boolean;
  boostLayout: boolean;
  compatWeighting: boolean;
  archivedMixin: boolean;
  savedOrder: boolean;
  avoidOtherTabsTop: boolean;
  idleBackgroundPreload: boolean;
}
const NO_SKIPS: DeckSkips = {
  likeBackReveals: false, rescue: false, boostLayout: false, compatWeighting: false,
  archivedMixin: false, savedOrder: false, avoidOtherTabsTop: false, idleBackgroundPreload: false,
};
const ALL_SKIPS: DeckSkips = {
  likeBackReveals: true, rescue: true, boostLayout: true, compatWeighting: true,
  archivedMixin: true, savedOrder: true, avoidOtherTabsTop: true, idleBackgroundPreload: true,
};
export const deckSkips = (mode: DeckMode | null | undefined): DeckSkips => (mode === 'v2' ? ALL_SKIPS : NO_SKIPS);

/** v2: build the next 50 when this many real cards are left. Legacy keeps its own numbers (25, Android 14). */
export const V2_REFILL_AT = 10;
export const deckRefillThreshold = (mode: DeckMode | null | undefined, android: boolean): number =>
  mode === 'v2' ? V2_REFILL_AT : android ? 14 : 25;

/** v2 preloads the card on screen and the NEXT 3, never a passed card, on every platform. */
export const V2_PRELOAD_AHEAD = 3;
export const deckPreloadBatch = (mode: DeckMode | null | undefined, android: boolean): number =>
  mode === 'v2' ? 1 + V2_PRELOAD_AHEAD : android ? 5 : 10;

/** What a swipe tells the server about the card it was on (nothing for a card that did not come from the deck). */
export interface SwipeMeta {
  slot?: string | null;
  position?: number | null;
  chance?: number | null;
  deckId?: string | null;
}
export const swipeMetaOf = (card: { deckMeta?: DeckCardMeta } | null | undefined): SwipeMeta | undefined => {
  const m = card?.deckMeta;
  if (!m) return undefined;
  return { slot: m.slot, position: m.position, chance: m.chance, deckId: m.deckId };
};

/**
 * The one-line "why you're seeing this", language-free: an i18n key (+ a number for plurals). Only for reasons the server
 * labelled with a key we know - anything else shows NOTHING (never raw English). Never on a Boost card; a liked-you
 * hint follows the Premium rule.
 */
const REASON_I18N: Record<string, { key: string; fallback: string }> = {
  active_today: { key: 'discover.reason.activeToday', fallback: 'Active today' },
  new_here: { key: 'discover.reason.newHere', fallback: 'New here' },
  likes_you: { key: 'discover.reason.likesYou', fallback: 'Likes you' },
  shared_interests: { key: 'discover.reason.sharedInterests', fallback: '{{count}} shared interests' },
};
export interface ReasonText { key: string; fallback: string; count?: number }
export const reasonFor = (card: { deckMeta?: DeckCardMeta } | null | undefined, premium: boolean): ReasonText | null => {
  const m = card?.deckMeta;
  if (!m || !m.reasonKey) return null;
  if (m.slot === 'boost') return null;
  if (m.slot === 'liked_you' && !premium) return null;
  const known = REASON_I18N[m.reasonKey];
  if (!known) return null;
  if (m.reasonKey === 'shared_interests') {
    if (typeof m.reasonN !== 'number' || m.reasonN < 1) return null;
    return { ...known, count: m.reasonN };
  }
  return { ...known };
};

/**
 * The server-deck rules (no scheduled reveals, no rescue, no client Boost layout, preload next 3, refill at 10) apply only
 * while the cards on screen really came from the server deck on the For You tab ('mine'). No cards yet in a v2 session
 * counts as "yes" (nothing legacy should start before the deck arrives); old-path cards (a failed deck call) or any other
 * tab count as "no" and run exactly as they always did.
 */
export const serverDeckActive = (
  mode: DeckMode | null | undefined,
  category: string,
  firstCard: { deckMeta?: DeckCardMeta } | null | undefined
): boolean => mode === 'v2' && category === 'mine' && (!firstCard || !!firstCard.deckMeta);

export const isDripPick = (card: { deckMeta?: DeckCardMeta } | null | undefined): boolean => card?.deckMeta?.slot === 'drip_pick';

// ---------------------------------------------------------------------------------------------------------------
// 4) On-screen logging
// ---------------------------------------------------------------------------------------------------------------

export interface ViewRow {
  shown_id: string;
  position: number | null;
  slot: string | null;
  on_screen_ms: number;
  shown_at: string;
}
export interface ViewCard {
  shownId: string;
  position: number | null;
  slot: string | null;
  deckId: string | null;
}
interface QueuedView { deckId: string | null; row: ViewRow }

export interface CardViewLoggerOptions {
  send: (deckId: string | null, rows: ViewRow[]) => Promise<void>;
  now?: () => number;
  /** A card only counts after this long on screen. */
  minMs?: number;
  /** Flush as soon as this many are waiting. */
  maxBatch?: number;
  /** ...or after this long. */
  flushMs?: number;
  /** Hard cap on what can wait (oldest dropped). */
  maxQueue?: number;
  /** The server accepts at most this many per call. */
  maxPerCall?: number;
  /** Injectable for tests. */
  setIntervalFn?: (fn: () => void, ms: number) => unknown;
  clearIntervalFn?: (h: unknown) => void;
  /** Real pages tell the logger when the document is hidden; tests drive it by hand. */
  doc?: Pick<Document, 'addEventListener' | 'removeEventListener'> & { hidden?: boolean } | null;
  /** 'pagehide' fires on the window, not the document. */
  win?: Pick<Window, 'addEventListener' | 'removeEventListener'> | null;
}

export interface CardViewLogger {
  /** The card that is now the TOP card of the deck (null = no card, e.g. an ad or an empty deck). Same card again = no-op. */
  setTop: (card: ViewCard | null) => void;
  /** The screen showing the deck is (not) in front of the person. */
  setTabVisible: (visible: boolean) => void;
  flush: () => void;
  /** Start listening to the page being hidden; returns nothing. Call once per mount. */
  start: () => void;
  /** Stop listening, stop counting and send what is waiting. */
  stop: () => void;
  /** For tests. */
  queued: () => number;
}

export function createCardViewLogger(options: CardViewLoggerOptions): CardViewLogger {
  const now = options.now ?? (() => Date.now());
  const minMs = options.minMs ?? 1000;
  const maxBatch = options.maxBatch ?? 20;
  const flushMs = options.flushMs ?? 10_000;
  const maxQueue = options.maxQueue ?? 200;
  const maxPerCall = options.maxPerCall ?? 100;
  const setIntervalFn = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = options.clearIntervalFn ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));

  interface Top { card: ViewCard; since: number | null; acc: number; emitted: boolean; shownAt: number }
  let top: Top | null = null;
  let tabVisible = true;
  let pageVisible = true;
  let started = false;
  const queue: QueuedView[] = [];
  let timer: unknown = null;

  const counting = () => tabVisible && pageVisible;

  const stopTimerIfIdle = () => {
    if (timer !== null && !top && queue.length === 0) {
      clearIntervalFn(timer);
      timer = null;
    }
  };
  const ensureTimer = () => {
    if (timer === null) timer = setIntervalFn(tick, flushMs);
  };

  const enqueue = (t: Top, ms: number) => {
    t.emitted = true;
    queue.push({
      deckId: t.card.deckId,
      row: {
        shown_id: t.card.shownId,
        position: t.card.position,
        slot: t.card.slot,
        on_screen_ms: Math.round(ms),
        shown_at: new Date(t.shownAt).toISOString(),
      },
    });
    if (queue.length > maxQueue) queue.splice(0, queue.length - maxQueue);
    if (queue.length >= maxBatch) flush();
  };

  /** Time on screen so far; stops the clock (the card stays top, so a later resume keeps adding to it). */
  const settle = (t: Top): number => {
    if (t.since !== null) {
      t.acc += Math.max(0, now() - t.since);
      t.since = null;
    }
    return t.acc;
  };

  const flush = () => {
    if (queue.length === 0) return;
    const items = queue.splice(0, queue.length);
    const byDeck = new Map<string | null, ViewRow[]>();
    for (const it of items) {
      const list = byDeck.get(it.deckId);
      if (list) list.push(it.row);
      else byDeck.set(it.deckId, [it.row]);
    }
    byDeck.forEach((rows, deckId) => {
      for (let i = 0; i < rows.length; i += maxPerCall) {
        try {
          void Promise.resolve(options.send(deckId, rows.slice(i, i + maxPerCall))).catch(() => undefined);
        } catch {
          // never reaches the page
        }
      }
    });
    stopTimerIfIdle();
  };

  /** The card leaves (or the screen goes away for good): it counts if it was on screen long enough and not yet counted. */
  const leave = (t: Top) => {
    const ms = settle(t);
    if (!t.emitted && ms >= minMs) enqueue(t, ms);
  };

  function tick() {
    if (top && counting() && top.since !== null && !top.emitted) {
      // Still on screen: count it now (it has been there long enough) so a long look is not lost if the app is killed.
      const ms = top.acc + Math.max(0, now() - top.since);
      if (ms >= minMs) enqueue(top, ms);
    }
    flush();
    stopTimerIfIdle();
  }

  const pause = () => {
    if (!top) return;
    const ms = settle(top);
    if (!top.emitted && ms >= minMs) enqueue(top, ms);
  };
  const resume = () => {
    if (top && top.since === null && counting()) top.since = now();
  };

  const onVisibility = () => {
    const hidden = !!options.doc?.hidden;
    if (hidden === !pageVisible) return;
    pageVisible = !hidden;
    if (hidden) {
      pause();
      flush();
    } else {
      resume();
    }
  };
  // The page is going away (closed / navigated): count what is on screen and send it now.
  const onPageHide = () => {
    pageVisible = false;
    pause();
    flush();
  };

  return {
    setTop(card) {
      if (top && card && top.card.shownId === card.shownId) return;
      if (!top && !card) return;
      if (top) leave(top);
      if (!card) {
        top = null;
        stopTimerIfIdle();
        return;
      }
      const t = now();
      top = { card, since: counting() ? t : null, acc: 0, emitted: false, shownAt: t };
      ensureTimer();
    },
    setTabVisible(visible) {
      if (visible === tabVisible) return;
      tabVisible = visible;
      if (!visible) {
        pause();
        flush();
      } else {
        resume();
      }
    },
    flush,
    start() {
      if (started) return;
      started = true;
      pageVisible = !options.doc?.hidden;
      options.doc?.addEventListener('visibilitychange', onVisibility);
      options.win?.addEventListener('pagehide', onPageHide);
      resume();
    },
    stop() {
      if (started) {
        options.doc?.removeEventListener('visibilitychange', onVisibility);
        options.win?.removeEventListener('pagehide', onPageHide);
        started = false;
      }
      pause();
      flush();
    },
    queued: () => queue.length,
  };
}

// log_card_views is on for everyone. A function that is missing stops logging for the session; any other failure
// backs it off instead: after 3 failures in a row nothing is sent for 2 minutes, then (if it still fails) 4, 8 ... up to
// 30 minutes; one success starts over. Views that cannot be sent are dropped - logging never queues up behind a failure.
let loggingOff = false;
let consecutiveFailures = 0;
let pausedUntil = 0;
let backoffMs = 0;
const MAX_CONSECUTIVE_FAILURES = 3;
export const LOG_BACKOFF_START_MS = 2 * 60_000;
export const LOG_BACKOFF_MAX_MS = 30 * 60_000;

const noteLogFailure = () => {
  consecutiveFailures += 1;
  if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    backoffMs = backoffMs ? Math.min(backoffMs * 2, LOG_BACKOFF_MAX_MS) : LOG_BACKOFF_START_MS;
    pausedUntil = Date.now() + backoffMs;
  }
};

export const sendCardViews = async (deckId: string | null, rows: ViewRow[]): Promise<void> => {
  if (loggingOff || rows.length === 0 || Date.now() < pausedUntil) return;
  try {
    const { error } = await rpc('log_card_views', { p_deck_id: deckId, p_views: rows });
    if (error) {
      if (isMissingRpc(error)) loggingOff = true;
      else noteLogFailure();
    } else {
      consecutiveFailures = 0;
      backoffMs = 0;
      pausedUntil = 0;
    }
  } catch {
    noteLogFailure();
  }
};
export const resetCardViewLogging = (): void => {
  loggingOff = false;
  consecutiveFailures = 0;
  pausedUntil = 0;
  backoffMs = 0;
};

/**
 * Cards that did NOT come from the server deck (the old deck) are reported too - plain, without slot or deck - so views
 * are counted for every member from day one (the visibility system measures real views for everyone). One switch.
 */
export const LOG_OLD_DECK_VIEWS = true;

/** The one logger the Discover page uses. */
export const cardViews: CardViewLogger = createCardViewLogger({
  send: sendCardViews,
  doc: typeof document !== 'undefined' ? document : null,
  win: typeof window !== 'undefined' ? window : null,
});
