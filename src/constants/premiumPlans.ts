// The two Premium tiers a member can choose between: SILVER and GOLD. Both are monthly subscriptions. Gold costs more and
// adds the extras listed in GOLD_PERKS on top of everything Silver has.
//
// The store product ids live HERE and nowhere else in the app: the purchase code, the price display, restore and the
// "is this our product" checks all read this list. The same ids are mirrored in the edge functions
// (supabase/functions/_shared/premium-plans.ts) - keep both in step. Prices are NOT in the app: they are whatever you set
// in App Store Connect / Play Console, shown to each member in their own currency.
//
// A tier is only offered once the store has returned its product, so a tier can be created in the stores at any time.

export type PremiumPlanId = 'silver' | 'gold';
export type PremiumPeriod = 'week' | 'month';
export type StorePlatform = 'ios' | 'android';

export const PERIODS: readonly PremiumPeriod[] = ['month', 'week'] as const;
/** Days one payment lasts (used for "a day" prices and the web renewals). */
export const PERIOD_DAYS: Record<PremiumPeriod, number> = { week: 7, month: 30 };

export interface PremiumPlan {
  id: PremiumPlanId;
  /** English fallback; the screen translates through `premium.plans.<id>.*`. */
  name: string;
  /** Store product ids per platform and billing period, preferred first. */
  productIds: Record<StorePlatform, Record<PremiumPeriod, readonly string[]>>;
}

// Prices (set in App Store Connect / Play Console, never typed into the app): Silver $7.99 a week / $19.99 a month,
// Gold $12.99 a week / $34.99 a month. The USD list below is only the sample shown by the local dev preview.
export const SAMPLE_PRICE_USD: Record<PremiumPlanId, Record<PremiumPeriod, number>> = {
  silver: { week: 7.99, month: 19.99 },
  gold: { week: 12.99, month: 34.99 },
};

export const PREMIUM_PLANS: readonly PremiumPlan[] = [
  {
    id: 'silver',
    name: 'Silver',
    productIds: {
      ios: { month: ['com.driplove.dating.premium.monthlysub2'], week: ['com.driplove.dating.premium.silverweekly'] },
      // the monthly one is the subscription every Android Premium member already has
      android: { month: ['premium_monthly', 'monthly', 'com.driplove.dating.premium.monthly'], week: ['premium_silver_weekly'] },
    },
  },
  {
    id: 'gold',
    name: 'Gold',
    productIds: {
      ios: { month: ['com.driplove.dating.premium.monthlysub3'], week: ['com.driplove.dating.premium.goldweekly'] },
      android: { month: ['premium_gold'], week: ['premium_gold_weekly'] },
    },
  },
] as const;

/** Daily swipes / undos (enforced by discover_swipe, likes_enforce_daily_limit, update_user_usage, undo_pass). Gold = unlimited. */
export const FREE_SWIPES = 50;
export const SILVER_SWIPES = 300;
export const FREE_UNDOS = 2;
/** How many of their likers a Silver member sees (Gold: everyone; Free: hidden). */
export const SILVER_LIKERS = 25;
/** Boost length in minutes (Free: once a day; Silver and Gold: any time). */
export const FREE_BOOST_MIN = 15;
export const SILVER_BOOST_MIN = 15;
export const GOLD_BOOST_MIN = 30;
export const SILVER_UNDOS = 10;

/** Extra countries a member may unlock (enforced on the server: entitled_country_codes / profile_unlocked_countries_guard). */
export const SILVER_COUNTRIES = 3;
export const GOLD_COUNTRIES = 6;
/** First hellos ("Break the ice") per week (enforced by send_icebreaker; Gold's comes from icebreaker_limits().gold_weekly). */
export const FREE_HELLOS = 5;
export const SILVER_HELLOS = 15;
export const GOLD_HELLOS = 25;

/** What Gold adds to Silver, in the order shown. Each id is also the translation key under `premium.plans.perks.<id>`. */
export const GOLD_PERKS = ['priority', 'hellos', 'countries'] as const;

/**
 * Web (card) checkout only: members whose profile country is in Africa pay payment_config.africa_discount_usd less for every
 * plan. ISO 3166-1 alpha-2 codes. KEEP IN STEP with AFRICAN_COUNTRY_CODES in supabase/functions/_shared/payment-guards.ts
 * (the server charges and checks the same discounted prices). The app-store prices are set per country in the stores.
 */
export const AFRICAN_COUNTRY_CODES: readonly string[] = [
  'DZ', 'AO', 'BJ', 'BW', 'BF', 'BI', 'CV', 'CM', 'CF', 'TD', 'KM', 'CG', 'CD', 'CI', 'DJ', 'EG', 'GQ', 'ER', 'SZ', 'ET',
  'GA', 'GM', 'GH', 'GN', 'GW', 'KE', 'LS', 'LR', 'LY', 'MG', 'MW', 'ML', 'MR', 'MU', 'MA', 'MZ', 'NA', 'NE', 'NG', 'RW',
  'ST', 'SN', 'SC', 'SL', 'SO', 'ZA', 'SS', 'SD', 'TZ', 'TG', 'TN', 'UG', 'ZM', 'ZW', 'EH',
];

export const isAfricanCountry = (code: string | null | undefined): boolean => !!code && AFRICAN_COUNTRY_CODES.includes(code.trim().toUpperCase());

/** A web price after the member's regional discount (never below half of the price), rounded to cents. Same rule as the server. */
export const discountedWebPrice = (price: number, discount: number): number =>
  price > 0 && discount > 0 ? Math.round(Math.max(price / 2, price - discount) * 100) / 100 : price;

/** The paid plan a member holds right now (tier and billing period). */
export interface HeldPlan {
  plan: PremiumPlanId;
  period: PremiumPeriod;
}

const PERIOD_RANK: Record<PremiumPeriod, number> = { week: 0, month: 1 };
const TIER_RANK: Record<PremiumPlanId, number> = { silver: 0, gold: 1 };

/**
 * Which plans a member who holds `held` may switch to while it renews: a LONGER period (any tier), or the SAME period at a
 * HIGHER tier. Silver weekly -> Gold weekly, Silver monthly, Gold monthly; Gold weekly -> Silver monthly, Gold monthly;
 * Silver monthly -> Gold monthly; Gold monthly -> nothing.
 *
 * App Store Connect must rank the subscription group exactly like this, highest first: Gold Monthly > Silver Monthly >
 * Gold Weekly > Silver Weekly. Then every switch allowed here is an upgrade or a crossgrade, which Apple applies
 * IMMEDIATELY (a downgrade would only start at the next renewal, and the member would be told "switched" while still on the
 * old plan). On Android the same switches are an immediate replacement of the member's own purchase (see buyGooglePlan).
 */
export const canSwitchTo = (held: HeldPlan, plan: PremiumPlanId, period: PremiumPeriod): boolean =>
  PERIOD_RANK[period] > PERIOD_RANK[held.period] || (period === held.period && TIER_RANK[plan] > TIER_RANK[held.plan]);

/**
 * Is this plan on offer to this member? No paid plan (never had one, or it has ended): everything. A paid plan: only the
 * allowed switches (canSwitchTo), whether it is renewing or was cancelled but still runs. A cancelled member gets the SAME
 * options on purpose: moving to a cheaper plan only starts when the current one ends on iOS (the app would report a payment
 * and wait for a plan that is not active yet) and drops the member's tier at once on Android. Everything is offered again once
 * the plan has expired, because then there is no held plan. (`_renewing` is kept so callers need no change.)
 */
export const isPlanOffered = (held: HeldPlan | null, _renewing: boolean, plan: PremiumPlanId, period: PremiumPeriod): boolean =>
  !held ? true : canSwitchTo(held, plan, period);

/** Does this member still have a plan to upgrade to (the Profile page shows its crown only while this is true)? Gold monthly: no. */
export const hasUpgradePath = (held: HeldPlan | null): boolean =>
  !held || (['silver', 'gold'] as const).some((plan) => (['week', 'month'] as const).some((period) => canSwitchTo(held, plan, period)));

/**
 * Has this plan already ended (its end date is in the past)? Used to decide what to OFFER: a member whose plan has ended is
 * offered everything again, including the plan they had. Entitlement is a separate question: the server and the app keep
 * treating a member as paid for a short grace period after the end date (so a late renewal never flickers), and that stays as is.
 * No end date (or one that cannot be read) is not "ended".
 */
export const planHasEnded = (expiresAt: string | null | undefined, now: number = Date.now()): boolean => {
  if (!expiresAt) return false;
  const end = new Date(expiresAt).getTime();
  return Number.isFinite(end) && end <= now;
};

/**
 * Which crown the Profile page shows: 'upgrade' (the normal "Upgrade to Premium": a free member, or one whose plan has ended -
 * even inside the entitlement grace), 'switch' (a paid member who can still move up a plan), or none (still loading, a legacy
 * Premium member, or Gold monthly).
 */
export const profileCrown = (isPremium: boolean | undefined, tierLoaded: boolean, held: HeldPlan | null, expiresAt: string | null | undefined, now: number = Date.now()): 'upgrade' | 'switch' | null => {
  if (isPremium === false) return 'upgrade';
  if (isPremium !== true || !tierLoaded) return null;
  if (planHasEnded(expiresAt, now)) return 'upgrade';
  return held && hasUpgradePath(held) ? 'switch' : null;
};

/** Nothing chosen yet: the higher tier is shown selected, on the monthly plan. */
export const DEFAULT_PLAN_ID: PremiumPlanId = 'gold';
export const DEFAULT_PERIOD: PremiumPeriod = 'month';

export const getPlan = (id: PremiumPlanId): PremiumPlan => PREMIUM_PLANS.find((p) => p.id === id) ?? PREMIUM_PLANS[0];

/** A tier's store product ids on one platform: for one period, or (no period) both, monthly first. */
export const planProductIds = (id: PremiumPlanId, platform: StorePlatform, period?: PremiumPeriod): string[] => {
  const ids = getPlan(id).productIds[platform];
  return period ? [...ids[period]] : PERIODS.flatMap((p) => [...ids[p]]);
};

/** Every product id of every tier and period on one platform (what gets registered with the store and restored). */
export const allProductIds = (platform: StorePlatform): string[] => PREMIUM_PLANS.flatMap((p) => planProductIds(p.id, platform));

const norm = (productId: string | null | undefined): string => (productId ?? '').split(':')[0];

/** Which tier a store product belongs to (undefined for an id we do not sell). */
export const planForProductId = (productId: string | null | undefined): PremiumPlanId | undefined => {
  const id = norm(productId);
  return PREMIUM_PLANS.find((p) => (['ios', 'android'] as const).some((pl) => planProductIds(p.id, pl).includes(id)))?.id;
};

/** Whether a store product is the weekly or the monthly one (monthly for anything we do not recognise). */
export const periodForProductId = (productId: string | null | undefined): PremiumPeriod => {
  const id = norm(productId);
  return PREMIUM_PLANS.some((p) => (['ios', 'android'] as const).some((pl) => p.productIds[pl].week.includes(id))) ? 'week' : 'month';
};

/** "Save 42%": how much cheaper the monthly plan is than paying weekly for the same days (store prices, same currency). */
export const monthlySavingPercent = (weeklyMicros: number, monthlyMicros: number): number | null => {
  if (!(weeklyMicros > 0) || !(monthlyMicros > 0)) return null;
  const weeklyForAMonth = weeklyMicros * (PERIOD_DAYS.month / PERIOD_DAYS.week);
  const pct = Math.round((1 - monthlyMicros / weeklyForAMonth) * 100);
  return pct >= 5 && pct < 100 ? pct : null;
};

/** One payment spread over the days it covers, in micros ("$0.66 a day"). */
export const perDayMicros = (priceMicros: number, period: PremiumPeriod): number =>
  priceMicros > 0 ? Math.round(priceMicros / PERIOD_DAYS[period]) : 0;

/** Formats micros in the currency the store sold the product in, e.g. 34990000 + 'USD' -> "$34.99". */
export const formatMicros = (micros: number, currency: string, locale?: string): string => {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(micros / 1_000_000);
  } catch {
    return (micros / 1_000_000).toFixed(2);
  }
};
