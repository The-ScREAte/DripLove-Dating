/**
 * The check-in ("Enjoying DripLove?", popup id 'enjoying-checkin') - pure decision logic plus a small persisted record of when
 * it was shown and what the person chose.
 *
 * What it is: at a calm or happy moment (a few swipes in, a match, a good chat, a great date) the person is asked
 * "Enjoying DripLove?". Yes -> the store's write-review page opens at once. No -> the short "What should we fix?" form,
 * which keeps a quiet link to the public store page (nobody is ever kept away from the store). It is dismissible. (Apple 5.6.1
 * wants the system API for prompts and Google asks for no opinion question before ITS card, so the system review sheet is only
 * ever requested by the separate happy-moment engine - ratingEngine.ts / RatingHost - never from here.)
 *
 * How often - the aim is to get ratings without nagging, so it asks LESS and less the more it has been ignored:
 *   Never said Yes
 *     - at most 3 asks in any rolling 7 days, at least 24 hours apart (48 hours after "Not now");
 *     - after every 3rd ask without a Yes it rests: 30 days after the 3rd, 90 days after the 6th and every later 3rd;
 *     - after a No it comes back only at a happy moment (a match, a good chat, a great date), never mid-swipe;
 *     - never more than 12 asks in any rolling 365 days.
 *   Said Yes (the store page was opened - we cannot know whether they posted, so we check twice)
 *     - one reminder 3 days after the Yes and one 10 days after it, at a calm moment;
 *     - then quiet for 120 days, after which the cycle starts again. A Yes on a reminder ends the reminders at once.
 *     - someone the device or account already says has rated is treated the same way, as if both reminders were used (quiet
 *       120 days from when we learned it).
 *   Always: never on the web, never when CHECKIN_ENABLED is false (the owner's kill switch), never within 14 days of a system
 *   review request from the happy-moment engine (CROSS_GUARD_MS, shared with ratingEngine.ts), one showing per app launch.
 * Everything below is pure (time and storage are passed in) so every rule is unit tested.
 */
import { CROSS_GUARD_MS, DAY } from './ratingEngine';

/** Kill switch: flip to false to stop the automatic check-in popup everywhere (the Account rating card stays). */
export const CHECKIN_ENABLED = true;

/**
 * The line under "Enjoying DripLove?": true = "Rate us to get prioritized." (the owner's choice); false = the neutral
 * "Your rating helps more people find love." One switch, one place. Note: Apple 5.6.1 and Google Play policy do not allow
 * offering anything in exchange for a rating, and there is no prioritisation feature behind this line today.
 */
export const RATING_PERK_LINE_ENABLED = true;

/** The popup is requested on the 5th swipe of a session once the person is eligible... */
export const CHECKIN_AFTER_SWIPES = 5;
/** ...and again every few swipes if it could not be shown (busy, offline...), then given up for the session. */
const RETRY_EVERY = 3;
const GIVE_UP_AFTER = 26;

export const CADENCE = {
  /** Never said Yes: at most this many asks in any rolling 7 days, at least a day apart (two days after "Not now"). */
  burstSize: 3,
  windowMs: 7 * DAY,
  minGapMs: 1 * DAY,
  dismissedGapMs: 2 * DAY,
  /** Rest after every 3rd ask without a Yes: after the 3rd, then after the 6th and later. */
  cooloffMs: [30 * DAY, 90 * DAY] as readonly number[],
  maxShowsPerYear: 12,
  /** Said Yes: reminders 3 and 10 days after it (at most 2), then quiet for 120 days. */
  rated: { reminderAfterMs: [3 * DAY, 10 * DAY] as readonly number[], maxReminders: 2, quietMs: 120 * DAY },
  /** Same window as the engine's guard against two review asks close together. */
  crossGuardMs: CROSS_GUARD_MS,
} as const;

export type CheckinOutcome = 'store' | 'feedback' | 'dismissed';

export interface CheckinState {
  v: 3;
  /** When it was shown (ms), oldest first; kept 400 days. */
  shows: number[];
  /** What the person did the last time. Set to 'dismissed' the moment it is shown, so closing the app mid-way counts as a dismissal. */
  lastOutcome: CheckinOutcome | null;
  /** When they said Yes (the store page opened), or when we learned from the device/account that they had rated. null = not in a "rated" phase. */
  ratedAt: number | null;
  /** Asks shown since the Yes (2 = both reminders used: quiet for 120 days after the last one). */
  remindersAfterYes: number;
  /** Asks before this time belong to an earlier cycle (a new cycle starts after the 120 quiet days). */
  cycleFloor: number;
  /** The undated "already rated" flag was learned once (so it is not learned again after a new cycle begins). */
  flagLearned: boolean;
}

export const CHECKIN_STORAGE_KEY = 'driplove_checkin_v2';
/** The old record: { swipes, done }. Migrated once, then removed. */
export const CHECKIN_LEGACY_KEY = 'driplove_checkin_v1';

export const emptyCheckin = (): CheckinState => ({ v: 3, shows: [], lastOutcome: null, ratedAt: null, remindersAfterYes: 0, cycleFloor: 0, flagLearned: false });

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
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Reads any stored shape (v2 or v3, even damaged) into a v3 record. */
const clean = (p: Partial<CheckinState> & { v?: number }, now: number): CheckinState => {
  const shows = Array.isArray(p.shows)
    ? p.shows.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && now - t <= KEEP_SHOWS_MS).sort((a, b) => a - b)
    : [];
  const lastOutcome = OUTCOMES.includes(p.lastOutcome as CheckinOutcome) ? (p.lastOutcome as CheckinOutcome) : null;
  const ratedAtRaw = typeof p.ratedAt === 'number' && Number.isFinite(p.ratedAt) ? p.ratedAt : null;
  if (p.v === 3) {
    return {
      v: 3,
      shows,
      lastOutcome,
      ratedAt: ratedAtRaw,
      remindersAfterYes: Math.min(CADENCE.rated.maxReminders, Math.max(0, Math.floor(num(p.remindersAfterYes, 0)))),
      cycleFloor: Math.max(0, num(p.cycleFloor, 0)),
      flagLearned: p.flagLearned === true,
    };
  }
  // v2 -> v3: a known "rated" date meant both reminders are spent (quiet from then); a last answer of Yes at the last showing
  // starts the reminder phase there.
  const last = shows.length ? shows[shows.length - 1] : null;
  if (ratedAtRaw !== null) {
    return { v: 3, shows, lastOutcome, ratedAt: ratedAtRaw, remindersAfterYes: CADENCE.rated.maxReminders, cycleFloor: 0, flagLearned: true };
  }
  if (lastOutcome === 'store' && last !== null) {
    return { v: 3, shows, lastOutcome, ratedAt: last, remindersAfterYes: 0, cycleFloor: 0, flagLearned: false };
  }
  return { v: 3, shows, lastOutcome, ratedAt: null, remindersAfterYes: 0, cycleFloor: 0, flagLearned: false };
};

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
    // One-time migration from v1: { done: true } meant "it was shown once, outcome unknown" -> a dismissal as of now.
    const legacy = kv.getItem(CHECKIN_LEGACY_KEY);
    if (legacy !== null) {
      const l = JSON.parse(legacy) as { done?: boolean };
      const migrated: CheckinState = l && l.done === true ? { ...emptyCheckin(), shows: [now], lastOutcome: 'dismissed' } : emptyCheckin();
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

/** The "rated" phase is over once both reminders were used and the 120 quiet days have passed: a new cycle may start. */
const ratedQuietEnd = (state: CheckinState): number | null =>
  state.ratedAt === null ? null : Math.max(state.ratedAt, lastShownAt(state) ?? 0) + CADENCE.rated.quietMs;

const ratedPhaseOver = (state: CheckinState, now: number): boolean => {
  const end = ratedQuietEnd(state);
  return end !== null && state.remindersAfterYes >= CADENCE.rated.maxReminders && now >= end;
};

/** It was just shown. Counts as a dismissal until the person chooses something. */
export const recordCheckinShown = (state: CheckinState, now: number): CheckinState => {
  const shows = [...state.shows.filter((t) => now - t <= KEEP_SHOWS_MS), now];
  let next: CheckinState = { ...state, shows, lastOutcome: 'dismissed' };
  if (state.ratedAt !== null) {
    next = ratedPhaseOver(state, now)
      ? { ...next, ratedAt: null, remindersAfterYes: 0, cycleFloor: now } // a new cycle begins with this ask
      : { ...next, remindersAfterYes: Math.min(CADENCE.rated.maxReminders, state.remindersAfterYes + 1) }; // a reminder
  }
  return next;
};

export const recordCheckinOutcome = (state: CheckinState, outcome: CheckinOutcome): CheckinState => {
  if (outcome !== 'store') return { ...state, lastOutcome: outcome };
  const last = lastShownAt(state);
  if (state.ratedAt !== null) {
    // a Yes on a reminder: they went to the store again - the reminders end here (quiet for 120 days from this ask)
    return { ...state, lastOutcome: outcome, remindersAfterYes: CADENCE.rated.maxReminders };
  }
  return { ...state, lastOutcome: outcome, ratedAt: last ?? Date.now(), remindersAfterYes: 0 };
};

export interface RatedSignal {
  /** The device or the account says they rated (RatingState.hasRated, or the store page was opened through us). */
  rated: boolean;
  /** When the store page was opened through us, if it was. */
  storeOpenedAt: number | null;
}

/**
 * A member the device or account already says has rated is treated like a Yes whose reminders are used up: quiet for 120 days
 * from when we learned it - not forever. A dated signal (the store page opened through us) is learned once, if it is newer
 * than the current cycle; the undated flag (an older "Yes", or the account saying so from another phone) is learned once ever.
 */
export const syncCheckinRated = (state: CheckinState, signal: RatedSignal, now: number): CheckinState => {
  if (!signal.rated || state.ratedAt !== null) return state;
  const spent = CADENCE.rated.maxReminders;
  if (signal.storeOpenedAt !== null) {
    if (signal.storeOpenedAt <= state.cycleFloor) return state;
    return { ...state, ratedAt: signal.storeOpenedAt, remindersAfterYes: spent };
  }
  if (state.flagLearned) return state;
  return { ...state, ratedAt: now, remindersAfterYes: spent, flagLearned: true };
};

export interface EligibilityContext {
  /** Capacitor iOS/Android app. The web build has no store page to send people to, so it never asks. */
  native: boolean;
  /** When the happy-moment engine last asked the system for a review (ms), if ever. */
  lastNativeRequestAt: number | null;
  /** Defaults to CHECKIN_ENABLED; a parameter so the kill switch can be tested. */
  enabled?: boolean;
  /** What is asking: 'swipes' (a few swipes in) or a happy moment ('match', 'moment', 'great_date'). */
  trigger?: CheckinTrigger;
}

export type CheckinTrigger = 'swipes' | 'match' | 'moment' | 'great_date';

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
  const over = ratedPhaseOver(state, now);

  if (state.ratedAt !== null && !over) {
    // Said Yes: two reminders (3 and 10 days after it), then quiet for 120 days.
    if (state.remindersAfterYes >= CADENCE.rated.maxReminders) return no('rated_quiet');
    if (now < state.ratedAt + CADENCE.rated.reminderAfterMs[state.remindersAfterYes]) return no('rated_reminder_not_due');
    if (last !== null && now - last < CADENCE.minGapMs) return no('too_soon');
  } else {
    // Never said Yes (or a new cycle): 3 asks a week, resting after every 3rd, asked less and less.
    const floor = over ? (ratedQuietEnd(state) as number) : state.cycleFloor;
    const asks = state.shows.filter((t) => t >= floor);
    if (last !== null) {
      const gap = state.lastOutcome === 'dismissed' ? CADENCE.dismissedGapMs : CADENCE.minGapMs;
      if (now - last < gap) return no('too_soon');
    }
    const n = asks.length;
    if (n > 0 && n % CADENCE.burstSize === 0) {
      const rest = CADENCE.cooloffMs[Math.min(n / CADENCE.burstSize, CADENCE.cooloffMs.length) - 1];
      if (now - asks[n - 1] < rest) return no('cooling_off');
    }
    if (asks.filter((t) => now - t < CADENCE.windowMs).length >= CADENCE.burstSize) return no('weekly_cap');
  }

  if (ctx.lastNativeRequestAt !== null && now - ctx.lastNativeRequestAt < CADENCE.crossGuardMs) return no('native_recent');

  // Someone who said No is asked again only when things are going well (a match, a good chat, a great date) - not mid-swipe.
  if (state.lastOutcome === 'feedback' && (ctx.trigger ?? 'swipes') === 'swipes') return no('waiting_for_happy_moment');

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
