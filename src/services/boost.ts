// Boost - network layer + tiny shared stores (same pattern as src/services/icebreaker.ts).
//
// A boost puts me at the front of other people's Discover queue for a while (30 minutes for everyone: Free once a day; Silver and
// Gold any time, one at a time). The server sends the real length (duration_minutes); the lengths live in
// src/constants/premiumPlans.ts. A free member can also earn Boosts from their login streak (day 3 / 7 / 30): they are
// spent after today's free Boost, as a boost of kind 'reward' - the server counts them (reward_credits).
//
// FEATURE DETECTION: the RPCs come from a migration the owner applies after review. Until then every call fails with
// "function not found"; we remember that (in memory only, so a reload after applying the migration picks it up) and
// the whole feature hides itself - no errors, no toasts.
//
// QA PREVIEW: localStorage dl_boost_preview = '1' mocks every call (nothing touches the network), so the button,
// launch animation, sheet, toasts and badges can be reviewed before the backend exists.
//   dl_boost_preview_case    = 'premium' | 'free_used' | 'missing'   (default: free user with a boost available)
//   dl_boost_preview_seconds = '20'  -> boosts last 20 seconds instead of 30 minutes (to see the end state)
//   dl_boost_preview_credits = '2'   -> the member has 2 Boosts saved up from their streak

import { useSyncExternalStore } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { FREE_BOOST_MINUTES, PREMIUM_BOOST_MINUTES, BOOST_WIN_LABEL_DAYS, toMs } from '@/utils/boost';
import { hasShownBoostResult, markBoostResultShown } from '@/utils/boostResult';

interface RpcError {
  code?: string;
  message?: string;
}
interface LooseClient {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>;
}
// The generated Database types don't know the new functions yet (they're added by the migration).
const sb = supabase as unknown as LooseClient;

const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42883', '42P01', '404']);
export const isMissingBackendError = (e: RpcError | null | undefined): boolean =>
  !!e && (MISSING_CODES.has(String(e.code)) || /could not find the (function|table)|does not exist|schema cache/i.test(e.message || ''));

/* --------------------------------- tiny store helper --------------------------------- */
function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((l) => l());
    },
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
type Store<T> = ReturnType<typeof createStore<T>>;
function useStore<T>(store: Store<T>, server: T): T {
  return useSyncExternalStore(store.subscribe, store.get, () => server);
}

/* ------------------------------------ preview ------------------------------------ */
const ls = (k: string): string | null => {
  try {
    return window.localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string | null) => {
  try {
    if (v === null) window.localStorage.removeItem(k);
    else window.localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};
export const isBoostPreview = (): boolean => ls('dl_boost_preview') === '1';
const previewCase = (): string => ls('dl_boost_preview_case') || '';
const previewCredits = (): number => {
  const n = Number(ls('dl_boost_preview_credits'));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};
const previewDurationMs = (premium: boolean): number => {
  const s = Number(ls('dl_boost_preview_seconds'));
  if (Number.isFinite(s) && s > 0) return s * 1000;
  return (premium ? PREMIUM_BOOST_MINUTES : FREE_BOOST_MINUTES) * 60_000;
};
const PREVIEW_STATE_KEY = 'dl_boost_preview_state';
interface PreviewState {
  endsAt: number | null;
  boostId: string | null;
  freeUsedAt: number | null;
}
const readPreview = (): PreviewState => {
  try {
    const raw = ls(PREVIEW_STATE_KEY);
    if (raw) return { endsAt: null, boostId: null, freeUsedAt: null, ...(JSON.parse(raw) as Partial<PreviewState>) };
  } catch {
    /* ignore */
  }
  return { endsAt: null, boostId: null, freeUsedAt: null };
};
const writePreview = (s: PreviewState) => lsSet(PREVIEW_STATE_KEY, JSON.stringify(s));
const DAY_MS = 24 * 3600_000;

function previewResponse(fn: string): unknown {
  const premium = previewCase() === 'premium';
  const st = readPreview();
  const now = Date.now();
  const active = !!st.endsAt && st.endsAt > now;
  const freeUsedAt = previewCase() === 'free_used' ? st.freeUsedAt ?? now - 19 * 3600_000 : st.freeUsedAt;
  const nextFreeAt = !premium && freeUsedAt && freeUsedAt + DAY_MS > now ? freeUsedAt + DAY_MS : null;
  const durationMinutes = premium ? PREMIUM_BOOST_MINUTES : FREE_BOOST_MINUTES;
  switch (fn) {
    case 'get_my_boost':
      return {
        active,
        boost_id: active ? st.boostId : null,
        kind: active ? (premium ? 'premium' : 'free') : null,
        ends_at: active ? new Date(st.endsAt as number).toISOString() : null,
        is_premium: premium,
        duration_minutes: durationMinutes,
        can_activate: !active && (premium || !nextFreeAt || previewCredits() > 0),
        next_free_at: nextFreeAt ? new Date(nextFreeAt).toISOString() : null,
        reward_credits: previewCredits(),
      };
    case 'activate_boost': {
      if (active) return { ok: false, error: 'already_active', ends_at: new Date(st.endsAt as number).toISOString() };
      const spendCredit = !premium && !!nextFreeAt && previewCredits() > 0;
      if (!premium && nextFreeAt && !spendCredit) return { ok: false, error: 'free_used', next_free_at: new Date(nextFreeAt).toISOString() };
      const endsAt = now + previewDurationMs(premium);
      const boostId = `preview-${now}`;
      if (spendCredit) lsSet('dl_boost_preview_credits', String(previewCredits() - 1));
      writePreview({ endsAt, boostId, freeUsedAt: premium || spendCredit ? st.freeUsedAt : now });
      // A like "arrives" a few seconds in, so the toast can be reviewed.
      setTimeout(() => {
        previewWins.unshift({ kind: 'like', fromUser: '__preview_liker__', createdAt: Date.now(), boostId });
      }, 6000);
      return { ok: true, boost_id: boostId, kind: premium ? 'premium' : spendCredit ? 'reward' : 'free', started_at: new Date(now).toISOString(), ends_at: new Date(endsAt).toISOString(), duration_minutes: durationMinutes, reward_credits: previewCredits() };
    }
    case 'get_boosted_profiles_for_me':
      return [];
    case 'get_boost_result': {
      // dl_boost_preview_result = 'returned' | 'extended' | 'pending' (default: a good result)
      const c = ls('dl_boost_preview_result') || '';
      if (c === 'pending') return { seen: 0, likes: 0, multiple: 0, ended_at: null };
      return { boost_id: st.boostId, seen: c === 'returned' ? 11 : 142, likes: c === 'returned' ? 0 : 9, multiple: c === 'returned' ? 1.8 : 6, extended: c === 'extended' ? 30 : false, returned: c === 'returned', ended_at: new Date(now).toISOString() };
    }
    case 'get_boost_best_times':
      return { quiet_now: ls('dl_boost_preview_quiet') === '1', busiest: [{ hour_local: 20, score: 1 }, { hour_local: 21, score: 0.9 }, { hour_local: 19, score: 0.7 }], starts_in_minutes: null };
    case 'get_boost_wins':
      return previewWins.map((w) => ({ kind: w.kind, from_user: w.fromUser, created_at: new Date(w.createdAt).toISOString(), boost_id: w.boostId }));
    default:
      return null;
  }
}
const previewWins: BoostWin[] = [];
/** Preview only: a stable ~1 in 3 of the people in Liked Me / Chat wear the badge, so it can be reviewed. */
const previewWinFor = (userId: string): BoostWin | null => {
  let h = 0;
  for (let i = 0; i < userId.length; i++) h = (h * 31 + userId.charCodeAt(i)) | 0;
  return Math.abs(h) % 3 === 0 ? { kind: 'like', fromUser: userId, createdAt: Date.now() - 3600_000, boostId: 'preview' } : null;
};

/* ------------------------------ availability ------------------------------ */
// null = not probed yet, true = works, false = migration not applied
const availableStore = createStore<boolean | null>(null);
export const getBoostAvailable = (): boolean | null => availableStore.get();
export const useBoostAvailable = (): boolean | null => useStore(availableStore, null);

const missingReads = new Set<string>();

async function call<T>(fn: string, args?: Record<string, unknown>, opts: { probe?: boolean } = {}): Promise<{ data: T | null; missing: boolean; error: RpcError | null }> {
  const probe = opts.probe !== false;
  if (isBoostPreview()) {
    if (previewCase() === 'missing') {
      availableStore.set(false);
      return { data: null, missing: true, error: null };
    }
    availableStore.set(true);
    return { data: previewResponse(fn) as T, missing: false, error: null };
  }
  if (availableStore.get() === false) return { data: null, missing: true, error: null };
  // A read-side function the server does not have is not asked for again this session (the next app start tries again).
  if (!probe && missingReads.has(fn)) return { data: null, missing: true, error: null };
  try {
    const { data, error } = await sb.rpc(fn, args);
    if (error) {
      if (isMissingBackendError(error)) {
        if (probe) availableStore.set(false);
        else missingReads.add(fn);
        return { data: null, missing: true, error };
      }
      return { data: null, missing: false, error };
    }
    if (probe) availableStore.set(true);
    return { data: data as T, missing: false, error: null };
  } catch (e) {
    return { data: null, missing: false, error: { message: e instanceof Error ? e.message : 'network' } };
  }
}

/* --------------------------------- my boost --------------------------------- */
/** 'reward' = a Boost earned from the login streak (spent after today's free one). */
export type BoostKind = 'free' | 'premium' | 'reward';
export interface BoostStatus {
  active: boolean;
  boostId: string | null;
  kind: BoostKind | null;
  /** ms epoch */
  endsAt: number | null;
  isPremium: boolean;
  durationMinutes: number;
  canActivate: boolean;
  /** ms epoch; free users only */
  nextFreeAt: number | null;
  /** Boosts saved up from the login streak and not yet used (free members; 0 when there are none or the server predates them). */
  rewardCredits: number;
  /** Matching upgrade (all optional: absent when the server predates it). My Boost is waiting for room in my area. */
  queued?: boolean;
  /** About how many minutes until a queued Boost starts (as of when it was read). */
  startsInMinutes?: number | null;
  /** ms epoch; when a queued Boost is due to start. */
  scheduledFor?: number | null;
  /** Too much is waiting on me (likes / replies): a Boost cannot start until I catch up. */
  overloaded?: boolean;
}
interface MyBoostRow {
  active?: boolean;
  boost_id?: string | null;
  kind?: string | null;
  ends_at?: string | null;
  is_premium?: boolean;
  duration_minutes?: number | null;
  can_activate?: boolean;
  next_free_at?: string | null;
  reward_credits?: number | null;
  // matching upgrade (extra keys; all optional)
  queued?: boolean | null;
  starts_in_minutes?: number | null;
  scheduled_for?: string | null;
  overloaded?: boolean | null;
  baseline_views?: number | null;
}
const statusStore = createStore<BoostStatus | null>(null);
export const getBoostStatus = () => statusStore.get();
export const useBoostStatus = (): BoostStatus | null => useStore(statusStore, null);

const normalizeKind = (k: unknown): BoostKind | null => (k === 'premium' ? 'premium' : k === 'free' ? 'free' : k === 'reward' ? 'reward' : null);
const asCredits = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

const asMinutes = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null;
};
/** The queue fields of a get_my_boost / activate_boost row, only the ones the server sent (old servers send none). */
function queueFields(row: { queued?: boolean | null; starts_in_minutes?: number | null; scheduled_for?: string | null; overloaded?: boolean | null }): Partial<BoostStatus> {
  const out: Partial<BoostStatus> = {};
  if (row.queued != null) out.queued = !!row.queued;
  if (row.starts_in_minutes != null) out.startsInMinutes = asMinutes(row.starts_in_minutes);
  if (row.scheduled_for != null) out.scheduledFor = toMs(row.scheduled_for);
  if (row.overloaded != null) out.overloaded = !!row.overloaded;
  return out;
}
/** Minutes until a queued Boost starts, counted down from its start time when the server gave one (never negative). */
export function queuedMinutesLeft(s: Pick<BoostStatus, 'startsInMinutes' | 'scheduledFor'> | null | undefined, now: number = Date.now()): number | null {
  if (!s) return null;
  if (s.scheduledFor) return Math.max(1, Math.ceil((s.scheduledFor - now) / 60_000));
  return s.startsInMinutes != null ? Math.max(1, s.startsInMinutes) : null;
}
export const isBoostQueued = (s: BoostStatus | null | undefined): boolean => !!s && !s.active && !!s.queued;

function setStatus(next: BoostStatus | null) {
  // A boost whose end time is already past is not active, whatever a slow response says.
  if (next && next.active && (!next.endsAt || next.endsAt <= Date.now())) next = { ...next, active: false };
  // A running boost is no longer waiting in a queue.
  if (next && next.active && next.queued) next = { ...next, queued: false };
  statusStore.set(next);
  scheduleEnd();
  scheduleQueuedStart();
}

/** An older get_my_boost that says nothing about the queue must not wipe a queued Boost I just started (until its start time passes). */
function carryQueued(row: MyBoostRow, prev: BoostStatus | null): Partial<BoostStatus> {
  if (row.queued != null || row.active || !prev || !prev.queued) return {};
  if (prev.scheduledFor && prev.scheduledFor + 60_000 < Date.now()) return {};
  return { queued: true, startsInMinutes: prev.startsInMinutes ?? null, scheduledFor: prev.scheduledFor ?? null };
}

let statusAt = 0;
let statusInFlight: Promise<BoostStatus | null> | null = null;
export async function loadBoost(force = false): Promise<BoostStatus | null> {
  if (!force && statusStore.get() && Date.now() - statusAt < 30_000) return statusStore.get();
  if (statusInFlight) return statusInFlight;
  statusInFlight = (async () => {
    const { data } = await call<MyBoostRow | MyBoostRow[]>('get_my_boost');
    const row = Array.isArray(data) ? data[0] : data;
    if (row && typeof row === 'object') {
      const isPremium = !!row.is_premium;
      setStatus({
        active: !!row.active,
        boostId: row.boost_id ?? null,
        kind: normalizeKind(row.kind),
        endsAt: toMs(row.ends_at),
        isPremium,
        durationMinutes: Number(row.duration_minutes) || (isPremium ? PREMIUM_BOOST_MINUTES : FREE_BOOST_MINUTES),
        canActivate: !!row.can_activate,
        nextFreeAt: toMs(row.next_free_at),
        rewardCredits: asCredits(row.reward_credits),
        ...queueFields(row),
        ...carryQueued(row, statusStore.get()),
      });
      statusAt = Date.now();
    }
    return statusStore.get();
  })().finally(() => {
    statusInFlight = null;
  });
  return statusInFlight;
}

/* ------------------------------ started / ended events ------------------------------ */
// For anything outside the React tree that mirrors the running boost (e.g. the native Live Activity / ongoing
// notification). Derived from the status store, so every path is covered: a successful activate, a running boost
// loaded on app start / resume, the local clock running out, the server reporting it over, and signing out.
export interface BoostStartedInfo {
  boostId: string;
  /** ms epoch */
  endsAt: number;
  kind: BoostKind;
  /** The real length the server gave this boost (Silver 15, Gold 30). */
  durationMinutes?: number;
}
export type BoostEndReason = 'expired' | 'stopped' | 'signed_out';
const startedListeners = new Set<(b: BoostStartedInfo) => void>();
const endedListeners = new Set<(s: BoostStatus, reason: BoostEndReason) => void>();
let live: BoostStatus | null = null;
const liveInfo = (s: BoostStatus): BoostStartedInfo => ({
  boostId: s.boostId ?? `boost-${s.endsAt}`,
  endsAt: s.endsAt as number,
  kind: s.kind ?? (s.isPremium ? 'premium' : 'free'),
  durationMinutes: s.durationMinutes,
});
const isLive = (s: BoostStatus | null): s is BoostStatus => !!s && s.active && !!s.endsAt;

/** A boost started (or is found running). A boost already running when you subscribe is reported right away. */
export const onBoostStarted = (cb: (b: BoostStartedInfo) => void) => {
  startedListeners.add(cb);
  if (live) cb(liveInfo(live));
  return () => {
    startedListeners.delete(cb);
  };
};
/** The running boost is over: its time ran out ('expired'), the server says it is no longer on ('stopped'), or the
 *  user signed out / switched account ('signed_out'). Gets the status the boost had while it ran. */
export const onBoostEnded = (cb: (s: BoostStatus, reason: BoostEndReason) => void) => {
  endedListeners.add(cb);
  return () => {
    endedListeners.delete(cb);
  };
};
statusStore.subscribe(() => {
  const next = statusStore.get();
  const prev = live;
  const now = isLive(next) ? next : null;
  const sameId = !!prev && !!now && (prev.boostId ?? null) === (now.boostId ?? null);
  live = now;
  if (prev && now && sameId && prev.endsAt === now.endsAt) return;
  // same boost with a corrected end time -> just a fresh "started" with the new end; otherwise the old one ended
  if (prev && !sameId) {
    const reason: BoostEndReason = next === null ? 'signed_out' : (prev.endsAt as number) <= Date.now() + 1000 ? 'expired' : 'stopped';
    endedListeners.forEach((l) => l(prev, reason));
  }
  if (now) {
    const info = liveInfo(now);
    startedListeners.forEach((l) => l(info));
  }
});

/* ------------------------------ ending on time ------------------------------ */
// The clock runs locally: the moment ends_at passes the boost is over (the card button comes back / shows the wait),
// then the server is asked again for the real next state.
let endTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleEnd() {
  if (endTimer) clearTimeout(endTimer);
  endTimer = null;
  const s = statusStore.get();
  if (!s || !s.active || !s.endsAt) return;
  const wait = Math.max(0, s.endsAt - Date.now());
  // setTimeout caps at ~24.8 days; boosts are minutes long, but stay safe.
  endTimer = setTimeout(() => {
    endTimer = null;
    const cur = statusStore.get();
    if (!cur || !cur.active || !cur.endsAt || cur.endsAt > Date.now() + 250) {
      scheduleEnd();
      return;
    }
    // The clock says it is over, but the server may have extended it (a Boost that fell short of 3x gets more time):
    // ask first, and only declare it ended when the server agrees. A longer end time just moves the timer, silently.
    void confirmEnded(cur);
  }, Math.min(wait, 2_000_000_000));
}
/** How long to wait for the server before trusting the local clock (a hung request must not keep a dead boost "on"). */
const END_CONFIRM_MS = 4000;
async function confirmEnded(cur: BoostStatus) {
  const fresh = async () => {
    if (statusInFlight) await statusInFlight.catch(() => null); // an older read may predate the end
    await loadBoost(true).catch(() => null);
  };
  await Promise.race([fresh(), new Promise((r) => setTimeout(r, END_CONFIRM_MS))]);
  const now = statusStore.get();
  if (!now || !now.active || !now.endsAt) return; // gone, or the read already ended it (setStatus)
  if (now.endsAt > Date.now() + 250) return; // extended: setStatus re-armed the timer for the new end
  if (now.boostId !== cur.boostId) return; // replaced by another Boost
  // The read failed or still shows the old end time: trust the clock.
  lastEndedAt = Date.now();
  statusStore.set({
    ...now,
    active: false,
    // A paid member (Silver or Gold) can go again right away, and so can a free member with Boosts saved up from their
    // streak; any other free user waits for the next day (the server confirms below).
    canActivate: now.isPremium || now.rewardCredits > 0,
    nextFreeAt: now.isPremium ? null : now.nextFreeAt,
  });
  setTimeout(() => void loadBoost(true), 1500);
}
let lastEndedAt = 0;
export const getLastBoostEndedAt = () => lastEndedAt;

// A queued Boost starts by itself on the server: one read when it is due (then a few slow retries, 30 s apart), so the
// button and sheet turn "on" without anyone polling.
let queuedTimer: ReturnType<typeof setTimeout> | null = null;
let queuedTries = 0;
let queuedFor: number | null = null;
const QUEUED_RETRY_MS = 30_000;
const QUEUED_MAX_TRIES = 8;
function scheduleQueuedStart() {
  const s = statusStore.get();
  const dueAt = s && isBoostQueued(s) ? (s.scheduledFor ?? (s.startsInMinutes != null ? Date.now() + s.startsInMinutes * 60_000 : null)) : null;
  if (dueAt === null) {
    if (queuedTimer) clearTimeout(queuedTimer);
    queuedTimer = null;
    queuedTries = 0;
    queuedFor = null;
    return;
  }
  const key = Math.round(dueAt / 60_000);
  if (queuedFor === key) return; // same due time: the running timer / retries carry on
  if (queuedTimer) clearTimeout(queuedTimer);
  queuedFor = key;
  queuedTries = 0;
  const arm = (waitMs: number) => {
    queuedTimer = setTimeout(() => {
      queuedTimer = null;
      void loadBoost(true).then(() => {
        const cur = statusStore.get();
        if (isBoostQueued(cur) && ++queuedTries < QUEUED_MAX_TRIES) arm(QUEUED_RETRY_MS);
      });
    }, Math.min(Math.max(waitMs, 5_000), 2_000_000_000));
  };
  arm(dueAt - Date.now() + 3_000);
}

/* ---------------------------------- activate ---------------------------------- */
export type ActivateResult =
  | { kind: 'ok'; status: BoostStatus }
  | { kind: 'already_active' }
  | { kind: 'free_used'; nextFreeAt: number | null }
  /** The area is full: the Boost will start by itself (matching upgrade). */
  | { kind: 'queued'; startsInMinutes: number | null; scheduledFor: number | null; status: BoostStatus | null }
  /** Too much is waiting on me (likes / replies): catch up first. */
  | { kind: 'overloaded' }
  | { kind: 'error'; code: string }
  | { kind: 'missing' };

interface ActivateRow {
  ok?: boolean;
  error?: string;
  boost_id?: string | null;
  kind?: string | null;
  started_at?: string | null;
  ends_at?: string | null;
  duration_minutes?: number | null;
  next_free_at?: string | null;
  reward_credits?: number | null;
  // matching upgrade
  queued?: boolean | null;
  starts_in_minutes?: number | null;
  scheduled_for?: string | null;
  baseline_views?: number | null;
}

/** `launchFrom`: where the tapped control is - the launch animation is started BEFORE the boost turns active, so the
 *  card button's seal waits for the bolt to land on it instead of flashing in first. */
export async function activateBoost(opts: { launchFrom?: BoostLaunch['from'] } = {}): Promise<ActivateResult> {
  const { data, missing, error } = await call<ActivateRow | ActivateRow[]>('activate_boost');
  if (missing) return { kind: 'missing' };
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row) return { kind: 'error', code: 'generic' };
  const prev = statusStore.get();
  if (row.ok && row.queued) {
    // Not running yet: it waits for room nearby and starts by itself. Nothing is spent or launched here.
    const startsInMinutes = asMinutes(row.starts_in_minutes);
    const scheduledFor = toMs(row.scheduled_for);
    const next: BoostStatus | null = prev
      ? { ...prev, active: false, canActivate: false, queued: true, startsInMinutes, scheduledFor, overloaded: false }
      : null;
    if (next) setStatus(next);
    // the server owns the real state (credits, free wait): read it once more, quietly
    void loadBoost(true);
    return { kind: 'queued', startsInMinutes, scheduledFor, status: next };
  }
  if (row.ok) {
    const kind = normalizeKind(row.kind) ?? (prev?.isPremium ? 'premium' : 'free');
    const durationMinutes = Number(row.duration_minutes) || (kind === 'premium' ? PREMIUM_BOOST_MINUTES : FREE_BOOST_MINUTES);
    const endsAt = toMs(row.ends_at) ?? Date.now() + durationMinutes * 60_000;
    const next: BoostStatus = {
      active: true,
      boostId: row.boost_id ?? null,
      kind,
      endsAt,
      isPremium: prev?.isPremium ?? kind === 'premium',
      durationMinutes,
      canActivate: false,
      // Only the daily free Boost starts the 24-hour wait; a premium or streak Boost leaves it as it was.
      nextFreeAt: kind === 'free' ? endsAt - durationMinutes * 60_000 + DAY_MS : prev?.nextFreeAt ?? null,
      rewardCredits: row.reward_credits != null ? asCredits(row.reward_credits) : Math.max(0, (prev?.rewardCredits ?? 0) - (kind === 'reward' ? 1 : 0)),
    };
    if (opts.launchFrom) startBoostLaunch(opts.launchFrom);
    setStatus(next);
    statusAt = Date.now();
    winsWatchUntil = endsAt + 10 * 60_000;
    return { kind: 'ok', status: next };
  }
  if (row.error === 'already_active') {
    void loadBoost(true);
    return { kind: 'already_active' };
  }
  if (row.error === 'free_used') {
    const nextFreeAt = toMs(row.next_free_at);
    if (prev) setStatus({ ...prev, active: false, canActivate: false, nextFreeAt: nextFreeAt ?? prev.nextFreeAt, rewardCredits: 0 });
    return { kind: 'free_used', nextFreeAt };
  }
  if (row.error === 'overloaded') {
    if (prev) setStatus({ ...prev, overloaded: true });
    return { kind: 'overloaded' };
  }
  return { kind: 'error', code: row.error || 'generic' };
}

/* ------------------------------ result of a finished Boost ------------------------------ */
// get_boost_result(p_boost_id): what the Boost brought. Only a Boost that is really over has an `ended_at` (the server may
// still be checking the 3x guarantee: extended, or returned). A server without it answers "missing" -> no card, nothing else changes.
export interface BoostResult {
  /** Which Boost this is (the server's id, else the one asked for, else the end time) - keeps the card to once per Boost. */
  key: string;
  /** People who really saw my profile during the Boost. */
  seen: number;
  likes: number;
  /** How many times my usual views (null when the server did not say). */
  multiple: number | null;
  /** The Boost was extended (minutes when known; 0 = extended, length not given). */
  extendedMinutes: number | null;
  /** It did not reach 3x my usual views: the Boost is given back. */
  returned: boolean;
  /** ms epoch; null while the server is still deciding. */
  endedAt: number | null;
}
interface ResultRow {
  boost_id?: string | null;
  seen?: number | null;
  likes?: number | null;
  multiple?: number | null;
  extended?: boolean | number | null;
  extended_minutes?: number | null;
  returned?: boolean | null;
  ended_at?: string | null;
}
const asCount = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};
export function mapBoostResult(row: ResultRow | null | undefined, askedId?: string | null): BoostResult | null {
  if (!row || typeof row !== 'object') return null;
  const endedAt = toMs(row.ended_at);
  const multipleN = Number(row.multiple);
  const extNum = Number(row.extended_minutes ?? (typeof row.extended === 'number' ? row.extended : NaN));
  const extendedMinutes = Number.isFinite(extNum) && extNum > 0 ? Math.round(extNum) : row.extended === true ? 0 : null;
  return {
    key: String(row.boost_id || askedId || (endedAt ? `ended-${endedAt}` : '')),
    seen: asCount(row.seen),
    likes: asCount(row.likes),
    multiple: row.multiple != null && Number.isFinite(multipleN) && multipleN >= 0 ? multipleN : null,
    extendedMinutes,
    returned: !!row.returned,
    endedAt,
  };
}

/** What a finished Boost brought; null when the server has no such answer (older server, error, no Boost). */
export async function getBoostResult(boostId?: string | null): Promise<BoostResult | null> {
  const { data, missing, error } = await call<ResultRow | ResultRow[]>('get_boost_result', { p_boost_id: boostId ?? null }, { probe: false });
  if (missing || error) return null;
  return mapBoostResult(Array.isArray(data) ? data[0] : data, boostId);
}

/* ------------------------------ best time to Boost ------------------------------ */
export interface BoostBestTimes {
  /** It is quiet nearby right now: a Boost would reach fewer people than usual. */
  quietNow: boolean;
  /** Busiest local hours first (0-23). */
  busiest: Array<{ hourLocal: number; score: number }>;
  /** A Boost started now would wait about this long (area full); null = starts at once. */
  startsInMinutes: number | null;
}
interface BestTimesRow {
  quiet_now?: boolean | null;
  busiest?: Array<{ hour_local?: number | null; score?: number | null }> | null;
  starts_in_minutes?: number | null;
}
export function mapBestTimes(row: BestTimesRow | null | undefined): BoostBestTimes | null {
  if (!row || typeof row !== 'object') return null;
  const busiest = (Array.isArray(row.busiest) ? row.busiest : [])
    .map((b) => ({ hourLocal: Math.floor(Number(b?.hour_local)), score: Number(b?.score) || 0 }))
    .filter((b) => Number.isFinite(b.hourLocal) && b.hourLocal >= 0 && b.hourLocal <= 23)
    .sort((a, b) => b.score - a.score);
  return { quietNow: !!row.quiet_now, busiest, startsInMinutes: asMinutes(row.starts_in_minutes) || null };
}
let bestTimes: { at: number; value: BoostBestTimes | null } | null = null;
/** Busiest local hours + "quiet now" for the Boost sheet. Cached for 5 minutes; null = nothing to show (hide the hint). */
export async function getBoostBestTimes(force = false): Promise<BoostBestTimes | null> {
  if (!force && bestTimes && Date.now() - bestTimes.at < 5 * 60_000) return bestTimes.value;
  const { data, missing, error } = await call<BestTimesRow | BestTimesRow[]>('get_boost_best_times', undefined, { probe: false });
  if (missing || error) return null;
  const value = mapBestTimes(Array.isArray(data) ? data[0] : data);
  bestTimes = { at: Date.now(), value };
  return value;
}

/** A finished Boost's result, ready to show once. */
const resultStore = createStore<BoostResult | null>(null);
export const useBoostResultCard = (): BoostResult | null => useStore(resultStore, null);
export const getBoostResultCard = () => resultStore.get();
export const dismissBoostResultCard = () => resultStore.set(null);
const resultListeners = new Set<(r: BoostResult) => void>();
/** Fires once per Boost, when its result is first known (the host shows a light toast). */
export const onBoostResult = (cb: (r: BoostResult) => void) => {
  resultListeners.add(cb);
  return () => {
    resultListeners.delete(cb);
  };
};
/** Latest result newer than this is worth showing as news (a Boost that ended a week ago is not). */
const RESULT_FRESH_MS = 24 * 3600_000;

/**
 * Ask for a Boost's result and, if it is final and not shown before, publish it (store + listeners) and remember it.
 * Returns 'shown', 'pending' (the server is still deciding: ask again later), or 'none' (nothing to show).
 */
export async function checkBoostResult(boostId?: string | null): Promise<'shown' | 'pending' | 'none'> {
  const r = await getBoostResult(boostId ?? null);
  if (!r || !r.key) return 'none';
  if (!r.endedAt) return boostId ? 'pending' : 'none';
  if (!boostId && Date.now() - r.endedAt > RESULT_FRESH_MS) return 'none';
  // The same Boost can be asked about by its id (right after it ends) and as "the latest" (next launch): every name it has counts.
  const names = [r.key, boostId, `ended-${r.endedAt}`].filter((k): k is string => !!k);
  if (names.some((k) => hasShownBoostResult(currentUserId, k))) return 'none';
  names.forEach((k) => markBoostResultShown(currentUserId, k));
  resultStore.set(r);
  resultListeners.forEach((l) => l(r));
  return 'shown';
}

/* ------------------------- boosted people for MY deck ------------------------- */
export interface BoostedProfileRow {
  profileId: string;
  endsAt: number | null;
}
/** People currently boosted who fit me - Discover puts them a card or two ahead. [] when unavailable. */
export async function getBoostedProfilesForMe(limit = 5): Promise<BoostedProfileRow[]> {
  // probe: false - a missing read-side function must not hide my own Boost button.
  const { data } = await call<Array<{ profile_id?: string; ends_at?: string | null }>>('get_boosted_profiles_for_me', { p_limit: limit }, { probe: false });
  if (!Array.isArray(data)) return [];
  const now = Date.now();
  return data
    .map((r) => ({ profileId: String(r?.profile_id || ''), endsAt: toMs(r?.ends_at) }))
    .filter((r) => r.profileId && (r.endsAt === null || r.endsAt > now));
}

/** The server's cap for get_boosted_profiles_for_me. */
export const BOOSTED_FOR_ME_MAX = 20;
export interface BoostedForMe {
  rows: BoostedProfileRow[];
  /** false = the server hit the limit, so someone missing from `rows` may still be boosted. */
  complete: boolean;
}
/** Like getBoostedProfilesForMe, but null when the call failed (so "nobody is boosted" is never confused with "the
 *  network dropped" - Discover only puts boosted people back to their normal spot on a real answer). */
export async function fetchBoostedProfilesForMe(limit = BOOSTED_FOR_ME_MAX): Promise<BoostedForMe | null> {
  const lim = Math.max(1, Math.min(BOOSTED_FOR_ME_MAX, Math.floor(limit)));
  const { data, error, missing } = await call<Array<{ profile_id?: string; ends_at?: string | null }>>('get_boosted_profiles_for_me', { p_limit: lim }, { probe: false });
  if (missing) return { rows: [], complete: true };
  if (error || !Array.isArray(data)) return null;
  const now = Date.now();
  const rows = data
    .map((r) => ({ profileId: String(r?.profile_id || ''), endsAt: toMs(r?.ends_at) }))
    .filter((r) => r.profileId && (r.endsAt === null || r.endsAt > now));
  return { rows, complete: data.length < lim };
}

/* ------------------------------ "Boost got you this" ------------------------------ */
export interface BoostWin {
  kind: 'like' | 'message';
  fromUser: string;
  /** ms epoch */
  createdAt: number;
  boostId: string | null;
}
// Latest win per person.
const winsStore = createStore<Map<string, BoostWin>>(new Map());
let winsAll: BoostWin[] = [];
let winsLoadedSince: number | null = null;
let winsWatchUntil = 0;

export const useBoostWins = (): Map<string, BoostWin> => useStore(winsStore, winsStore.get());
/** The win that brought this person to me, if any (null = no label). */
export function useBoostWin(userId: string | null | undefined): BoostWin | null {
  const map = useBoostWins();
  const available = useBoostAvailable();
  if (!userId || available !== true) return null;
  if (isBoostPreview()) return map.get(userId) ?? previewWinFor(userId);
  return map.get(userId) ?? null;
}
/** Likes / messages that came during one boost. */
export function countWinsForBoost(boostId: string | null | undefined): { likes: number; messages: number } {
  let likes = 0;
  let messages = 0;
  if (!boostId) return { likes, messages };
  const seen = new Set<string>();
  for (const w of winsAll) {
    if (w.boostId !== boostId) continue;
    const key = `${w.kind}:${w.fromUser}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (w.kind === 'like') likes++;
    else messages++;
  }
  return { likes, messages };
}

/** New wins since the last check get a light toast - the host listens. */
const winListeners = new Set<(fresh: BoostWin[]) => void>();
export const onNewBoostWins = (cb: (fresh: BoostWin[]) => void) => {
  winListeners.add(cb);
  return () => {
    winListeners.delete(cb);
  };
};

let currentUserId: string | null = null;
const markKey = () => `dl_boost_win_mark:${currentUserId || 'anon'}`;

export async function loadBoostWins(): Promise<void> {
  const now = Date.now();
  const since = winsLoadedSince ?? now - BOOST_WIN_LABEL_DAYS * DAY_MS;
  const { data } = await call<Array<{ kind?: string; from_user?: string; created_at?: string; boost_id?: string | null }>>(
    'get_boost_wins',
    { p_since: new Date(since).toISOString() },
    { probe: false }
  );
  if (!Array.isArray(data)) return;
  const incoming: BoostWin[] = data
    .map((r) => ({
      kind: (r?.kind === 'message' ? 'message' : 'like') as BoostWin['kind'],
      fromUser: String(r?.from_user || ''),
      createdAt: toMs(r?.created_at) ?? now,
      boostId: r?.boost_id ?? null,
    }))
    .filter((w) => w.fromUser);
  const key = (w: BoostWin) => `${w.kind}:${w.fromUser}:${w.createdAt}`;
  const known = new Set(winsAll.map(key));
  const added = incoming.filter((w) => !known.has(key(w)));
  if (added.length) {
    winsAll = [...winsAll, ...added].sort((a, b) => a.createdAt - b.createdAt);
    const map = new Map<string, BoostWin>();
    for (const w of winsAll) map.set(w.fromUser, w);
    winsStore.set(map);
  }
  // Next poll asks only for what is newer (a minute of overlap for clock skew; duplicates are dropped above).
  const newest = winsAll.length ? winsAll[winsAll.length - 1].createdAt : since;
  winsLoadedSince = Math.max(since, newest - 60_000);

  // Toast only what is newer than the last thing this device was told about (first run: nothing old).
  const markRaw = Number(ls(markKey()));
  const mark = Number.isFinite(markRaw) && markRaw > 0 ? markRaw : null;
  if (mark === null) {
    lsSet(markKey(), String(Math.max(now, newest)));
    return;
  }
  const fresh = added.filter((w) => w.createdAt > mark);
  if (fresh.length) {
    lsSet(markKey(), String(Math.max(...fresh.map((w) => w.createdAt))));
    winListeners.forEach((l) => l(fresh));
  }
}
/** Should wins be polled right now? While boosted and for a while after (likes keep coming in). */
export const shouldWatchWins = (): boolean => {
  const s = statusStore.get();
  return (!!s && s.active) || Date.now() < winsWatchUntil;
};

/* ------------------------------ UI-only stores ------------------------------ */
export interface BoostLaunch {
  id: number;
  /** Where the tapped button is (viewport px), so the bolt starts there. */
  from: { x: number; y: number; size: number };
  /** The bolt has landed on the card's Boost button: it pops back in (the animation still finishes its flash). */
  arrived: boolean;
}
const launchStore = createStore<BoostLaunch | null>(null);
export const useBoostLaunch = () => useStore(launchStore, null);
let launchSeq = 0;
export const startBoostLaunch = (from: BoostLaunch['from']) => launchStore.set({ id: ++launchSeq, from, arrived: false });
export const markBoostLaunchArrived = () => {
  const cur = launchStore.get();
  if (cur && !cur.arrived) launchStore.set({ ...cur, arrived: true });
};
export const endBoostLaunch = () => launchStore.set(null);

/** A tapped boost push ("Boost is on", "Your boost has ended", "Good time to boost"): once my state is known, open
 *  the sheet if a boost can be started; a running boost already shows on the card button (and natively). */
const focusStore = createStore<number>(0);
export const useBoostFocusRequest = () => useStore(focusStore, 0);
export const requestBoostFocus = () => focusStore.set(focusStore.get() + 1);
export const clearBoostFocus = () => focusStore.set(0);

const sheetStore = createStore<boolean>(false);
export const useBoostSheetOpen = () => useStore(sheetStore, false);
export const openBoostSheet = () => sheetStore.set(true);
export const closeBoostSheet = () => {
  sheetStore.set(false);
  resultViewStore.set(false);
};
/** The sheet shows the finished Boost's result card instead of its usual state. */
const resultViewStore = createStore<boolean>(false);
export const useBoostResultView = () => useStore(resultViewStore, false);
export const openBoostResultSheet = () => {
  if (!resultStore.get()) return;
  resultViewStore.set(true);
  sheetStore.set(true);
};
export const getBoostResultViewOpen = () => sheetStore.get();
export const leaveBoostResultView = () => resultViewStore.set(false);

interface BoostHandlers {
  openPremium?: () => void;
}
let handlers: BoostHandlers = {};
export const setBoostHandlers = (h: BoostHandlers) => {
  handlers = h;
};
export const getBoostHandlers = () => handlers;

/** Logout / user switch + tests. */
export function setBoostUser(userId: string | null | undefined) {
  const id = userId || null;
  if (id === currentUserId) return;
  currentUserId = id;
  resetBoostState();
}
export function resetBoostState() {
  availableStore.set(null);
  missingReads.clear();
  statusStore.set(null);
  statusAt = 0;
  if (endTimer) clearTimeout(endTimer);
  endTimer = null;
  if (queuedTimer) clearTimeout(queuedTimer);
  queuedTimer = null;
  queuedTries = 0;
  queuedFor = null;
  winsAll = [];
  winsLoadedSince = null;
  winsWatchUntil = 0;
  winsStore.set(new Map());
  launchStore.set(null);
  sheetStore.set(false);
  resultStore.set(null);
  resultViewStore.set(false);
  bestTimes = null;
  // focusStore survives on purpose: a tapped boost push is requested before the user id is known on a cold start.
}
