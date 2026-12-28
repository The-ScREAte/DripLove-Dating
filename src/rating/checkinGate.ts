/**
 * The check-in's storage glue: reads the persisted records, asks the pure cadence (checkin.ts) whether the person may be
 * asked now, and records what happened. Used by the swipe counter (when to REQUEST the popup), by the popup coordinator (is it
 * STILL a good idea at the moment it would appear) and by the popup itself (record the showing and the choice).
 */
import {
  checkinEligibility,
  loadCheckin,
  recordCheckinOutcome,
  recordCheckinShown,
  saveCheckin,
  syncCheckinRated,
  type CheckinDecision,
  type CheckinOutcome,
  type CheckinState,
  type CheckinTrigger,
} from './checkin';
import { isNativeApp } from './nativeReview';
import { loadRatingState } from './ratingStore';

export const getCheckinDecision = (now: number = Date.now(), trigger?: CheckinTrigger): CheckinDecision => {
  const rating = loadRatingState(now);
  const stored = loadCheckin(undefined, now);
  // Learn from the device / account that the person has rated, once (kept so the 120 quiet days run from then).
  const synced = syncCheckinRated(
    stored,
    { rated: rating.hasRated || rating.storeOpenedAt !== null, storeOpenedAt: rating.storeOpenedAt },
    now
  );
  if (synced !== stored) saveCheckin(synced);
  return checkinEligibility(synced, now, {
    native: isNativeApp(),
    lastNativeRequestAt: rating.requests.length ? Math.max(...rating.requests) : null,
    trigger,
  });
};

export const isCheckinEligibleNow = (trigger?: CheckinTrigger): boolean => getCheckinDecision(Date.now(), trigger).eligible;

const mutate = (fn: (s: CheckinState) => CheckinState): void => {
  saveCheckin(fn(loadCheckin()));
};

/** The popup appeared: remember when (it counts as a dismissal until the person chooses something). */
export const markCheckinShown = (now: number = Date.now()): void => mutate((s) => recordCheckinShown(s, now));

/** The person chose: 'store' (Rate DripLove, or the public link), 'feedback' (Not really) - anything else stays a dismissal. */
export const markCheckinOutcome = (outcome: CheckinOutcome): void => mutate((s) => recordCheckinOutcome(s, outcome));
