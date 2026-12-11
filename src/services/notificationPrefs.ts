import { supabase } from '@/integrations/supabase/client';

/**
 * What a member can switch on and off under Profile > Account > Notifications.
 *
 * The server decides every push (public.push_eligibility); this file is the client's copy of the same grouping, so an
 * in-app banner follows the same choices, plus a tiny store for the choices themselves. The rule everywhere: at least
 * TWO of the eight stay on, so a member can never end up with every notification off.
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
// The store
// ---------------------------------------------------------------------------------------------------------------------

export interface NotificationPrefsSnapshot {
  /** idle: not asked yet - loading - ready - unavailable: the server cannot answer (not set up yet, offline) */
  status: 'idle' | 'loading' | 'ready' | 'unavailable';
  prefs: NotificationPrefs | null;
  minEnabled: number;
}

const INITIAL: NotificationPrefsSnapshot = { status: 'idle', prefs: null, minEnabled: DEFAULT_MIN_ENABLED };
let snapshot: NotificationPrefsSnapshot = INITIAL;
const listeners = new Set<() => void>();
let inFlight: Promise<NotificationPrefs | null> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let authWatched = false;
let lastUserId: string | null = null;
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

/** Forgets everything (sign-out, or another account signing in on this phone). */
export function resetNotificationPrefs(): void {
  inFlight = null;
  queue = Promise.resolve();
  for (const key of NOTIFICATION_KEYS) {
    delete pending[key];
    delete desired[key];
  }
  publish(INITIAL);
}

/** One account's choices must never be shown to the next: forget them when the signed-in member changes. */
const watchAuth = () => {
  if (authWatched) return;
  authWatched = true;
  try {
    const result = supabase.auth?.onAuthStateChange?.((event, session) => {
      const uid = session?.user?.id ?? null;
      if (event === 'SIGNED_OUT' || (uid && lastUserId && uid !== lastUserId)) resetNotificationPrefs();
      if (uid) lastUserId = uid;
      else if (event === 'SIGNED_OUT') lastUserId = null;
    });
    void result;
  } catch {
    // no auth client (tests, very old runtimes): the cache then simply lives for the session
  }
};

// The RPCs are new; the generated Supabase types do not know them yet, so they are called through a loose client.
type LooseRpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
const rpc = (fn: string, args?: Record<string, unknown>) => (supabase as unknown as { rpc: LooseRpc }).rpc(fn, args);

/** Asks the server for the member's choices (once; pass force to ask again). Never throws: null = not available. */
export function loadNotificationPrefs(force = false): Promise<NotificationPrefs | null> {
  watchAuth();
  if (!force && snapshot.status === 'ready' && snapshot.prefs) return Promise.resolve(snapshot.prefs);
  if (inFlight) return inFlight;
  if (snapshot.status !== 'ready') publish({ ...snapshot, status: 'loading' });
  const run = (async (): Promise<NotificationPrefs | null> => {
    try {
      const { data, error } = await rpc('get_my_notification_prefs');
      const parsed = error ? null : parseNotificationPrefs(data);
      if (!parsed) {
        // keep what we already knew if a refresh fails; otherwise it is simply not available (yet)
        if (snapshot.prefs) publish({ ...snapshot, status: 'ready' });
        else publish({ status: 'unavailable', prefs: null, minEnabled: DEFAULT_MIN_ENABLED });
        return snapshot.prefs;
      }
      applyServer(parsed);
      return snapshot.prefs;
    } catch {
      if (snapshot.prefs) publish({ ...snapshot, status: 'ready' });
      else publish({ status: 'unavailable', prefs: null, minEnabled: DEFAULT_MIN_ENABLED });
      return snapshot.prefs;
    } finally {
      inFlight = null;
    }
  })();
  inFlight = run;
  return run;
}

/** Has the member switched this group off? Unknown (not loaded, not available) counts as on: a notification is never lost on a guess. */
export function isNotificationGroupEnabled(group: NotificationKey): boolean {
  return snapshot.prefs ? snapshot.prefs[group] !== false : true;
}

/** The banner's question: make sure the choices are loaded, but never hold anything up for more than `waitMs`. */
export async function ensureNotificationPrefs(waitMs = 400): Promise<void> {
  if (snapshot.status === 'ready') return;
  await Promise.race([loadNotificationPrefs(), new Promise<void>((resolve) => setTimeout(resolve, waitMs))]);
}

export type SetNotificationPrefResult = { ok: true } | { ok: false; error: 'AT_LEAST_TWO' | 'FAILED' };

const refusedAsLastTwo = (error: { message?: string; code?: string } | null): boolean =>
  !!error && (String(error.message ?? '').includes('AT_LEAST_TWO') || error.code === '23514');

/** The server's answer, with the switches that still have a tap in flight kept the way the member left them. */
const applyServer = (parsed: { prefs: NotificationPrefs; minEnabled: number }) => {
  const prefs = { ...parsed.prefs };
  for (const key of NOTIFICATION_KEYS) if ((pending[key] ?? 0) > 0 && typeof desired[key] === 'boolean') prefs[key] = desired[key] as boolean;
  publish({ status: 'ready', prefs, minEnabled: parsed.minEnabled });
};

/**
 * Switches one group on or off. The switch moves AT ONCE; if the server refuses (the last two cannot be turned off) or
 * cannot save, it moves back. Requests go out one after the other, so a quick second tap never races the first.
 */
export function setNotificationPref(key: NotificationKey, on: boolean): Promise<SetNotificationPrefResult> {
  const current = snapshot.prefs;
  if (!current) return Promise.resolve({ ok: false, error: 'FAILED' });
  if (current[key] === on && !(pending[key] ?? 0)) return Promise.resolve({ ok: true });
  const shown = current[key]; // what the member sees now: where it goes back to if this tap fails
  pending[key] = (pending[key] ?? 0) + 1;
  desired[key] = on;
  publish({ ...snapshot, prefs: { ...current, [key]: on } });
  const run = queue.then(
    () => send(key, on, shown),
    () => send(key, on, shown)
  );
  queue = run.catch(() => undefined);
  return run;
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
    if (error) {
      goBack();
      settle();
      if (refusedAsLastTwo(error)) {
        void loadNotificationPrefs(true); // what the server holds is the truth (another phone may have changed it)
        return { ok: false, error: 'AT_LEAST_TWO' };
      }
      return { ok: false, error: 'FAILED' };
    }
    settle();
    const parsed = parseNotificationPrefs(data);
    if (parsed) applyServer(parsed);
    return { ok: true };
  } catch {
    goBack();
    settle();
    return { ok: false, error: 'FAILED' };
  }
}
