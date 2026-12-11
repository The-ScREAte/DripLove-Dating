/**
 * The star check-in's storage glue: reads the persisted records, asks the pure cadence (checkin.ts) whether the person may be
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
} from './checkin';
import { isNativeApp } from './nativeReview';
import { loadRatingState } from './ratingStore';

export const getCheckinDecision = (now: number = Date.now()): CheckinDecision => {
  const rating = loadRatingState(now);
  const stored = loadCheckin(undefined, now);
  // Learn from the device / account that the person has rated, once (kept so the 180 quiet days run from then).
  const synced = syncCheckinRated(
    stored,
    { rated: rating.hasRated || rating.storeOpenedAt !== null, storeOpenedAt: rating.storeOpenedAt },
    now
  );
  if (synced !== stored) saveCheckin(synced);
  return checkinEligibility(synced, now, {
    native: isNativeApp(),
    lastNativeRequestAt: rating.requests.length ? Math.max(...rating.requests) : null,
  });
};

export const isCheckinEligibleNow = (): boolean => getCheckinDecision().eligible;

const mutate = (fn: (s: CheckinState) => CheckinState): void => {
  saveCheckin(fn(loadCheckin()));
};

/** The popup appeared: remember when (it counts as a dismissal until the person chooses something). */
export const markCheckinShown = (now: number = Date.now()): void => mutate((s) => recordCheckinShown(s, now));

/** The person chose: 'store' (4-5 stars, or the public link), 'feedback' (1-3 stars) - anything else stays a dismissal. */
export const markCheckinOutcome = (outcome: CheckinOutcome): void => mutate((s) => recordCheckinOutcome(s, outcome));
