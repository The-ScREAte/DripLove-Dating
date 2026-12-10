// Shared payment guards for the Paystack edge functions.
//
// 1. claimPaymentReference: a payment reference may extend a subscription only
//    ONCE, no matter how many paths see it (paystack-verify called repeatedly,
//    Paystack webhook retries, charge.success + recurring-billing for the same
//    renewal charge). The first path to claim wins; the others skip the
//    extension. Works without a unique index (earliest row wins) and also
//    tolerates one (23505 = already claimed).
// 2. getMinimumPremiumAmountGhs / isAcceptableGhsPayment: paystack-init lets the
//    client pick the amount, so a successful charge must never be treated as a
//    premium purchase unless the amount is plausibly the real price.

import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'

export interface PaymentClaimInput {
  user_id: string
  amount: number // major units
  currency: string
  payment_method: string
  transaction_id: string
  subscription_id?: string | null
}

export interface PaymentClaim {
  /** true => this caller is the first to see the reference and may extend premium. */
  claimed: boolean
  paymentId: string | null
}

export async function claimPaymentReference(
  supabase: SupabaseClient,
  input: PaymentClaimInput,
): Promise<PaymentClaim> {
  const reference = (input.transaction_id || '').trim()
  // No reference => nothing to dedupe on; treat as claimed (legacy behaviour).
  if (!reference) return { claimed: true, paymentId: null }

  const row: Record<string, unknown> = {
    user_id: input.user_id,
    amount: input.amount,
    currency: input.currency,
    payment_method: input.payment_method,
    transaction_id: reference,
  }
  if (input.subscription_id) row.subscription_id = input.subscription_id

  const { data: inserted, error } = await supabase
    .from('subscription_payments')
    .insert(row)
    .select('id')
    .single()

  if (error) {
    // Unique violation: someone else already claimed this reference.
    if ((error as { code?: string }).code === '23505') return { claimed: false, paymentId: null }
    // Any other DB error: do not silently grant; surface as not claimed so the
    // caller returns a retryable error rather than double-granting.
    console.error('[payment-guards] claim insert failed:', error)
    throw new Error('Failed to record payment')
  }

  const myId = (inserted as { id: string }).id

  // Without a unique index two concurrent paths can both insert. The earliest
  // row (by created_at, then id) is the winner; the loser removes its row.
  const { data: rows } = await supabase
    .from('subscription_payments')
    .select('id, created_at')
    .eq('transaction_id', reference)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(2)

  const winnerId = (rows as { id: string }[] | null)?.[0]?.id
  if (winnerId && winnerId !== myId) {
    await supabase.from('subscription_payments').delete().eq('id', myId)
    return { claimed: false, paymentId: null }
  }

  return { claimed: true, paymentId: myId }
}

/**
 * Lowest GHS amount that can be a genuine premium purchase. Derived from the
 * admin-configured USD price (payment_config.default_international_price) times
 * a conservative GHS-per-USD floor, with an absolute env floor as a backstop.
 * Deliberately far below the real converted price so legitimate payments are
 * never rejected, but cheap "pay 1 pesewa, get premium" abuse is.
 */
export async function getMinimumPremiumAmountGhs(supabase: SupabaseClient, userId?: string | null): Promise<number> {
  const envFloor = Number(Deno.env.get('PAYSTACK_MIN_AMOUNT_GHS') ?? '5')
  // A conservative cedis-per-dollar floor (the real rate is well above this): 8 keeps the floor under every real plan
  // price yet far above "pay a few cedis, get a month". Set PAYSTACK_MIN_GHS_PER_USD to change it.
  const fxFloor = Number(Deno.env.get('PAYSTACK_MIN_GHS_PER_USD') ?? '8')
  let usdPrice = 0
  try {
    // the cheapest plan this member can buy (after any regional discount) sets the floor
    const table = await getWebPriceTable(supabase, userId)
    if (table.currency === 'USD') usdPrice = cheapestPrice(table)
  } catch (e) {
    console.warn('[payment-guards] could not read payment_config:', e)
  }
  return computeMinimumGhs(usdPrice, envFloor, fxFloor)
}

/** Pure: floor = max(absolute env floor, usdPrice * GHS-per-USD floor), rounded to pesewas. */
export function computeMinimumGhs(usdPrice: number, envFloor: number, fxFloor: number): number {
  const floor = Math.max(
    Number.isFinite(envFloor) ? envFloor : 5,
    (Number.isFinite(usdPrice) ? usdPrice : 0) * (Number.isFinite(fxFloor) ? fxFloor : 3),
  )
  return Math.round(floor * 100) / 100
}

/** Pure: is this charge plausibly a premium purchase? */
export function evaluateGhsPayment(
  amountMajor: number,
  currency: string,
  min: number,
): { ok: boolean; min: number; reason?: string } {
  if ((currency || '').toUpperCase() !== 'GHS') return { ok: false, min, reason: `Unsupported currency ${currency}` }
  if (!Number.isFinite(amountMajor) || amountMajor < min) {
    return { ok: false, min, reason: `Amount ${amountMajor} below minimum ${min}` }
  }
  return { ok: true, min }
}

/** Paystack premium payments are GHS-only; anything else or below the floor is not a premium purchase. */
export async function isAcceptableGhsPayment(
  supabase: SupabaseClient,
  amountMajor: number,
  currency: string,
  userId?: string | null,
): Promise<{ ok: boolean; min: number; reason?: string }> {
  const min = await getMinimumPremiumAmountGhs(supabase, userId)
  return evaluateGhsPayment(amountMajor, currency, min)
}

// ---------------------------------------------------------------------------------------------------------------------
// Web (Paystack) plans: two tiers x two billing periods, priced in USD (payment_config) and charged in GHS at the live rate.
//   Silver month = payment_config.default_international_price   Gold month = payment_config.gold_price
//   Silver week  = payment_config.silver_week_price             Gold week  = payment_config.gold_week_price
// (all in default_international_currency; a null weekly price = no weekly plan on the web).
// A plan is recognised by the AMOUNT that was really paid, never by what the browser says: the client may ask for Gold or
// weekly, but only a charge that matches that exact price point is stamped and activated as such.
// ---------------------------------------------------------------------------------------------------------------------

export type WebTier = 'silver' | 'gold'
export type WebPeriod = 'week' | 'month'

/** How close to a converted price a charge must be to count as that price point (it may be up to this much below it). */
export const PRICE_POINT_TOLERANCE = 0.9
/** Kept for the older Gold-only helper. */
export const GOLD_AMOUNT_TOLERANCE = PRICE_POINT_TOLERANCE

/** Days a web payment of this period extends a subscription. */
export function webPeriodDays(period: WebPeriod): number {
  return period === 'week' ? 7 : 30
}

/** Tolerant parse of a stamped payment-metadata value. */
export function parseStampedTier(v: unknown): WebTier | null {
  return v === 'gold' ? 'gold' : v === 'silver' ? 'silver' : null
}
export function parseStampedPeriod(v: unknown): WebPeriod | null {
  return v === 'week' ? 'week' : v === 'month' ? 'month' : null
}

export interface WebPriceTable {
  /** Currency all four prices are expressed in (default_international_currency). */
  currency: string
  silverMonth: number
  /** null = not offered on the web (no price set, or the column does not exist yet). */
  goldMonth: number | null
  silverWeek: number | null
  goldWeek: number | null
}

/** Pure: the price of one plan point in the table's currency, or null when it is not offered. */
export function priceFor(table: WebPriceTable, tier: WebTier, period: WebPeriod): number | null {
  if (tier === 'gold') return period === 'week' ? table.goldWeek : table.goldMonth
  return period === 'week' ? table.silverWeek : table.silverMonth
}

/** Pure: the cheapest price on offer in the table (0 when none). */
export function cheapestPrice(table: WebPriceTable): number {
  const prices = [table.silverMonth, table.goldMonth, table.silverWeek, table.goldWeek].filter((p): p is number => !!p && p > 0)
  return prices.length ? Math.min(...prices) : 0
}

/**
 * ISO 3166-1 alpha-2 codes of the African countries. A member whose profile country is one of these pays
 * payment_config.africa_discount_usd less for every web plan. KEEP IN STEP with AFRICAN_COUNTRY_CODES in
 * src/constants/premiumPlans.ts (the app shows the same discounted prices).
 */
export const AFRICAN_COUNTRY_CODES: readonly string[] = [
  'DZ', 'AO', 'BJ', 'BW', 'BF', 'BI', 'CV', 'CM', 'CF', 'TD', 'KM', 'CG', 'CD', 'CI', 'DJ', 'EG', 'GQ', 'ER', 'SZ', 'ET',
  'GA', 'GM', 'GH', 'GN', 'GW', 'KE', 'LS', 'LR', 'LY', 'MG', 'MW', 'ML', 'MR', 'MU', 'MA', 'MZ', 'NA', 'NE', 'NG', 'RW',
  'ST', 'SN', 'SC', 'SL', 'SO', 'ZA', 'SS', 'SD', 'TZ', 'TG', 'TN', 'UG', 'ZM', 'ZW', 'EH',
]

/** Pure: is this (profile) country in Africa? */
export function isAfricanCountry(code: string | null | undefined): boolean {
  return !!code && AFRICAN_COUNTRY_CODES.includes(code.trim().toUpperCase())
}

/** Pure: the same table with `discount` taken off every offered price (a price is never cut below half of itself). */
export function discountedTable(table: WebPriceTable, discount: number): WebPriceTable {
  if (!(discount > 0)) return table
  const cut = (p: number | null): number | null => (p && p > 0 ? Math.round(Math.max(p / 2, p - discount) * 100) / 100 : p)
  return {
    currency: table.currency,
    silverMonth: cut(table.silverMonth) ?? table.silverMonth,
    goldMonth: cut(table.goldMonth),
    silverWeek: cut(table.silverWeek),
    goldWeek: cut(table.goldWeek),
  }
}

/** Pure: GHS to charge for a plan point (whole cedis), or null when the plan is not offered. `ghsPerUnit` = GHS per 1 unit of the price currency. */
export function expectedGhs(table: WebPriceTable, tier: WebTier, period: WebPeriod, ghsPerUnit: number): number | null {
  const price = priceFor(table, tier, period)
  if (!(price && price > 0) || !(ghsPerUnit > 0)) return null
  return Math.round(price * ghsPerUnit)
}

/**
 * Pure: which price point does this GHS charge match? A point is a candidate when the charge covers it (paid >= 90% of the
 * converted price, so a small rate drift is tolerated but an underpayment never buys the dearer plan); the candidate nearest
 * to the charge wins. Null when the charge reaches no price point or the inputs are nonsense.
 */
export function classifyWebPayment(
  paidGhs: number,
  table: WebPriceTable,
  ghsPerUnit: number,
): { tier: WebTier; period: WebPeriod } | null {
  if (!Number.isFinite(paidGhs) || paidGhs <= 0 || !(ghsPerUnit > 0)) return null
  let best: { tier: WebTier; period: WebPeriod; dist: number } | null = null
  for (const tier of ['silver', 'gold'] as const) {
    for (const period of ['week', 'month'] as const) {
      const price = priceFor(table, tier, period)
      if (!(price && price > 0)) continue
      const ghs = price * ghsPerUnit
      if (paidGhs < ghs * PRICE_POINT_TOLERANCE) continue
      const dist = Math.abs(paidGhs - ghs)
      if (!best || dist < best.dist) best = { tier, period, dist }
    }
  }
  return best ? { tier: best.tier, period: best.period } : null
}

/** Pure: is this GHS charge a Gold payment (either period)? Kept for older callers. */
export function evaluateGoldAmount(paidGhs: number, goldPrice: number | null, ghsPerUnit: number): boolean {
  if (!(goldPrice && goldPrice > 0) || !(ghsPerUnit > 0) || !Number.isFinite(paidGhs)) return false
  return paidGhs >= goldPrice * ghsPerUnit * PRICE_POINT_TOLERANCE
}

const rateCache = new Map<string, { rate: number; at: number }>()

/** GHS per 1 unit of `currency` (live rate, 1 minute memo, hard-coded fallback when the rate service is down). */
export async function fetchGhsPerUnit(currency: string): Promise<number> {
  const cur = (currency || 'USD').toUpperCase()
  const fallback: Record<string, number> = { USD: 16, EUR: 17, GBP: 20 }
  return (await fetchGhsPerUnitStrict(cur)) ?? fallback[cur] ?? 16
}

/**
 * The live GHS rate, or null when the rate service cannot be reached. Used wherever a wrong guess would cost a member money
 * (pricing a new checkout, charging a renewal): those wait for the real rate instead of using a fixed fallback.
 */
export async function fetchGhsPerUnitStrict(currency: string): Promise<number | null> {
  const cur = (currency || 'USD').toUpperCase()
  if (cur === 'GHS') return 1
  const hit = rateCache.get(cur)
  if (hit && Date.now() - hit.at < 60_000) return hit.rate
  try {
    const res = await fetch(`https://api.exchangerate-api.com/v4/latest/${cur}`, { signal: AbortSignal.timeout(4000) })
    if (res.ok) {
      const data = (await res.json()) as { rates?: Record<string, number> }
      const rate = Number(data?.rates?.GHS)
      if (Number.isFinite(rate) && rate > 0) {
        rateCache.set(cur, { rate, at: Date.now() })
        return rate
      }
    }
  } catch (e) {
    console.warn('[payment-guards] exchange rate fetch failed:', e)
  }
  return null
}

function positiveOrNull(v: unknown): number | null {
  const n = Number(v)
  return v !== null && v !== undefined && Number.isFinite(n) && n > 0 ? n : null
}

/**
 * Reads the web price table. Every optional price is read tolerantly: a missing column or row simply means "not offered".
 * With `userId`, the member's regional discount is applied (payment_config.africa_discount_usd for a profile in Africa).
 */
// deno-lint-ignore no-explicit-any
export async function getWebPriceTable(supabase: any, userId?: string | null): Promise<WebPriceTable> {
  const countryP: Promise<string | null> = userId
    ? Promise.resolve(supabase.from('profiles').select('country_code').eq('id', userId).maybeSingle())
        .then((r: { data?: { country_code?: string | null } | null }) => r?.data?.country_code ?? null)
        .catch(() => null)
    : Promise.resolve(null)
  // one read of every price (all columns exist since 2026-12-10); an older database falls back to one read per column
  let row: Record<string, unknown> | null = null
  try {
    const { data, error } = await supabase
      .from('payment_config')
      .select('default_international_price, default_international_currency, gold_price, silver_week_price, gold_week_price, africa_discount_usd')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!error) row = (data ?? {}) as Record<string, unknown>
  } catch { /* fall back below */ }
  if (!row) row = await readPriceColumnsOneByOne(supabase)
  const silverMonth = Number(row.default_international_price) > 0 ? Number(row.default_international_price) : 5
  const currency = row.default_international_currency ? String(row.default_international_currency).toUpperCase() : 'USD'
  const table: WebPriceTable = {
    currency,
    silverMonth,
    goldMonth: positiveOrNull(row.gold_price),
    silverWeek: positiveOrNull(row.silver_week_price),
    goldWeek: positiveOrNull(row.gold_week_price),
  }
  const discount = positiveOrNull(row.africa_discount_usd)
  if (!userId || !discount) return table
  return isAfricanCountry(await countryP) ? discountedTable(table, discount) : table
}

/** Older databases: each column on its own, so a column that does not exist yet just means "not offered". */
// deno-lint-ignore no-explicit-any
async function readPriceColumnsOneByOne(supabase: any): Promise<Record<string, unknown>> {
  const read = async (columns: string): Promise<Record<string, unknown>> => {
    try {
      const { data, error } = await supabase.from('payment_config').select(columns).order('created_at', { ascending: false }).limit(1).maybeSingle()
      return error || !data ? {} : (data as Record<string, unknown>)
    } catch {
      return {}
    }
  }
  const parts = await Promise.all([
    read('default_international_price, default_international_currency'),
    read('gold_price'),
    read('silver_week_price'),
    read('gold_week_price'),
    read('africa_discount_usd'),
  ])
  return Object.assign({}, ...parts)
}

/** Pure: the lowest GHS amount that can be a premium purchase for this price table (cheapest plan x the cedi floor). */
export function minimumGhsForTable(table: WebPriceTable): number {
  const envFloor = Number(Deno.env.get('PAYSTACK_MIN_AMOUNT_GHS') ?? '5')
  const fxFloor = Number(Deno.env.get('PAYSTACK_MIN_GHS_PER_USD') ?? '8')
  return computeMinimumGhs(table.currency === 'USD' ? cheapestPrice(table) : 0, envFloor, fxFloor)
}

// ---- Server-signed plan: paystack-init checks the amount against the member's real price, then signs what it approved. ----
// verify / webhook trust a valid signature (so a rate change between checkout and verification can never re-label a plan),
// and fall back to the amount for unsigned (older) payments. The browser cannot produce the signature.

export interface WebPlanSignatureInput {
  userId: string
  tier: WebTier
  period: WebPeriod
  /** Amount in the smallest unit (pesewas), exactly as Paystack reports it. */
  amountMinor: number
  currency: string
}

/** Pure: the exact text that is signed. */
export function webPlanSignatureMessage(i: WebPlanSignatureInput): string {
  return ['dlplan1', i.userId, i.tier, i.period, String(Math.round(i.amountMinor)), (i.currency || '').toUpperCase()].join('|')
}

async function hmacHex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder()
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(message))
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** HMAC-SHA256 of the plan, hex. */
export async function signWebPlan(key: string, i: WebPlanSignatureInput): Promise<string> {
  return await hmacHex(key, webPlanSignatureMessage(i))
}

/** Constant-time check of a signature produced by signWebPlan. */
export async function isValidWebPlanSignature(key: string, i: WebPlanSignatureInput, sig: unknown): Promise<boolean> {
  if (!key || typeof sig !== 'string' || sig.length !== 64) return false
  const expected = await signWebPlan(key, i)
  let diff = 0
  for (let n = 0; n < 64; n++) diff |= expected.charCodeAt(n) ^ sig.charCodeAt(n)
  return diff === 0
}

/** The server-only signing key (never sent to a browser). */
export function webPlanSigningKey(): string {
  const env = (globalThis as { Deno?: { env?: { get(k: string): string | undefined } } }).Deno?.env
  return env?.get('PAYSTACK_PLAN_SIGNING_KEY') || env?.get('SUPABASE_SERVICE_ROLE_KEY') || ''
}

export interface ResolvedWebPlan {
  tier: WebTier
  period: WebPeriod
  /** true when the charge matched a price point; false = no match, fell back to Silver month (the legacy behaviour). */
  classified: boolean
  /** true when the payment carried a server-stamped tier or period (older flows carry none). */
  stamped: boolean
  /** true when the tier/period came from a valid server signature (paystack-init approved this exact plan and amount). */
  signed?: boolean
}

export interface ResolveWebPlanOptions {
  userId?: string | null
  /** metadata.plan_sig stamped by paystack-init / recurring billing. */
  sig?: unknown
  /** The charge in pesewas, as Paystack reports it. */
  amountMinor?: number
  currency?: string
}

/**
 * Decides what a real Paystack charge bought. The amount is authoritative: the stamped metadata (tier, period) is checked
 * against classifyWebPayment, and when they disagree the classification wins. A charge that matches no price point is
 * treated as Silver month, as before.
 */
// deno-lint-ignore no-explicit-any
export async function resolveWebPlan(
  supabase: any,
  paidGhs: number,
  stampedTier: unknown,
  stampedPeriod: unknown,
  opts: ResolveWebPlanOptions = {},
): Promise<ResolvedWebPlan> {
  const sTier = parseStampedTier(stampedTier)
  const sPeriod = parseStampedPeriod(stampedPeriod)
  const stamped = sTier !== null || sPeriod !== null
  // a plan the server itself approved and signed for exactly this member and amount is what was bought
  if (opts.sig && opts.userId && sTier && sPeriod && Number.isFinite(opts.amountMinor)) {
    const ok = await isValidWebPlanSignature(webPlanSigningKey(), {
      userId: opts.userId, tier: sTier, period: sPeriod, amountMinor: Number(opts.amountMinor), currency: opts.currency || 'GHS',
    }, opts.sig)
    if (ok) return { tier: sTier, period: sPeriod, classified: true, stamped: true, signed: true }
    console.warn('[payment-guards] plan signature did not verify; deciding from the amount')
  }
  const table = await getWebPriceTable(supabase, opts.userId)
  const match = classifyWebPayment(paidGhs, table, await fetchGhsPerUnit(table.currency))
  if (match) {
    if (stamped && (match.tier !== (sTier ?? 'silver') || match.period !== (sPeriod ?? 'month'))) {
      console.warn(`[payment-guards] stamped ${sTier}/${sPeriod} disagrees with paid amount ${paidGhs}; using ${match.tier}/${match.period}`)
    }
    return { ...match, classified: true, stamped }
  }
  return { tier: 'silver', period: 'month', classified: false, stamped }
}

// ---- Older single-tier helpers, kept as thin wrappers ----

export interface WebTierConfig {
  silverPrice: number
  /** null = Gold is not offered on the web (no price set, or the column does not exist yet). */
  goldPrice: number | null
  currency: string
}

// deno-lint-ignore no-explicit-any
export async function getWebTierConfig(supabase: any): Promise<WebTierConfig> {
  const t = await getWebPriceTable(supabase)
  return { silverPrice: t.silverMonth, goldPrice: t.goldMonth, currency: t.currency }
}

/** Is this GHS charge a Gold payment (either period) under the current web prices? */
// deno-lint-ignore no-explicit-any
export async function isGoldPaymentGhs(supabase: any, paidGhs: number): Promise<boolean> {
  const table = await getWebPriceTable(supabase)
  return classifyWebPayment(paidGhs, table, await fetchGhsPerUnit(table.currency))?.tier === 'gold'
}

/** GHS to charge for one renewal of this exact plan, or null when that plan has no web price (do not charge). */
// deno-lint-ignore no-explicit-any
export async function renewalPlanAmountGhs(supabase: any, tier: WebTier, period: WebPeriod, userId?: string | null): Promise<number | null> {
  const table = await getWebPriceTable(supabase, userId)
  // never charge a renewal at a guessed exchange rate: no live rate = try again on the next run
  const rate = await fetchGhsPerUnitStrict(table.currency)
  if (rate === null) return null
  return expectedGhs(table, tier, period, rate)
}

/**
 * GHS amount to charge for a renewal of this plan (whole cedis, like the first payment). `fallbackGhs` (the current Silver
 * monthly amount) is used for Silver month and whenever the plan has no configured price.
 */
// deno-lint-ignore no-explicit-any
export async function renewalAmountGhs(supabase: any, tier: string, period: string, fallbackGhs: number): Promise<number> {
  const t: WebTier = tier === 'gold' ? 'gold' : 'silver'
  const p: WebPeriod = period === 'week' ? 'week' : 'month'
  if (t === 'silver' && p === 'month') return fallbackGhs
  return (await renewalPlanAmountGhs(supabase, t, p)) ?? fallbackGhs
}
