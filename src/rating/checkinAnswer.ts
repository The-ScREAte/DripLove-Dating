/**
 * What an answer to "Are you enjoying DripLove?" does (the check-in popup, src/rating/EnjoyingCheckin.tsx). Pure orchestration
 * with injected effects, so every path is unit tested.
 *
 *   Yes            -> the store's review page opens straight away (App Store "Write a Review" / Google Play), no second
 *                     question. It is the person's own tap, so it always opens.
 *   No             -> straight to the short "What should we fix?" form (closing it is fine). It keeps a quiet "review it
 *                     publicly" link (the store is never hidden from anyone: Google Play policy and consumer law). The card
 *                     comes back 14+ days later at the next happy moment (checkin.ts); the system review prompt stays away
 *                     30 days (a 'not_enjoying' negative).
 *
 * No reward is offered and nothing here is the system review sheet.
 */
import type { CheckinOutcome } from './checkin';
import type { RatingEventName } from './ratingAnalytics';
import type { NegativeType } from './ratingEngine';

export interface AnswerDeps {
  track: (name: RatingEventName, props?: Record<string, unknown>) => void;
  markOutcome: (outcome: CheckinOutcome) => void;
  recordNegative: (type: NegativeType) => void;
}

export type AnswerStep = 'rate' | 'why';

export const answerEnjoying = (answer: 'yes' | 'no', deps: AnswerDeps, variant: string = 'default'): AnswerStep => {
  if (answer === 'yes') {
    deps.track('checkin_yes', { variant });
    return 'rate';
  }
  deps.track('checkin_no', { variant });
  deps.markOutcome('feedback'); // asked again 14+ days later, at a happy moment
  deps.recordNegative('not_enjoying'); // the system review prompt stays away 30 days
  return 'why';
};

export interface RateDeps {
  /** Opens the store's write-review page (rateOnStore tracks store_page_opened / store_page_failed itself). */
  openStore: () => Promise<boolean>;
  markOutcome: (outcome: CheckinOutcome) => void;
  storeFailed: () => void;
}

export const rateNow = async (deps: RateDeps): Promise<'store' | 'store_failed'> => {
  // deps.openStore() is called before this function's first await: the store hand-over starts in the caller's tick.
  const opened = await deps.openStore();
  if (!opened) {
    deps.storeFailed();
    return 'store_failed';
  }
  deps.markOutcome('store');
  return 'store';
};

/**
 * The Yes tap. ORDER MATTERS for speed: the store is asked to open FIRST (synchronously, in the tap's own tick); only then
 * the bookkeeping (analytics, the card closing). Resolves once the store call has answered.
 */
export const handleYes = (deps: AnswerDeps & RateDeps & { close: () => void }, variant: string = 'default'): Promise<'store' | 'store_failed'> => {
  const opening = rateNow(deps);
  answerEnjoying('yes', deps, variant);
  deps.close();
  return opening;
};
