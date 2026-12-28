/**
 * After a member says their date / call went Great: the moment to ask for a rating, in the store-safe way.
 *
 *  1. The system review sheet (Apple / Google in-app review) when the happy-moment engine allows it: one tap, never leaves
 *     the app, no question of ours in front of it (Apple 5.6.1, Google Play in-app review policy). RatingHost queues it
 *     as soon as the moment is recorded; it appears once the follow-up sheet has closed.
 *  2. Otherwise, if the star check-in's cadence allows it: "How well is DripLove looking after you?" right inside the
 *     follow-up flow. 4-5 stars open the store's review page, 1-3 a private feedback form that still offers the store.
 *  3. Otherwise nothing: the caps (system sheet 3 a year / 45 days apart, check-in 3 a year / 30 days apart, 14 days
 *     between the two) keep happy members from being nagged.
 */
import { recordRatingMoment } from '@/rating/ratingMoments';
import { getRatingDecision } from '@/rating/ratingGate';
import { isCheckinEligibleNow } from '@/rating/checkinGate';

export type RateAfterGreat = 'store_prompt' | 'care_checkin' | 'none';

export interface RateDeps {
  record: (type: 'date_went_great') => void;
  systemPromptAllowed: () => boolean;
  checkinAllowed: () => boolean;
}

const realDeps: RateDeps = {
  record: (type) => recordRatingMoment(type),
  systemPromptAllowed: () => getRatingDecision('date_went_great').ask,
  checkinAllowed: () => isCheckinEligibleNow('great_date'),
};

/** Records the happy moment and says which ask (if any) follows. `offerCheckin` false = only the system sheet may follow. */
export function rateAfterGreatDate(offerCheckin = true, deps: RateDeps = realDeps): RateAfterGreat {
  deps.record('date_went_great'); // RatingHost hears this and queues the system sheet when allowed
  if (deps.systemPromptAllowed()) return 'store_prompt';
  if (offerCheckin && deps.checkinAllowed()) return 'care_checkin';
  return 'none';
}
