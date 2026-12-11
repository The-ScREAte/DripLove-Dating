/**
 * What a star choice does. 4 or 5 stars -> the store's write-review page (user-initiated, so it always opens); 1, 2 or 3 stars ->
 * the private "what could be better?" form, which also offers the public store page, so nobody is ever kept away from it.
 * Pure orchestration with injected effects (the components pass the real ones), so the routing is unit tested.
 *
 * Compliance in one line: the stars are the person's own rating of the app and route to the store's review page; there is no
 * reward, no fake review UI and no gate on the store - Apple 5.6.1 / Google Play in-app review guidance (see checkin.ts).
 */
import type { CheckinOutcome } from './checkin';
import type { RatingEventName } from './ratingAnalytics';

export type StarWhere = 'checkin' | 'account';

/** "Above 3 stars" is the owner's rule for who is sent to the store. */
export const STORE_MIN_STARS = 4;
/** How long the warm "Thank you!" shows before the store opens (the check-in popup only). */
export const STAR_THANKS_MS = 600;

export const routeForStars = (stars: number): 'store' | 'feedback' => (stars >= STORE_MIN_STARS ? 'store' : 'feedback');

export const clampStars = (n: number): number => Math.min(5, Math.max(1, Math.round(n)));

export interface StarChoiceDeps {
  where: StarWhere;
  track: (name: RatingEventName, props?: Record<string, unknown>) => void;
  /** Remember what the person did, for the check-in cadence (the Account card passes a no-op). */
  markOutcome: (outcome: CheckinOutcome) => void;
  /** Opens the store's write-review page; false if nothing could be opened. */
  openStore: () => Promise<boolean>;
  wait: (ms: number) => Promise<void>;
  /** Show the brief thank-you state (4-5 stars, before the store opens). */
  showThanks: () => void;
  /** Open the private feedback step (1-3 stars). */
  showFeedback: (stars: number) => void;
  /** The store page could not be opened: tell the person calmly. */
  storeFailed: () => void;
  /** 0 for the Account card (it flips to its thank-you row by itself). */
  thanksMs?: number;
}

export type StarChoiceResult = 'store' | 'feedback' | 'store_failed';

export const runStarChoice = async (rawStars: number, deps: StarChoiceDeps): Promise<StarChoiceResult> => {
  const stars = clampStars(rawStars);
  deps.track('stars_selected', { stars, where: deps.where });

  if (routeForStars(stars) === 'feedback') {
    deps.markOutcome('feedback');
    deps.showFeedback(stars);
    return 'feedback';
  }

  const thanksMs = deps.thanksMs ?? STAR_THANKS_MS;
  if (thanksMs > 0) {
    deps.showThanks();
    await deps.wait(thanksMs);
  }
  const opened = await deps.openStore();
  if (!opened) {
    deps.storeFailed();
    return 'store_failed';
  }
  deps.markOutcome('store');
  return 'store';
};

/** The quiet "Prefer to review it publicly?" link inside the feedback form. */
export const openPublicReview = async (
  deps: Pick<StarChoiceDeps, 'track' | 'markOutcome' | 'openStore' | 'storeFailed'> & { where: StarWhere }
): Promise<boolean> => {
  deps.track('public_review_opened', { where: deps.where });
  const opened = await deps.openStore();
  if (!opened) {
    deps.storeFailed();
    return false;
  }
  deps.markOutcome('store');
  return true;
};
