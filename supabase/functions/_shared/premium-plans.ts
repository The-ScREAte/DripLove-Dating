// Premium plans sold through the app stores: two tiers x two billing periods. KEEP IN STEP with src/constants/premiumPlans.ts.
//
//   tier    period   USD     iOS product id                                  Android subscription id
//   silver  month    19.99   com.driplove.dating.premium.monthlysub2         premium_monthly (aliases: monthly, com.driplove.dating.premium.monthly, premium_monthly:monthly)
//   silver  week      7.99   com.driplove.dating.premium.silverweekly        premium_silver_weekly
//   gold    month    34.99   com.driplove.dating.premium.monthlysub3         premium_gold
//   gold    week     12.99   com.driplove.dating.premium.goldweekly          premium_gold_weekly
//
// Gold = everything in Silver plus priority placement. A subscription's tier is stored in user_subscriptions.tier and its
// period in user_subscriptions.billing_period ('week' | 'month'). The stores do not put a price in a receipt, so revenue
// records and influencer commission use the configured Silver MONTHLY amount scaled by usdPrice(product) / usdPrice(silver month).

export type PremiumTier = 'silver' | 'gold'
export type BillingPeriod = 'week' | 'month'

interface PlanDef {
  tier: PremiumTier
  period: BillingPeriod
  usd: number
  apple: string
  google: string
}

const PLANS: readonly PlanDef[] = [
  { tier: 'silver', period: 'month', usd: 19.99, apple: 'com.driplove.dating.premium.monthlysub2', google: 'premium_monthly' },
  { tier: 'silver', period: 'week', usd: 7.99, apple: 'com.driplove.dating.premium.silverweekly', google: 'premium_silver_weekly' },
  { tier: 'gold', period: 'month', usd: 34.99, apple: 'com.driplove.dating.premium.monthlysub3', google: 'premium_gold' },
  { tier: 'gold', period: 'week', usd: 12.99, apple: 'com.driplove.dating.premium.goldweekly', google: 'premium_gold_weekly' },
]

/** Alternative spellings of the Silver MONTHLY product that members already hold. */
const SILVER_MONTH_ALIASES = ['monthly', 'com.driplove.dating.premium.monthly'] as const

export const APPLE_PRODUCT_IDS = PLANS.map((p) => p.apple) as readonly string[]

/** Google Play subscription ids (and the base-plan / alternative spellings the Silver subscription has always used). */
export const GOOGLE_SUBSCRIPTION_IDS = [
  ...PLANS.map((p) => p.google),
  'monthly',
] as readonly string[]

export const GOLD_PRODUCT_IDS = PLANS.filter((p) => p.tier === 'gold').flatMap((p) => [p.apple, p.google]) as readonly string[]
export const WEEKLY_PRODUCT_IDS = PLANS.filter((p) => p.period === 'week').flatMap((p) => [p.apple, p.google]) as readonly string[]

/** Every id (either store, plus legacy aliases) that identifies a premium product. */
export const ALL_PRODUCT_IDS = [...APPLE_PRODUCT_IDS, ...GOOGLE_SUBSCRIPTION_IDS, ...SILVER_MONTH_ALIASES] as readonly string[]

/** Composite 'subscription:basePlan' spellings are reduced to the subscription id. */
function baseId(productId: string | null | undefined): string {
  return (productId ?? '').split(':')[0]
}

function planFor(productId: string | null | undefined): PlanDef {
  const id = baseId(productId)
  return PLANS.find((p) => p.apple === id || p.google === id) ?? PLANS[0] // unknown / alias => Silver month, so existing members keep what they have
}

/** True when this id is one of our premium products (either store, any known spelling). */
export function isKnownProduct(productId: string | null | undefined): boolean {
  const id = baseId(productId)
  return (ALL_PRODUCT_IDS as readonly string[]).includes(id)
}

/** Which tier a store product is (anything that is not Gold is Silver, so existing members keep what they have). */
export function tierForProduct(productId: string | null | undefined): PremiumTier {
  return planFor(productId).tier
}

/** Which billing period a store product has (anything that is not a weekly product is monthly). */
export function periodForProduct(productId: string | null | undefined): BillingPeriod {
  return planFor(productId).period
}

/** Days a billing period adds to a subscription on the web (the stores send their own expiry times). */
export function periodDays(period: BillingPeriod): number {
  return period === 'week' ? 7 : 30
}

/** Optional env override IAP_PRICE_USD_JSON, e.g. {"premium_gold":34.99}: keyed by Android or iOS product id. */
function priceOverrides(): Record<string, number> {
  try {
    const raw = (globalThis as { Deno?: { env?: { get(k: string): string | undefined } } }).Deno?.env?.get('IAP_PRICE_USD_JSON')
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const out: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v)
      if (Number.isFinite(n) && n > 0 && n < 1000) out[k] = n
    }
    return out
  } catch {
    return {}
  }
}

function usdOf(plan: PlanDef, overrides: Record<string, number>): number {
  return overrides[plan.google] ?? overrides[plan.apple] ?? plan.usd
}

/** The USD list price of a store product. */
export function usdPriceForProduct(productId: string | null | undefined): number {
  return usdOf(planFor(productId), priceOverrides())
}

/** The four plan prices as set in the database (payment_config), any of which may be missing. */
export interface PlanPriceList {
  silverMonth?: number | null
  silverWeek?: number | null
  goldMonth?: number | null
  goldWeek?: number | null
}

/** Reads the plan prices from a payment_config row (default_international_price, silver_week_price, gold_price, gold_week_price). */
export function planPricesFromConfig(row: Record<string, unknown> | null | undefined): PlanPriceList {
  const n = (v: unknown): number | null => (v !== null && v !== undefined && Number(v) > 0 ? Number(v) : null)
  return {
    silverMonth: n(row?.default_international_price),
    silverWeek: n(row?.silver_week_price),
    goldMonth: n(row?.gold_price),
    goldWeek: n(row?.gold_week_price),
  }
}

/** The database price of this plan, or null when the database does not have it. */
function dbPriceOf(plan: PlanDef, prices: PlanPriceList | undefined): number | null {
  if (!prices) return null
  const v = plan.tier === 'gold' ? (plan.period === 'week' ? prices.goldWeek : prices.goldMonth) : (plan.period === 'week' ? prices.silverWeek : prices.silverMonth)
  return v && v > 0 ? v : null
}

/**
 * The amount to record for one payment of this product (revenue and influencer commission), given the configured Silver MONTHLY
 * amount: silverMonthlyAmount x price(product) / price(Silver month), rounded to cents. Silver month is returned unchanged.
 * The prices are the ones set in the database (`prices`, from payment_config); the built-in list is only used for a price the
 * database does not have.
 */
export function amountForProduct(silverMonthlyAmount: number, productId: string | null | undefined, prices?: PlanPriceList): number {
  const overrides = priceOverrides()
  const plan = planFor(productId)
  if (plan === PLANS[0]) return silverMonthlyAmount
  const dbPlan = dbPriceOf(plan, prices)
  const dbSilver = dbPriceOf(PLANS[0], prices)
  const ratio = dbPlan && dbSilver ? dbPlan / dbSilver : usdOf(plan, overrides) / usdOf(PLANS[0], overrides)
  return Math.round(silverMonthlyAmount * ratio * 100) / 100
}
