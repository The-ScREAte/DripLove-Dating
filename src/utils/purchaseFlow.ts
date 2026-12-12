import { closePopup, openPremiumUnlocked } from '@/popups';

const SUCCESS_URL = '/payment-success?status=successful&payment_type=iap';

/** Our server confirmed the purchase (sent just before the "what's unlocked" page is asked to open). */
export const PREMIUM_CONFIRMED_EVENT = 'driplove:premium-confirmed';
/** A purchase attempt ended (confirmed or not): the Premium page's button must not stay on "Processing...". */
export const PURCHASE_SETTLED_EVENT = 'driplove:purchase-settled';
/** The member asked to check again ("Check access again"): purchases still waiting for confirmation are asked about again. */
export const PURCHASE_RECHECK_EVENT = 'driplove:purchase-recheck';

/** When our server last confirmed a purchase in this session (0 = not since the last progress page opened). */
let confirmedAt = 0;

export const getPurchaseConfirmedAt = (): number => confirmedAt;

const emit = (name: string): void => {
  try {
    window.dispatchEvent(new Event(name));
  } catch {
    // no window events here (tests / very old WebView): listeners simply are not told
  }
};

/** Tells the Premium page a purchase attempt is over (whatever the result). */
export const notifyPurchaseSettled = (): void => emit(PURCHASE_SETTLED_EVENT);

/** Asks every purchase still waiting for confirmation to be checked with the server again. */
export const requestPurchaseRecheck = (): void => emit(PURCHASE_RECHECK_EVENT);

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
 * The confirmation is announced first, so a progress page that is already open knows the server has the purchase.
 */
export function showPurchaseUnlocked(plan: 'silver' | 'gold' | null): void {
  confirmedAt = Date.now();
  emit(PREMIUM_CONFIRMED_EVENT);
  try {
    if (openPremiumUnlocked(plan ?? 'silver')) return;
  } catch {
    // fall through to the page
  }
  window.location.href = SUCCESS_URL;
}

/**
 * The moment the store says "paid" (before our server has even been asked): open the progress page over the app, so there is
 * never a silent wait. The same page then turns into "what's unlocked" once the plan is on. Returns whether the page opened
 * (false when the app cannot draw it: the caller then says so with a message instead).
 */
export function showPurchaseProgress(plan: 'silver' | 'gold' | null): boolean {
  confirmedAt = 0;
  try {
    return openPremiumUnlocked(plan ?? 'silver');
  } catch {
    // progress is a courtesy: the success flow after validation still runs
    return false;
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
