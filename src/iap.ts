import 'cordova-plugin-purchase';
import { Capacitor } from '@capacitor/core';
import { extractFreeTrialOfferInfo, selectPurchasableProduct } from '@/utils/iapOfferInfo';
import { toast } from '@/hooks/use-toast';
import { recordRatingNegative } from '@/rating/ratingMoments';
import { isTransientInvokeError, withTransientRetry } from '@/utils/iapRetry';
import { PURCHASE_RECHECK_EVENT, endPurchaseProgress, notifyPurchaseSettled, showPurchaseProgress, showPurchaseUnlocked } from '@/utils/purchaseFlow';
import { clearExpectedPlan, syncAppToNewPlan, waitForPremiumActivation, writeExpectedPlan } from '@/utils/premiumActivation';
import {
  PENDING_TTL_MS,
  classifyAnswer,
  confirmWithFreshReceipt,
  errorMessageOf,
  finalizeSettle,
  fingerprint,
  isInteractive,
  isOtherMembersPurchase,
  pickMode,
  settleWithRetries,
  type ConfirmRequest,
  type ServerAnswer,
  type SettleMode,
} from '@/utils/iapConfirm';
import { DEFAULT_PERIOD, DEFAULT_PLAN_ID, allProductIds, periodForProductId, planForProductId, planProductIds, type PremiumPeriod, type PremiumPlanId } from '@/constants/premiumPlans';

const noopLog = (..._args: unknown[]) => {};

// Detect platform
const isAndroid = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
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
    localStorage.setItem('driplove_iap_completed', '1');
    localStorage.setItem('driplove_iap_completed_ts', String(Date.now()));
  } catch {
    // ignore
  }
}

// Check if payment was recently completed (within 5 minutes)
function wasPaymentRecentlyCompleted(): boolean {
  try {
    const completed = localStorage.getItem('driplove_iap_completed');
    const ts = localStorage.getItem('driplove_iap_completed_ts');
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

// GAP FIX: window.iapPurchaseInitiated is an in-memory flag - it's lost the
// instant the app is closed or the page reloads. If the network drops (or
// the user backgrounds/closes the app) in the moment right after paying,
// Apple's transaction queue still redelivers that approved-but-unfinished
// transaction on next launch (that's the whole point of the queue), but by
// then window.iapPurchaseInitiated is back to false - so .approved() used to
// treat it as "not user-initiated" and just call t.finish(), discarding the
// one chance to validate it. The user was charged and nothing ever showed.
// Persisting the same intent as a short-lived localStorage flag (mirroring
// the pattern already used on the Android side, iap-google.ts) survives
// exactly that gap, so the redelivered transaction still gets validated.
/** Kept for older readers: the plan just bought is now stored by utils/premiumActivation (writeExpectedPlan). */
export const IAP_EXPECTED_PLAN_KEY = 'driplove_iap_expected_plan';
const IAP_PENDING_KEY = 'driplove_iap_pending';
const IAP_PENDING_TS_KEY = 'driplove_iap_pending_ts';
/** Who started the purchase: another account signing in on this phone must not confirm (or finish) it. */
const IAP_PENDING_USER_KEY = 'driplove_iap_pending_user';

function markIapPending(userId?: string) {
  try {
    localStorage.setItem(IAP_PENDING_KEY, '1');
    localStorage.setItem(IAP_PENDING_TS_KEY, String(Date.now()));
    if (userId) localStorage.setItem(IAP_PENDING_USER_KEY, userId);
    else localStorage.removeItem(IAP_PENDING_USER_KEY);
  } catch {
    // ignore
  }
}

function clearIapPending() {
  try {
    localStorage.removeItem(IAP_PENDING_KEY);
    localStorage.removeItem(IAP_PENDING_TS_KEY);
    localStorage.removeItem(IAP_PENDING_USER_KEY);
  } catch {
    // ignore
  }
}

/** How long ago a purchase was started and not yet confirmed (null = none, or older than the 3 days the store keeps redelivering). */
function pendingMarkerAgeMs(): number | null {
  try {
    const pending = localStorage.getItem(IAP_PENDING_KEY) === '1';
    const tsRaw = localStorage.getItem(IAP_PENDING_TS_KEY);
    const ts = tsRaw ? Number(tsRaw) : 0;
    const age = Date.now() - ts;
    const valid = pending && Number.isFinite(ts) && ts > 0 && age < PENDING_TTL_MS;
    if (pending && !valid) clearIapPending();
    return valid ? age : null;
  } catch {
    return null;
  }
}

// While Restore Purchases runs, approved transactions the store (re)delivers
// belong to the restore, not to a purchase: they must not run the purchase
// path (validation + redirect to /payment-success + error toasts, once per
// transaction in parallel). They are queued here and the restore routine
// finishes them after its own single receipt validation.
let restoresInProgress = 0;
const restoreApprovedQueue: any[] = [];

// The store's own app-receipt transaction (StoreKit 1 adds a virtual approved
// transaction with this id for the app bundle). It is not a purchase.
const APPLE_APPLICATION_TRANSACTION_ID = 'appstore.application';

// Error code the plugin uses for a payment sheet the user closed.
const PLUGIN_PAYMENT_CANCELLED_CODE = 6777006;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A transaction is finished once, whoever gets there first (a purchase confirmation, a restore, the redelivery path).
const finishedTransactions = new WeakSet<object>();

function finishTransaction(t: any) {
  try {
    if (t && typeof t === 'object') {
      if (finishedTransactions.has(t)) return;
      finishedTransactions.add(t);
    }
    if (t?.finish && typeof t.finish === 'function') t.finish();
  } catch (e) {
    console.warn('[IAP] Could not finish transaction:', e);
  }
}

// GAP FIX: the validator can reject a receipt because the underlying
// Apple/Google subscription is already linked to a DIFFERENT account (see
// prevent_shared_iap_subscription). validateReceiptWithServer's `error` can
// be a plain string, an Error, or the parsed {valid:false, error:"..."} body
// from a normal 200 response - this pulls a human message out of whichever
// shape actually came back, so callers can tell that case apart from a
// genuine "nothing to restore" instead of collapsing both into the same
// generic message.
function extractValidationErrorMessage(error: any): string | null {
  if (!error) return null;
  if (typeof error === 'string') return error;
  if (typeof error?.error === 'string') return error.error;
  if (typeof error?.message === 'string') return error.message;
  return null;
}

// Pull the raw platform receipt (Apple base64 receipt, or Google purchase
// token) directly off a Transaction's parent Receipt. We deliberately never
// call transaction.verify()/store.when().verified() -- that chain only talks
// to a `store.validator`, which we never configure (validation happens in our
// own Supabase edge functions instead). Without a validator configured, the
// plugin's internal ValidatorController treats every receipt as verified
// without ever fetching real data ("for backward compatibility"), so
// anything read off that fake VerifiedReceipt is empty. Reading straight off
// the real Transaction/Receipt objects here is the only way to get the raw
// data.
function extractReceiptData(t: any): { receiptData: string | undefined; purchaseToken: string | undefined } {
  if (isAndroid()) {
    const purchaseToken = t?.parentReceipt?.purchaseToken || t?.nativePurchase?.purchaseToken;
    return { receiptData: purchaseToken, purchaseToken };
  }
  const receiptData = t?.parentReceipt?.nativeData?.appStoreReceipt;
  return { receiptData, purchaseToken: undefined };
}

// Find the real Transaction for an owned product among the store's locally
// held receipts. Product has no `.transaction`/`.latestTransaction` field --
// the transaction lives on the Receipt that contains it.
function findTransactionForProduct(store: any, productId: string): any {
  try {
    const receipts = store?.localReceipts || [];
    for (const receipt of receipts) {
      const tx = (receipt.transactions || []).find((t: any) =>
        (t.products || []).some((p: any) => p.id === productId)
      );
      if (tx) return tx;
    }
  } catch (e) {
    console.warn('[IAP] Error finding transaction for product:', productId, e);
  }
  return undefined;
}

// The validator asks Apple (up to 45s, plus a sandbox retry), so the client
// waits long enough for a normal slow answer.
const CLIENT_VALIDATION_TIMEOUT_MS = 60000;

// Validation requests still running on the server, by transaction (or
// receipt). A client-side timeout does not stop the server request, so a
// retry - or another approved event for the same transaction - waits for that
// same request instead of firing a parallel duplicate, and a late success is
// still picked up.
const inFlightValidations = new Map<string, Promise<{ data: any; error: any }>>();

// Send a receipt/purchase token to our own server for verification. Shared
// by both a fresh purchase (handleApprovedTransaction) and Restore Purchases,
// so the two paths can never disagree about what counts as "verified".
interface ValidationExtras {
  /** StoreKit 2: the signed transaction (needs no receipt). */
  signedTransaction?: string;
  /** A purchase check: the server must find THIS transaction in the receipt (answers "pending" when it is not there yet). */
  matchTransaction?: boolean;
}

interface ValidationResult {
  valid: boolean;
  active: boolean;
  error?: any;
  transient?: boolean;
  /** The transaction the server confirmed. */
  transactionId?: string;
}

async function validateReceiptWithServer(
  userId: string,
  productId: string,
  transactionId: string | undefined,
  receiptData: string,
  purchaseToken?: string,
  extras: ValidationExtras = {},
): Promise<ValidationResult> {
  const { supabase } = await import('@/integrations/supabase/client');
  const validatorFunction = isAndroid() ? 'google-iap-validator' : 'iap-receipt-validator';
  // The receipt / JWS fingerprint makes each step (disk receipt, refreshed receipt...) its own request, so a retry with a
  // newer receipt is never answered by the older request still running.
  const requestKey = `${validatorFunction}|${userId}|${transactionId || receiptData}|${fingerprint(extras.signedTransaction || receiptData)}`;
  // Apple transaction ids are numbers; only those can be matched against a receipt.
  const matchable = !!extras.matchTransaction && !!transactionId && /^\d+$/.test(transactionId);

  // The request this validation last stopped waiting for (client timeout). Its
  // answer can land during the pause before the retry - after it has left
  // inFlightValidations - so the retry reads that answer instead of sending a
  // second request.
  let timedOutRequest: Promise<{ data: any; error: any }> | undefined;

  const invokeOnce = () => {
    let request = timedOutRequest ?? inFlightValidations.get(requestKey);
    timedOutRequest = undefined;
    if (!request) {
      const tracked: Promise<{ data: any; error: any }> = (supabase.functions.invoke(validatorFunction, {
        body: {
          ...(receiptData ? { receiptData } : {}),
          ...(extras.signedTransaction ? { signedTransaction: extras.signedTransaction } : {}),
          productId,
          user_id: userId,
          purchaseToken: purchaseToken || transactionId,
          transactionId,
          ...(matchable ? { match_transaction: true } : {}),
        },
      }) as Promise<{ data: any; error: any }>).finally(() => {
        if (inFlightValidations.get(requestKey) === tracked) inFlightValidations.delete(requestKey);
      });
      inFlightValidations.set(requestKey, tracked);
      request = tracked;
    }
    const awaited = request;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const validationTimeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOutRequest = awaited;
        reject(new Error('Receipt validation timeout'));
      }, CLIENT_VALIDATION_TIMEOUT_MS);
    });
    return Promise.race([awaited, validationTimeout]).finally(() => clearTimeout(timer));
  };

  try {
    // A network blip or 5xx must not be treated as a bad purchase: retry briefly.
    const result = await withTransientRetry(invokeOnce);
    if (result.error || !result.data?.valid || !result.data?.active) {
      return {
        valid: false,
        active: false,
        error: result.error || result.data,
        transient: !!result.error && isTransientInvokeError(result.error),
      };
    }
    // The new validator matches the exact purchase itself (and says so by returning `tier`); it may answer with the newest
    // period of the same subscription, so its transaction id is not compared. An OLD validator just takes the newest
    // transaction in the receipt, so there an answer about a different transaction says nothing about ours.
    const matchedByServer = typeof result.data?.tier === 'string';
    return {
      valid: true,
      active: true,
      transactionId: !matchedByServer && typeof result.data?.transaction_id === 'string' ? result.data.transaction_id : undefined,
    };
  } catch (error) {
    return { valid: false, active: false, error, transient: isTransientInvokeError(error) };
  }
}

// ---- Confirming a purchase ------------------------------------------------------------------------------------------
// The approved transaction is confirmed with our server using a FRESH receipt (see utils/iapConfirm.ts for the rules). It is
// only finished once the server confirmed it; until then it stays unfinished and is asked about again.

/** Purchases waiting for confirmation, by transaction id: asked again on "Check access again" and when the app returns. */
type StoreTransaction = Parameters<typeof finishTransaction>[0];
const awaitingConfirmation = new Map<string, StoreTransaction>();
/** Transactions the member was already told about ("Premium is switching on"): said once, not on every retry. */
const calmShown = new Set<string>();
const approvedInProgress = new Set<string>();

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface PluginReceipt { appStoreReceipt?: unknown }
interface AppleAdapter {
  bridge?: { loadReceipts?: (done: (receipt: PluginReceipt | undefined) => void, fail: () => void) => void };
  refreshReceipt?: () => Promise<PluginReceipt | undefined>;
}

function appleAdapter(): AppleAdapter | undefined {
  try {
    const cdv = (window as unknown as { CdvPurchase?: { store?: { getAdapter?: (platform: unknown) => AppleAdapter | undefined }; Platform?: { APPLE_APPSTORE?: unknown } } }).CdvPurchase;
    return cdv?.store?.getAdapter?.(cdv.Platform?.APPLE_APPSTORE);
  } catch {
    return undefined;
  }
}

/** Runs a plugin callback API as a promise that never hangs: undefined on error or after `ms`. */
function withTimeout<T>(ms: number, start: (done: (value: T | undefined) => void) => void): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => done(undefined), ms);
    try {
      start(done);
    } catch {
      done(undefined);
    }
  });
}

const receiptOf = (r: PluginReceipt | undefined | null): string | undefined => (typeof r?.appStoreReceipt === 'string' && r.appStoreReceipt ? r.appStoreReceipt : undefined);

/** The receipt iOS wrote to the device after the purchase: no network, no sign-in prompt. (The plugin's cached copy predates it.) */
function loadAppleReceiptFromDisk(): Promise<string | undefined> {
  const bridge = appleAdapter()?.bridge;
  if (!bridge?.loadReceipts) return Promise.resolve(undefined);
  const load = bridge.loadReceipts.bind(bridge);
  return withTimeout<string>(5000, (done) => load((r) => done(receiptOf(r)), () => done(undefined)));
}

/** A receipt freshly asked of Apple (network). */
function refreshAppleReceipt(): Promise<string | undefined> {
  const adapter = appleAdapter();
  if (!adapter?.refreshReceipt) return Promise.resolve(undefined);
  return withTimeout<string>(15000, (done) => {
    Promise.resolve(adapter.refreshReceipt?.()).then((r) => done(receiptOf(r)), () => done(undefined));
  });
}

/** Brings the running app to the new plan without any page (a purchase confirmed while nobody is watching). */
async function activateQuietly(userId: string): Promise<void> {
  try {
    const result = await waitForPremiumActivation(userId, null, 15000);
    if (result.activated) await syncAppToNewPlan(userId, null);
  } catch {
    // the app's own subscription refresh picks it up
  }
}

// The store can report the same approved transaction more than once (receipt
// refreshes); only one confirmation per transaction runs at a time.
async function handleApprovedTransaction(t: any, mode: SettleMode) {
  const key = typeof t?.transactionId === 'string' ? t.transactionId : '';
  if (key && approvedInProgress.has(key)) return;
  if (key) approvedInProgress.add(key);
  try {
    await processApprovedTransaction(t, mode);
  } finally {
    if (key) approvedInProgress.delete(key);
  }
}

async function processApprovedTransaction(t: any, mode: SettleMode) {
  const interactive = isInteractive(mode);
  const productId: string = t.products?.[0]?.id || '';
  const boughtPlan = planForProductId(productId);
  // A real store transaction id or none: never an invented one (the server matches on it).
  const transactionId: string | undefined = typeof t.transactionId === 'string' && t.transactionId ? t.transactionId : undefined;
  const key = transactionId ?? productId;

  window.iapPurchaseInitiated = false;
  // The member just paid (or is coming back to it): progress shows at once, before anything is asked.
  let progressOpen = false;
  if (interactive) progressOpen = showPurchaseProgress(boughtPlan ?? null);

  try {
    const { supabase } = await import('@/integrations/supabase/client');

    // The stored session is enough (the server checks the same token); getUser() was an extra network round trip before validation.
    const { data: sessionData } = (await supabase.auth.getSession?.()) ?? { data: { session: null } };
    const user = sessionData?.session?.user ?? (await supabase.auth.getUser()).data.user;

    let userId = user?.id;
    if (!userId) {
      try {
        const storedUserId = localStorage.getItem('driplove_iap_user_id');
        if (storedUserId) userId = storedUserId;
      } catch (e) {
        // localStorage not available
      }
    }
    if (!userId) {
      // Left unfinished: it is confirmed once someone signs in (the store redelivers it).
      if (interactive) {
        endPurchaseProgress();
        toast({ title: 'Please sign in to finish your purchase.' });
      }
      notifyPurchaseSettled();
      return;
    }
    // A purchase another account on this phone started is not this member's to confirm (or finish).
    if (mode !== 'purchase') {
      let purchaser: string | null = null;
      try { purchaser = localStorage.getItem(IAP_PENDING_USER_KEY); } catch { /* ignore */ }
      if (isOtherMembersPurchase(purchaser, userId)) {
        if (interactive) endPurchaseProgress();
        notifyPurchaseSettled();
        return;
      }
    }

    if (key) awaitingConfirmation.set(key, t);
    const calmMessage = () => {
      if (calmShown.has(key)) return;
      calmShown.add(key);
      toast({
        title: 'Your payment went through',
        description: "Premium is switching on. Don't pay again - if it isn't on in a minute, tap Restore on the Premium screen.",
      });
    };
    const ask = async (request: ConfirmRequest): Promise<ServerAnswer> => {
      const answer = await validateReceiptWithServer(userId as string, productId, transactionId, request.receiptData ?? '', undefined, {
        signedTransaction: request.signedTransaction,
        matchTransaction: true,
      });
      return { valid: answer.valid, active: answer.active, error: answer.error, transient: answer.transient, transactionId: answer.transactionId };
    };
    const { result, windowExpired } = await settleWithRetries(
      () => confirmWithFreshReceipt({
        transactionId,
        productId,
        jws: typeof t.jwsRepresentation === 'string' && t.jwsRepresentation ? t.jwsRepresentation : undefined,
        cachedReceipt: extractReceiptData(t).receiptData,
        loadDisk: loadAppleReceiptFromDisk,
        refresh: refreshAppleReceipt,
        ask,
        sleep,
      }),
      {
        retry: interactive,
        sleep,
        // A restore that confirmed Premium (finishAwaitingPurchases) empties the map: stop asking.
        cancelled: () => !!key && !awaitingConfirmation.has(key),
        // No progress page to say "Updating your access...": the member hears it at the first "not yet", not 3 minutes later.
        onUnconfirmed: (pass) => { if (interactive && pass === 1 && !progressOpen) calmMessage(); },
      },
    );

    finalizeSettle(result, mode, { progressOpen, windowExpired }, {
      finish: () => { awaitingConfirmation.delete(key); finishTransaction(t); },
      clearPending: () => { clearIapPending(); try { localStorage.removeItem('driplove_iap_user_id'); } catch { /* ignore */ } },
      markCompleted: markPaymentCompleted,
      // The plan just bought (tier and billing period), for the progress / success page: it waits for the subscription row to
      // show THAT plan (a Silver member upgrading to Gold is already "premium", so entitlement alone would confirm too early).
      rememberPlan: () => { if (boughtPlan) writeExpectedPlan(boughtPlan, periodForProductId(productId)); },
      showUnlocked: () => showPurchaseUnlocked(boughtPlan ?? null),
      silentActivate: () => { void activateQuietly(userId as string); },
      toast: (kind) => {
        if (kind === 'linked') {
          // Tell them the real reason instead of a generic "try again": retrying or restoring can never succeed, since this
          // subscription is tied to a different account (e.g. a friend's phone / Apple ID already pays for another DripLove account).
          toast({
            title: 'Linked to another account',
            description: 'The Apple or Google account on this phone already pays for a different DripLove account. To subscribe here, use another Apple or Google ID, or contact support.',
          });
        } else {
          calmMessage();
        }
      },
      endProgress: endPurchaseProgress,
      notifySettled: notifyPurchaseSettled,
    });
  } catch (error: any) {
    // An exception is an app/network problem, never evidence that the purchase was bad. The transaction stays unfinished
    // (the store redelivers it; Restore also finds it), the subscription is never touched, and the progress page stays.
    console.error('[IAP] Error confirming approved transaction:', error);
    recordRatingNegative('payment_failed'); // never ask for a review right after a payment problem
    notifyPurchaseSettled();
  }
}

/** Asks again about every purchase still waiting for confirmation (the member asked, or the app came back to the front). */
function recheckAwaitingPurchases(mode: SettleMode) {
  awaitingConfirmation.forEach((t) => { void handleApprovedTransaction(t, mode); });
}

let recheckListenersAdded = false;
function addRecheckListeners() {
  if (recheckListenersAdded || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  recheckListenersAdded = true;
  window.addEventListener(PURCHASE_RECHECK_EVENT, () => recheckAwaitingPurchases('recheck'));
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && awaitingConfirmation.size > 0) recheckAwaitingPurchases('silent');
    });
  }
}

export function initIAP() {
  return new Promise<void>((resolve, reject) => {
    
    // If not a Cordova app, resolve immediately
    if (typeof (window as any).cordova === 'undefined') {
      resolve();
      return;
    }

    // Function to initialize the store
    const initializeStore = () => {
      
      // @ts-ignore
      const { store, LogLevel, Platform, ProductType, log } = window.CdvPurchase || {};
      if (!store) {
        console.error('[IAP] CdvPurchase.store not available! StoreKit not loaded.');
        window.iapInitializationFailed = true;
        resolve(); // Resolve to not block app
        return;
      }
      
      // Set log level to ERROR in production to hide technical messages from users
      if (log && LogLevel && typeof log.setLevel === 'function') {
        // Use ERROR level in production, DEBUG only in development
        const isDevelopment = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        log.setLevel(isDevelopment ? LogLevel.DEBUG : LogLevel.ERROR);
        noopLog('[IAP] Log level set to:', isDevelopment ? 'DEBUG' : 'ERROR');
        noopLog('[IAP] Environment:', isDevelopment ? 'DEVELOPMENT (StoreKit Testing)' : 'PRODUCTION');
      }

      // Disable automatic error popups from the plugin
      if (store.autoFinishTransactions !== undefined) {
        store.autoFinishTransactions = false;
      }
      
      // Add timeout protection for initialization (15 seconds)
      let initializationTimeout = setTimeout(() => {
        console.error('[IAP] Store initialization timeout after 15 seconds');
        window.iapInitializationFailed = true;
        resolve(); // Resolve to not block app
      }, 15000);
    
    // 1️⃣ Define possible product IDs - try newest first
    // Every plan we sell (monthly + annual; the list lives in constants/premiumPlans.ts). A plan whose product does not
    // exist in App Store Connect yet simply never loads, and the paywall only offers the plans that did.
    const PRODUCT_IDS = allProductIds('ios');

    // Determine platform for registration
    const currentPlatform = isAndroid() ? Platform.GOOGLE_PLAY : Platform.APPLE_APPSTORE;
    noopLog('[IAP] Registering products for platform:', isAndroid() ? 'GOOGLE_PLAY' : 'APPLE_APPSTORE');
    noopLog('[IAP] Product IDs to register:', PRODUCT_IDS);

    // 2️⃣ Register all of them with the store for the correct platform
    if (store.register && typeof store.register === 'function') {
      const productsToRegister = PRODUCT_IDS.map(id => ({
        id,
        platform: currentPlatform,
        type: ProductType.PAID_SUBSCRIPTION
      }));
      noopLog('[IAP] Registering products:', JSON.stringify(productsToRegister, null, 2));
      store.register(productsToRegister);
      noopLog('[IAP] Products registered, waiting for productUpdated events...');
    } else {
      console.error('[IAP] store.register not available');
      clearTimeout(initializationTimeout);
      window.iapInitializationFailed = true;
      return;
    }

    // 2) Global error handler (covers user cancel + other errors)
    if (store.error && typeof store.error === 'function') {
      store.error(e => {
        // Only log to console, don't show user-facing errors here
        // User-facing errors will be handled in the UI layer
        console.warn('[IAP] Store error:', {
          code: e?.code,
          message: e?.message,
          isSetupError: e?.code === 'SETUP',
          isCommunicationError: e?.code === 'COMMUNICATION'
        });
        
        // Reset loading state on error
        window.iapPurchaseInitiated = false;
        
        // Set flag to indicate connection failed (for UI to handle)
        if (e?.code === 'SETUP' || e?.code === 'COMMUNICATION') {
          console.error('[IAP] Connection to App Store failed. Make sure:', 
            '\n  1. You are running from Xcode (not standalone)',
            '\n  2. StoreKit Configuration is enabled in scheme',
            '\n  3. You are signed out of production App Store'
          );
          window.iapInitializationFailed = true;
        }
      });
    }
    
    addRecheckListeners();

    // 3) Core lifecycle - using the correct API structure
    if (store.when && typeof store.when === 'function') {
      noopLog('[IAP] Setting up store.when() event handlers...');
      store.when()
        .productUpdated(p => {
          // Product updated successfully - clear initialization timeout
          noopLog('[IAP] productUpdated event received for:', p?.id);
          
          // Check if it's one of our registered products
          const isOurProduct = PRODUCT_IDS.includes(p?.id);
          if (p && isOurProduct) {
            noopLog('[IAP] ✅ Product loaded successfully:', p.id, 'Price:', p.pricing?.price);
            noopLog('[IAP] Product details:', {
              id: p.id,
              title: p.title,
              canPurchase: p.canPurchase,
              owned: p.owned,
              state: p.state
            });
            clearTimeout(initializationTimeout);
            window.iapInitializationFailed = false;
          } else if (p) {
            noopLog('[IAP] Ignoring product (not in our list):', p.id);
          }
        })
        .approved(t => {
          // Only process purchases the user explicitly initiated. We call our
          // own validation directly here (see handleApprovedTransaction)
          // instead of t.verify() -- that goes through store.when().verified(),
          // which only talks to a `store.validator` we never configure, and
          // silently fakes a successful verification with no real receipt data
          // when none is configured.
          //
          // pickMode() catches the redelivery case: an approved
          // transaction that never got finished last session (app closed or
          // network dropped right after paying) comes back through this same
          // event on the next launch, in a fresh page load where
          // window.iapPurchaseInitiated has already reset to false.
          //
          // Only our subscription products can take the purchase path: the
          // plugin's virtual 'appstore.application' transaction (the app
          // receipt itself) is also "approved", and validating it used to
          // redirect to /payment-success with nothing bought.
          const approvedProductId = t?.products?.[0]?.id;
          const isOurSubscription =
            t?.transactionId !== APPLE_APPLICATION_TRANSACTION_ID &&
            typeof approvedProductId === 'string' &&
            PRODUCT_IDS.includes(approvedProductId);
          if (!isOurSubscription) {
            finishTransaction(t);
            return;
          }
          if (restoresInProgress > 0) {
            // Restore Purchases validates the whole receipt once and then
            // finishes these itself (see restorePurchases).
            if (!restoreApprovedQueue.includes(t)) restoreApprovedQueue.push(t);
            return;
          }
          const mode = pickMode({
            initiated: window.iapPurchaseInitiated === true,
            markerAgeMs: pendingMarkerAgeMs(),
            onSuccessPage: isOnPaymentSuccessPage(),
            recentlyCompleted: wasPaymentRecentlyCompleted(),
          });
          if (mode) {
            void handleApprovedTransaction(t, mode);
          } else {
            // Nothing of ours is waiting (a renewal, or a purchase already settled): finish it as before.
            finishTransaction(t);
          }
        });
    }

    // 4) Initialize AFTER register, then refresh - use correct platform
    if (store.initialize && typeof store.initialize === 'function') {
      try {
        // Initialize for the correct platform
        const initPlatform = isAndroid() ? Platform.GOOGLE_PLAY : Platform.APPLE_APPSTORE;
        const initOptions = isAndroid() 
          ? { platform: initPlatform }
          : { platform: initPlatform, options: { needAppReceipt: true } };
        
        noopLog('[IAP] Calling store.initialize with platform:', initPlatform);
        store.initialize([initOptions]);
        noopLog('[IAP] store.initialize called successfully');
        
        // Add a ready state handler to clear timeout and resolve promise
        if (store.ready && typeof store.ready === 'function') {
          noopLog('[IAP] Setting up store.ready() handler...');
          store.ready(() => {
            noopLog('[IAP] ✅ Store is READY! Products should be loaded now.');
            noopLog('[IAP] Available products:', store.products?.map(p => ({ id: p.id, title: p.title, price: p.pricing?.price })));
            clearTimeout(initializationTimeout);
            window.iapInitializationFailed = false;
            // read by usePlanOffers: the store is up, so an empty product list is final (no long wait on the Premium page)
            (window as unknown as { iapInitialized?: boolean }).iapInitialized = true;
            resolve(); // Resolve when store is ready
          });
        } else {
          console.warn('[IAP] store.ready() not available, using timeout fallback');
          // If no ready handler, resolve after a short delay
          setTimeout(() => {
            clearTimeout(initializationTimeout);
            resolve();
          }, 2000);
        }
      } catch (error) {
        console.error('[IAP] Store initialization error:', error);
        clearTimeout(initializationTimeout);
        window.iapInitializationFailed = true;
        resolve(); // Resolve to not block app
        return;
      }
    } else {
      console.error('[IAP] store.initialize not available');
      clearTimeout(initializationTimeout);
      window.iapInitializationFailed = true;
      resolve(); // Resolve to not block app
      return;
    }
    
    // store.initialize() above already loads the products and receipts (plugin v13 removed store.refresh(), which only threw).
    };

    // Check if deviceready already fired
    if ((window as any).cordova && (window as any).cordova.platformId) {
      initializeStore();
    } else {
      // Set a timeout for deviceready event (10 seconds)
      const deviceReadyTimeout = setTimeout(() => {
        console.error('[IAP] deviceready event timeout after 10 seconds');
        window.iapInitializationFailed = true;
        resolve(); // Resolve anyway to not block app initialization
      }, 10000);

      document.addEventListener('deviceready', () => {
        clearTimeout(deviceReadyTimeout);
        initializeStore();
      }, { once: true });
    }
  });
}

// 🛍 Call to purchase from your UI - auto-selects the valid product
export const buyPlan = async (plan: PremiumPlanId = DEFAULT_PLAN_ID, period: PremiumPeriod = DEFAULT_PERIOD) => {
  // The store product of the chosen tier and billing period (weekly or monthly)
  const PRODUCT_IDS = planProductIds(plan, 'ios', period);
  
  // @ts-ignore
  const store = window.CdvPurchase?.store;
  if (!store) {
    console.error('[IAP] Store not available');
    throw new Error('Store not initialized');
  }
  
  // Store current user_id BEFORE purchase for session-independent activation
  let purchaseUserId: string | undefined;
  try {
    const { supabase } = await import('@/integrations/supabase/client');
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) {
      purchaseUserId = user.id;
      localStorage.setItem('driplove_iap_user_id', user.id);
      noopLog('[IAP] Stored user_id for purchase:', user.id);
    }
  } catch (e) {
    console.warn('[IAP] Could not store user_id:', e);
  }

  // Attach the member's id (a UUID) to the purchase. StoreKit passes a UUID
  // applicationUsername through as the transaction's appAccountToken, so
  // apple-app-store-webhook can find the member from SUBSCRIBED even when the
  // app never got to report the purchase. 'disabled' = send the id unchanged
  // (the plugin's default would hash it under StoreKit 2). Cleared when no one
  // is signed in, so a purchase is never tagged with a previous account.
  try {
    store.applicationUsername = purchaseUserId && UUID_RE.test(purchaseUserId) ? purchaseUserId : undefined;
    store.obfuscator = 'disabled';
  } catch (e) {
    console.warn('[IAP] Could not set applicationUsername:', e);
  }

  // a purchase right after an earlier one (Silver -> Gold) must be validated, not skipped by the "just completed" shortcut
  try {
    localStorage.removeItem('driplove_iap_completed');
    localStorage.removeItem('driplove_iap_completed_ts');
  } catch {
    /* ignore */
  }
  window.iapPurchaseInitiated = true;
  markIapPending(purchaseUserId);

  // Same selection algorithm the trial/price display (useFreeTrialOffer)
  // uses - only ever consider purchasable products, preferring whichever
  // one actually carries a free-trial offer. Previously this loop picked
  // the first purchasable product regardless of trial, while the display
  // picked the first *registered* product regardless of purchasability -
  // on accounts where those disagreed, users saw one price/trial promise
  // and got charged a completely different product. Sharing this exact
  // selector makes that mismatch structurally impossible.
  for (const id of PRODUCT_IDS) {
    const p = store.get ? store.get(id) : null;
    noopLog(`[IAP] Checking product ${id}:`, {
      exists: !!p,
      canPurchase: p?.canPurchase,
      owned: p?.owned,
      title: p?.title,
      price: p?.pricing?.price
    });
  }
  const product = selectPurchasableProduct((id) => (store.get ? store.get(id) : null), PRODUCT_IDS);
  if (product) {
    noopLog(`[IAP] ✅ Selected product: ${product.id}`);
  }

  if (!product) {
    console.error('[IAP] No valid product found among:', PRODUCT_IDS);
    noopLog('[IAP] Available products:', store.products?.map(p => ({ id: p.id, canPurchase: p.canPurchase, title: p.title })));
    window.iapPurchaseInitiated = false;
    clearIapPending();
    throw new Error('No valid subscription product available');
  }

  // Continue with existing order logic
  try {
    // product.getOffer() is documented as a shortcut to offers[0] - fine
    // when a product only has one offer, but if it ever has more than one,
    // offers[0] isn't guaranteed to be the one with the free-trial phase.
    // Explicitly prefer whichever offer actually has a FreeTrial phase so a
    // configured trial can never get silently skipped by picking the wrong
    // offer at purchase time.
    const offers: Array<{ pricingPhases?: Array<{ paymentMode?: string }>; order?: () => Promise<unknown> }> =
      Array.isArray(product.offers) ? product.offers : [];
    const trialOffer = offers.find((o) =>
      (o.pricingPhases || []).some((p) => p.paymentMode === 'FreeTrial')
    );
    const offer = trialOffer ?? product.getOffer?.();
    if (offer && typeof offer.order === 'function') {
      noopLog('[IAP] Ordering product:', product.id, trialOffer ? '(trial offer)' : '(default offer)');
      // The plugin does not throw on cancel/failure: order() RESOLVES with an
      // error object ({isError, code, message}). Turn that into a throw so the
      // caller's catch runs and the button never stays on "Processing...".
      const orderResult = await offer.order();
      if (orderResult && typeof orderResult === 'object' && (orderResult as { isError?: unknown }).isError) {
        throw toOrderError(orderResult as { code?: unknown; message?: unknown });
      }
      // Paid: remember what was bought (the progress page waits for exactly this plan), and show progress right now, not
      // after our server has answered.
      writeExpectedPlan(plan, period);
      showPurchaseProgress(plan);
    } else {
      console.error('[IAP] No valid offer found for product:', product.id);
      window.iapPurchaseInitiated = false;
      throw new Error('No valid offer available');
    }
  } catch (error) {
    console.error('[IAP] Order failed:', error);
    window.iapPurchaseInitiated = false;
    // Nothing was bought: a stale pending flag would make the next launch
    // validate whatever the store reports as approved.
    clearIapPending();
    clearExpectedPlan();
    throw error;
  }
};

// An Error for a plugin order() error result. Keeps the plugin's code and
// message, so a cancel stays recognisable (message mentions "cancel").
function toOrderError(err: { code?: unknown; message?: unknown }): Error {
  const rawMessage = typeof err.message === 'string' && err.message ? err.message : 'Purchase failed';
  const cancelled = err.code === PLUGIN_PAYMENT_CANCELLED_CODE;
  const message = cancelled && !rawMessage.toLowerCase().includes('cancel')
    ? `Purchase cancelled: ${rawMessage}`
    : rawMessage;
  return Object.assign(new Error(message), { code: err.code, cancelled });
}

/**
 * "Start free trial" (no tier chosen): buys the product the store attaches the trial to, the same one useFreeTrialOffer used to decide
 * a trial is on offer (selectPurchasableProduct prefers the product with a FreeTrial phase). Without a trial on offer it is Silver
 * (or the only tier the store has), monthly, as before. Buying a fixed Silver monthly here charged a member the full price when the
 * trial was only on another product (e.g. the weekly one).
 */
export const buyMonthly = async () => {
  type TrialProduct = NonNullable<Parameters<typeof extractFreeTrialOfferInfo>[0]> & { id: string; canPurchase?: boolean };
  const store = (window as unknown as { CdvPurchase?: { store?: { get?: (id: string) => TrialProduct | undefined } } }).CdvPurchase?.store;
  const trialProduct = store?.get ? selectPurchasableProduct<TrialProduct>((id) => store.get?.(id), allProductIds('ios')) : undefined;
  const trialPlan = planForProductId(trialProduct?.id);
  if (trialProduct && trialPlan && extractFreeTrialOfferInfo(trialProduct).hasFreeTrial) {
    return buyPlan(trialPlan, periodForProductId(trialProduct.id));
  }
  return buyPlan((await import('@/hooks/usePlanOffers')).readPlanOffers().byPeriod.month.only ?? 'silver', 'month');
};

const RESTORE_PRODUCT_IDS = allProductIds('ios');

/** StoreKit 2: the signed transactions of the subscriptions of ours the store reports as owned, newest first. */
function ownedSignedTransactions(store: { localReceipts?: Array<{ transactions?: Array<{ jwsRepresentation?: unknown; products?: Array<{ id?: string }> }> }> }): string[] {
  const found: string[] = [];
  try {
    for (const receipt of store?.localReceipts || []) {
      for (const tx of receipt?.transactions || []) {
        const jws = tx?.jwsRepresentation;
        const id = tx?.products?.[0]?.id;
        if (typeof jws === 'string' && jws && id && RESTORE_PRODUCT_IDS.includes(id)) found.push(jws);
      }
    }
  } catch {
    // nothing readable: the caller reports "nothing found"
  }
  return found.reverse();
}

/** A restore confirmed Premium: the purchases that were waiting for confirmation are covered, so Apple can stop redelivering them. */
function finishAwaitingPurchases() {
  awaitingConfirmation.forEach(finishTransaction);
  awaitingConfirmation.clear();
  clearIapPending();
  notifyPurchaseSettled();
}

// Call to restore purchases - returns a Promise with restoration result
//
// IMPORTANT: this used to work by calling store.restorePurchases() (fire and
// forget) and then racing an 8-second timeout against a `productUpdated`
// listener waiting for `product.owned` to flip true. That was wrong on two
// counts:
//  1. store.restorePurchases() already returns a Promise that only resolves
//     once the real native round trip finishes -- on iOS that's
//     SKPaymentQueue.restoreCompletedTransactions() PLUS a subsequent app
//     receipt refresh, which can easily take longer than 8 seconds on a slow
//     connection (exactly what produced the premature "No Purchase Found").
//  2. On iOS, restoring an existing auto-renewable subscription does not
//     redeliver it as a fresh `approved` transaction -- it just refreshes the
//     local App Store receipt. Waiting on a transaction/productUpdated event
//     that may never come was the wrong mechanism entirely.
// The fix: await the real restore completion, then read whatever the store
// now has on record (the refreshed Apple receipt, or Google's queried
// purchases) directly, and validate that with our own server -- the same way
// a fresh purchase is validated.
export function restorePurchases(): Promise<{ restored: boolean; message: string }> {
  return new Promise(async (resolve) => {
    // @ts-ignore
    const store = window.CdvPurchase?.store;

    if (!store) {
      console.error('[IAP] Cannot restore purchases - store not available');
      resolve({ restored: false, message: 'The App Store isn\'t available. Restore works in the iPhone app.' });
      return;
    }

    // NOT window.iapPurchaseInitiated: that sends every transaction the
    // restore redelivers down the purchase path (redirect to /payment-success
    // mid-restore, error toasts, one parallel validation per transaction).
    // The approved handler queues them while this is set instead.
    restoresInProgress += 1;
    let restoreValidationTransient = false;
    let restoreConfirmed = false;

    let finished = false;
    const finish = (result: { restored: boolean; message: string }) => {
      if (finished) return;
      finished = true;
      restoresInProgress = Math.max(0, restoresInProgress - 1);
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
          noopLog('[IAP] Calling store.restorePurchases() and awaiting completion...');
          await store.restorePurchases();
        } else if (store.update && typeof store.update === 'function') {
          noopLog('[IAP] restorePurchases() unavailable, falling back to store.update()...');
          await store.update();
        } else {
          return { restored: false, message: "Restore isn't available on this device." };
        }

        const { supabase } = await import('@/integrations/supabase/client');
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
          return { restored: false, message: 'Please sign in and try again.' };
        }

        const NOT_FOUND_MESSAGE = "We couldn't find an active subscription. If you bought one before, it may have ended.";

        if (isAndroid()) {
          let alreadyLinkedMessage: string | null = null;
          for (const id of RESTORE_PRODUCT_IDS) {
            const transaction = findTransactionForProduct(store, id);
            const { receiptData, purchaseToken } = extractReceiptData(transaction);
            if (!receiptData) continue;

            noopLog('[IAP] Validating restored Google purchase for product:', id);
            const { valid, active, error, transient } = await validateReceiptWithServer(
              user.id, id, transaction?.transactionId, receiptData, purchaseToken
            );
            if (transient) restoreValidationTransient = true;
            if (valid && active) {
              try { localStorage.removeItem('driplove_iap_user_id'); } catch (e) {}
              return { restored: true, message: 'Your Premium is back.' };
            }
            // GAP FIX: surface the real reason ("this subscription is tied to
            // a different account") instead of collapsing it into the same
            // generic "nothing to restore" message - retrying restore can
            // never fix that case, so the user needs to know it's different.
            const message = extractValidationErrorMessage(error);
            if (message && message.toLowerCase().includes('already linked')) {
              alreadyLinkedMessage = message;
            }
          }
          return { restored: false, message: alreadyLinkedMessage || NOT_FOUND_MESSAGE };
        }

        // iOS: the refreshed local App Store receipt contains the complete
        // purchase history (including the current subscription state), so
        // we don't need to find a specific transaction -- just send the
        // whole receipt, same as our server already does for a fresh purchase.
        const receipts = store.localReceipts || [];
        const appleReceipt = receipts.find((r: any) => r?.nativeData?.appStoreReceipt);
        // No receipt held by the plugin: read the one iOS keeps on the device (no network).
        const receiptData: string | undefined = appleReceipt?.nativeData?.appStoreReceipt ?? (await loadAppleReceiptFromDisk());

        if (!receiptData) {
          // StoreKit 2 has no monolithic receipt: validate the signed transactions of what is owned instead.
          for (const jws of ownedSignedTransactions(store)) {
            const answer = await validateReceiptWithServer(user.id, '', undefined, '', undefined, { signedTransaction: jws });
            if (answer.transient) restoreValidationTransient = true;
            if (answer.valid && answer.active) {
              restoreConfirmed = true;
              finishAwaitingPurchases();
              return { restored: true, message: 'Your Premium is back.' };
            }
            const linked = errorMessageOf(answer.error);
            if (linked && linked.toLowerCase().includes('already linked')) return { restored: false, message: linked };
          }
          return { restored: false, message: NOT_FOUND_MESSAGE };
        }

        noopLog('[IAP] Validating restored Apple receipt...');
        const { valid, active, error, transient } = await validateReceiptWithServer(user.id, '', undefined, receiptData);
        if (transient) restoreValidationTransient = true;
        if (valid && active) {
          try { localStorage.removeItem('driplove_iap_user_id'); } catch (e) {}
          restoreConfirmed = true;
          finishAwaitingPurchases();
          return { restored: true, message: 'Your Premium is back.' };
        }
        const message = extractValidationErrorMessage(error);
        if (message && message.toLowerCase().includes('already linked')) {
          return { restored: false, message };
        }
        // Our server could not be reached: that says nothing about the
        // subscription, so never tell a paying member it "may have ended"
        // (same wording as the Google Play restore).
        if (transient) {
          return { restored: false, message: "We couldn't reach our server. Your purchase is safe - please try again in a moment." };
        }
        return { restored: false, message: NOT_FOUND_MESSAGE };
      } catch (error) {
        console.error('[IAP] Error during restore:', error);
        return { restored: false, message: "Couldn't restore. Please try again." };
      }
    };

    // The restore routine is the only place that finishes the transactions the
    // store approved during the restore - after its own validation, and only
    // when the server confirmed it (otherwise they stay unfinished, so the
    // store redelivers them on a later launch).
    const runRestore = async () => {
      try {
        return await doRestore();
      } finally {
        const queued = restoreApprovedQueue.splice(0);
        // They are finished unless a purchase is still waiting for confirmation and this restore did not confirm Premium: then
        // they stay unfinished (the store redelivers them, and the purchase is settled on the next launch).
        if (!restoreValidationTransient && (restoreConfirmed || pendingMarkerAgeMs() === null)) queued.forEach(finishTransaction);
      }
    };

    const result = await Promise.race([runRestore(), safetyTimeout]);
    finish(result);
  });
}

// Debug helper function
