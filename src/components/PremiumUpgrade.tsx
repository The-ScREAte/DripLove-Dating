
import React, { useCallback, useMemo, useRef, useState } from 'react';
import PaystackPaymentModal from './PaystackPaymentModal';
import '@/components/premium/premium-fit.css';
import PaywallLegal from './premium/PaywallLegal';
import { usePopupBusy } from '@/popups/hooks';
import { isIOS, isNativeApp } from '@/utils/iap';
import { buyPlan, restorePurchases } from '../iap';
import { buyGooglePlan, canUseGoogleIAP, restoreGooglePurchases, isAndroid, getGoogleProducts } from '../iap-google';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Crown, Heart, RotateCcw, Users, Check, X, Globe, CheckCircle, Sparkles, ChevronLeft, Zap, Lock, MessageCircleHeart, LoaderCircle } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useEnhancedSubscription } from '@/hooks/useEnhancedSubscription';
import { usePricingConfig } from '@/hooks/usePricingConfig';
import { useFreeTrialOffer } from '@/hooks/useFreeTrialOffer';
import { usePlanOffers, requestPlanOffersRefresh, type PlanOffers } from '@/hooks/usePlanOffers';
import CurrentPlanView from '@/components/premium/CurrentPlanView';
import { openStoreSubscriptionManagement } from '@/utils/manageSubscription';
import { createAlreadyOwnedGuard, isAlreadyOwnedError } from '@/utils/purchaseErrors';
import { readStoreOwnedPlans } from '@/utils/ownedProducts';
import { describeStorePlans } from '@/utils/storeDiagnostics';
import { countsAsConfirmed, shouldClosePremiumPage } from '@/utils/premiumPageClose';
import { useMemberTier } from '@/hooks/useGoldMember';
import PlanPicker from '@/components/premium/PlanPicker';
import PeriodToggle from '@/components/premium/PeriodToggle';
import {
  DEFAULT_PERIOD, DEFAULT_PLAN_ID, FREE_BOOST_MIN, PERIODS, PREMIUM_PLANS, hasUpgradePath, isPlanOffered, FREE_HELLOS, FREE_SWIPES, FREE_UNDOS, GOLD_BOOST_MIN, GOLD_COUNTRIES, GOLD_HELLOS,
  SILVER_BOOST_MIN, SILVER_COUNTRIES, SILVER_HELLOS, SILVER_LIKERS, SILVER_SWIPES, SILVER_UNDOS, allProductIds, planForProductId,
  type HeldPlan, type PremiumPeriod, type PremiumPlanId,
} from '@/constants/premiumPlans';
import { convertCurrency } from '@/services/exchangeRateService';
import { useTranslation } from 'react-i18next';
import { Capacitor } from '@capacitor/core';
import { PREMIUM_CONFIRMED_EVENT, PURCHASE_SETTLED_EVENT } from '@/utils/purchaseFlow';

/** How long the button may stay on "Processing..." after the store took the payment, if the purchase flow never reports back. */
const PURCHASE_LOADING_SAFETY_MS = 75_000;
 
type TimeoutHandle = ReturnType<typeof setTimeout>

type CdvStoreProduct = {
  owned?: boolean
  getOffer?: () => unknown
  title?: string
  description?: string
}

type CdvStoreWhen = {
  productUpdated: (cb: () => void) => CdvStoreWhen
  verified: (cb: (r?: unknown) => void) => CdvStoreWhen
  unverified: (cb: (r?: unknown) => void) => CdvStoreWhen
}

type CdvStore = {
  get?: (id: string) => CdvStoreProduct | undefined
  when?: () => CdvStoreWhen
  error?: (cb: (e?: unknown) => void) => void
}

function getCdvStore(): CdvStore | undefined {
  return (window as unknown as { CdvPurchase?: { store?: CdvStore } }).CdvPurchase?.store
}

function isFlagEnabled(flagName: 'iapInitializationFailed' | 'googleIapInitializationFailed'): boolean {
  const flags = window as unknown as {
    iapInitializationFailed?: boolean
    googleIapInitializationFailed?: boolean
  }
  return flags[flagName] === true
}

function isCancellationError(err: unknown): boolean {
  const message =
    typeof err === 'object' && err && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
      ? ((err as { message: string }).message || '').toLowerCase()
      : ''

  const code =
    typeof err === 'object' && err && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined

  // 6777006 = the purchase plugin's "user cancelled" code (App Store and Google Play)
  return message.includes('cancel') || code === 'UserCancel' || code === 2 || code === 6777006
}

function getProductId(value: unknown): string | undefined {
  if (typeof value !== 'object' || !value) return undefined
  if (!('productId' in value)) return undefined
  const productId = (value as { productId?: unknown }).productId
  return typeof productId === 'string' ? productId : undefined
}

interface PremiumUpgradeProps {
  currentUser: ({ id?: string | null; email?: string | null } & Record<string, unknown>);
  onClose?: () => void;
  /** Which plan starts selected (a paid member is only offered the plans they can switch to). */
  preselectedPlan?: 'silver' | 'gold';
  /** From a smart-suggestion push: who's waiting, without saying who (shown above the plans). */
  teaser?: { title: string; detail?: string | null };
}

const PremiumUpgrade = ({ currentUser, onClose, preselectedPlan, teaser }: PremiumUpgradeProps) => {
  const { t, i18n } = useTranslation();
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [showPaymentOptions, setShowPaymentOptions] = useState(false);
  const [paymentType, setPaymentType] = useState<'subscription' | 'one-time' | 'iap' | 'google_iap' | null>(null);
  const [iapLoading, setIapLoading] = useState(false);
  const [canBuy, setCanBuy] = useState(false);
  const [iapLoadingTimeout, setIapLoadingTimeout] = useState(false);
  const [restoreLoading, setRestoreLoading] = useState(false);
  
  // Google IAP state
  const [canBuyGoogle, setCanBuyGoogle] = useState(false);
  const [googleIapLoading, setGoogleIapLoading] = useState(false);
  const [googleIapLoadingTimeout, setGoogleIapLoadingTimeout] = useState(false);
  const [googlePrice, setGooglePrice] = useState<string | null>(null);
  const canBuyRef = useRef(canBuy);
  const googleCanBuyRef = useRef(canBuyGoogle);
  React.useEffect(() => {
    canBuyRef.current = canBuy;
  }, [canBuy]);

  React.useEffect(() => {
    googleCanBuyRef.current = canBuyGoogle;
  }, [canBuyGoogle]);
  
  // While any payment step is in flight no other popup may appear on top of it
  // (the coordinator in src/popups decides WHEN; we only report that we're busy).
  usePopupBusy('payment', loading || iapLoading || googleIapLoading || restoreLoading || showPaymentModal || showPaymentOptions);

  // Enhanced subscription status monitoring
  const { subscriptionStatus, isPremium, refetch: refetchSubscription } = useEnhancedSubscription();
  // Read inside the long-lived IAP store listener below via a ref, same pattern
  // as canBuyRef/googleCanBuyRef, since that effect only runs once on mount.
  // the 3-minute "still waiting" timers of the purchase buttons: all cleared when the page closes (a timer left behind
  // would show its toast on whatever screen the member is on by then)
  const purchaseTimersRef = useRef<Set<TimeoutHandle>>(new Set());
  // True only once a purchase STARTED ON THIS PAGE has gone through to the store. The page may close itself only then: a
  // confirmation of something else (a background re-check of an old purchase) must never throw a member off a page they opened.
  const startedHereRef = useRef(false);
  // The restore button's action, for the places that are defined before it ("already owned" in a purchase).
  const restoreRef = useRef<() => void>(() => undefined);
  // "Already owned" arrives twice (the error listener and the rejected order): one toast and one restore, never two.
  const alreadyOwnedRef = useRef<() => void>(() => undefined);
  const alreadyOwnedGuardRef = useRef(createAlreadyOwnedGuard());
  const restoreRunningRef = useRef(false);
  // Hidden status panel: tap the title five times (within 4 s) to see what the store gave the app for each plan.
  const titleTaps = useRef<number[]>([]);
  const [showStoreStatus, setShowStoreStatus] = useState(false);
  React.useEffect(() => {
    const timers = purchaseTimersRef.current;
    return () => {
      timers.forEach(clearTimeout);
      timers.clear();
    };
  }, []);
  const refetchSubscriptionRef = useRef(refetchSubscription);
  React.useEffect(() => {
    refetchSubscriptionRef.current = refetchSubscription;
  }, [refetchSubscription]);

  const deviceIsNative = isNativeApp();
  const deviceIsAndroid = isAndroid();
  const deviceIsIos = isIOS();
  const isAndroidNative = deviceIsAndroid && deviceIsNative;
  const isIosNative = deviceIsIos && deviceIsNative;
  const showRestoreButton = (deviceIsIos || deviceIsAndroid) && deviceIsNative;
  // Paystack shows on ALL web (any OS, including an iPhone's mobile
  // browser - isIOS() matches on user-agent too, not just native platform,
  // and a browser never has Apple/Google IAP available regardless of OS).
  // Temporarily disabled on the Android native app only - Google Play
  // Billing (IAP) is the sole payment path there for now.
  const showPaystackOption = !deviceIsNative;
  // No payment method matched any of the blocks below at all - a real device
  // reaching this is always a bug (every device falls into exactly one
  // matrix cell above), not a legitimate "nothing to show" state. Root cause
  // seen in practice: Capacitor.isNativePlatform() (isNativeApp() above) can
  // still read false for a moment while the native bridge finishes setting
  // up, since it has no async/ready signal to await - deviceIsNative/
  // isIosNative/isAndroidNative are recomputed fresh every render, so a
  // forced re-render shortly after mount (below) usually self-corrects it
  // before this ever gets seen. This stays as a safety net for any other way
  // that gap could show up, so the modal can never render visibly empty.
  const noPaymentMethodMatched = !(isIosNative || isAndroidNative || showPaystackOption);
  const [nativeCheckTick, setNativeCheckTick] = useState(0);
  React.useEffect(() => {
    const timer = setTimeout(() => setNativeCheckTick((v) => v + 1), 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  void nativeCheckTick;

  React.useEffect(() => {
    const productUpdateTimeouts: TimeoutHandle[] = [];
    // The store plugin has no way to remove a listener, so every time this page opens another set stays behind. Once the
    // page is closed they must do nothing (they used to keep showing "Purchase cancelled" for a payment sheet closed
    // from somewhere else, like the trial pop-up).
    let pageOpen = true;

    function onProductUpdated() {
      if (!pageOpen) return;
      const store = getCdvStore();

      // any of our App Store products (Silver / Gold, weekly / monthly) being ready is enough to buy
      const hasOffer = allProductIds('ios').some((id) => !!store?.get?.(id)?.getOffer?.());
      setCanBuy(hasOffer);

      if (hasOffer) {
        setIapLoadingTimeout(false);
      }

      if (isFlagEnabled('iapInitializationFailed') && !hasOffer) {
        setIapLoadingTimeout(true);
        setCanBuy(false);
      }
    }

    function onVerified(r?: unknown) {
      if (!pageOpen) return;
      const productId = getProductId(r)
      const isOurProduct = !!planForProductId(productId);
      if (isOurProduct) {
        // Covers both Apple and Google purchases - previously only reset the
        // Apple loading flag, so a real successful Google Play purchase left
        // the "Processing..." spinner stuck on and the modal open until the
        // user manually dismissed it.
        setIapLoading(false);
        setGoogleIapLoading(false);
        setShowPaymentOptions(false);
        // The receipt/purchase validator (iap-receipt-validator or
        // google-iap-validator) writes user_subscriptions under the service
        // role, which useEnhancedSubscription's 5-minute poll would
        // eventually pick up on its own - refetch immediately instead so the
        // premium gate flips right away rather than staying stale.
        refetchSubscriptionRef.current?.();
      }
    }

    // "Unverified" is the receipt check failing, which is NOT a cancellation (the purchase code in src/iap.ts / iap-google.ts
    // already tells the member what happened and how to recover), so this only frees the button.
    function onUnverified(r?: unknown) {
      if (!pageOpen) return;
      const productId = getProductId(r)
      const isOurProduct = !!planForProductId(productId);
      if (isOurProduct) setIapLoading(false);
    }

    // Closing the payment sheet is a normal choice, not an error: the member simply lands back on the plans, with the
    // button ready again, and no message to explain what they just did themselves.
    function onError(e?: unknown) {
      if (!pageOpen) return;
      if (isCancellationError(e)) {
        setIapLoading(false);
        setGoogleIapLoading(false);
      } else if (isAlreadyOwnedError(e)) {
        // The store says this account already has the plan: restore it rather than leave the button spinning
        setIapLoading(false);
        setGoogleIapLoading(false);
        alreadyOwnedRef.current();
      }
    }

    // iap-google.ts says so when the purchase it was validating ended WITHOUT taking the member to the success page (the
    // server could not confirm it yet, linked to another account...): the button must not stay on "Processing..." for good.
    const onSettled = () => {
      if (!pageOpen) return;
      setGoogleIapLoading(false);
      setIapLoading(false);
    };
    window.addEventListener('driplove:google-iap-settled', onSettled);
    // Both stores say so when a purchase attempt is over (confirmed or not yet): the button must not stay on "Processing...".
    window.addEventListener(PURCHASE_SETTLED_EVENT, onSettled);

    const store = getCdvStore();
    if (store && store.when && typeof store.when === 'function') {
      try {
        store.when()
          .productUpdated(onProductUpdated)
          .verified(onVerified)
          .unverified(onUnverified);
      } catch (error) {
        console.warn('[UI] Error setting up IAP listeners:', error);
      }
    }

    if (store && store.error && typeof store.error === 'function') {
      try {
        store.error(onError);
      } catch (error) {
        console.warn('[UI] Error setting up global error listener:', error);
      }
    }

    onProductUpdated();
    productUpdateTimeouts.push(setTimeout(onProductUpdated, 1000));

    const loadingTimeout = setTimeout(() => {
      if (!canBuyRef.current) {
        console.warn('[UI] IAP loading timeout - products not available after 8 seconds');
        setIapLoadingTimeout(true);
      }
    }, 8000);

    return () => {
      pageOpen = false;
      window.removeEventListener('driplove:google-iap-settled', onSettled);
      window.removeEventListener(PURCHASE_SETTLED_EVENT, onSettled);
      productUpdateTimeouts.forEach(clearTimeout);
      if (loadingTimeout) {
        clearTimeout(loadingTimeout);
      }
    };
    // No off/unsubscribe in plugin (pageOpen above silences the ones left behind)
  }, [toast]);
  
  // Google IAP initialization effect
  React.useEffect(() => {
    if (!isAndroidNative) return;

    const timeouts: TimeoutHandle[] = [];

    const checkGoogleIAP = async () => {
      // Check every candidate product ID (matches the selection logic used
      // everywhere else - iap-google.ts's buyGoogleMonthly, useFreeTrialOffer)
      // instead of only 'premium_monthly' - if Play Console's live product
      // id is one of the other candidates, checking just this one hardcoded
      // id left canBuyGoogle permanently false and the Subscribe button
      // permanently disabled, even once billing was actually ready.
      const hasOffer = canUseGoogleIAP();
      setCanBuyGoogle(hasOffer);

      if (hasOffer) {
        setGoogleIapLoadingTimeout(false);
        const products = await getGoogleProducts();
        if (products) {
          setGooglePrice(products.price);
        }
      }

      if (isFlagEnabled('googleIapInitializationFailed') && !hasOffer) {
        setGoogleIapLoadingTimeout(true);
        setCanBuyGoogle(false);
      }
    };

    checkGoogleIAP();
    timeouts.push(setTimeout(checkGoogleIAP, 1000));
    timeouts.push(setTimeout(checkGoogleIAP, 3000));

    const loadingTimeout = setTimeout(() => {
      if (!googleCanBuyRef.current) {
        setGoogleIapLoadingTimeout(true);
      }
    }, 8000);

    return () => {
      timeouts.forEach(clearTimeout);
      if (loadingTimeout) {
        clearTimeout(loadingTimeout);
      }
    };
  }, [isAndroidNative]);
  
  // Use pricing config hook - now fetches localized IAP prices directly
  // Pass currentUser.id for country-specific pricing from DB
  const pricingConfig = usePricingConfig(currentUser?.id);
  const { eligibleForTrial: pageTrialEligible, offerInfo: pageTrialOfferInfo } = useFreeTrialOffer(currentUser?.id);

  // Two tiers, Silver and Gold. The choice appears only when the store really sells both; otherwise the screen is the
  // single offer it always was (and buys whichever tier the store has).
  const allOffers = usePlanOffers();
  // A paid member is only offered real switches (longer period, or the same period at a higher tier: see canSwitchTo);
  // a Free member is offered everything. paid or not: the live member tier first (it follows the subscription row at once),
  // this page's own copy until the tier is read.
  const memberTier = useMemberTier(currentUser?.id, isPremium);
  // While the server says the member is entitled (it keeps a short grace after the end date, so a late renewal never flickers)
  // they keep the rules of the plan they hold, and the plan they hold is never offered again.
  const paidNow = memberTier.loaded ? memberTier.premium : !!isPremium;
  // (a legacy "Premium" member has no Silver / Gold plan to switch from: nothing to buy, as before)
  const held: HeldPlan | null = paidNow && memberTier.loaded && (memberTier.gold || memberTier.silver)
    ? { plan: memberTier.gold ? 'gold' : 'silver', period: memberTier.period }
    : null;
  const renewing = memberTier.status !== 'cancelled';
  // What the STORE says this account owns, whatever our database says: an owned plan is never sold again (the store would
  // refuse it as "already owned"); a member our database calls free but the store calls subscribed is offered a Restore.
  const ownedPlans = readStoreOwnedPlans(isIosNative ? 'ios' : isAndroidNative ? 'android' : null);
  const ownedKey = ownedPlans.map((o) => `${o.plan} ${o.period}`).join(',');
  const heldPlanId = held?.plan;
  const heldPeriod = held?.period;
  const byPeriod = useMemo(() => {
    const heldNow: HeldPlan | null = heldPlanId && heldPeriod ? { plan: heldPlanId, period: heldPeriod } : null;
    const out = {} as Record<PremiumPeriod, PlanOffers>;
    for (const p of PERIODS) {
      const offers: PlanOffers['offers'] = {};
      for (const plan of PREMIUM_PLANS) {
        const offer = allOffers.byPeriod[p].offers[plan.id];
        if (offer && isPlanOffered(heldNow, renewing, plan.id, p) && !ownedKey.split(',').includes(`${plan.id} ${p}`)) offers[plan.id] = offer;
      }
      const available = PREMIUM_PLANS.filter((plan) => offers[plan.id]).map((plan) => plan.id);
      out[p] = { offers, canChoose: available.length === PREMIUM_PLANS.length, only: available.length === 1 ? available[0] : null };
    }
    return out;
  }, [allOffers.byPeriod, heldPlanId, heldPeriod, renewing, ownedKey]);
  // Weekly or monthly: the toggle only shows when more than one period still has something on offer.
  const visiblePeriods: PremiumPeriod[] = held || ownedKey ? allOffers.periods.filter((p) => Object.keys(byPeriod[p].offers).length > 0) : allOffers.periods;
  const [chosenPeriod, setChosenPeriod] = useState<PremiumPeriod>(DEFAULT_PERIOD);
  const period: PremiumPeriod = visiblePeriods.includes(chosenPeriod) ? chosenPeriod : (visiblePeriods[0] ?? DEFAULT_PERIOD);
  const planOffers = held || ownedKey ? byPeriod[period] : allOffers.byPeriod[period];
  const [chosenPlan, setChosenPlan] = useState<PremiumPlanId>(preselectedPlan ?? DEFAULT_PLAN_ID);
  // what the plan they hold does next, shown with it
  const heldPlanEnds = memberTier.expiresAt ?? subscriptionStatus?.expires_at ?? null;
  const heldPlanDate = heldPlanEnds ? new Date(heldPlanEnds).toLocaleDateString() : null;
  const heldPlanCancelled = (memberTier.status ?? subscriptionStatus?.status) === 'cancelled';
  const heldTierName = held ? t(`premium.plans.${held.plan}.name`, held.plan === 'gold' ? 'Gold' : 'Silver') : '';
  const periodName = (p: PremiumPeriod) => (p === 'week' ? t('premium.period.week', 'Weekly') : t('premium.period.month', 'Monthly'));
  const activePlan: PremiumPlanId = planOffers.canChoose ? chosenPlan : (planOffers.only ?? 'silver');
  // Both tiers, or the one tier the store is offering right now (the other is not purchasable at this moment, e.g. the account
  // already owns it): either way the plan is a proper plan card with its own name, price and colour, never a bare price.
  const hasPlanCards = planOffers.canChoose || !!planOffers.only;
  const activeOffer = hasPlanCards ? planOffers.offers[activePlan] : undefined;
  const headerTrialEligible = activeOffer ? activeOffer.trial.hasFreeTrial : pageTrialEligible;
  // The whole page takes the colour of the plan that is selected: gold = yellow, silver = silver. (One plain card, no
  // choice, keeps the classic gold look.)
  const silverTheme = hasPlanCards && activePlan === 'silver';
  const theme = silverTheme
    ? { accent: 'text-slate-200', icon: 'text-slate-300', value: 'text-slate-100', tint: 'bg-slate-300/[0.06]', cta: 'bg-gradient-to-r from-slate-100 via-slate-300 to-slate-400 text-slate-900 hover:from-slate-200 hover:to-slate-400 shadow-[0_6px_20px_rgba(148,163,184,0.25)]' }
    : { accent: 'text-yellow-400', icon: 'text-yellow-400', value: 'text-yellow-200', tint: 'bg-yellow-400/[0.06]', cta: '' };
  const tierName = t(`premium.plans.${activePlan}.name`, activePlan === 'gold' ? 'Gold' : 'Silver');
  const headerTrialLabel = activeOffer ? activeOffer.trial.trialPeriodLabel : pageTrialOfferInfo.trialPeriodLabel;
  
  // Extract pricing info - displayPrice contains the full localized price from IAP
  const displayPrice = pricingConfig.displayPrice; // e.g., "$4.99", "₵39.99", "₦4,499"
  // the same price without a trailing "/month", for lines that add their own period ("$9.99 a month")
  const displayPriceBare = displayPrice.replace(/\s*\/\s*(month|mo)\b.*$/i, '');
  // On the apps the store is the only source of a price: no plans and no store price means the store is not answering.
  // (never a leftover price: a price that is not buyable right now must not be shown, so it does not depend on displayPrice)
  const storeHasNoPrice = (isIosNative || isAndroidNative) && allOffers.ready && !planOffers.canChoose && !planOffers.only;
  const monthlyPrice = pricingConfig.monthlyPrice;
  const currency = pricingConfig.currency;
  const currencySymbol = pricingConfig.currencySymbol;
  const ghsPrice = pricingConfig.ghsPrice;
  
  // Paystack pricing (special case):
  // Primary = DB "default international" price (USD) from Admin → converted to GHS via exchange-rate API.
  // Fallback (Android only) = Android localized pricing (Google Play) + its precomputed GHS conversion.
  const defaultInternationalCurrency = pricingConfig.defaultInternationalCurrency;
  // On the web the price follows the chosen tier (Silver = the usual price, Gold = the Gold price from Admin).
  const defaultInternationalPrice =
    activeOffer && showPaystackOption ? String(activeOffer.priceMicros / 1_000_000) : pricingConfig.defaultInternationalPrice;

  const [paystackGhsAmount, setPaystackGhsAmount] = useState<number | null>(null);
  const [paystackUseAndroidFallback, setPaystackUseAndroidFallback] = useState(false);

  React.useEffect(() => {
    let cancelled = false;

    const computePaystackAmount = async () => {
      setPaystackUseAndroidFallback(false);
      setPaystackGhsAmount(null);

      const baseAmount = parseFloat(defaultInternationalPrice || '0');
      if (!Number.isFinite(baseAmount) || baseAmount <= 0) {
        // If DB price is missing/invalid, fall back to existing behavior.
        setPaystackUseAndroidFallback(true);
        setPaystackGhsAmount(null);
        return;
      }

      // Convert DB price → GHS using exchange-rate API (no approximate fallback here).
      const converted = await convertCurrency(baseAmount, (defaultInternationalCurrency || 'USD').toUpperCase(), 'GHS');
      if (cancelled) return;

      if (converted === null) {
        setPaystackUseAndroidFallback(true);
        setPaystackGhsAmount(null);
        return;
      }

      // Keep consistent with existing Paystack flow which uses whole GHS for amounts.
      setPaystackGhsAmount(Math.round(converted));
    };

    computePaystackAmount();
    return () => {
      cancelled = true;
    };
  }, [defaultInternationalPrice, defaultInternationalCurrency]);

  const paystackDisplayCurrency = paystackUseAndroidFallback && isAndroidNative ? currency : 'USD';
  const paystackDisplayAmount = paystackUseAndroidFallback && isAndroidNative
    ? parseFloat(monthlyPrice)
    : parseFloat(defaultInternationalPrice);

  const paystackChargedGhsAmount = paystackGhsAmount !== null
    ? paystackGhsAmount
    : (paystackUseAndroidFallback && isAndroidNative ? parseFloat(ghsPrice) : parseFloat(ghsPrice));

  const paystackButtonSubtitle = (() => {
    const cancel = t('premium.paymentOptions.monthly.subtitle');
    if (paystackUseAndroidFallback && isAndroidNative) {
      // Localized pricing fallback
      return `${currencySymbol}${monthlyPrice}/month • ${cancel}`;
    }
    // The plan chosen on the page: its name, its price and how often it is charged ("Gold · $12.99 a week").
    if (activeOffer) {
      const every = period === 'week' ? t('premium.plans.perWeek', 'per week') : t('premium.plans.perMonth', 'per month');
      return `${tierName} · ${activeOffer.price} ${every} • ${cancel}`;
    }
    // Primary DB USD pricing (one plan on the web)
    return `$${defaultInternationalPrice}/month • ${cancel}`;
  })();
  
  const [paymentMethods, setPaymentMethods] = useState<Array<{ type: 'card' | 'momo' }>>([{ type: 'card' }]);

  const handleUpgrade = () => {
    // Don't allow upgrade if price is still loading
    if (pricingConfig.loading) {
      toast({
        title: 'One moment',
        description: 'Prices are still loading.',
      });
      return;
    }
    
    // A paid member only ever buys a plan they were shown as a switch: never the plain fallback plan (it could be a downgrade).
    if (held && !activeOffer) return;

    // The store gave us no plans, so there is no price to show or to charge (a price on the apps only ever comes from the
    // App Store / Google Play): say what to do instead of opening a sheet that cannot charge.
    if (storeHasNoPrice) {
      toast({
        title: isIosNative ? "Couldn't reach the App Store" : "Google Play isn't available right now",
        description: isIosNative
          ? 'Check your connection and that you are signed in to the App Store, then try again.'
          : 'Check your connection and that you are signed in to the Play Store, then try again.',
        variant: 'destructive',
      });
      return;
    }

    // Check if we're on iOS and IAP initialization has failed
    if (isIosNative && isFlagEnabled('iapInitializationFailed')) {
      toast({
        title: "Couldn't reach the App Store",
        description: 'Check your connection and try again.',
        variant: 'destructive',
      });
      return;
    }
    
    // Both iOS and Android native now have exactly one real purchase path
    // each (Apple IAP; Google Play Billing, since Paystack is disabled on
    // Android for now) - skip the intermediate "Choose Payment Option"
    // modal and go straight to the native purchase sheet, which already
    // shows the trial (or charge) correctly on its own. Only web still
    // shows the modal, since it has a real choice to present (Paystack/card
    // being the only option there doesn't change that it's still a
    // separate, non-native checkout flow worth confirming first).
    if (isIosNative && canBuy) {
      handlePaymentTypeSelection('iap');
      return;
    }
    if (isAndroidNative && canBuyGoogle) {
      handlePaymentTypeSelection('google_iap');
      return;
    }

    setShowPaymentOptions(true);
  };

  // After the store took the payment, the purchase flow (src/iap.ts / iap-google.ts) reports when it is over. If it never does,
  // the button is freed after this long - not the 3 minutes a stuck "Processing..." used to last.
  const armLoadingSafetyReset = useCallback((reset: () => void) => {
    const timeoutId = setTimeout(() => {
      purchaseTimersRef.current.delete(timeoutId);
      reset();
    }, PURCHASE_LOADING_SAFETY_MS);
    purchaseTimersRef.current.add(timeoutId);
  }, []);

  const handlePaymentTypeSelection = useCallback(async (type: 'subscription' | 'one-time' | 'iap' | 'google_iap') => {
    if (type === 'iap') {
      if (!canBuy) {
        // Silently prevent action if not ready
        return;
      }
      setIapLoading(true);
      // Increased timeout to 3 minutes for slower connections/payment processing
      const timeoutId = setTimeout(() => {
        purchaseTimersRef.current.delete(timeoutId);
        setIapLoading(false);
        toast({
          title: 'Taking longer than usual',
          description: 'Please try again in a moment.',
        });
      }, 180000);
      purchaseTimersRef.current.add(timeoutId);
      const stopTimer = () => {
        clearTimeout(timeoutId);
        purchaseTimersRef.current.delete(timeoutId);
      };
      try {
        startedHereRef.current = true;
        await buyPlan(activePlan, period);
        stopTimer();
        // Paid: the purchase flow takes over and says when it is done (PURCHASE_SETTLED_EVENT). This only frees the button if
        // nothing ever does.
        armLoadingSafetyReset(() => setIapLoading(false));
      } catch (err: unknown) {
        startedHereRef.current = false;
        stopTimer();
        setIapLoading(false);

        if (isAlreadyOwnedError(err)) {
          // The account already has this plan: restore it instead of apologising.
          alreadyOwnedRef.current();
        } else if (!isCancellationError(err)) {
          toast({
            title: "Couldn't finish your purchase",
            description: 'Check your connection and try again.',
          });
        }
      }
    } else if (type === 'google_iap') {
      if (!canBuyGoogle) {
        return;
      }
      setGoogleIapLoading(true);
      // Increased timeout to 3 minutes for slower connections/payment processing
      const timeoutId = setTimeout(() => {
        purchaseTimersRef.current.delete(timeoutId);
        toast({
          title: 'Still waiting for Google Play',
          description: "If Google Play's payment screen is still open, finish there. Only try again if Google Play shows an error.",
        });
      }, 180000);
      purchaseTimersRef.current.add(timeoutId);
      const stopTimer = () => {
        clearTimeout(timeoutId);
        purchaseTimersRef.current.delete(timeoutId);
      };
      try {
        startedHereRef.current = true;
        await buyGooglePlan(activePlan, period);
        stopTimer();
        armLoadingSafetyReset(() => setGoogleIapLoading(false));
      } catch (err: unknown) {
        startedHereRef.current = false;
        stopTimer();
        setGoogleIapLoading(false);

        if (isAlreadyOwnedError(err)) {
          // The account already has this plan: restore it instead of apologising.
          alreadyOwnedRef.current();
        } else if (!isCancellationError(err)) {
          toast({
            title: "Couldn't finish your purchase",
            description: 'Check your connection and try again.',
          });
        }
      }
    } else {
      // Card checkout charges the chosen plan converted to cedis at today's rate. If that conversion is not ready, never fall
      // back to another plan's amount: ask the member to try again (nothing is charged).
      if ((activeOffer && paystackGhsAmount === null) || !Number.isFinite(paystackChargedGhsAmount)) {
        toast({ title: "Couldn't load today's price", description: 'Please try again in a moment.', variant: 'destructive' });
        return;
      }
      setPaymentType(type);
      setShowPaymentOptions(false);
      setShowPaymentModal(true);
    }
  }, [canBuy, canBuyGoogle, toast, activePlan, period, activeOffer, paystackGhsAmount, paystackChargedGhsAmount, armLoadingSafetyReset]);

  const handlePaymentSuccess = () => {
    // Removed: Premium activated toast
    setShowPaymentModal(false);
    
    // Refetch subscription status to update UI
    refetchSubscription();
    
    if (onClose) onClose();
    // Optionally, trigger a refetch of subscription status here
    window.location.href = '/discover?upgraded=1';
  };

  const handleRestorePurchases = async () => {
    if (restoreRunningRef.current) return; // one restore at a time (a ref: a second tap or error in the same instant sees it at once)
    restoreRunningRef.current = true;
    setRestoreLoading(true);
    try {
      // Start restore purchases
      // Call the appropriate restore function based on platform with timeout protection
      let restoreResult: { restored: boolean; message: string };
      
      const restorePromise = isAndroidNative 
        ? restoreGooglePurchases() 
        : restorePurchases();
      
      // Add timeout protection for the restore operation. The underlying
      // restore functions already have their own ~30s safety timeout with a
      // real, correctly-worded result -- this outer timeout is only a last
      // resort in case that promise never settles at all, so it's set just
      // above that to let the inner timeout win first in the normal case.
      const timeoutPromise = new Promise<{ restored: boolean; message: string }>((_, reject) => {
        setTimeout(() => reject(new Error('Restore timeout')), 35000);
      });
      
      try {
        restoreResult = await Promise.race([restorePromise, timeoutPromise]);
      } catch (timeoutError) {
        // On timeout, check the database directly
        await refetchSubscription();
        // Small delay for refetch to complete
        await new Promise(resolve => setTimeout(resolve, 500));
        
        // Check if subscription is now active
        const { data: subData } = await supabase
          .from('user_subscriptions')
          .select('status, expires_at')
          .eq('user_id', currentUser?.id)
          .maybeSingle();
        
        if (subData?.status === 'active' && new Date(subData.expires_at) > new Date()) {
          restoreResult = { restored: true, message: 'Your Premium is back.' };
        } else {
          restoreResult = { restored: false, message: "We couldn't find an active subscription." };
        }
      }
      
      // Refetch subscription status
      await refetchSubscription();
      
      if (restoreResult.restored) {
        // Successfully restored - redirect to success page
        toast({
          title: (
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle className="w-4 h-4 text-green-500" /> Premium restored
            </span>
          ),
          description: 'Taking you there now...',
        });
        // Small delay for toast to show
        setTimeout(() => {
          window.location.href = '/payment-success?status=successful&payment_type=restore';
        }, 1000);
        return; // Don't set loading to false since we're redirecting
      } else {
        // No subscription found to restore - show the message from restore result
        toast({
          title: 'Nothing to restore',
          description: restoreResult.message || "We couldn't find an active subscription. If you bought one before, it may have ended.",
          variant: 'destructive',
        });
      }
    } catch (error: unknown) {
      console.error('[PremiumUpgrade] Restore error:', error);
      
      // Even on error, check if subscription is actually active
      try {
        const { data: subData } = await supabase
          .from('user_subscriptions')
          .select('status, expires_at')
          .eq('user_id', currentUser?.id)
          .maybeSingle();
        
        if (subData?.status === 'active' && new Date(subData.expires_at) > new Date()) {
          toast({
            title: (
            <span className="inline-flex items-center gap-1.5">
              <CheckCircle className="w-4 h-4 text-green-500" /> Premium is active
            </span>
          ),
            description: 'Taking you there now...',
          });
          setTimeout(() => {
            window.location.href = '/payment-success?status=successful&payment_type=restore';
          }, 1000);
          return;
        }
      } catch (dbError) {
        console.error('[PremiumUpgrade] Error checking subscription:', dbError);
      }
      
      toast({
        title: "Couldn't restore",
        description: 'Check your connection and try again.',
        variant: 'destructive',
      });
    } finally {
      restoreRunningRef.current = false;
      setRestoreLoading(false);
    }
  };

  restoreRef.current = () => { void handleRestorePurchases(); };
  alreadyOwnedRef.current = () => {
    if (!alreadyOwnedGuardRef.current(restoreRunningRef.current)) return;
    toast({ title: 'You already have this plan. Restoring it now.' });
    restoreRef.current();
  };

  // English names in sentence case (other languages keep their translations). The free daily swipe
  // count is the real limit (50: discover_swipe on the server, FREE_DAILY_SWIPE_LIMIT in DripCheck) -
  // this row used to say "15-20 per day".
  const english = (i18n.resolvedLanguage || i18n.language || 'en').toLowerCase().startsWith('en');
  // One short row per benefit: Free, Silver, Gold. Every number here is enforced on the server (see the tier migrations).
  const comparison = useMemo(() => {
    const name = (key: string, en: string) => (english ? en : t(key));
    const unlimited = t('premium.features.unlimitedSwipes.premium');
    const perDay = (count: number) => t('premium.features.unlimitedSwipes.freeCount', { count, defaultValue: '{{count}} a day' });
    const perWeek = (count: number) => t('premium.compare.perWeek', { count, defaultValue: '{{count}} a week' });
    const boost = (count: number, anytime: boolean) =>
      anytime
        ? t('premium.compare.boostAny', { count, defaultValue: '{{count}} min, anytime' })
        : t('premium.compare.boostDaily', { count, defaultValue: '{{count}} min, daily' });
    const extra = (count: number) => t('premium.compare.countriesN', { count, defaultValue: '{{count}} extra' });
    return [
      { key: 'swipes', name: name('premium.features.unlimitedSwipes.name', 'Daily swipes'), free: perDay(FREE_SWIPES), silver: perDay(SILVER_SWIPES), gold: unlimited, icon: Heart },
      { key: 'undo', name: t('premium.features.reverseDislikes.name'), free: perDay(FREE_UNDOS), silver: perDay(SILVER_UNDOS), gold: unlimited, icon: RotateCcw },
      { key: 'liked', name: t('premium.features.seeWhoLiked.name'), free: t('premium.features.seeWhoLiked.free'), silver: t('premium.compare.latest', { count: SILVER_LIKERS, defaultValue: 'Latest {{count}}' }), gold: t('premium.features.seeWhoLiked.premium'), icon: Users },
      { key: 'boost', name: t('premium.features.boost.name', 'Boost'), free: boost(FREE_BOOST_MIN, false), silver: boost(SILVER_BOOST_MIN, true), gold: boost(GOLD_BOOST_MIN, true), icon: Zap },
      { key: 'hellos', name: t('premium.compare.hellosName', 'Hellos'), free: perWeek(FREE_HELLOS), silver: perWeek(SILVER_HELLOS), gold: perWeek(GOLD_HELLOS), icon: MessageCircleHeart },
      { key: 'countries', name: name('premium.features.unlockCountries.name', 'Extra countries'), free: '-', silver: extra(SILVER_COUNTRIES), gold: extra(GOLD_COUNTRIES), icon: Globe },
      { key: 'priority', name: t('premium.compare.priorityName', 'Priority'), free: '-', silver: t('premium.compare.mid', 'Mid'), gold: t('premium.compare.high', 'High'), icon: Crown },
    ];
  }, [t, english]);

  // Defense-in-depth: every screen that opens this component already checks
  // isPremium before doing so, but this component's own isPremium could still
  // flip true *while mounted* - right after a purchase completes (via the
  // refetch above) or after the stale-state window closes on its own. Without
  // this, a user could sit on the purchase screen and tap an option again
  // during that window. Once premium is confirmed, show that instead of ever
  // rendering the payment options again.
  // A paid member with nothing to switch to is never thrown out of a page they opened: they see where they are and why there is
  // nothing to buy (CurrentPlanView). The page closes by itself only in the one case that hands over to the "what's unlocked"
  // page: a purchase confirmed while this page was open. It waits for the member's plan AND the prices (closing or deciding
  // earlier hid the real offers from a member whose prices were still loading).
  // A paid member whose plan has not loaded yet: show the placeholder, not every plan (they might see a switch they cannot make).
  const planPending = paidNow && !memberTier.loaded;
  const noSwitches = memberTier.loaded && allOffers.ready && paidNow && !showPaymentModal && (held ? visiblePeriods.length === 0 : true);
  const purchaseBusy = iapLoading || googleIapLoading || restoreLoading || loading;
  const [purchaseConfirmed, setPurchaseConfirmed] = useState(false);
  React.useEffect(() => {
    const onConfirmed = () => setPurchaseConfirmed((was) => countsAsConfirmed(startedHereRef.current, was));
    window.addEventListener?.(PREMIUM_CONFIRMED_EVENT, onConfirmed);
    return () => window.removeEventListener?.(PREMIUM_CONFIRMED_EVENT, onConfirmed);
  }, []);
  const closeAfterPurchase = shouldClosePremiumPage({ startedHere: startedHereRef.current, confirmed: purchaseConfirmed, noSwitches, busy: purchaseBusy });
  React.useEffect(() => {
    if (closeAfterPurchase) onClose?.();
  }, [closeAfterPurchase, onClose]);
  const currentPlanKind = held ? (hasUpgradePath(held) ? 'unavailable' : 'highest') : 'legacy';
  // Once per page: which of the four plans the store really offered when there was nothing to switch to (so "I can't change
  // my plan" can be understood from the log).
  const warnedNoSwitches = useRef(false);
  React.useEffect(() => {
    if (!noSwitches || purchaseConfirmed || warnedNoSwitches.current) return;
    warnedNoSwitches.current = true;
    const purchasable: Record<string, boolean> = {};
    for (const p of PERIODS) for (const plan of PREMIUM_PLANS) purchasable[`${plan.id} ${p}`] = !!allOffers.byPeriod[p].offers[plan.id];
    console.warn('[Premium] Nothing to switch to.', { state: currentPlanKind, held: heldPlanId ? `${heldPlanId} ${heldPeriod}` : null, status: memberTier.status, expiresAt: memberTier.expiresAt, storeHasPurchasable: purchasable });
  }, [noSwitches, purchaseConfirmed, currentPlanKind, heldPlanId, heldPeriod, memberTier.status, memberTier.expiresAt, allOffers.byPeriod]);
  const [retrying, setRetrying] = useState(false);
  const retryTimer = useRef<TimeoutHandle | null>(null);
  React.useEffect(() => () => { if (retryTimer.current) clearTimeout(retryTimer.current); }, []);
  const retryOffers = () => {
    setRetrying(true);
    requestPlanOffersRefresh();
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = setTimeout(() => setRetrying(false), 2500);
  };
  const storeName = isIosNative ? t('premium.current.appStore', 'the App Store') : isAndroidNative ? t('premium.current.googlePlay', 'Google Play') : t('premium.current.theStore', 'the store');
  const ownedTierName = ownedPlans.length > 0 ? t(`premium.plans.${ownedPlans.some((o) => o.plan === 'gold') ? 'gold' : 'silver'}.name`, ownedPlans.some((o) => o.plan === 'gold') ? 'Gold' : 'Silver') : '';
  if (closeAfterPurchase) return null;
  if (noSwitches && !purchaseBusy) {
    return (
      <CurrentPlanView
        kind={currentPlanKind}
        tier={held?.plan}
        tierName={held ? heldTierName : undefined}
        periodName={held ? periodName(held.period) : undefined}
        dateLine={heldPlanDate ? (heldPlanCancelled
          ? t('premium.already.ends', { date: heldPlanDate, defaultValue: 'Ends on {{date}}' })
          : t('premium.already.renews', { date: heldPlanDate, defaultValue: 'Renews on {{date}}' })) : null}
        storeName={storeName}
        cancelled={!!held && heldPlanCancelled}
        retrying={retrying}
        onRetry={retryOffers}
        onManage={isIosNative || isAndroidNative ? () => { void openStoreSubscriptionManagement(); } : null}
        onClose={() => (onClose ? onClose() : window.history.back())}
      />
    );
  }

  return (
  <div
    className="h-full w-full overflow-y-auto"
    style={{
      // The popup host (src/popups/registry.tsx) already keeps the whole page clear of the notch and the home indicator, so the
      // inset is NOT added again here. The floating bottom bar is hidden while this page is up (html[data-popup-blocking]
      // .dl-under-popup, src/popups/popups.css), so no room is reserved for it: a small breathing space only.
      paddingBottom: '12px',
      background: 'linear-gradient(to bottom, rgba(0,0,0,0.95), rgba(20,10,20,0.92))',
      paddingTop: '8px',
      // Keep the responsive horizontal padding via remaining classes on inner container
      paddingLeft: 'env(safe-area-inset-left, 0px)',
      paddingRight: 'env(safe-area-inset-right, 0px)',
      minHeight: '100%',
      position: 'relative'
    }}
  >
      <div
        className="max-w-md mx-auto px-4 sm:px-5 dl-rise flex flex-col"
        style={{ minHeight: '100%' }}
      >
          {/* Header */}
          <div className="prem-head relative flex items-center justify-center">
            <button
              type="button"
              onClick={() => (onClose ? onClose() : window.history.back())}
              aria-label={t('premium.back', 'Back')}
              className="absolute left-0 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center text-white active:opacity-60 transition-opacity"
              style={{ background: 'none', border: 'none', padding: 0 }}
            >
              <ChevronLeft className="h-7 w-7" strokeWidth={2.5} />
            </button>
            <div className="text-center">
              <div className="flex items-center justify-center gap-2">
                <Crown className={`h-5 w-5 ${theme.icon}`} aria-hidden="true" />
                <h1
                  className="text-lg font-bold tracking-tight text-white"
                  onClick={() => {
                    const now = Date.now();
                    titleTaps.current = [...titleTaps.current.filter((x) => now - x < 4000), now];
                    if (titleTaps.current.length >= 5) { titleTaps.current = []; setShowStoreStatus((v) => !v); }
                  }}
                >{t('premium.upgradeButton')}</h1>
              </div>
              <p className={held ? 'mt-0.5 text-xs text-white/55' : 'mx-auto mt-1 max-w-[280px] text-[13px] italic leading-snug text-pink-100/75'}>{held ? t('premium.switch.subtitle', { defaultValue: "You're on {{plan}} · {{period}}", plan: heldTierName, period: periodName(held.period) }) : t('premium.heart', 'Invest in love, and love will find its way back to you.')}</p>
              {held && heldPlanDate && (
                <p className="mt-0.5 text-[11px] text-white/40">
                  {heldPlanCancelled
                    ? t('premium.already.ends', { date: heldPlanDate, defaultValue: 'Ends on {{date}}' })
                    : t('premium.already.renews', { date: heldPlanDate, defaultValue: 'Renews on {{date}}' })}
                </p>
              )}
            </div>
          </div>

          {/* From a smart-suggestion push: someone is waiting, and Premium shows who */}
          {teaser && (
            <div className="mx-auto mb-5 flex max-w-md items-center gap-3.5 rounded-2xl border border-pink-400/25 bg-gradient-to-br from-pink-500/15 via-fuchsia-500/10 to-purple-500/15 p-3.5 text-left">
              <span
                className="relative grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-full bg-gradient-to-br from-pink-400/60 to-purple-500/60"
                aria-hidden="true"
              >
                <span className="absolute inset-0 backdrop-blur-md" />
                <Lock className="relative h-5 w-5 text-white" />
              </span>
              <span className="min-w-0">
                <span className="block text-[15px] font-semibold leading-snug text-white">{teaser.title}</span>
                {teaser.detail && <span className="mt-0.5 block text-[13px] leading-snug text-white/70">{teaser.detail}</span>}
                <span className="mt-1 block text-[12px] font-semibold text-pink-300">{t('premium.teaser.cta', 'Upgrade to see who it is')}</span>
              </span>
            </div>
          )}

          {/* The store says this account already has a plan that our records do not show: offer to restore it, never to buy it again */}
          {!paidNow && memberTier.loaded && ownedPlans.length > 0 && (
            <div role="status" className="mb-3 rounded-xl border border-sky-300/40 bg-sky-300/[0.07] px-4 py-3 text-center">
              <p className="text-sm font-semibold text-white">{t('premium.owned.title', { defaultValue: 'We found your {{plan}} subscription', plan: ownedTierName })}</p>
              <p className="mt-0.5 text-xs text-white/65">{t('premium.owned.hint', 'Restore it to unlock everything again.')}</p>
              <button
                type="button"
                onClick={handleRestorePurchases}
                disabled={restoreLoading}
                className="mt-2 inline-flex h-9 min-h-0 items-center justify-center gap-1.5 rounded-full border border-white/25 px-4 text-xs font-semibold text-white transition-opacity active:opacity-70 disabled:opacity-60"
              >
                {restoreLoading && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {t('premium.owned.restore', 'Restore')}
              </button>
            </div>
          )}

          {/* Plans: Silver and Gold (one card when the store sells a single product) */}
          <section aria-label={t('premium.plans.choose', 'Choose your plan')}>
            {visiblePeriods.length > 1 && (
              <PeriodToggle periods={visiblePeriods} selected={period} onSelect={setChosenPeriod} saving={allOffers.saving[activePlan] ?? null} tone={activePlan} disabled={iapLoading || googleIapLoading} />
            )}
            {!allOffers.ready || planPending ? (
              // the price list is still being read: a quiet placeholder, never a half-built plan card
              <div className="space-y-2" aria-busy="true" aria-label={t('premium.plans.loading', 'Loading plans')}>
                <div className="h-8 animate-pulse rounded-full bg-white/[0.06]" />
                <div className="h-[76px] animate-pulse rounded-xl bg-white/[0.06]" />
                <div className="h-[76px] animate-pulse rounded-xl bg-white/[0.04]" />
              </div>
            ) : hasPlanCards ? (
              <PlanPicker offers={planOffers} selected={activePlan} onSelect={setChosenPlan} period={period} disabled={iapLoading || googleIapLoading} />
            ) : storeHasNoPrice ? (
              // On the apps a plan is only ever shown with the store's own name and price. With none to show: say so, never a
              // leftover price in a colour that belongs to no plan.
              <div role="status" className="rounded-xl border border-white/15 bg-white/[0.04] px-4 py-4 text-center">
                <p className="text-[13px] leading-snug text-sky-300">
                  {isIosNative
                    ? t('premium.plans.storeUnavailableIos', "Prices come from the App Store and can't be reached right now.")
                    : t('premium.plans.storeUnavailableAndroid', "Prices come from Google Play and can't be reached right now.")}
                </p>
                <button
                  type="button"
                  onClick={retryOffers}
                  disabled={retrying}
                  className="mt-3 inline-flex h-9 min-h-0 items-center justify-center gap-1.5 rounded-full border border-white/25 px-4 text-xs font-semibold text-white transition-opacity active:opacity-70 disabled:opacity-60"
                >
                  {retrying && <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                  {t('premium.current.tryAgain', 'Try again')}
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-yellow-400/60 bg-yellow-400/[0.06] px-4 py-3.5 text-center">
                {headerTrialEligible ? (
                  <>
                    <p className="text-base font-bold text-yellow-400">
                      {`Free for ${headerTrialLabel || 'a limited time'}`}
                    </p>
                    <p className="mt-0.5 text-xs text-white/70">
                      {`then ${pageTrialOfferInfo.priceAfterTrial || (pricingConfig.loading ? '...' : displayPrice)}/month`}
                    </p>
                    {Capacitor.getPlatform() === 'android' && (
                      <p className="mt-1 text-[11px] text-white/50">Cancelling during the free trial ends Premium immediately.</p>
                    )}
                  </>
                ) : (
                  <p className="text-xl font-bold text-white">{pricingConfig.loading ? '...' : displayPrice || '\u2014'}</p>
                )}
                <p className="mt-0.5 text-[11px] font-medium text-sky-300">{t('premium.monthlySubscription')}</p>
              </div>
            )}
            {held && heldPlanCancelled && (isIosNative || isAndroidNative) && (
              <button
                type="button"
                onClick={() => { void openStoreSubscriptionManagement(); }}
                className="mx-auto mt-2 block text-xs font-medium text-white/65 underline underline-offset-2 transition-opacity active:opacity-60"
              >
                {t('premium.current.changeOrResumeIn', { defaultValue: 'Change or resume in {{store}}', store: storeName })}
              </button>
            )}
          </section>

          {showStoreStatus && (
            <div role="note" className="mt-2 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-2 text-left text-[11px] leading-snug text-white/70">
              <p className="mb-1 font-semibold text-white/85">Store status</p>
              {describeStorePlans(isIosNative ? 'ios' : isAndroidNative ? 'android' : null).map((line) => <p key={line}>{line}</p>)}
              <p className="mt-1 text-white/50">{`Member: ${memberTier.loaded ? (memberTier.premium ? `${memberTier.gold ? 'Gold' : memberTier.silver ? 'Silver' : 'Premium'} ${memberTier.period}, ${memberTier.status ?? 'active'}` : 'free') : 'loading'}`}</p>
            </div>
          )}

          {/* Call to action: right under the plans, compact */}
          <div className="prem-cta-wrap text-center">
            <Button
              variant="premium"
              className={`dl-cta-shine relative h-12 min-h-0 w-full overflow-hidden text-[15px] ${theme.cta}`}
              onClick={handleUpgrade}
              disabled={iapLoading || googleIapLoading || !allOffers.ready || planPending}
            >
              {purchaseBusy ? <LoaderCircle className="mr-2 h-5 w-5 animate-spin" aria-hidden="true" /> : <Crown className="mr-2 h-4 w-4" aria-hidden="true" />}
              {purchaseBusy ? 'Processing your purchase…' : headerTrialEligible
                ? 'Start free trial'
                : held && hasPlanCards
                  ? t('premium.plans.switchTo', { defaultValue: 'Switch to {{plan}} · {{period}}', plan: tierName, period: periodName(period) })
                  : hasPlanCards
                    ? t('premium.plans.continue', { defaultValue: 'Continue with {{plan}}', plan: tierName })
                    : t('premium.upgradeButton')}
            </Button>
            {purchaseBusy && <p role="status" aria-live="polite" className="mt-2 text-sm text-muted-foreground">Waiting for the store to confirm. Please stay on this page.</p>}
            <p className="mt-1.5 text-[11px] text-white/50">
              {headerTrialEligible
                ? t(period === 'week' ? 'premium.plans.thenPriceWeek' : 'premium.plans.thenPrice', { defaultValue: period === 'week' ? 'then {{price}} a week · Cancel anytime' : 'then {{price}} a month · Cancel anytime', price: activeOffer?.trial.priceAfterTrial ?? activeOffer?.price ?? pageTrialOfferInfo.priceAfterTrial ?? displayPriceBare })
                : t('premium.plans.cancelAnytime', 'Cancel anytime')}
            </p>
          </div>

          {/* What the selected plan includes, next to Free (changes with the selection) */}
          <section className="prem-compare flex flex-col overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]" aria-label={t('premium.plans.compare', "What's included")} aria-live="polite">
            <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,1.1fr)] items-center gap-2 border-b border-white/10 bg-white/[0.04] px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider">
              <span className="text-white/50">{t('premium.plans.compare', "What's included")}</span>
              <span className="text-white/50">{held ? heldTierName : t('premium.plans.free', 'Free')}</span>
              <span className={`flex items-center gap-1 ${theme.accent}`}>
                <Crown className="h-3 w-3" aria-hidden="true" />
                {tierName}
              </span>
            </div>
            <ul className="prem-compare-list flex flex-1 flex-col divide-y divide-white/[0.06]">
              {comparison.map((row) => {
                const goldOnly = (planOffers.canChoose || !!held) && row.gold !== row.silver;
                // always the values of the plan that is actually sold (one plain card = that plan, usually Silver)
                const shown = activePlan === 'gold' ? row.gold : row.silver;
                const extra = goldOnly && activePlan === 'gold' && held?.plan !== 'gold';
                return (
                  <li
                    key={row.key}
                    className={`grid grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,1.1fr)] items-center gap-2 prem-compare-row ${extra ? theme.tint : ''}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <row.icon className={`h-3.5 w-3.5 shrink-0 ${theme.icon}`} aria-hidden="true" />
                      <span className="prem-row-name font-medium leading-tight text-white">{row.name}</span>
                    </span>
                    <span className="prem-row-free leading-tight text-white/45">{held ? row[held.plan] : row.free}</span>
                    <span className={`prem-row-val font-semibold leading-tight ${theme.value}`}>
                      {shown}
                      {goldOnly && activePlan === 'silver' && held?.plan !== 'gold' && (
                        <span className="prem-goldhint mt-0.5 block text-[10px] font-medium text-slate-400">
                          {t('premium.plans.goldHint', { defaultValue: 'Gold: {{value}}', value: row.gold })}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>

          <p className="prem-closing mx-auto max-w-[280px] text-center text-[13px] italic leading-snug text-pink-100/75">
            {t('premium.closing', 'Every great love story begins with one brave hello.')}
          </p>

          {/* Footer: restore, renewal terms, trust */}
          <div className="prem-foot text-center">
            {showRestoreButton && (
              <button
                onClick={handleRestorePurchases}
                disabled={restoreLoading}
                className="mb-2 text-xs text-gray-300 underline transition-colors hover:text-white disabled:opacity-50"
              >
                {restoreLoading ? t('premium.restoringPurchases') : t('premium.restorePurchases')}
              </button>
            )}
            <PaywallLegal
              platform={isIosNative ? 'ios' : isAndroidNative ? 'android' : 'web'}
              price={activeOffer?.price ?? (isAndroidNative ? (googlePrice || displayPrice) : displayPrice)}
              period={period}
              showRenewal={false}
            />
          </div>
      </div>

      {/* Payment Type Selection Modal */}
      {showPaymentOptions && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-2 sm:px-4">
          {/* shared pop-up motion (src/motion.css): the scrim fades (opacity only), the card rises + settles */}
          <div className="absolute inset-0 bg-black/60 dl-scrim-in" aria-hidden="true" />
          <div className="bg-neutral-900 border border-pink-500/30 rounded-lg shadow-lg p-3 sm:p-5 w-full max-w-md relative dl-modal-in">
            <button
              onClick={() => {
                setShowPaymentOptions(false);
                // Reset loading states when modal is closed
                setIapLoading(false);
                setGoogleIapLoading(false);
              }}
              className="absolute top-2 right-2 text-gray-400 hover:text-white transition-transform active:scale-90 active:text-white"
            >
              ✕
            </button>
            <h2 className="text-base sm:text-lg font-bold mb-3 text-center text-white">
              {t('premium.paymentOptions.title')}
            </h2>
            <div className="space-y-3">
              {/* Apple IAP - show on iOS native when available */}
              {isIosNative && canBuy && (
                <>
                  <Button variant="socialDark" size="lg" className="w-full h-auto min-h-12 flex-col gap-0 py-2.5 whitespace-normal text-center"
                    onClick={() => handlePaymentTypeSelection('iap')}
                    disabled={iapLoading}
                   
                  >
                    <div className="flex items-center justify-center gap-2 text-sm sm:text-base">
                      {iapLoading ? (
                        <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                        </svg>
                      ) : (
                        <svg className="h-5 w-5 flex-shrink-0" viewBox="0 0 384 512" fill="currentColor" aria-hidden="true">
                          <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
                        </svg>
                      )}
                      <span>
                        {iapLoading
                          ? t('premium.paymentOptions.iap.processing')
                          : pageTrialEligible
                            ? 'Start free trial'
                            : t('premium.paymentOptions.iap.button')}
                      </span>
                    </div>
                    <div className="text-xs opacity-90 mt-0.5">
                      {pageTrialEligible
                        ? `Free for ${pageTrialOfferInfo.trialPeriodLabel || 'a limited time'}, then ${pageTrialOfferInfo.priceAfterTrial || (pricingConfig.loading ? '...' : displayPrice)}/month`
                        : t('premium.paymentOptions.iap.subtitle')}
                    </div>
                  </Button>

                  {/* Auto-renewal disclosure */}
                  <div className="text-[10px] text-gray-400 text-center px-2 -mt-2">
                    {t('premium.paymentOptions.iap.disclosure')}
                  </div>
                </>
              )}
              
              {/* Loading message when IAP is not ready on iOS */}
              {isIosNative && !canBuy && !iapLoadingTimeout && (
                <div className="text-center p-3 bg-sky-500/10 rounded-lg border border-sky-500/30">
                  <div className="text-sky-300 mb-1 text-sm font-semibold">{t('premium.paymentOptions.loading.title')}</div>
                  <div className="text-xs text-sky-400">{t('premium.paymentOptions.loading.message')}</div>
                </div>
              )}
              {isIosNative && !canBuy && iapLoadingTimeout && (
                <div className="text-center p-3 bg-amber-500/10 rounded-lg border border-amber-500/30">
                  <div className="text-amber-300 mb-1 text-sm font-semibold">{t('premium.paymentOptions.unavailable.title')}</div>
                  <div className="text-xs text-amber-400">
                    {t('premium.paymentOptions.unavailable.message')}
                  </div>
                </div>
              )}
              
              {/* Paystack/Card Payment Options - web only for now (temporarily
                  disabled on the Android app, see showPaystackOption above) */}
              {showPaystackOption && (
                <Button variant="primary" size="lg" className="w-full h-auto min-h-12 flex-col gap-0 py-2.5 whitespace-normal text-center"
                  onClick={() => handlePaymentTypeSelection('subscription')}
                 
                >
                  <div className="text-sm sm:text-base">Pay with Paystack</div>
                  <div className="text-xs opacity-90 mt-0.5">{paystackButtonSubtitle}</div>
                </Button>
              )}

              {/* Google IAP - show on Android native */}
              {isAndroidNative && (
                <>
                  <Button variant="socialDark" size="lg" className="w-full h-auto min-h-12 flex-col gap-0 py-2.5 whitespace-normal text-center"
                    onClick={() => handlePaymentTypeSelection('google_iap')}
                    disabled={googleIapLoading || !canBuyGoogle}
                   
                  >
                    <div className="text-sm sm:text-base flex items-center justify-center gap-2">
                      {googleIapLoading ? (
                        <>
                          <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"/>
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"/>
                          </svg>
                          Processing...
                        </>
                      ) : pageTrialEligible ? (
                        <>
                          <svg className="h-4 w-4" viewBox="0 0 24 24">
                            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                          </svg>
                          Start free trial
                        </>
                      ) : (
                        <>
                          <svg className="h-4 w-4" viewBox="0 0 24 24">
                            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                          </svg>
                          Pay with Google
                        </>
                      )}
                    </div>
                    <div className="text-xs opacity-90 mt-0.5">
                      {pageTrialEligible
                        ? `Free for ${pageTrialOfferInfo.trialPeriodLabel || 'a limited time'}, then ${pageTrialOfferInfo.priceAfterTrial || googlePrice || `${currencySymbol}${monthlyPrice}`}/month`
                        : `${googlePrice || `${currencySymbol}${monthlyPrice}`}/month • Google Play`}
                    </div>
                  </Button>
                  
                  {/* Show status message if Google IAP not available */}
                  {!canBuyGoogle && googleIapLoadingTimeout && (
                    <div className="text-center text-xs text-gray-400 -mt-1">
                      Google Play payments aren't available right now. Please try again soon.
                    </div>
                  )}
                </>
              )}

              {/* Safety net: every real device matches exactly one of the
                  blocks above. Reaching here with nothing shown means the
                  native platform check hasn't resolved yet (or something else
                  is genuinely off) - never leave this modal looking blank. */}
              {noPaymentMethodMatched && (
                <div className="text-center p-4 bg-white/5 rounded-lg border border-white/10">
                  <div className="text-white text-sm font-semibold mb-1">Getting things ready...</div>
                  <div className="text-xs text-gray-400 mb-3">
                    If this doesn't update in a few seconds, close this and try again.
                  </div>
                  <button
                    onClick={() => {
                      setShowPaymentOptions(false);
                      setTimeout(() => setShowPaymentOptions(true), 50);
                    }}
                    className="text-xs text-pink-400 hover:text-pink-300 underline"
                  >
                    Try again
                  </button>
                </div>
              )}

              {/* Disclosure + legal links - required on every purchase screen */}
              <PaywallLegal
                platform={isIosNative ? 'ios' : isAndroidNative ? 'android' : 'web'}
                price={activeOffer?.price ?? (isAndroidNative ? (googlePrice || displayPrice) : displayPrice)}
                showRenewal={!isIosNative}
                period={period}
              />
            </div>
          </div>
        </div>
      )}

      {/* Payment Modals - Show on Web and Android (NOT on iOS native) */}
      <PaystackPaymentModal
        isOpen={showPaymentModal && (!deviceIsNative || !deviceIsIos)}
        onClose={() => setShowPaymentModal(false)}
        tier={activePlan}
        period={period}
        amount={Number.isFinite(paystackChargedGhsAmount) ? paystackChargedGhsAmount : parseFloat(ghsPrice)}
        currency="GHS"
        displayAmount={Number.isFinite(paystackDisplayAmount) ? paystackDisplayAmount : parseFloat(monthlyPrice)}
        displayCurrency={paystackDisplayCurrency}
        email={currentUser?.email || ''}
        onSuccess={handlePaymentSuccess}
        paymentMethod={paymentMethods[0]?.type ?? 'card'}
        isOneTime={paymentType === 'one-time'}
      />
    </div>
  );
};

export default React.memo(PremiumUpgrade);
