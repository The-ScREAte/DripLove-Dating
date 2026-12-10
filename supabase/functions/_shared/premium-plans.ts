// Premium tiers sold through the app stores. KEEP IN STEP with src/constants/premiumPlans.ts (the app's list).
//
//   silver  iOS com.driplove.dating.premium.monthlysub2   Android premium_monthly (the subscription every Android member already has)
//   gold    iOS com.driplove.dating.premium.monthlysub3   Android premium_gold
//
// Both are monthly. Gold = everything in Silver plus priority placement (see the staged migration
// 20261210000000_subscription_tiers_gold_priority). A subscription's tier is stored in user_subscriptions.tier.

export type PremiumTier = 'silver' | 'gold'

export const APPLE_PRODUCT_IDS = [
  'com.driplove.dating.premium.monthlysub2',
  'com.driplove.dating.premium.monthlysub3',
] as const

/** Google Play subscription ids (and the base-plan / alternative spellings the Silver subscription has always used). */
export const GOOGLE_SUBSCRIPTION_IDS = [
  'premium_monthly',
  'monthly',
  'premium_gold',
] as const

export const GOLD_PRODUCT_IDS = ['com.driplove.dating.premium.monthlysub3', 'premium_gold'] as const

/** Which tier a store product is (anything that is not Gold is Silver, so existing members keep what they have). */
export function tierForProduct(productId: string | null | undefined): PremiumTier {
  const id = (productId ?? '').split(':')[0]
  return (GOLD_PRODUCT_IDS as readonly string[]).includes(id) ? 'gold' : 'silver'
}

/**
 * The stores do not put a price in a receipt, so revenue records and influencer commission use the configured monthly
 * (Silver) amount, times this ratio for a Gold payment. Set the IAP_GOLD_PRICE_RATIO secret to Gold price / Silver price
 * (16.99 / 11.99 = 1.42, the default). Always between 1 and 3.
 */
export function goldPriceRatio(): number {
  const raw = Number(Deno.env.get('IAP_GOLD_PRICE_RATIO') ?? '1.42')
  return Number.isFinite(raw) && raw >= 1 && raw <= 3 ? raw : 1.42
}

/** The amount to record for one payment of this product, given the configured Silver (monthly) amount. */
export function amountForProduct(silverAmount: number, productId: string | null | undefined): number {
  return tierForProduct(productId) === 'gold' ? Math.round(silverAmount * goldPriceRatio() * 100) / 100 : silverAmount
}
