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
export type StorePlatform = 'ios' | 'android';

export interface PremiumPlan {
  id: PremiumPlanId;
  /** English fallback; the screen translates through `premium.plans.<id>.*`. */
  name: string;
  /** Store product ids per platform, preferred first. */
  productIds: Record<StorePlatform, readonly string[]>;
}

export const PREMIUM_PLANS: readonly PremiumPlan[] = [
  {
    id: 'silver',
    name: 'Silver',
    productIds: {
      ios: ['com.driplove.dating.premium.monthlysub2'],
      // the subscription every Android Premium member already has
      android: ['premium_monthly', 'monthly', 'com.driplove.dating.premium.monthly'],
    },
  },
  {
    id: 'gold',
    name: 'Gold',
    productIds: {
      ios: ['com.driplove.dating.premium.monthlysub3'],
      android: ['premium_gold'],
    },
  },
] as const;

/** What Gold adds to Silver, in the order shown. Each id is also the translation key under `premium.plans.perks.<id>`. */
export const GOLD_PERKS = ['priority'] as const;

/** Nothing chosen yet: the higher tier is shown selected. */
export const DEFAULT_PLAN_ID: PremiumPlanId = 'gold';

export const getPlan = (id: PremiumPlanId): PremiumPlan => PREMIUM_PLANS.find((p) => p.id === id) ?? PREMIUM_PLANS[0];

export const planProductIds = (id: PremiumPlanId, platform: StorePlatform): string[] => [...getPlan(id).productIds[platform]];

/** Every product id of every tier on one platform (what gets registered with the store and restored). */
export const allProductIds = (platform: StorePlatform): string[] => PREMIUM_PLANS.flatMap((p) => [...p.productIds[platform]]);

/** Which tier a store product belongs to (undefined for an id we do not sell). */
export const planForProductId = (productId: string | null | undefined): PremiumPlanId | undefined => {
  const id = (productId ?? '').split(':')[0];
  return PREMIUM_PLANS.find((p) => p.productIds.ios.includes(id) || p.productIds.android.includes(id))?.id;
};

/** Formats micros in the currency the store sold the product in, e.g. 16990000 + 'USD' -> "$16.99". */
export const formatMicros = (micros: number, currency: string, locale?: string): string => {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(micros / 1_000_000);
  } catch {
    return (micros / 1_000_000).toFixed(2);
  }
};
