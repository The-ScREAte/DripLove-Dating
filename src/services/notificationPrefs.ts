import { supabase } from '@/integrations/supabase/client';

/**
 * What a member can switch on and off under Profile > Account > Notifications.
 *
 * The server decides every push (public.push_eligibility); this file is the client's copy of the same grouping, so an
 * in-app banner follows the same choices, plus the store for the choices themselves. The rule everywhere: at least TWO of
 * the eight stay on, so a member can never end up with every notification off.
 *
 * THE CHOICES NEVER DEPEND ON THE SERVER BEING READY. They are kept on the device (per member), applied at once to
 * everything the app controls itself (the in-app banner), and synced to the server whenever it can take them. See
 * "How the device and the server agree" below for the exact rule.
 */

export const NOTIFICATION_KEYS = ['messages', 'matches', 'likes', 'suggestions', 'boost', 'streak', 'games', 'news'] as const;
export type NotificationKey = (typeof NOTIFICATION_KEYS)[number];
export type NotificationPrefs = Record<NotificationKey, boolean>;

/** At least this many of the eight must stay on (the server sends its own number as min_enabled). */
export const DEFAULT_MIN_ENABLED = 2;

// ---------------------------------------------------------------------------------------------------------------------
// Which switch does a notification belong to?
// ---------------------------------------------------------------------------------------------------------------------

export interface NotificationClass {
  category?: string | null;
  kind?: string | null;
  /** The notification's type; the push function falls back to it when no kind is given (kind = kind || type). */
  type?: string | null;
}

const norm = (v: string | null | undefined): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/**
 * Mirrors the SQL the server uses to decide a push, rule by rule, IN THIS ORDER (the first match wins - which is why a
 * 'boost_nudge', category 'recommendation', lands in Boost and not Suggestions). null = an account essential (welcome, a
 * rejected photo, payments, anything unknown): never switchable, always delivered.
 */
export function notificationGroupFor({ category, kind, type }: NotificationClass): NotificationKey | null {
  const c = norm(category);
  const k = norm(kind) || norm(type);
  if (k === 'message' || k === 'icebreaker') return 'messages';
  if (k === 'match' || k === 'match_nudge') return 'matches';
  if (k === 'like' || k === 'like_group' || k === 'like_reminder' || k === 'profile_view' || c === 'like_reminder') return 'likes';
  if (k.startsWith('boost')) return 'boost';
  if (k.startsWith('streak')) return 'streak';
  if (k.startsWith('game')) return 'games';
  if (c === 'recommendation' || k === 'recommended' || k === 'similar' || k === 'smart_suggestion') return 'suggestions';
  if (c === 'broadcast' || c === 'engagement') return 'news';
  return null;
}

/**
 * The same, for what the phone actually has in hand. A push that arrives while the app is open carries its type and an
 * action but not its category or kind, so when those are missing the action (and a campaign id, which only scheduled
 * news carries) says what it is. Unknown stays null: an unrecognised notification is shown, never hidden.
 */
export function bannerGroupFor(n: NotificationClass & { action?: string | null; hasCampaign?: boolean }): NotificationKey | null {
  const exact = notificationGroupFor(n);
  if (exact) return exact;
  if (norm(n.category) || (norm(n.kind) && norm(n.kind) !== 'system')) return null; // it said what it is: an essential
  switch (norm(n.action)) {
    case 'open_boost':
      return 'boost';
    case 'open_games':
      return 'games';
    case 'open_suggestion':
      return 'suggestions';
    case 'open_liked':
    case 'open_liked_me':
      return 'likes';
    default:
      return n.hasCampaign ? 'news' : null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The "at least two" rule
// ---------------------------------------------------------------------------------------------------------------------

export function enabledCount(prefs: NotificationPrefs): number {
  return NOTIFICATION_KEYS.reduce((n, key) => n + (prefs[key] === false ? 0 : 1), 0);
}

/** The switches that cannot be turned off right now: the ones still on once only the minimum is left. */
export function lockedKeys(prefs: NotificationPrefs, minEnabled: number = DEFAULT_MIN_ENABLED): NotificationKey[] {
  return enabledCount(prefs) <= minEnabled ? NOTIFICATION_KEYS.filter((key) => prefs[key] !== false) : [];
}

const allOn = (): NotificationPrefs => ({ messages: true, matches: true, likes: true, suggestions: true, boost: true, streak: true, games: true, news: true });

/** What the server sent -> prefs + the minimum. A missing key is on. Anything that is not an object is "not available". */
export function parseNotificationPrefs(raw: unknown): { prefs: NotificationPrefs; minEnabled: number } | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const prefs = allOn();
  for (const key of NOTIFICATION_KEYS) if (typeof obj[key] === 'boolean') prefs[key] = obj[key] as boolean;
  const min = typeof obj.min_enabled === 'number' && obj.min_enabled >= 1 && obj.min_enabled <= NOTIFICATION_KEYS.length ? Math.floor(obj.min_enabled) : DEFAULT_MIN_ENABLED;
  return { prefs, minEnabled: min };
}

// ---------------------------------------------------------------------------------------------------------------------
// How the device and the server agree
// ---------------------------------------------------------------------------------------------------------------------
//
// Two places hold the choices: this phone (localStorage, one entry per member) and the server (get_my_notification_prefs /
// set_my_notification_pref). What the member SEES and what the in-app banner obeys is always the phone's copy.
//
// A key is "dirty" when the member changed it on this phone and the server has not confirmed it yet (the server could not
// be reached, or is not set up). Dirty keys are remembered with the choices (also in localStorage).
//
//   1. While the server cannot answer, every tap is applied on the phone at once and its key becomes dirty. The "at least
//      two" rule is enforced here: a tap that would leave fewer than two on is refused (AT_LEAST_TWO), nothing changes.
//   2. As soon as the server answers (next load, or the app coming back to the front), with its state S:
//        a. a key that is NOT dirty takes the server's value (THE SERVER WINS for everything the member has not changed
//           on this phone since the last sync);
//        b. a dirty key whose phone value already equals S is simply settled;
//        c. the remaining dirty keys are pushed to the server one at a time, in an order that never breaks the rule:
//           first every switch that goes ON (that can only raise the count), then every switch that goes OFF, each one
//           only if at least `min_enabled` would still be on afterwards. A key that cannot be pushed because it would
//           break the rule (or the server refuses it) is given the server's value instead - the rule wins over a tap.
//           If a call fails for any other reason (network), the rest stay dirty and are tried on the next sync.
//   3. After a sync the phone shows S plus whatever is still dirty, and that is written back to localStorage.
//
// NO BACKGROUND NOISE. If the server has no such functions yet (PGRST202 / 42883 / "could not find the function" / "does
// not exist"), that is remembered for the session (`rpcBlockedUntil`) and neither RPC is called again for 15 minutes - not on
// every open, not on every return to the app; after that ONE retry. Any other failure (offline, a hiccup) backs off for a
// minute. While blocked the phone's choices are the whole feature: nothing waits, nothing is retried in a loop.
//
// 'suggestions' lives on the server in profiles.smart_suggestions_enabled (the same RPC reads and writes it). Until the
// phone has any choice for it, that column (when readable) is its starting value, so nobody's earlier choice is lost.

export interface NotificationPrefsSnapshot {
  /**
   * idle: nothing bound yet - loading: asking the server - ready: the server answered and the phone agrees with it -
   * local: the server cannot answer (not set up yet, offline): the phone's own choices apply and wait to be synced.
   */
  status: 'idle' | 'loading' | 'ready' | 'local';
  prefs: NotificationPrefs | null;
  minEnabled: number;
}

const INITIAL: NotificationPrefsSnapshot = { status: 'idle', prefs: null, minEnabled: DEFAULT_MIN_ENABLED };
let snapshot: NotificationPrefsSnapshot = INITIAL;
const listeners = new Set<() => void>();
let inFlight: Promise<NotificationPrefs> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let authWatched = false;
let foregroundWatched = false;
let lastUserId: string | null = null;
let lastForegroundSync = 0;
/** Until this time (ms since epoch) neither RPC is called: the server has no such functions yet, or just failed. */
let rpcBlockedUntil = 0;
const MISSING_RETRY_MS = 15 * 60_000;
const FAILED_RETRY_MS = 60_000;

let boundUser: string | null = null;
/** Switches changed on this phone that the server has not confirmed yet. */
const dirty = new Set<NotificationKey>();
/** Has the phone got a choice of its own for 'suggestions'? (If not, the profiles column provides the first one.) */
let suggestionsKnown = false;
/** The profiles column is read for that starting value at most ONCE per member (never on every load). */
let suggestionsSeedTried = false;

// Taps that have been shown but not yet confirmed by the server, per switch. An answer for an earlier tap must never
// flip a switch the member has already tapped again.
const pending: Partial<Record<NotificationKey, number>> = {};
const desired: Partial<Record<NotificationKey, boolean>> = {};

const publish = (next: NotificationPrefsSnapshot) => {
  snapshot = next;
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // a broken subscriber must not stop the others
    }
  });
};

export const getNotificationPrefsSnapshot = (): NotificationPrefsSnapshot => snapshot;

export const subscribeNotificationPrefs = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// ---- the phone's copy (localStorage, one entry per member) ------------------------------------------------------------

const STORAGE_PREFIX = 'dl_notification_prefs_v1:';
interface Stored {
  v: 1;
  prefs: Partial<Record<NotificationKey, boolean>>;
  dirty: NotificationKey[];
}

const storage = (): Storage | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

function readStored(userId: string): Stored | null {
  try {
    const raw = storage()?.getItem(STORAGE_PREFIX + userId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Stored> | null;
    if (!parsed || parsed.v !== 1 || !parsed.prefs || typeof parsed.prefs !== 'object') return null;
    const prefs: Partial<Record<NotificationKey, boolean>> = {};
    for (const key of NOTIFICATION_KEYS) if (typeof parsed.prefs[key] === 'boolean') prefs[key] = parsed.prefs[key];
    const dirtyKeys = Array.isArray(parsed.dirty) ? parsed.dirty.filter((k): k is NotificationKey => (NOTIFICATION_KEYS as readonly string[]).includes(k)) : [];
    return { v: 1, prefs, dirty: dirtyKeys };
  } catch {
    return null; // blocked storage, corrupt entry: start from the defaults
  }
}

function persist(): void {
  if (!boundUser || !snapshot.prefs) return;
  try {
    const payload: Stored = { v: 1, prefs: { ...snapshot.prefs }, dirty: [...dirty] };
    storage()?.setItem(STORAGE_PREFIX + boundUser, JSON.stringify(payload));
  } catch {
    // storage full / blocked: the choices still apply for this session
  }
}

/** The choices to draw on the very first frame (before anything has been bound): the phone's copy, else everything on. */
export function initialNotificationPrefs(userId?: string | null): NotificationPrefs {
  if (snapshot.prefs) return snapshot.prefs;
  const stored = userId ? readStored(userId) : null;
  return stored ? { ...allOn(), ...stored.prefs } : allOn();
}

/** The stored choices must themselves obey the rule: a damaged entry that leaves fewer than two on is ignored. */
const sane = (prefs: NotificationPrefs): NotificationPrefs => (enabledCount(prefs) >= DEFAULT_MIN_ENABLED ? prefs : allOn());

function hydrate(userId: string): void {
  const stored = readStored(userId);
  dirty.clear();
  stored?.dirty.forEach((k) => dirty.add(k));
  suggestionsKnown = typeof stored?.prefs.suggestions === 'boolean';
  publish({ status: snapshot.status === 'ready' ? 'ready' : 'loading', prefs: sane({ ...allOn(), ...(stored?.prefs ?? {}) }), minEnabled: DEFAULT_MIN_ENABLED });
}

/** Forgets everything (sign-out, or another account signing in on this phone). Stored choices stay on the phone. */
export function resetNotificationPrefs(): void {
  inFlight = null;
  queue = Promise.resolve();
  rpcBlockedUntil = 0;
  boundUser = null;
  dirty.clear();
  suggestionsKnown = false;
  suggestionsSeedTried = false;
  for (const key of NOTIFICATION_KEYS) {
    delete pending[key];
    delete desired[key];
  }
  publish(INITIAL);
}

/**
 * Tells the store whose choices these are, and loads that member's copy from the phone at once (synchronously), so the
 * card and the banner have real choices on the first frame. Another member -> the previous member's choices are dropped.
 */
export function bindNotificationPrefsUser(userId: string | null | undefined): void {
  const uid = userId || null;
  if (uid === boundUser && (uid === null || snapshot.prefs)) return;
  resetNotificationPrefs();
  boundUser = uid;
  if (uid) hydrate(uid);
}

// ---- watching sign-in / the app coming back to the front --------------------------------------------------------------

/** One account's choices must never be shown to the next: forget them when the signed-in member changes. */
const watchAuth = () => {
  if (authWatched) return;
  authWatched = true;
  try {
    supabase.auth?.onAuthStateChange?.((event, session) => {
      const uid = session?.user?.id ?? null;
      if (event === 'SIGNED_OUT' || (uid && lastUserId && uid !== lastUserId)) resetNotificationPrefs();
      if (uid) lastUserId = uid;
      else if (event === 'SIGNED_OUT') lastUserId = null;
    });
  } catch {
    // no auth client (tests, very old runtimes): the cache then simply lives for the session
  }
};

/** Back in the app after a while: if the server could not take the choices before, try again (at most every 20 seconds). */
const watchForeground = () => {
  if (foregroundWatched) return;
  foregroundWatched = true;
  try {
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible' || !boundUser) return;
      if (snapshot.status !== 'local' && dirty.size === 0) return;
      const now = Date.now();
      if (now - lastForegroundSync < 20_000) return;
      lastForegroundSync = now;
      void loadNotificationPrefs(true);
    });
  } catch {
    // no document
  }
};

// ---- talking to the server -----------------------------------------------------------------------------------------

// The RPCs are new; the generated Supabase types do not know them yet, so they are called through a loose client.
type RpcResult = { data: unknown; error: { message?: string; code?: string } | null };
type LooseClient = { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<RpcResult> };
const rpc = (fn: string, args?: Record<string, unknown>) => (supabase as unknown as LooseClient).rpc(fn, args);

/** The function is not on the server (yet): "Could not find the function ...", PostgREST PGRST202, Postgres 42883, a 404. */
const isMissingFunction = (error: { message?: string; code?: string; status?: number } | null): boolean => {
  if (!error) return false;
  const message = String(error.message ?? '').toLowerCase();
  return error.code === 'PGRST202' || error.code === '42883' || error.status === 404 || message.includes('could not find the function') || /function .* does not exist/.test(message);
};

const refusedAsLastTwo = (error: { message?: string; code?: string } | null): boolean =>
  !!error && (String(error.message ?? '').includes('AT_LEAST_TWO') || error.code === '23514');

const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
};

async function sessionUserId(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data?.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

/** First time on this phone and no choice of its own for 'suggestions': start from the column it is stored in. */
async function seedSuggestions(): Promise<void> {
  if (suggestionsKnown || suggestionsSeedTried || !boundUser || !snapshot.prefs) return;
  suggestionsSeedTried = true;
  try {
    const { data } = await supabase.from('profiles').select('smart_suggestions_enabled' as never).eq('id', boundUser).maybeSingle();
    const value = (data as { smart_suggestions_enabled?: unknown } | null)?.smart_suggestions_enabled;
    if (typeof value === 'boolean' && snapshot.prefs && !dirty.has('suggestions')) {
      suggestionsKnown = true;
      const prefs = { ...snapshot.prefs, suggestions: value };
      publish({ ...snapshot, prefs: sane(prefs) });
      persist();
    }
  } catch {
    // not readable: it stays on, like every other switch
  }
}

async function writeSuggestionsColumn(userId: string, on: boolean): Promise<void> {
  try {
    await supabase.from('profiles').update({ smart_suggestions_enabled: on } as never).eq('id', userId);
  } catch {
    // the sync will carry it
  }
}

const applyServer = (parsed: { prefs: NotificationPrefs; minEnabled: number }) => {
  const prefs = { ...parsed.prefs };
  for (const key of NOTIFICATION_KEYS) if ((pending[key] ?? 0) > 0 && typeof desired[key] === 'boolean') prefs[key] = desired[key] as boolean;
  publish({ status: 'ready', prefs, minEnabled: parsed.minEnabled });
  persist();
};

/**
 * The sync (rules a-c above). `server` is the server's state; the phone's choices are in the snapshot and `dirty`.
 * Runs inside the request queue, so no tap's own request can interleave with it.
 */
async function syncToServer(server: { prefs: NotificationPrefs; minEnabled: number }): Promise<void> {
  const min = server.minEnabled;
  const local = snapshot.prefs ?? allOn();
  let current: NotificationPrefs = { ...server.prefs };
  suggestionsKnown = true; // the server's value now is the phone's value, whatever the column held

  // b. a dirty key that already agrees is settled
  for (const key of [...dirty]) if (current[key] === local[key]) dirty.delete(key);

  const goOn = NOTIFICATION_KEYS.filter((k) => dirty.has(k) && local[k] === true);
  const goOff = NOTIFICATION_KEYS.filter((k) => dirty.has(k) && local[k] === false);

  const push = async (key: NotificationKey, on: boolean): Promise<'ok' | 'refused' | 'failed'> => {
    try {
      const { data, error } = await rpc('set_my_notification_pref', { p_key: key, p_on: on });
      if (error) {
        if (refusedAsLastTwo(error)) return 'refused';
        rpcBlockedUntil = Date.now() + (isMissingFunction(error) ? MISSING_RETRY_MS : FAILED_RETRY_MS);
        return 'failed';
      }
      const parsed = parseNotificationPrefs(data);
      current = parsed ? parsed.prefs : { ...current, [key]: on };
      return 'ok';
    } catch {
      rpcBlockedUntil = Date.now() + FAILED_RETRY_MS;
      return 'failed';
    }
  };

  let stopped = false;
  // c. first everything that goes ON (can only raise the count)...
  for (const key of goOn) {
    const result = await push(key, true);
    if (result === 'ok' || result === 'refused') dirty.delete(key);
    if (result === 'failed') {
      stopped = true;
      break;
    }
  }
  // ...then everything that goes OFF, each only if `min` would still be on afterwards.
  if (!stopped) {
    for (const key of goOff) {
      if (enabledCount(current) - 1 < min) {
        dirty.delete(key); // the rule wins over the tap: the server's value stays
        continue;
      }
      const result = await push(key, false);
      if (result === 'ok' || result === 'refused') dirty.delete(key);
      if (result === 'failed') break;
    }
  }

  // 3. server state + whatever is still waiting (a network failure), and the result must still obey the rule
  const finalPrefs: NotificationPrefs = { ...current };
  for (const key of dirty) finalPrefs[key] = local[key];
  for (const key of NOTIFICATION_KEYS) {
    if (enabledCount(finalPrefs) >= min) break;
    if (dirty.has(key) && !finalPrefs[key]) {
      finalPrefs[key] = true; // a waiting "off" that would break the rule is dropped
      dirty.delete(key);
    }
  }
  publish({ status: 'ready', prefs: finalPrefs, minEnabled: min });
  persist();
}

/**
 * Asks the server for the member's choices and syncs (once; pass force to do it again). Never throws. Resolves with the
 * choices that apply now - always a full set: when the server cannot answer these are the phone's own.
 */
export function loadNotificationPrefs(force = false): Promise<NotificationPrefs> {
  watchAuth();
  watchForeground();
  if (!force && snapshot.status === 'ready' && snapshot.prefs) return Promise.resolve(snapshot.prefs);
  if (inFlight) return inFlight;
  const run = enqueue(async (): Promise<NotificationPrefs> => {
    try {
      if (!boundUser) {
        // Bound late (nothing told us whose choices these are): a tap made in the meantime must not be lost.
        const carried = snapshot.prefs && dirty.size > 0 ? { prefs: snapshot.prefs, keys: [...dirty] } : null;
        bindNotificationPrefsUser(await sessionUserId());
        if (carried && boundUser && snapshot.prefs) {
          publish({ ...snapshot, prefs: sane({ ...snapshot.prefs, ...Object.fromEntries(carried.keys.map((k) => [k, carried.prefs[k]])) }) });
          carried.keys.forEach((k) => dirty.add(k));
          persist();
        }
      }
      if (!snapshot.prefs) publish({ status: 'loading', prefs: allOn(), minEnabled: DEFAULT_MIN_ENABLED }); // not signed in: in memory only
      else if (snapshot.status === 'idle') publish({ ...snapshot, status: 'loading' });
      let server: { prefs: NotificationPrefs; minEnabled: number } | null = null;
      if (Date.now() >= rpcBlockedUntil) {
        try {
          const { data, error } = await rpc('get_my_notification_prefs');
          if (error) rpcBlockedUntil = Date.now() + (isMissingFunction(error) ? MISSING_RETRY_MS : FAILED_RETRY_MS);
          else {
            server = parseNotificationPrefs(data);
            rpcBlockedUntil = server ? 0 : Date.now() + FAILED_RETRY_MS;
          }
        } catch {
          rpcBlockedUntil = Date.now() + FAILED_RETRY_MS;
        }
      }
      if (server) await syncToServer(server);
      else {
        await seedSuggestions();
        publish({ ...snapshot, status: 'local' });
      }
    } catch {
      publish({ ...snapshot, status: snapshot.status === 'ready' ? 'ready' : 'local' });
    }
    return snapshot.prefs ?? allOn();
  });
  inFlight = run;
  void run.finally(() => {
    if (inFlight === run) inFlight = null;
  });
  return run;
}

/** Has the member switched this group off? Unknown (nothing loaded) counts as on: a notification is never lost on a guess. */
export function isNotificationGroupEnabled(group: NotificationKey): boolean {
  return snapshot.prefs ? snapshot.prefs[group] !== false : true;
}

/** The banner's question: make sure the choices are loaded, but never hold anything up for more than `waitMs`. */
export async function ensureNotificationPrefs(waitMs = 400): Promise<void> {
  if (snapshot.status === 'ready' || snapshot.status === 'local') return;
  await Promise.race([loadNotificationPrefs(), new Promise<void>((resolve) => setTimeout(resolve, waitMs))]);
}

export type SetNotificationPrefResult = { ok: true } | { ok: false; error: 'AT_LEAST_TWO' | 'FAILED' };

/**
 * Switches one group on or off. The switch moves AT ONCE and is kept on the phone. With the server answering, it is also
 * sent there: if the server refuses (the last two cannot be turned off) or cannot save, it moves back. Without the
 * server the rule is enforced here, and the change waits (dirty) to be synced. Requests go out one after the other, so a
 * quick second tap never races the first.
 */
export function setNotificationPref(key: NotificationKey, on: boolean): Promise<SetNotificationPrefResult> {
  if (!snapshot.prefs) {
    // nothing bound yet (the very first tap before anything loaded): start from the phone's copy / defaults
    if (!boundUser) publish({ status: 'idle', prefs: allOn(), minEnabled: DEFAULT_MIN_ENABLED });
    else hydrate(boundUser);
  }
  const current = snapshot.prefs as NotificationPrefs;
  const min = snapshot.minEnabled || DEFAULT_MIN_ENABLED;

  if (snapshot.status !== 'ready') {
    // the server is not answering (or not asked yet): this phone decides, and remembers to tell the server
    if (current[key] === on) return Promise.resolve({ ok: true });
    if (!on && enabledCount(current) <= min) return Promise.resolve({ ok: false, error: 'AT_LEAST_TWO' });
    publish({ ...snapshot, prefs: { ...current, [key]: on } });
    dirty.add(key);
    persist();
    // 'suggestions' has always been one writable column on the member's own row: keep honouring it at once, as the old
    // standalone switch did, so turning Smart suggestions off takes effect on the server even before the RPC exists.
    // (Best effort; the sync above settles it either way. The "two stay on" rule was already checked here.)
    if (key === 'suggestions' && boundUser) void writeSuggestionsColumn(boundUser, on);
    if (snapshot.status === 'idle') void loadNotificationPrefs(); // first tap before anything loaded: sync as soon as the server answers
    return Promise.resolve({ ok: true });
  }

  if (current[key] === on && !(pending[key] ?? 0)) return Promise.resolve({ ok: true });
  const shown = current[key]; // what the member sees now: where it goes back to if this tap fails
  pending[key] = (pending[key] ?? 0) + 1;
  desired[key] = on;
  publish({ ...snapshot, prefs: { ...current, [key]: on } });
  return enqueue(() => send(key, on, shown));
}

async function send(key: NotificationKey, on: boolean, shown: boolean): Promise<SetNotificationPrefResult> {
  const settle = () => {
    pending[key] = Math.max(0, (pending[key] ?? 1) - 1);
    if (!pending[key]) delete desired[key];
  };
  const goBack = () => {
    // only if no newer tap on this switch has been made since
    if (snapshot.prefs && desired[key] === on) publish({ ...snapshot, prefs: { ...snapshot.prefs, [key]: shown } });
  };
  try {
    const { data, error } = await rpc('set_my_notification_pref', { p_key: key, p_on: on });
    if (error && !refusedAsLastTwo(error) && isMissingFunction(error)) {
      // The server cannot take it (the functions are gone / not there): keep the choice on the phone, like any other tap.
      rpcBlockedUntil = Date.now() + MISSING_RETRY_MS;
      settle();
      dirty.add(key);
      publish({ ...snapshot, status: 'local' });
      persist();
      if (key === 'suggestions' && boundUser) void writeSuggestionsColumn(boundUser, on);
      return { ok: true };
    }
    if (error) {
      goBack();
      settle();
      persist();
      if (refusedAsLastTwo(error)) {
        void loadNotificationPrefs(true); // what the server holds is the truth (another phone may have changed it)
        return { ok: false, error: 'AT_LEAST_TWO' };
      }
      return { ok: false, error: 'FAILED' };
    }
    settle();
    const parsed = parseNotificationPrefs(data);
    if (parsed) applyServer(parsed);
    else persist();
    return { ok: true };
  } catch {
    goBack();
    settle();
    persist();
    return { ok: false, error: 'FAILED' };
  }
}

/** "Turn everything on": every switch that is off goes on (turning on can never break the rule, so any order is safe). */
export async function turnAllNotificationPrefsOn(): Promise<void> {
  const prefs = snapshot.prefs;
  if (!prefs) return;
  await Promise.all(NOTIFICATION_KEYS.filter((key) => prefs[key] === false).map((key) => setNotificationPref(key, true)));
}

/**
 * The one thing the app does about notification choices at start: a single cheap load, deferred to idle time so it never
 * competes with the first screens. (Binding the member and reading this phone's copy is synchronous and instant.)
 */
export function scheduleNotificationPrefsLoad(): void {
  const run = () => void loadNotificationPrefs();
  try {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof ric === 'function') ric(run, { timeout: 8000 });
    else setTimeout(run, 3000);
  } catch {
    setTimeout(run, 3000);
  }
}
