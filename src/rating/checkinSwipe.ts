/**
 * Called once per committed DripCheck swipe. Counts it and, at the right swipe, asks the popup coordinator for the
 * "Are you enjoying DripLove?" check-in (it decides WHEN: never while swiping, typing, in a call...).
 */
import { requestPopup } from '@/popups/instance';
import { advanceCheckin, loadCheckin, saveCheckin } from './checkin';
import { hasUserRated } from './ratingEngine';
import { loadRatingState } from './ratingStore';
import { isNativeApp } from './nativeReview';

export const CHECKIN_POPUP_ID = 'enjoying-checkin';

export const noteCheckinSwipe = (): void => {
  try {
    const { state, request } = advanceCheckin(loadCheckin(), {
      native: isNativeApp(),
      rated: hasUserRated(loadRatingState()),
    });
    saveCheckin(state);
    // Short delay: let the next card settle, then ask. ttl keeps a stale request from appearing minutes later.
    if (request) requestPopup(CHECKIN_POPUP_ID, 'swipes', { delayMs: 700, ttlMs: 3 * 60_000 });
  } catch {
    // the check-in is a nicety: never break a swipe
  }
};
