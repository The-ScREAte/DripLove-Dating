import 'cordova-plugin-purchase';
import { Capacitor } from '@capacitor/core';
import { selectPurchasableProduct } from '@/utils/iapOfferInfo';
import { toast } from '@/hooks/use-toast';
import { isTransientInvokeError, withTransientRetry } from '@/utils/iapRetry';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import { PURCHASE_RECHECK_EVENT, endPurchaseProgress, notifyPurchaseSettled, showPurchaseProgress, showPurchaseUnlocked } from '@/utils/purchaseFlow';
import { clearExpectedPlan, writeExpectedPlan } from '@/utils/premiumActivation';
import { DEFAULT_PERIOD, DEFAULT_PLAN_ID, allProductIds, periodForProductId, planForProductId, planProductIds, type PremiumPeriod, type PremiumPlanId } from '@/constants/premiumPlans';

type GoogleValidation = { valid?: boolean; active?: boolean; definitive?: boolean; error?: string } | null | undefined;

const isAlreadyLinked = (validation: GoogleValidation): boolean =>
  typeof validation?.error === 'string' && validation.error.toLowerCase().includes('already linked');

// Whether a purchase may be finished (acknowledged) after asking our validator. Only when the answer is settled: Google
// confirmed it (Premium on, or Google says it is no longer active), Google said definitively that the token is not a
// subscription of ours, or it already grants Premium on another account. Anything else (network, 5xx, Google
// unavailable, not signed in, an unexpected answer) keeps it unacknowledged: the store redelivers it on the next launch,
// and Google refunds it by itself after 3 days if it never succeeds - better than charging without Premium.
function mayFinishAfterValidation(validationError: unknown, validation: GoogleValidation): boolean {
  if (validationError) return false;
  if (validation?.valid === true) return true;
  if (validation?.definitive === true) return true;
  return isAlreadyLinked(validation);
}

// Tell the user what happened instead of failing silently. A transient failure (network/5xx) means the user WAS
// charged but our server (or Google) was unreachable: the purchase stays pending and Premium activates by itself later.
function reportGoogleValidationFailure(validationError: unknown, validation: GoogleValidation): void {
  if (!!validationError && isTransientInvokeError(validationError)) {
    toast({
      title: 'Your purchase is safe',
      description: "We couldn't reach our server. Premium will switch on by itself once you're back online, or tap \"Restore\" on the Premium screen.",
    });
    return;
  }
  if (isAlreadyLinked(validation)) {
    toast({
      title: 'Linked to another account',
      description: 'The Google account on this phone already pays for a different DripLove account. To subscribe here, use another Google account, or contact support.',
    });
  } else {
    toast({
      title: "Couldn't confirm your purchase yet",
      description: 'If you were charged, tap "Restore" on the Premium screen in a moment, or contact support.',
    });
  }
}

// A purchase Google has but our server has not confirmed yet is never called a failure: the progress page says "Updating your
// access..." and the purchase stays unacknowledged. Only when there is no page to say so does the member get this one message.
function reportGooglePurchasePending(validationError: unknown): void {
  if (!!validationError && isTransientInvokeError(validationError)) {
    toast({
      title: 'Your purchase is safe',
      description: "We couldn't reach our server. Premium will switch on by itself once you're back online, or tap \"Restore\" on the Premium screen.",
    });
    return;
  }
  toast({
    title: 'Your payment went through',
    description: "Premium is switching on. Don't pay again - if it isn't on in a minute, tap Restore on the Premium screen.",
  });
}

/** One more look at an answer that is not settled, after the server has had a moment (Google's side can lag a purchase by seconds). */
const GOOGLE_RECHECK_DELAY_MS = 3000;

const noopLog = (..._args: unknown[]) => {};

// TypeScript declaration for window.store
declare global {
  interface Window {
    googleIapInitialized?: boolean;
    googleIapInitializationFailed?: boolean;
    /**
     * Tracks whether an IAP flow was explicitly initiated by the user.
     * - 'purchase' => user tapped "Upgrade" and started checkout
     * - 'restore'  => user tapped "Restore purchases"
     */
    googleIapFlow?: 'purchase' | 'restore';

    /** Legacy boolean kept for backwards-compat with existing code paths */
    googleIapPurchaseInitiated?: boolean;

    googleIapRedirecting?: boolean; // Prevent duplicate redirects
    googleIapValidationInProgress?: boolean; // Prevent duplicate validations
  }
}

// Google Play product IDs - MUST match exactly what's in Google Play Console
// Every plan we sell (monthly + annual); the ids live in constants/premiumPlans.ts.
const GOOGLE_PRODUCT_IDS = allProductIds('android');

export const isAndroid = () => {
  return Capacitor.getPlatform() === 'android';
};

function tryParseJson(input: unknown): any | null {
  if (typeof input !== 'string') return null;
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function extractPurchaseTokenFromAny(obj: any): string | null {
  if (!obj) return null;

  const direct =
    obj.purchaseToken ||
    obj?.nativePurchase?.purchaseToken ||
    obj?.receipt?.purchaseToken ||
    obj?.payload?.purchaseToken;

  if (typeof direct === 'string' && direct.length > 0) return direct;

  if (typeof obj.receipt === 'string') {
    const parsed = tryParseJson(obj.receipt);
    if (parsed?.purchaseToken && typeof parsed.purchaseToken === 'string') return parsed.purchaseToken;
  }

  if (typeof obj.payload === 'string') {
    const parsed = tryParseJson(obj.payload);
    if (parsed?.purchaseToken && typeof parsed.purchaseToken === 'string') return parsed.purchaseToken;
  }

  return null;
}

function getStoredIapUserId(): string | null {
  try {
    const storedUserId = localStorage.getItem('driplove_iap_user_id');
    return storedUserId && storedUserId.length > 0 ? storedUserId : null;
  } catch {
    return null;
  }
}

function markGoogleIapPending() {
  try {
    localStorage.setItem('driplove_google_iap_pending', '1');
    localStorage.setItem('driplove_google_iap_pending_ts', String(Date.now()));
  } catch {
    // ignore
  }
}

function clearGoogleIapPending() {
  try {
    localStorage.removeItem('driplove_google_iap_pending');
    localStorage.removeItem('driplove_google_iap_pending_ts');
  } catch {
    // ignore
  }
}

/**
 * Clear all IAP-related localStorage flags. 
 * MUST be called on user logout to prevent IAP state leaking to next logged-in user.
 */
export function clearAllIapState() {
  try {
    // Google IAP flags
    localStorage.removeItem('driplove_iap_user_id');
    localStorage.removeItem('driplove_google_iap_pending');
    localStorage.removeItem('driplove_google_iap_pending_ts');
    localStorage.removeItem('driplove_google_iap_completed');
    localStorage.removeItem('driplove_google_iap_completed_ts');

    // iOS IAP flags (from iap.ts)
    localStorage.removeItem('driplove_iap_completed');
    localStorage.removeItem('driplove_iap_completed_ts');

    // Clear window flags
    if (typeof window !== 'undefined') {
      window.googleIapFlow = undefined;
      window.googleIapPurchaseInitiated = false;
      window.googleIapRedirecting = false;
      window.googleIapValidationInProgress = false;
      window.iapPurchaseInitiated = false;
    }
  } catch (error) {
    console.error('[IAP] Error clearing IAP state:', error);
  }
}

// Check if we're already on the payment success page (prevents redirect loops)
function isOnPaymentSuccessPage(): boolean {
  try {
    return window.location.pathname === '/payment-success';
  } catch {
    return false;
  }
}

// Mark that we've completed a payment successfully (prevents re-redirect on page reload)
function markPaymentCompleted() {
  try {
    localStorage.setItem('driplove_google_iap_completed', '1');
    localStorage.setItem('driplove_google_iap_completed_ts', String(Date.now()));
  } catch {
    // ignore
  }
}

// Check if payment was recently completed (within 5 minutes)
function wasPaymentRecentlyCompleted(): boolean {
  try {
    const completed = localStorage.getItem('driplove_google_iap_completed');
    const ts = localStorage.getItem('driplove_google_iap_completed_ts');
    if (completed === '1' && ts) {
      const elapsed = Date.now() - Number(ts);
      // Consider completed if within 5 minutes
      return elapsed < 5 * 60 * 1000;
    }
  } catch {
    // ignore
  }
  return false;
}

// Clear payment completed flag (call when starting a new purchase)
function clearPaymentCompleted() {
  try {
    localStorage.removeItem('driplove_google_iap_completed');
    localStorage.removeItem('driplove_google_iap_completed_ts');
  } catch {
    // ignore
  }
}

// True while a checkout started here less than 15 minutes ago (survives the WebView reloading behind the Google Play UI). This only
// decides whether the member is shown the progress page: validating an unacknowledged purchase does NOT depend on it. The
// approved handler below validates every unacknowledged purchase silently on every launch, for as long as Google keeps it
// (Google refunds a purchase left unacknowledged after 3 days), so a purchase never waits on this window.
function hasRecentPendingPurchase(): boolean {
  try {
    const pending = localStorage.getItem('driplove_google_iap_pending') === '1';
    const tsRaw = localStorage.getItem('driplove_google_iap_pending_ts');
    const ts = tsRaw ? Number(tsRaw) : 0;
    const isRecent = pending && Number.isFinite(ts) && ts > 0 && Date.now() - ts < 15 * 60 * 1000;
    // Auto-clear stale pending state
    if (pending && !isRecent) clearGoogleIapPending();
    return isRecent;
  } catch {
    return false;
  }
}

function googlePurchaseTokenOf(t: any): string | null {
  const token = t?.parentReceipt?.purchaseToken || t?.nativePurchase?.purchaseToken || extractPurchaseTokenFromAny(t);
  return typeof token === 'string' && token.length > 0 ? token : null;
}

// The plugin can report the same purchase as approved more than once (every receipt refresh): each token is validated,
// and acknowledged, by one run at a time.
const googleTokensInFlight = new Set<string>();
/** Approved purchases our server has not confirmed yet, by token: asked about again on "Check access again". */
const googleAwaiting = new Map<string, { t: Parameters<typeof validateApprovedGooglePurchase>[0]; productId: string }>();

/**
 * Validates one approved, not yet acknowledged Google Play purchase with our server, and acknowledges (finishes) it only
 * once that answer is settled (see mayFinishAfterValidation). `interactive`: the member is waiting on the paywall, so
 * failures are shown and success goes to the success page; otherwise it runs silently (e.g. a purchase redelivered on a
 * later launch, after the 15-minute pending window).
 */
async function validateApprovedGooglePurchase(t: any, productId: string, interactive: boolean): Promise<void> {
  const purchaseToken = googlePurchaseTokenOf(t);
  if (!purchaseToken) {
    console.error('[Google IAP] Approved purchase without a purchaseToken; leaving it unacknowledged', { productId });
    return;
  }
  if (googleTokensInFlight.has(purchaseToken)) return;
  googleTokensInFlight.add(purchaseToken);
  let progressOpen = false;
  if (interactive) {
    window.googleIapValidationInProgress = true;
    progressOpen = showPurchaseProgress(planForProductId(productId) ?? null); // progress at once, before our server is asked
  }
  let shouldFinish = false;

  try {
    const { supabase } = await import('@/integrations/supabase/client');

    // Only allow activation for the CURRENT authenticated user.
    // (This prevents a device-level Google subscription from upgrading arbitrary app accounts.)
    // The stored session is enough (the server checks the same token); getUser() was an extra network round trip before validation.
    const { data: sessionData } = (await supabase.auth.getSession?.()) ?? { data: { session: null } };
    const user = sessionData?.session?.user ?? (await supabase.auth.getUser()).data.user;
    const userId = user?.id || null;
    if (!userId) {
      if (interactive) endPurchaseProgress();
      // Left unacknowledged: validated once someone signs in (next launch) or taps Restore.
      console.warn('[Google IAP] Approved purchase while not authenticated; validating later');
      return;
    }
    // A purchase another account on this phone started is not this member's to claim.
    const purchaser = getStoredIapUserId();
    if (!interactive && purchaser && purchaser !== userId) {
      console.warn('[Google IAP] Approved purchase was started by another account; leaving it for that account');
      return;
    }

    const transactionId = (typeof t?.transactionId === 'string' && t.transactionId) || purchaseToken;
    noopLog('[Google IAP] Calling server validator (approved):', { productId, interactive });
    const ask = () => withTransientRetry(() => supabase.functions.invoke('google-iap-validator', {
      body: {
        receiptData: purchaseToken,
        productId,
        purchaseToken,
        transactionId,
        user_id: userId,
      },
    }));
    let { data: validation, error: validationError } = await ask();
    // Not settled and not "linked elsewhere": look once more after a moment before saying anything about it.
    if (!mayFinishAfterValidation(validationError, validation) && !isAlreadyLinked(validation)) {
      await new Promise((resolve) => setTimeout(resolve, GOOGLE_RECHECK_DELAY_MS));
      ({ data: validation, error: validationError } = await ask());
    }
    shouldFinish = mayFinishAfterValidation(validationError, validation);

    if (validationError || !validation?.valid || !validation?.active) {
      console.warn('[Google IAP] Server validation not confirmed (approved):', validationError || validation);
      if (isAlreadyLinked(validation)) {
        googleAwaiting.delete(purchaseToken);
        if (interactive) { endPurchaseProgress(); reportGoogleValidationFailure(validationError, validation); }
      } else if (!shouldFinish) {
        // Left unacknowledged and remembered: the progress page stays up ("Updating your access...") and a re-check
        // (button, next launch) asks again. Google refunds an unacknowledged purchase only after 3 days.
        googleAwaiting.set(purchaseToken, { t, productId });
        if (interactive && !progressOpen) reportGooglePurchasePending(validationError);
      } else if (interactive) {
        // Google said definitively that this is not a subscription of ours: nothing will ever confirm it.
        endPurchaseProgress();
        reportGoogleValidationFailure(validationError, validation);
      }
      return;
    }
    googleAwaiting.delete(purchaseToken);

    clearGoogleIapPending();
    try { localStorage.removeItem('driplove_iap_user_id'); } catch {}
    if (!interactive) return;

    // Show confirmation immediately; the shared success flow verifies the row and refreshes all screens.

    // Success: redirect to success page (only once)
    if (!window.googleIapRedirecting) {
      window.googleIapRedirecting = true;
      markPaymentCompleted();
      const boughtPlan = planForProductId(productId);
      if (boughtPlan) writeExpectedPlan(boughtPlan, periodForProductId(productId));
      showPurchaseUnlocked(boughtPlan ?? null);
    }
  } catch (err) {
    // Not an answer from Google: keep the purchase unacknowledged so it is redelivered and validated again.
    console.error('[Google IAP] Error during approved validation:', err);
    shouldFinish = false;
    if (interactive) endPurchaseProgress();
  } finally {
    googleTokensInFlight.delete(purchaseToken);
    if (interactive) {
      window.googleIapValidationInProgress = false;
      window.googleIapPurchaseInitiated = false;
      // A restore the member started while this ran owns the flag: clearing it would let the approved handler
      // validate (and redirect) in parallel with the restore.
      if (window.googleIapFlow !== 'restore') window.googleIapFlow = undefined;
    }
    if (shouldFinish && typeof t?.finish === 'function') t.finish();
    // Ended without the redirect (not confirmed yet, linked elsewhere...): tell the Premium page so its button is free again.
    if (!interactive || !window.googleIapRedirecting) {
      try {
        window.dispatchEvent(new Event('driplove:google-iap-settled'));
      } catch {
        // no window events here (tests / very old WebView): the button simply stays as it was
      }
      notifyPurchaseSettled();
    }
  }
}

let googleRecheckListenerAdded = false;

export function initGoogleIAP() {
  return new Promise<void>((resolve, reject) => {
    // "Check access again" (progress page) and the app coming back to the front: ask about purchases still unconfirmed.
    if (!googleRecheckListenerAdded && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      googleRecheckListenerAdded = true;
      window.addEventListener(PURCHASE_RECHECK_EVENT, () => {
        googleAwaiting.forEach(({ t, productId }) => { void validateApprovedGooglePurchase(t, productId, true); });
      });
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState !== 'visible') return;
          googleAwaiting.forEach(({ t, productId }) => { void validateApprovedGooglePurchase(t, productId, false); });
        });
      }
    }

    // Only initialize on Android
    if (!isAndroid()) {
      resolve();
      return;
    }

    // If not a Cordova app, resolve immediately
    if (typeof (window as any).cordova === 'undefined') {
      resolve();
      return;
    }

    const initializeStore = () => {
      // @ts-ignore
      const { store, LogLevel, Platform, ProductType, log } = window.CdvPurchase || {};
      
      if (!store) {
        console.error('[Google IAP] CdvPurchase.store not available!');
        window.googleIapInitializationFailed = true;
        resolve();
        return;
      }

      // Set log level
      if (log && LogLevel && typeof log.setLevel === 'function') {
        const isDevelopment = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        log.setLevel(isDevelopment ? LogLevel.DEBUG : LogLevel.ERROR);
      }

      // Add timeout protection for initialization (15 seconds)
      let initializationTimeout = setTimeout(() => {
        console.error('[Google IAP] Store initialization timeout after 15 seconds');
        window.googleIapInitializationFailed = true;
        resolve();
      }, 15000);

      // Register products with Google Play
      if (store.register && typeof store.register === 'function') {
        store.register(GOOGLE_PRODUCT_IDS.map(id => ({
          id,
          platform: Platform.GOOGLE_PLAY,
          type: ProductType.PAID_SUBSCRIPTION
        })));
        noopLog('[Google IAP] Products registered:', GOOGLE_PRODUCT_IDS);
      } else {
        console.error('[Google IAP] store.register not available');
        clearTimeout(initializationTimeout);
        window.googleIapInitializationFailed = true;
        resolve();
        return;
      }

      // Global error handler
      if (store.error && typeof store.error === 'function') {
        store.error((e: any) => {
          console.warn('[Google IAP] Store error:', e?.code, e?.message);
          window.googleIapPurchaseInitiated = false;
          
          if (e?.code === 'SETUP' || e?.code === 'COMMUNICATION') {
            window.googleIapInitializationFailed = true;
          }
        });
      }

      // Core lifecycle
      if (store.when && typeof store.when === 'function') {
        store.when()
          .productUpdated((p: any) => {
            const isOurProduct = GOOGLE_PRODUCT_IDS.includes(p?.id);
            if (p && isOurProduct) {
              noopLog('[Google IAP] Product updated:', p.id, 'canPurchase:', p.canPurchase);
              clearTimeout(initializationTimeout);
              window.googleIapInitializationFailed = false;
              window.googleIapInitialized = true;
            }
          })
          .approved((t: any) => {
            const productId: string | undefined = t?.products?.[0]?.id || t?.productId;
            noopLog('[Google IAP] Transaction approved:', productId);

            // Not one of our subscriptions, or already acknowledged at Google (the plugin re-reports every owned
            // subscription as approved on each launch): nothing to validate, and finishing an acknowledged purchase
            // changes nothing at Google.
            if ((productId && !GOOGLE_PRODUCT_IDS.includes(productId)) || t?.isAcknowledged === true) {
              if (t?.finish && typeof t.finish === 'function') t.finish();
              return;
            }
            if (!productId) {
              console.error('[Google IAP] Approved purchase without a product id; leaving it unacknowledged');
              return;
            }

            // A restore validates what it finds itself (Gold first) and acknowledges it: validating here too would
            // redirect for whichever token happens to fire first.
            if (window.googleIapFlow === 'restore') return;

            // ✅ CRITICAL: Never auto-activate premium on Android from "owned" transactions, and never acknowledge a
            // purchase our server has not confirmed. The member is waiting on the paywall only when they started a
            // purchase here (or we are returning from the Google Play UI, pending flag set); any other unacknowledged
            // purchase (e.g. redelivered after the pending window) is still validated, silently, before it is finished.
            const userInitiated = window.googleIapFlow === 'purchase' || window.googleIapPurchaseInitiated === true || hasRecentPendingPurchase();
            const interactive = userInitiated && !isOnPaymentSuccessPage() && !wasPaymentRecentlyCompleted() && !window.googleIapRedirecting;
            void validateApprovedGooglePurchase(t, productId, interactive);
          })
          // No .verified() handler: transaction.verify() is never called (no store.validator is configured; our own
          // validator runs from .approved above), and a verified receipt must never be acknowledged unvalidated.
          .unverified((r: any, err: any) => {
            console.warn('[Google IAP] unverified:', r?.productId, err?.message);
            window.googleIapPurchaseInitiated = false;
            window.googleIapFlow = undefined;
          });
      }

      // Initialize for Google Play
      if (store.initialize && typeof store.initialize === 'function') {
        try {
          store.initialize([{ platform: Platform.GOOGLE_PLAY }]);

          if (store.ready && typeof store.ready === 'function') {
            store.ready(() => {
              noopLog('[Google IAP] Store ready');
              clearTimeout(initializationTimeout);
              window.googleIapInitializationFailed = false;
              window.googleIapInitialized = true;
              resolve();
            });
          } else {
            setTimeout(() => {
              clearTimeout(initializationTimeout);
              resolve();
            }, 2000);
          }
        } catch (error) {
          console.error('[Google IAP] Store initialization error:', error);
          clearTimeout(initializationTimeout);
          window.googleIapInitializationFailed = true;
          resolve();
          return;
        }
      } else {
        console.error('[Google IAP] store.initialize not available');
        clearTimeout(initializationTimeout);
        window.googleIapInitializationFailed = true;
        resolve();
        return;
      }

      // store.initialize() above already loads the products and purchases (plugin v13 removed store.refresh(), which only threw).
    };

    // Check if deviceready already fired
    if ((window as any).cordova && (window as any).cordova.platformId) {
      initializeStore();
    } else {
      const deviceReadyTimeout = setTimeout(() => {
        console.error('[Google IAP] deviceready event timeout after 10 seconds');
        window.googleIapInitializationFailed = true;
        resolve();
      }, 10000);

      document.addEventListener('deviceready', () => {
        clearTimeout(deviceReadyTimeout);
        initializeStore();
      }, { once: true });
    }
  });
}

// Get Google Play products with localized prices
export async function getGoogleProducts(): Promise<{ id: string; price: string; currency: string; title: string; description: string } | null> {
  // @ts-ignore
  const store = window.CdvPurchase?.store;
  
  if (!store || !isAndroid()) {
    return null;
  }

  try {
    for (const id of GOOGLE_PRODUCT_IDS) {
      const product = store.get ? store.get(id) : null;
      if (product && product.pricing) {
        return {
          id: product.id,
          price: product.pricing.price || product.price,
          currency: product.pricing.currency || 'USD',
          title: product.title || 'Premium Monthly',
          description: product.description || 'Unlimited access to all premium features'
        };
      }
    }
  } catch (error) {
    console.error('[Google IAP] Error getting products:', error);
  }

  return null;
}

// Check if Google IAP can be used
export function canUseGoogleIAP(): boolean {
  if (!isAndroid()) return false;
  
  // @ts-ignore
  const store = window.CdvPurchase?.store;
  if (!store) return false;

  for (const id of GOOGLE_PRODUCT_IDS) {
    try {
      const product = store.get ? store.get(id) : null;
      if (product && product.canPurchase) {
        return true;
      }
    } catch (err) {
      console.warn(`[Google IAP] Could not check product ${id}:`, err);
    }
  }

  return false;
}

// Purchase subscription
export const buyGooglePlan = async (plan: PremiumPlanId = DEFAULT_PLAN_ID, period: PremiumPeriod = DEFAULT_PERIOD) => {
  // the product of the chosen tier and billing period only (weekly and monthly are separate Play subscriptions)
  const PLAN_PRODUCT_IDS = planProductIds(plan, 'android', period);
  // @ts-ignore
  const store = window.CdvPurchase?.store;
  
  if (!store) {
    console.error('[Google IAP] Store not available');
    throw new Error('Store not initialized');
  }

  // Reset validation/redirect guards for new purchase
  window.googleIapValidationInProgress = false;
  window.googleIapRedirecting = false;
  clearPaymentCompleted(); // Clear any previous completion flag

  // Store current user_id BEFORE purchase for session-independent activation
  try {
    const { supabase } = await import('@/integrations/supabase/client');
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) {
      localStorage.setItem('driplove_iap_user_id', user.id);
      noopLog('[Google IAP] Stored user_id for purchase:', user.id);
    }
  } catch (e) {
    console.warn('[Google IAP] Could not store user_id:', e);
  }

  // Persist a pending flag so returning from Google Play UI can still verify.
  markGoogleIapPending();

  window.googleIapPurchaseInitiated = true;

  let offer = null;

  // Same selection algorithm the trial/price display (useFreeTrialOffer,
  // usePricingConfig) uses - only ever a purchasable product, preferring
  // whichever one actually carries a free-trial offer. Sharing this exact
  // selector keeps what's shown and what's charged structurally in sync.
  for (const id of PLAN_PRODUCT_IDS) {
    const p = store.get ? store.get(id) : null;
    noopLog(`[Google IAP] Checking product ${id}:`, p ? {
      id: p.id,
      canPurchase: p.canPurchase,
      hasOffer: !!p.getOffer?.()
    } : 'not found');
  }
  const product = selectPurchasableProduct((id) => (store.get ? store.get(id) : null), PLAN_PRODUCT_IDS);

  if (product) {
    // p.getOffer() is a shortcut to offers[0] - explicitly prefer whichever
    // offer actually carries a FreeTrial phase so the configured trial can
    // never get silently skipped by picking the wrong offer (e.g. a base
    // plan with no trial) at purchase time.
    const offers: Array<{ pricingPhases?: Array<{ paymentMode?: string }>; order?: (extra?: unknown) => Promise<unknown> }> =
      Array.isArray(product.offers) ? product.offers : [];
    const trialOffer = offers.find((candidate) =>
      (candidate.pricingPhases || []).some((phase) => phase.paymentMode === 'FreeTrial')
    );
    offer = trialOffer ?? product.getOffer?.();
    noopLog('[Google IAP] Selected product:', product.id, trialOffer ? '(trial offer)' : '(default offer)');
  }

  if (!product) {
    console.error('[Google IAP] No valid product found. Available products:', 
      store.products?.map((p: any) => ({ id: p.id, canPurchase: p.canPurchase })) || 'none');
    window.googleIapPurchaseInitiated = false;
    clearGoogleIapPending();
    throw new Error('No valid subscription product available. Please check your Google Play account.');
  }

  // Changing plan (Silver <-> Gold, weekly <-> monthly): Google Play sells every plan as a separate subscription, so the
  // new order must REPLACE the one the member already owns. Without this they would pay for both and the old token would
  // be orphaned. The plugin only forwards additionalData.googlePlay to Google Play Billing. IMMEDIATE_WITH_TIME_PRORATION
  // is the immediate mode Google accepts for upgrades AND downgrades (CHARGE_PRORATED_PRICE is refused for a cheaper
  // plan): the switch happens now, unused time is credited by moving the next billing date.
  let replaceOwned: { googlePlay: { oldPurchaseToken: string; replacementMode: string } } | undefined;
  // Only ever replace THIS member's own subscription. A phone's Play account can hold a subscription bought from another
  // DripLove account on the same phone; replacing that one would end the other member's plan.
  let myGoogleToken: string | null = null;
  try {
    const { supabase } = await import('@/integrations/supabase/client');
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) {
      const { data: mine } = await supabase
        .from('user_subscriptions')
        .select('provider_transaction_id, payment_method')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (mine?.payment_method === 'google' && typeof mine.provider_transaction_id === 'string') myGoogleToken = mine.provider_transaction_id;
    }
  } catch {
    // cannot tell whose it is: do not replace anything
  }
  for (const ownedId of allProductIds('android')) {
    if (PLAN_PRODUCT_IDS.includes(ownedId)) continue;
    const owned = store.get?.(ownedId);
    if (!owned?.owned) continue;
    const tx = findGoogleTransactionForProduct(store, ownedId);
    const oldPurchaseToken = tx?.parentReceipt?.purchaseToken || tx?.nativePurchase?.purchaseToken || extractPurchaseTokenFromAny(tx);
    if (oldPurchaseToken && oldPurchaseToken === myGoogleToken) {
      replaceOwned = {
        googlePlay: {
          oldPurchaseToken,
          replacementMode: (window as any).CdvPurchase?.GooglePlay?.ReplacementMode?.WITH_TIME_PRORATION ?? 'IMMEDIATE_WITH_TIME_PRORATION',
        },
      };
      break;
    }
  }

  try {
    if (offer && typeof offer.order === 'function') {
      noopLog('[Google IAP] Ordering via offer:', product.id, replaceOwned ? '(replacing the owned plan)' : '');
      throwIfOrderFailed(await offer.order(replaceOwned));
        startPurchaseProgress(plan, period); // paid: progress now, not after our server answers
    } else if (product.getOffer && typeof product.getOffer === 'function') {
      const productOffer = product.getOffer();
      if (productOffer && typeof productOffer.order === 'function') {
        noopLog('[Google IAP] Ordering via product.getOffer():', product.id);
        throwIfOrderFailed(await productOffer.order(replaceOwned));
        startPurchaseProgress(plan, period); // paid: progress now, not after our server answers
      } else {
        throw new Error('Product offer not available');
      }
    } else if (store.order && typeof store.order === 'function') {
      // Fallback to store.order
      noopLog('[Google IAP] Ordering via store.order:', product.id);
      throwIfOrderFailed(await store.order(product));
        startPurchaseProgress(plan, period); // paid: progress now, not after our server answers
    } else {
      console.error('[Google IAP] No valid purchase method found');
      throw new Error('Unable to initiate purchase');
    }
  } catch (error: any) {
    console.error('[Google IAP] Order failed:', error?.message || error);
    window.googleIapPurchaseInitiated = false;
    clearGoogleIapPending();
    clearExpectedPlan();
    throw error;
  }
};

// The plugin's order() does not throw on failure: it RESOLVES with an error object {isError, code, message}
// (cancellation included). Turn that into a thrown Error that keeps the plugin's code and message, so callers'
// catch blocks run and a cancellation stays recognisable ("cancel" in the message, as isCancellationError expects).
// Paid: remember what was bought (tier and billing period; the progress page waits for exactly this plan) and show progress.
function startPurchaseProgress(plan: PremiumPlanId, period: PremiumPeriod): void {
  writeExpectedPlan(plan, period);
  showPurchaseProgress(plan);
}

function throwIfOrderFailed(result: unknown): void {
  if (!result || typeof result !== 'object' || (result as { isError?: unknown }).isError !== true) return;
  const { code, message } = result as { code?: unknown; message?: unknown };
  const cancelCode = (window as any).CdvPurchase?.ErrorCode?.PAYMENT_CANCELLED ?? 6777006;
  const raw = typeof message === 'string' ? message : '';
  const cancelled = Number(code) === Number(cancelCode);
  const text = cancelled && !raw.toLowerCase().includes('cancel')
    ? `Purchase cancelled${raw ? ` (${raw})` : ''}`
    : raw || 'Purchase failed';
  throw Object.assign(new Error(text), { code });
}

/** Kept for the existing callers: buying "Premium" with no tier chosen is Silver (or the only tier the store has). */
export const buyGoogleMonthly = async () => buyGooglePlan((await import('@/hooks/usePlanOffers')).readPlanOffers().byPeriod.month.only ?? 'silver', 'month');

// Find the real Transaction for an owned product among the store's locally
// held receipts. Product has no `.transaction`/`.latestTransaction` field --
// the transaction (and its purchaseToken, via its parent Receipt) lives on
// the Receipt that contains it.
function findGoogleTransactionForProduct(store: any, productId: string): any {
  try {
    const receipts = store?.localReceipts || [];
    for (const receipt of receipts) {
      const tx = (receipt.transactions || []).find((t: any) =>
        (t.products || []).some((p: any) => p.id === productId)
      );
      if (tx) return tx;
    }
  } catch (e) {
    console.warn('[Google IAP] Error finding transaction for product:', productId, e);
  }
  return undefined;
}

// Restore purchases
//
// IMPORTANT: this used to call store.restorePurchases() fire-and-forget and
// race an 8-second timeout against a `productUpdated` listener waiting for
// `product.owned`, while reading the purchase token off fields
// (`product.transaction`/`.latestTransaction`) that don't exist on Product at
// all. store.restorePurchases() already returns a Promise that resolves once
// Google Play's queryPurchases() round trip actually completes -- awaiting it
// directly, then reading the real Transaction off the store's receipts, is
// both correct and far more reliable than the old polling approach.
export function restoreGooglePurchases(): Promise<{ restored: boolean; message: string }> {
  return new Promise(async (resolve) => {
    // @ts-ignore
    const store = window.CdvPurchase?.store;

    if (!store) {
      console.error('[Google IAP] Cannot restore purchases - store not available');
      resolve({ restored: false, message: "Google Play isn't available. Restore works in the Android app." });
      return;
    }

    // While this runs the approved handler stays out of the way: this routine validates (Gold first) and acknowledges
    // what it finds, instead of the handler redirecting for whichever token happens to fire first.
    window.googleIapFlow = 'restore';

    const finish = (result: { restored: boolean; message: string }) => {
      if (window.googleIapFlow === 'restore') window.googleIapFlow = undefined;
      resolve(result);
    };

    // Safety net only -- store.restorePurchases() below is awaited for its
    // real result; this just prevents the UI from hanging forever if the
    // native side never calls back at all.
    const safetyTimeout = new Promise<{ restored: boolean; message: string }>((res) => {
      setTimeout(() => res({ restored: false, message: 'This is taking longer than usual. Check your connection and try again.' }), 30000);
    });

    const doRestore = async (): Promise<{ restored: boolean; message: string }> => {
      try {
        if (store.restorePurchases && typeof store.restorePurchases === 'function') {
          noopLog('[Google IAP] Calling store.restorePurchases() and awaiting completion...');
          await store.restorePurchases();
        } else if (store.update && typeof store.update === 'function') {
          noopLog('[Google IAP] restorePurchases() unavailable, falling back to store.update()...');
          await store.update();
        } else {
          return { restored: false, message: "Restore isn't available on this device." };
        }

        const { supabase } = await import('@/integrations/supabase/client');
        const { data: { user } } = await supabase.auth.getUser();
        const userId = user?.id || getStoredIapUserId();
        if (!userId) {
          return { restored: false, message: 'Please sign in and try again.' };
        }

        let alreadyLinkedMessage: string | null = null;
        let serverUnreachable = false;
        // the higher plan first: a member who owns both comes back as Gold, never as Silver
        const restoreOrder = [...planProductIds('gold', 'android'), ...planProductIds('silver', 'android'), ...GOOGLE_PRODUCT_IDS.filter((x) => !planProductIds('gold', 'android').includes(x) && !planProductIds('silver', 'android').includes(x))];
        for (const id of restoreOrder) {
          const product = store.get?.(id);
          if (!product || !product.owned) continue;

          const transaction = findGoogleTransactionForProduct(store, id);
          const purchaseToken =
            transaction?.parentReceipt?.purchaseToken ||
            transaction?.nativePurchase?.purchaseToken ||
            extractPurchaseTokenFromAny(transaction);

          if (!purchaseToken) {
            console.warn('[Google IAP] Owned product found but no purchaseToken available:', id);
            continue;
          }

          noopLog('[Google IAP] Validating restored purchase for product:', id);
          const { data: validation, error: valError } = await withTransientRetry(() => supabase.functions.invoke('google-iap-validator', {
            body: {
              receiptData: purchaseToken,
              productId: id,
              user_id: userId,
              purchaseToken,
              transactionId: transaction?.transactionId,
            },
          }));

          // A purchase not yet acknowledged is acknowledged here, once the answer is settled (never on a transient failure).
          if (transaction && transaction.isAcknowledged !== true && typeof transaction.finish === 'function' && mayFinishAfterValidation(valError, validation)) {
            transaction.finish();
          }

          if (!valError && validation?.valid && validation?.active) {
            googleAwaiting.clear();
            clearGoogleIapPending();
            try { localStorage.removeItem('driplove_iap_user_id'); } catch {}
            return { restored: true, message: 'Your Premium is back.' };
          }
          console.warn('[Google IAP] Server validation failed during restore:', valError || validation);
          if (valError && isTransientInvokeError(valError)) serverUnreachable = true;
          // GAP FIX: surface the real reason ("this subscription is tied to a
          // different account") instead of collapsing it into the same
          // generic "nothing to restore" message - retrying restore can
          // never fix that case, so the user needs to know it's different.
          const message: string | undefined = typeof validation?.error === 'string' ? validation.error : undefined;
          if (message && message.toLowerCase().includes('already linked')) {
            alreadyLinkedMessage = message;
          }
        }

        return {
          restored: false,
          message: alreadyLinkedMessage ||
            (serverUnreachable
              ? "We couldn't reach our server. Your purchase is safe - please try again in a moment."
              : "We couldn't find an active subscription. If you bought one before, it may have ended."),
        };
      } catch (error) {
        console.error('[Google IAP] Error during restore:', error);
        return { restored: false, message: "Couldn't restore. Please try again." };
      }
    };

    const result = await Promise.race([doRestore(), safetyTimeout]);
    finish(result);
  });
}
