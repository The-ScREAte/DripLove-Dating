import { closePopup, openPremiumUnlocked } from '@/popups';

const SUCCESS_URL = '/payment-success?status=successful&payment_type=iap';

/** Forget that a purchase just finished (the next purchase must never be mistaken for a repeat of this one). */
export function clearPurchaseCompletedFlags(): void {
  try {
    localStorage.removeItem('driplove_google_iap_completed');
    localStorage.removeItem('driplove_google_iap_completed_ts');
    localStorage.removeItem('driplove_iap_completed');
    localStorage.removeItem('driplove_iap_completed_ts');
    localStorage.removeItem('driplove_iap_expected_plan');
  } catch {
    // ignore
  }
  if (typeof window !== 'undefined') {
    (window as unknown as { googleIapRedirecting?: boolean; iapPurchaseInitiated?: boolean }).googleIapRedirecting = false;
    (window as unknown as { iapPurchaseInitiated?: boolean }).iapPurchaseInitiated = false;
  }
}

/**
 * A store purchase was validated: show the one "what's unlocked" page. Normally it opens over the running app (no reload, no
 * second load when leaving it). Only when the app is not up to draw it (e.g. a purchase finishing at a cold start) does it
 * fall back to the full success page, which does the same thing.
 */
export function showPurchaseUnlocked(plan: 'silver' | 'gold' | null): void {
  try {
    if (openPremiumUnlocked(plan ?? 'silver')) return;
  } catch {
    // fall through to the page
  }
  window.location.href = SUCCESS_URL;
}

/**
 * The moment the store says "paid" (before our server has even been asked): open the progress page over the app, so there is
 * never a silent wait. The same page then turns into "what's unlocked" once the plan is on. Does nothing when the app cannot draw it.
 */
export function showPurchaseProgress(plan: 'silver' | 'gold' | null): void {
  try {
    openPremiumUnlocked(plan ?? 'silver');
  } catch {
    // progress is a courtesy: the success flow after validation still runs
  }
}

/** The purchase could not be confirmed (the error toast follows): take the progress page down. */
export function endPurchaseProgress(): void {
  try {
    closePopup('premium-unlocked', 'dismissed');
  } catch {
    // ignore
  }
}
