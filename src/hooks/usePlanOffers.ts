import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { supabase } from '@/integrations/supabase/client';
import { PREMIUM_PLANS, formatMicros, planProductIds, type PremiumPlanId, type StorePlatform } from '@/constants/premiumPlans';
import { extractFreeTrialOfferInfo, selectPurchasableProduct, type FreeTrialOfferInfo } from '@/utils/iapOfferInfo';

/** What the store is really selling for one tier, in this member's currency. */
export interface PlanOffer {
  plan: PremiumPlanId;
  productId: string;
  /** Store-formatted price of one payment, e.g. "$16.99". */
  price: string;
  priceMicros: number;
  currency: string;
  /** The free trial this tier carries for this account (empty when none / already used). */
  trial: FreeTrialOfferInfo;
}

export interface PlanOffers {
  offers: Partial<Record<PremiumPlanId, PlanOffer>>;
  /** Both tiers are purchasable right now, so the member gets a real choice. */
  canChoose: boolean;
  /** When only one tier is purchasable (the other is not set up in the store yet): which one. */
  only: PremiumPlanId | null;
}

type StoreProduct = {
  id: string;
  canPurchase?: boolean;
  pricing?: { price?: string; priceMicros?: number; currency?: string };
  offers?: Array<{ pricingPhases?: Array<{ price?: string; priceMicros?: number; currency?: string; paymentMode?: string; billingPeriod?: string }> }>;
  getOffer?: () => unknown;
  owned?: boolean;
  raw?: { introPriceEligible?: boolean };
};

const EMPTY: PlanOffers = { offers: {}, canChoose: false, only: null };

const platformNow = (): StorePlatform | null => {
  if (!Capacitor.isNativePlatform()) return null;
  const p = Capacitor.getPlatform();
  return p === 'ios' || p === 'android' ? p : null;
};

const NO_TRIAL: FreeTrialOfferInfo = { hasFreeTrial: false, trialDays: null, trialPeriodLabel: '', priceAfterTrial: null };

/**
 * Developer preview (local dev server only, never in a build): open the Premium screen with ?plansPreview=1 to see the
 * Silver / Gold cards with sample prices in a desktop browser, where there is no App Store / Play Store to ask.
 */
function previewOffers(): PlanOffers | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  if (new URLSearchParams(window.location.search).get('plansPreview') !== '1') return null;
  const sample = (plan: PremiumPlanId, micros: number): PlanOffer => ({
    plan,
    productId: `preview_${plan}`,
    price: `$${(micros / 1_000_000).toFixed(2)}`,
    priceMicros: micros,
    currency: 'USD',
    trial: NO_TRIAL,
  });
  return { offers: { silver: sample('silver', 11_990_000), gold: sample('gold', 16_990_000) }, canChoose: true, only: null };
}

let webOffersPromise: Promise<PlanOffers | null> | null = null;

/** The web card-checkout tiers from payment_config. Null (one plan, as before) unless a Gold price is set. */
function fetchWebPlanOffers(): Promise<PlanOffers | null> {
  webOffersPromise ??= (async () => {
    try {
      const { data: base } = await supabase
        .from('payment_config')
        .select('default_international_price, default_international_currency')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      // a separate query: before the gold_price column exists it fails alone and the web simply keeps one plan
      const { data: gold, error: goldError } = await (supabase as unknown as {
        from: (t: string) => { select: (c: string) => { order: (c: string, o: object) => { limit: (n: number) => { maybeSingle: () => Promise<{ data: { gold_price?: number | string | null } | null; error: unknown }> } } } };
      })
        .from('payment_config')
        .select('gold_price')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const silverPrice = Number(base?.default_international_price);
      const goldPrice = Number(gold?.gold_price);
      const currency = String(base?.default_international_currency || 'USD').toUpperCase();
      if (goldError || !(silverPrice > 0) || !(goldPrice > 0)) return null;
      const make = (plan: PremiumPlanId, price: number): PlanOffer => ({
        plan,
        productId: `web_${plan}`,
        price: formatMicros(Math.round(price * 1_000_000), currency),
        priceMicros: Math.round(price * 1_000_000),
        currency,
        trial: NO_TRIAL,
      });
      return { offers: { silver: make('silver', silverPrice), gold: make('gold', goldPrice) }, canChoose: true, only: null };
    } catch {
      return null;
    }
  })();
  return webOffersPromise;
}

/** Reads each tier's product straight from the native store (the same selector the purchase uses). */
export function readPlanOffers(): PlanOffers {
  const preview = previewOffers();
  if (preview) return preview;
  const platform = platformNow();
  const store = (window as unknown as { CdvPurchase?: { store?: { get?: (id: string) => StoreProduct | undefined } } }).CdvPurchase?.store;
  if (!platform || !store?.get) return EMPTY;

  const offers: Partial<Record<PremiumPlanId, PlanOffer>> = {};
  for (const plan of PREMIUM_PLANS) {
    const product = selectPurchasableProduct((id) => store.get?.(id) as StoreProduct | undefined, planProductIds(plan.id, platform));
    if (!product) continue;
    // the price of the paying phase (after any free trial); the product-level price is the fallback
    const phases = (product.offers ?? []).flatMap((o) => o.pricingPhases ?? []);
    const pay = phases.find((p) => p.paymentMode === 'PayAsYouGo' || p.paymentMode === 'UpFront') ?? phases[phases.length - 1];
    const price = String(pay?.price ?? product.pricing?.price ?? '');
    if (!price) continue;
    offers[plan.id] = {
      plan: plan.id,
      productId: product.id,
      price,
      priceMicros: Number(pay?.priceMicros ?? product.pricing?.priceMicros ?? 0),
      currency: String(pay?.currency ?? product.pricing?.currency ?? ''),
      trial: extractFreeTrialOfferInfo(product),
    };
  }

  const available = PREMIUM_PLANS.filter((p) => offers[p.id]).map((p) => p.id);
  return { offers, canChoose: available.length === PREMIUM_PLANS.length, only: available.length === 1 ? available[0] : null };
}

/**
 * The tiers on offer, live from the store. The store loads its products a moment after launch, so this checks a few
 * times and then settles. Nothing is offered on the web: those members pay through the card checkout (one plan).
 */
export function usePlanOffers(): PlanOffers {
  const [state, setState] = useState<PlanOffers>(() => readPlanOffers());

  // Web: the prices are the ones set in Admin > Payment settings (Silver = the usual price, Gold = "Gold price").
  useEffect(() => {
    if (Capacitor.isNativePlatform() || previewOffers()) return;
    let cancelled = false;
    void fetchWebPlanOffers().then((web) => {
      if (!cancelled && web) setState(web);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!platformNow()) return;
    let tries = 0;
    const tick = () => {
      const next = readPlanOffers();
      setState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      tries += 1;
      if (tries >= 30) window.clearInterval(timer);
    };
    const timer = window.setInterval(tick, 1000);
    tick();
    return () => window.clearInterval(timer);
  }, []);

  return state;
}
