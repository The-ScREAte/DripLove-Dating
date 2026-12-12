import { useEffect, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { supabase } from '@/integrations/supabase/client';
import {
  PERIODS,
  PREMIUM_PLANS,
  SAMPLE_PRICE_USD,
  discountedWebPrice,
  formatMicros,
  isAfricanCountry,
  monthlySavingPercent,
  planProductIds,
  type PremiumPeriod,
  type PremiumPlanId,
  type StorePlatform,
} from '@/constants/premiumPlans';
import { extractFreeTrialOfferInfo, selectPurchasableProduct, type FreeTrialOfferInfo } from '@/utils/iapOfferInfo';
import { reloadStoreProducts } from '@/utils/storeProducts';

/** What the store (or the web price list) is really selling for one tier on one billing period, in the member's currency. */
export interface PlanOffer {
  plan: PremiumPlanId;
  period: PremiumPeriod;
  productId: string;
  /** Formatted price of one payment, e.g. "$34.99". */
  price: string;
  priceMicros: number;
  currency: string;
  /** The free trial this product carries for this account (empty when none / already used). */
  trial: FreeTrialOfferInfo;
}

/** The tiers on offer for ONE billing period. */
export interface PlanOffers {
  offers: Partial<Record<PremiumPlanId, PlanOffer>>;
  /** Both tiers are purchasable in this period, so the member gets a real choice. */
  canChoose: boolean;
  /** When only one tier is purchasable (the other is not set up yet): which one. */
  only: PremiumPlanId | null;
}

/** Everything on offer: Silver and Gold, weekly and monthly. */
export interface PeriodOffers {
  byPeriod: Record<PremiumPeriod, PlanOffers>;
  /** The billing periods the member can pick between (the toggle only shows when there is more than one). */
  periods: PremiumPeriod[];
  /** "Save 42%" on the monthly plan versus paying weekly, per tier (null when there is no real saving). */
  saving: Partial<Record<PremiumPlanId, number | null>>;
  /** The price list has been read (store products or the web price list). Until then the page shows a placeholder, never a half-built plan card. */
  ready: boolean;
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

const EMPTY_PERIOD: PlanOffers = { offers: {}, canChoose: false, only: null };
const EMPTY: PeriodOffers = { byPeriod: { week: EMPTY_PERIOD, month: EMPTY_PERIOD }, periods: ['month'], saving: {}, ready: false };
/** Nothing to sell as two plans (no price list set up): the page falls back to its single plain offer. */
const NONE: PeriodOffers = { ...EMPTY, ready: true };

const NO_TRIAL: FreeTrialOfferInfo = { hasFreeTrial: false, trialDays: null, trialPeriodLabel: '', priceAfterTrial: null };

const platformNow = (): StorePlatform | null => {
  if (!Capacitor.isNativePlatform()) return null;
  const p = Capacitor.getPlatform();
  return p === 'ios' || p === 'android' ? p : null;
};

const summarise = (offers: Partial<Record<PremiumPlanId, PlanOffer>>): PlanOffers => {
  const available = PREMIUM_PLANS.filter((p) => offers[p.id]).map((p) => p.id);
  return { offers, canChoose: available.length === PREMIUM_PLANS.length, only: available.length === 1 ? available[0] : null };
};

/** Combines the per-period offers: which periods exist (monthly first) and the monthly saving per tier. */
function combine(byPeriod: Record<PremiumPeriod, Partial<Record<PremiumPlanId, PlanOffer>>>): PeriodOffers {
  const periods = PERIODS.filter((p) => Object.keys(byPeriod[p]).length > 0);
  const saving: Partial<Record<PremiumPlanId, number | null>> = {};
  for (const plan of PREMIUM_PLANS) {
    const w = byPeriod.week[plan.id];
    const m = byPeriod.month[plan.id];
    saving[plan.id] = w && m && w.currency === m.currency ? monthlySavingPercent(w.priceMicros, m.priceMicros) : null;
  }
  return {
    byPeriod: { week: summarise(byPeriod.week), month: summarise(byPeriod.month) },
    periods: periods.length > 0 ? periods : ['month'],
    saving,
    ready: periods.length > 0,
  };
}

const sampleOffer = (plan: PremiumPlanId, period: PremiumPeriod): PlanOffer => {
  const micros = Math.round(SAMPLE_PRICE_USD[plan][period] * 1_000_000);
  return { plan, period, productId: `preview_${plan}_${period}`, price: formatMicros(micros, 'USD'), priceMicros: micros, currency: 'USD', trial: NO_TRIAL };
};

/**
 * Developer preview (local dev server only, never in a build). With ?plansPreview=1 the Silver / Gold cards show with
 * sample prices anywhere; with `whenWebHasNone` they also show on a desktop browser (localhost) when no price list is set
 * in the database yet, so the plans can always be seen and tried locally.
 */
function previewOffers(whenWebHasNone = false): PeriodOffers | null {
  if (!import.meta.env.DEV || typeof window === 'undefined') return null;
  const flagged = new URLSearchParams(window.location.search).get('plansPreview') === '1';
  if (!flagged && !(whenWebHasNone && !Capacitor.isNativePlatform())) return null;
  const by = { week: {}, month: {} } as Record<PremiumPeriod, Partial<Record<PremiumPlanId, PlanOffer>>>;
  for (const period of PERIODS) for (const plan of PREMIUM_PLANS) by[period][plan.id] = sampleOffer(plan.id, period);
  return combine(by);
}

// one read per signed-in member (the price depends on the member's country)
const webOffersByUser = new Map<string, Promise<PeriodOffers | null>>();

type Row = { data: Record<string, number | string | null> | null; error: unknown };
type Reader = { from: (t: string) => { select: (c: string) => { order: (c: string, o: object) => { limit: (n: number) => { maybeSingle: () => Promise<Row> } } } } };

const PRICE_COLUMNS = 'default_international_price, default_international_currency, gold_price, silver_week_price, gold_week_price, africa_discount_usd';

/** The member's profile country (for the regional discount), or null. */
async function memberCountry(uid: string): Promise<string | null> {
  if (!uid) return null;
  try {
    const { data } = await supabase.from('profiles').select('country_code').eq('id', uid).maybeSingle();
    return (data as { country_code?: string | null } | null)?.country_code ?? null;
  } catch {
    return null;
  }
}

/**
 * The web card-checkout price list from payment_config, with the member's regional discount (payment_config.africa_discount_usd
 * for a profile in Africa: the same prices the server charges and checks). One read of all prices, in parallel with the member's
 * country. Null (one plan, as before) unless a Gold monthly price is set.
 */
async function fetchWebPlanOffers(): Promise<PeriodOffers | null> {
  const uid = (await supabase.auth.getSession()).data.session?.user?.id ?? '';
  const cached = webOffersByUser.get(uid);
  if (cached) return cached;
  const loading = (async () => {
    try {
      const read = async (columns: string): Promise<Record<string, number | string | null> | null> => {
        const { data, error } = await (supabase as unknown as Reader).from('payment_config').select(columns).order('created_at', { ascending: false }).limit(1).maybeSingle();
        return error ? null : data;
      };
      // (no signed-in member = no regional discount)
      const [all, country] = await Promise.all([read(PRICE_COLUMNS), memberCountry(uid)]);
      // an older database without some column: read what exists one by one (a missing price is simply not offered)
      const row: Record<string, number | string | null> = all ?? {
        ...((await read('default_international_price, default_international_currency')) ?? {}),
        ...((await read('gold_price')) ?? {}),
        ...((await read('silver_week_price, gold_week_price')) ?? {}),
      };
      const currency = String(row.default_international_currency || 'USD').toUpperCase();
      const discount = isAfricanCountry(country) && Number(row.africa_discount_usd) > 0 ? Number(row.africa_discount_usd) : 0;
      const price = (v: unknown): number => (Number(v) > 0 ? discountedWebPrice(Number(v), discount) : 0);
      const table: Record<PremiumPeriod, Record<PremiumPlanId, number>> = {
        month: { silver: price(row.default_international_price), gold: price(row.gold_price) },
        week: { silver: price(row.silver_week_price), gold: price(row.gold_week_price) },
      };
      if (!(table.month.silver > 0) || !(table.month.gold > 0)) return null;
      const make = (plan: PremiumPlanId, period: PremiumPeriod): PlanOffer => {
        const micros = Math.round(table[period][plan] * 1_000_000);
        return { plan, period, productId: `web_${plan}_${period}`, price: formatMicros(micros, currency), priceMicros: micros, currency, trial: NO_TRIAL };
      };
      const by = { week: {}, month: {} } as Record<PremiumPeriod, Partial<Record<PremiumPlanId, PlanOffer>>>;
      for (const plan of PREMIUM_PLANS) by.month[plan.id] = make(plan.id, 'month');
      // weekly shows on the web only when BOTH weekly prices are set
      if (table.week.silver > 0 && table.week.gold > 0) for (const plan of PREMIUM_PLANS) by.week[plan.id] = make(plan.id, 'week');
      return combine(by);
    } catch {
      return null;
    }
  })();
  webOffersByUser.set(uid, loading);
  return loading;
}

/** Reads each product straight from the native store (the same selector the purchase uses). */
export function readPlanOffers(): PeriodOffers {
  const preview = previewOffers();
  if (preview) return preview;
  const platform = platformNow();
  const store = (window as unknown as { CdvPurchase?: { store?: { get?: (id: string) => StoreProduct | undefined } } }).CdvPurchase?.store;
  if (!platform || !store?.get) return EMPTY;

  const by = { week: {}, month: {} } as Record<PremiumPeriod, Partial<Record<PremiumPlanId, PlanOffer>>>;
  for (const period of PERIODS) {
    for (const plan of PREMIUM_PLANS) {
      const product = selectPurchasableProduct((id) => store.get?.(id) as StoreProduct | undefined, planProductIds(plan.id, platform, period));
      if (!product) continue;
      // the price of the paying phase (after any free trial); the product-level price is the fallback
      const phases = (product.offers ?? []).flatMap((o) => o.pricingPhases ?? []);
      const pay = phases.find((p) => p.paymentMode === 'PayAsYouGo' || p.paymentMode === 'UpFront') ?? phases[phases.length - 1];
      const price = String(pay?.price ?? product.pricing?.price ?? '');
      if (!price) continue;
      by[period][plan.id] = {
        plan: plan.id,
        period,
        productId: product.id,
        price,
        priceMicros: Number(pay?.priceMicros ?? product.pricing?.priceMicros ?? 0),
        currency: String(pay?.currency ?? product.pricing?.currency ?? ''),
        trial: extractFreeTrialOfferInfo(product),
      };
    }
  }
  return combine(by);
}

/**
 * Everything on offer, live from the store (apps) or the admin price list (web). The store loads its products a moment
 * after launch, so this checks a few times and then settles.
 */
/** How many plan offers there are in all (Silver and Gold, weekly and monthly). */
const TOTAL_OFFERS = PREMIUM_PLANS.length * PERIODS.length;
const offerCount = (o: PeriodOffers): number => PERIODS.reduce((n, p) => n + Object.keys(o.byPeriod[p].offers).length, 0);
/** The store loads its products one after another: once the first is in, the rest get this long to arrive before the page settles. */
const STORE_SETTLE_GRACE_MS = 3000;
// Set once the store's list has settled in this session, so reopening the page shows it at once (no placeholder every time).
let storeListSettled = false;

/** Asks every mounted price list to read the store (or the web price list) again, e.g. a "Try again" button. */
const REFRESH_EVENT = 'driplove:plan-offers-refresh';
export function requestPlanOffersRefresh(): void {
  try {
    window.dispatchEvent(new Event(REFRESH_EVENT));
  } catch {
    // no window events here: nothing to refresh
  }
}

/** Asks the store for its products again and returns what it now sells (null while it still sells nothing). */
async function reloadAndRead(): Promise<PeriodOffers | null> {
  await reloadStoreProducts();
  const next = readPlanOffers();
  return offerCount(next) > 0 ? next : null;
}

/** When the store answered with nothing (or not at all) at app start, ask again after these many ms: it is often only a slow first connection. */
const EMPTY_STORE_RETRY_MS = [1500, 6000, 15000];

export function usePlanOffers(): PeriodOffers {
  // Never start from a half-loaded store list (that showed one plan alone, or one price, until the page was reopened).
  const [state, setState] = useState<PeriodOffers>(() => {
    const first = readPlanOffers();
    return offerCount(first) >= TOTAL_OFFERS || (storeListSettled && offerCount(first) > 0) || previewOffers() ? first : EMPTY;
  });

  // Web: the prices are the ones set in Admin > Payment settings.
  useEffect(() => {
    if (Capacitor.isNativePlatform() || previewOffers()) return;
    let cancelled = false;
    void fetchWebPlanOffers().then((web) => {
      if (cancelled) return;
      // no price list at all: stop showing the placeholder and let the page use its single plain offer
      setState(web ?? previewOffers(true) ?? NONE);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // "Try again": ask the store for its products once more, then show whatever it has now.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    let cancelled = false;
    const refresh = () => {
      if (!platformNow()) {
        webOffersByUser.clear();
        void fetchWebPlanOffers().then((web) => { if (!cancelled && web) setState(web); });
        return;
      }
      void reloadAndRead().then((next) => {
        if (!cancelled && next) setState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      });
    };
    window.addEventListener(REFRESH_EVENT, refresh);
    return () => {
      cancelled = true;
      window.removeEventListener(REFRESH_EVENT, refresh);
    };
  }, []);

  useEffect(() => {
    if (!platformNow()) return;
    let tries = 0;
    let firstSeenAt = 0;
    let settling = false;
    let cancelled = false;
    const retryTimers: number[] = [];
    const tick = () => {
      const next = readPlanOffers();
      tries += 1;
      const count = offerCount(next);
      if (count > 0 && firstSeenAt === 0) firstSeenAt = Date.now();
      const complete = count >= TOTAL_OFFERS;
      if (count > 0 && (complete || storeListSettled || Date.now() - firstSeenAt >= STORE_SETTLE_GRACE_MS)) {
        // The whole list is in (or the rest had its time): show it. Products that arrive later still update the page.
        storeListSettled = true;
        setState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
        if (complete) window.clearInterval(timer);
        return;
      }
      if (count > 0) return; // still gathering: keep the quiet placeholder, never one plan on its own
      // Never keep the member waiting on a store that is not coming. The store reported it could not start: settle at once.
      // It started but has no products: settle after 2 s. Still starting: keep the placeholder (never a half-built card that
      // then changes) for up to 10 s. On a working phone the products are loaded at app start already.
      const w = window as unknown as { iapInitializationFailed?: boolean; googleIapInitializationFailed?: boolean; iapInitialized?: boolean; googleIapInitialized?: boolean };
      const storeFailed = w.iapInitializationFailed === true || w.googleIapInitializationFailed === true;
      const storeStarted = w.iapInitialized === true || w.googleIapInitialized === true;
      if (!settling && (storeFailed || (storeStarted && tries >= 4) || tries >= 20)) {
        settling = true;
        // The app store has no plans for us. On the apps a price only ever comes from the store itself (App Store Connect /
        // Google Play), never from our database or the code: show no prices and let the page say the store is unavailable.
        setState((prev) => (prev.ready ? prev : NONE));
        // A store that did not answer at app start (slow first connection, sandbox hiccup) is asked again a few times, so
        // the prices appear on their own instead of staying "can't be reached" until the app is restarted.
        for (const ms of EMPTY_STORE_RETRY_MS) {
          retryTimers.push(window.setTimeout(() => {
            if (cancelled || storeListSettled) return;
            void reloadAndRead().then((found) => {
              if (cancelled || !found) return;
              storeListSettled = true;
              setState((prev) => (JSON.stringify(prev) === JSON.stringify(found) ? prev : found));
            });
          }, ms));
        }
      }
    };
    const timer = window.setInterval(() => {
      tick();
      if (tries >= 60) window.clearInterval(timer);
    }, 500);
    tick();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      retryTimers.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  return state;
}
