/**
 * Called once per committed DripCheck swipe. Counts it (per app session) and, on the few swipes where the star check-in may
 * be requested (the 5th, then every 3rd until about the 26th), asks the popup coordinator for it - if the cadence in
 * checkin.ts says this person may be asked at all. The coordinator decides WHEN it can appear (never while swiping, typing,
 * in a call...) and re-checks eligibility at that instant.
 */
import { requestPopup } from '@/popups/instance';
import { advanceCheckinSwipe } from './checkin';
import { isCheckinEligibleNow } from './checkinGate';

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
