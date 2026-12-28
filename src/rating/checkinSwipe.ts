/**
 * Called once per committed DripCheck swipe. Counts it (per app session) and, on the few swipes where the check-in may
 * be requested (the 5th, then every 3rd until about the 26th), asks the popup coordinator for it - if the cadence in
 * checkin.ts says this person may be asked at all. The coordinator decides WHEN it can appear (never while swiping, typing,
 * in a call...) and re-checks eligibility at that instant.
 */
import { requestPopup } from '@/popups/instance';
import { advanceCheckinSwipe } from './checkin';
import { isCheckinEligibleNow } from './checkinGate';
import { getRatingDecision } from './ratingGate';

export const CHECKIN_POPUP_ID = 'enjoying-checkin';

const SESSION_SWIPES_KEY = 'driplove_checkin_swipes';

const readSwipes = (): number => {
  try {
    const n = Number(sessionStorage.getItem(SESSION_SWIPES_KEY));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
};

let memorySwipes = 0; // the per-launch count when sessionStorage is blocked

/**
 * A match screen just closed: a natural first moment to ask "Are you enjoying DripLove?" - also for a new member who has not
 * swiped five times yet. Only when the check-in's cadence allows it, and only when the happy-moment engine is NOT about to ask
 * for a system review (the two never come close together). The coordinator still decides when it can appear.
 */
export const maybeRequestCheckinAfterMatch = (): void => {
  try {
    if (!isCheckinEligibleNow('match')) return;
    if (getRatingDecision('match_celebrated').ask) return; // the system review sheet takes this moment
    requestPopup(CHECKIN_POPUP_ID, 'match', { delayMs: 1500, ttlMs: 10 * 60_000 });
  } catch {
    // a nicety: never break the match screen
  }
};

export const noteCheckinSwipe = (): void => {
  try {
    const { swipes, request } = advanceCheckinSwipe(Math.max(readSwipes(), memorySwipes), isCheckinEligibleNow);
    memorySwipes = swipes;
    try {
      sessionStorage.setItem(SESSION_SWIPES_KEY, String(swipes));
    } catch {
      // blocked: memorySwipes still counts this launch
    }
    // Short delay: let the next card settle, then ask. ttl keeps a stale request from appearing minutes later.
    if (request) requestPopup(CHECKIN_POPUP_ID, 'swipes', { delayMs: 700, ttlMs: 3 * 60_000 });
  } catch {
    // the check-in is a nicety: never break a swipe
  }
};
