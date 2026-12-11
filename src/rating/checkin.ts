/**
 * The star check-in ("How would you rate DripLove?", popup id 'enjoying-checkin') - pure decision logic plus a small
 * persisted record of when it was shown and what the person chose.
 *
 * What it is: a few swipes into DripCheck the person is offered five stars. 4-5 stars opens the store's write-review page
 * (user-initiated, so it always works); 1-3 stars opens a private "what could be better?" form that also offers the public
 * store page (nobody is ever kept away from the store). It is dismissible, never offers a reward, and is not a fake review
 * UI: the stars are the person's own rating of the app, and the only public review is the one they write on the store.
 * (Apple 5.6.1 wants the system API for prompts and Google asks for no opinion questions before ITS card, so the system
 * review sheet is only ever requested by the separate happy-moment engine - ratingEngine.ts / RatingHost - never from here.)
 *
 * How often (the stores cap their own sheets - Apple 3 per 365 days per device, Google a quota - and repeated prompts get an
 * app flagged, so this is deliberately bounded, not "continuous"):
 *   - never on the web, and never when CHECKIN_ENABLED is false (the owner's kill switch);
 *   - at most 3 showings in any rolling 365 days, at least 30 days between two;
 *   - after the store page was opened (4-5 stars, or the account says they rated) quiet for 180 days - we cannot know whether
 *     they posted, so we only ask again then; after 1-3 stars (feedback) quiet for 90 days; after a dismissal 30 days;
 *   - never within 14 days of a system review request from the happy-moment engine, and that engine stays quiet for 14 days
 *     after a showing (CROSS_GUARD_MS, shared with ratingEngine.ts).
 * Everything below is pure (time and storage are passed in) so every rule is unit tested.
 */
import { CROSS_GUARD_MS, DAY } from './ratingEngine';

/** Kill switch: flip to false to stop the automatic star popup everywhere (the Account rating card stays). */
export const CHECKIN_ENABLED = true;

/** The popup is requested on the 5th swipe of a session once the person is eligible... */
export const CHECKIN_AFTER_SWIPES = 5;
/** ...and again every few swipes if it could not be shown (busy, offline...), then given up for the session. */
const RETRY_EVERY = 3;
const GIVE_UP_AFTER = 26;

export const CADENCE = {
  maxShowsPerYear: 3,
  minGapMs: 30 * DAY,
  /** Quiet time after the last showing, by what the person did. */
  quietMs: { store: 180 * DAY, feedback: 90 * DAY, dismissed: 30 * DAY },
  /** Same window as the engine's guard against two review asks close together. */
  crossGuardMs: CROSS_GUARD_MS,
} as const;

export type CheckinOutcome = 'store' | 'feedback' | 'dismissed';

export interface CheckinState {
  v: 2;
  /** When it was shown (ms), oldest first; kept 400 days. */
  shows: number[];
  /** What the person did the last time. Set to 'dismissed' the moment it is shown, so closing the app mid-way counts as a dismissal. */
  lastOutcome: CheckinOutcome | null;
  /** When we learned the person had rated (the store page opened through us, or the account flag): quiet 180 days from then. */
  ratedAt: number | null;
}

export const CHECKIN_STORAGE_KEY = 'driplove_checkin_v2';
/** The old record: { swipes, done }. Migrated once, then removed. */
export const CHECKIN_LEGACY_KEY = 'driplove_checkin_v1';

export const emptyCheckin = (): CheckinState => ({ v: 2, shows: [], lastOutcome: null, ratedAt: null });

export interface KV {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

const defaultKV = (): KV | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

const KEEP_SHOWS_MS = 400 * DAY;
const OUTCOMES: readonly CheckinOutcome[] = ['store', 'feedback', 'dismissed'];

const clean = (p: Partial<CheckinState>, now: number): CheckinState => ({
  v: 2,
  shows: Array.isArray(p.shows)
    ? p.shows.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && now - t <= KEEP_SHOWS_MS).sort((a, b) => a - b)
    : [],
  lastOutcome: OUTCOMES.includes(p.lastOutcome as CheckinOutcome) ? (p.lastOutcome as CheckinOutcome) : null,
  ratedAt: typeof p.ratedAt === 'number' && Number.isFinite(p.ratedAt) ? p.ratedAt : null,
});

export const saveCheckin = (state: CheckinState, kv: KV | null = defaultKV()): void => {
  if (!kv) return;
  try {
    kv.setItem(CHECKIN_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // storage blocked: the popup's session cap still keeps it to one showing per launch
  }
};

export const loadCheckin = (kv: KV | null = defaultKV(), now: number = Date.now()): CheckinState => {
  if (!kv) return emptyCheckin();
  try {
    const raw = kv.getItem(CHECKIN_STORAGE_KEY);
    if (raw) return clean(JSON.parse(raw) as Partial<CheckinState>, now);
    // One-time migration from v1: { done: true } meant "it was shown once, outcome unknown" -> a dismissal as of now, so it
    // may come back after 30 days (the cadence), instead of never.
    const legacy = kv.getItem(CHECKIN_LEGACY_KEY);
    if (legacy !== null) {
      const l = JSON.parse(legacy) as { done?: boolean };
      const migrated: CheckinState =
        l && l.done === true ? { v: 2, shows: [now], lastOutcome: 'dismissed', ratedAt: null } : emptyCheckin();
      saveCheckin(migrated, kv);
      kv.removeItem?.(CHECKIN_LEGACY_KEY);
      return migrated;
    }
  } catch {
    // corrupt data: start clean
  }
  return emptyCheckin();
};

export const lastShownAt = (state: CheckinState): number | null => (state.shows.length ? state.shows[state.shows.length - 1] : null);

/** It was just shown. Counts as a dismissal until the person chooses something. */
export const recordCheckinShown = (state: CheckinState, now: number): CheckinState => ({
  ...state,
  shows: [...state.shows.filter((t) => now - t <= KEEP_SHOWS_MS), now],
  lastOutcome: 'dismissed',
});

export const recordCheckinOutcome = (state: CheckinState, outcome: CheckinOutcome): CheckinState => ({ ...state, lastOutcome: outcome });

export interface RatedSignal {
  /** The device or the account says they rated (RatingState.hasRated, or the store page was opened through us). */
  rated: boolean;
  /** When the store page was opened through us, if it was. */
  storeOpenedAt: number | null;
}

/**
 * A member who has rated is treated like a '4-5 stars' answer: quiet for 180 days from when we learned it - not forever.
 * The date is the store-page time when we have it, else the first time we saw the flag (never moved later, so it expires).
 */
export const syncCheckinRated = (state: CheckinState, signal: RatedSignal, now: number): CheckinState => {
  if (!signal.rated) return state;
  const at = signal.storeOpenedAt ?? state.ratedAt ?? now;
  return at === state.ratedAt ? state : { ...state, ratedAt: at };
};

export interface EligibilityContext {
  /** Capacitor iOS/Android app. The web build has no store page to send people to, so it never asks. */
  native: boolean;
  /** When the happy-moment engine last asked the system for a review (ms), if ever. */
  lastNativeRequestAt: number | null;
  /** Defaults to CHECKIN_ENABLED; a parameter so the kill switch can be tested. */
  enabled?: boolean;
}

export interface CheckinDecision {
  eligible: boolean;
  reason: string;
}

const no = (reason: string): CheckinDecision => ({ eligible: false, reason });

export const checkinEligibility = (state: CheckinState, now: number, ctx: EligibilityContext): CheckinDecision => {
  if (!(ctx.enabled ?? CHECKIN_ENABLED)) return no('disabled');
  if (!ctx.native) return no('web');

  const yearAgo = now - 365 * DAY;
  if (state.shows.filter((t) => t > yearAgo).length >= CADENCE.maxShowsPerYear) return no('yearly_cap');

  const last = lastShownAt(state);
  if (last !== null) {
    if (now - last < CADENCE.minGapMs) return no('too_soon');
    const quiet = CADENCE.quietMs[state.lastOutcome ?? 'dismissed'];
    if (now - last < quiet) return no(`quiet_after_${state.lastOutcome ?? 'dismissed'}`);
  }

  if (state.ratedAt !== null && now - state.ratedAt < CADENCE.quietMs.store) return no('rated_recently');

  if (ctx.lastNativeRequestAt !== null && now - ctx.lastNativeRequestAt < CADENCE.crossGuardMs) return no('native_recent');

  return { eligible: true, reason: 'eligible' };
};

/** Is this swipe number (1-based, counted per session) one where the popup should be requested? */
export const isCheckinSwipe = (swipes: number): boolean =>
  swipes >= CHECKIN_AFTER_SWIPES && swipes <= GIVE_UP_AFTER && (swipes - CHECKIN_AFTER_SWIPES) % RETRY_EVERY === 0;

/** One more swipe happened this session: the new count, and whether the person is eligible AND this is a swipe to ask on. */
export const advanceCheckinSwipe = (swipes: number, eligible: () => boolean): { swipes: number; request: boolean } => {
  const next = swipes + 1;
  // `eligible` is only evaluated on the few swipes that could ask, so an ordinary swipe costs one comparison.
  return { swipes: next, request: isCheckinSwipe(next) && eligible() };
};
