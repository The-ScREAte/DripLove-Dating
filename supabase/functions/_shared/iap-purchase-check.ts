// Pure decision logic for iap-receipt-validator (no Deno APIs, no network, no database), so vitest can test it.
//
// Three kinds of request reach the validator:
//   'signed'          the app sent a StoreKit 2 signed transaction (JWS) for the purchase it just made;
//   'purchase_check'  the app sent a receipt AND the numeric id of the transaction it wants confirmed;
//   'restore'         a receipt with no transaction id: "what does this Apple account own?" (the Restore button).
//
// The rule that keeps paying members safe: a purchase check NEVER downgrades anyone. A stale receipt (one that was loaded
// before the purchase) simply does not contain the new transaction; that says nothing about the member's subscription.

import { periodDays, periodForProduct } from './premium-plans.ts'

export type RequestKind = 'signed' | 'purchase_check' | 'restore' | 'invalid'

/** The wording the app already matches on ("already linked") to show the "Linked to another account" toast. */
export const LINKED_ELSEWHERE_ERROR =
  'This subscription is already linked to a different account. Please use the original account, or contact support.'

/** A purchase without an appAccountToken is only trusted this long after it happened (a purchase "just made"). */
export const RECENT_PURCHASE_WINDOW_MS = 30 * 60 * 1000

export interface ReceiptTx {
  product_id?: string
  transaction_id?: string
  original_transaction_id?: string
  purchase_date_ms?: string
  expires_date_ms?: string
  cancellation_date_ms?: string
  cancellation_date?: string
  is_trial_period?: string
  is_in_intro_offer_period?: string
}

/** One subscription transaction in the shape the activation code needs, whichever way we learned about it. */
export interface ActivationTx {
  productId: string
  transactionId: string
  originalTransactionId: string
  purchaseMs: number
  /** null = Apple sent no expiry (use the product's billing period from the purchase time). */
  expiresMs: number | null
  isTrial: boolean
  isRefunded: boolean
  autoRenew: boolean
}

export interface RequestBody {
  receiptData?: unknown
  transactionId?: unknown
  signedTransaction?: unknown
  match_transaction?: unknown
  allow_unmatched?: unknown
  productId?: unknown
}

const asNumber = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseInt(String(v ?? ''), 10)
  return Number.isFinite(n) ? n : 0
}

/** Apple's real transaction ids are long digit strings; the app's own fallback ids ("iap_<time>") are not. */
export const isNumericTransactionId = (v: unknown): boolean =>
  (typeof v === 'string' || typeof v === 'number') && /^\d{6,}$/.test(String(v))

export function classifyRequest(body: RequestBody | null | undefined): RequestKind {
  if (!body || typeof body !== 'object') return 'invalid'
  if (typeof body.signedTransaction === 'string' && body.signedTransaction.length > 0) return 'signed'
  if (typeof body.receiptData === 'string' && body.receiptData.length > 0) {
    return isNumericTransactionId(body.transactionId) ? 'purchase_check' : 'restore'
  }
  return 'invalid'
}

/** True when the request wants the transaction it names, not "whatever is newest" (new app versions say so explicitly). */
export const wantsExactTransaction = (body: RequestBody): boolean =>
  body.match_transaction === true && body.allow_unmatched !== true

export const isWithinWindow = (eventMs: number, nowMs: number, windowMs = RECENT_PURCHASE_WINDOW_MS): boolean =>
  eventMs > 0 && nowMs - eventMs >= -5 * 60 * 1000 && nowMs - eventMs <= windowMs

// ---------------------------------------------------------------------------------------------------------------------
// Receipt transactions
// ---------------------------------------------------------------------------------------------------------------------

/** The transaction the app asked about, if the receipt contains it. */
export function findTransaction(all: ReceiptTx[], transactionId: unknown): ReceiptTx | undefined {
  const wanted = String(transactionId ?? '')
  if (!wanted) return undefined
  return all.find((tx) => tx.transaction_id === wanted)
}

/** The newest transaction (the pre-existing "latest purchase" rule, used by Restore and by old app versions). */
export function newestTransaction(all: ReceiptTx[]): ReceiptTx | undefined {
  return [...all].sort((a, b) => asNumber(b.purchase_date_ms) - asNumber(a.purchase_date_ms))[0]
}

/**
 * The transaction to activate for a matched purchase: the matched one, or - if the same subscription has renewed since
 * (same original_transaction_id) - its newest period, so a matched OLD period never hides a live renewal.
 */
export function effectiveTransaction(all: ReceiptTx[], matched: ReceiptTx): ReceiptTx {
  const original = matched.original_transaction_id || matched.transaction_id
  const sameSubscription = all.filter((tx) => (tx.original_transaction_id || tx.transaction_id) === original)
  return newestTransaction(sameSubscription) ?? matched
}

/** A refunded / support-cancelled transaction carries a cancellation date on ANY copy of it in the receipt. */
export const isRefundedInReceipt = (all: ReceiptTx[], tx: ReceiptTx): boolean =>
  all.some((t) => t.transaction_id === tx.transaction_id && (!!t.cancellation_date_ms || !!t.cancellation_date)) ||
  !!tx.cancellation_date_ms || !!tx.cancellation_date

export function activationTxFromReceipt(all: ReceiptTx[], tx: ReceiptTx, autoRenew: boolean): ActivationTx {
  return {
    productId: String(tx.product_id ?? ''),
    transactionId: String(tx.transaction_id ?? ''),
    originalTransactionId: String(tx.original_transaction_id || tx.transaction_id || ''),
    purchaseMs: asNumber(tx.purchase_date_ms),
    expiresMs: tx.expires_date_ms ? asNumber(tx.expires_date_ms) : null,
    isTrial: tx.is_trial_period === 'true' || tx.is_in_intro_offer_period === 'true',
    isRefunded: isRefundedInReceipt(all, tx),
    autoRenew,
  }
}

/** The expiry to store: Apple's, or - when Apple sent none - the product's billing period counted from now. */
export function resolveExpiryMs(tx: ActivationTx, nowMs: number): number {
  return tx.expiresMs ?? nowMs + periodDays(periodForProduct(tx.productId)) * 24 * 60 * 60 * 1000
}

export const isActiveTx = (tx: ActivationTx, nowMs: number): boolean => !tx.isRefunded && resolveExpiryMs(tx, nowMs) > nowMs

// ---------------------------------------------------------------------------------------------------------------------
// Signed transactions (StoreKit 2 JWS, and the App Store Server API's signedTransactionInfo)
// ---------------------------------------------------------------------------------------------------------------------

export interface SignedTransactionPayload {
  transactionId?: string | number
  originalTransactionId?: string | number
  productId?: string
  bundleId?: string
  purchaseDate?: number
  expiresDate?: number
  revocationDate?: number
  offerType?: number
  appAccountToken?: string
}

export type SignedRejection =
  | { ok: false; code: 'wrong_bundle' }
  | { ok: false; code: 'unknown_product' }
  | { ok: false; code: 'linked_elsewhere' }
  | { ok: false; code: 'unproven_identity' }
  | { ok: false; code: 'not_recent' }
  | { ok: false; code: 'malformed' }

export interface IdentityInput {
  appAccountToken?: string | null
  userId: string
  /** True only when the user id was proven by a valid session token (never the unauthenticated body user_id fallback). */
  identityFromToken: boolean
  purchaseMs: number
  nowMs: number
}

/**
 * Whose purchase is this? With an appAccountToken (the app sets it to the member's id) it must be THIS member. Without
 * one, the only proof left is a signed-in session and a purchase that just happened.
 */
export function identityDecision(i: IdentityInput):
  | { ok: true }
  | { ok: false; code: 'linked_elsewhere' | 'unproven_identity' | 'not_recent' } {
  const token = (i.appAccountToken ?? '').trim().toLowerCase()
  if (token) return token === i.userId.toLowerCase() ? { ok: true } : { ok: false, code: 'linked_elsewhere' }
  if (!i.identityFromToken) return { ok: false, code: 'unproven_identity' }
  if (!isWithinWindow(i.purchaseMs, i.nowMs)) return { ok: false, code: 'not_recent' }
  return { ok: true }
}

export interface SignedCheckInput {
  payload: SignedTransactionPayload
  expectedBundleId: string
  userId: string
  identityFromToken: boolean
  nowMs: number
  productIds: readonly string[]
}

/** Checks an Apple-signed (already signature-verified) transaction belongs to our app, our products and THIS member. */
export function validateSignedTransaction(
  i: SignedCheckInput,
): { ok: true; tx: ActivationTx } | SignedRejection {
  const p = i.payload
  if (!p || !p.transactionId || !p.productId) return { ok: false, code: 'malformed' }
  if (!i.expectedBundleId || p.bundleId !== i.expectedBundleId) return { ok: false, code: 'wrong_bundle' }
  if (!i.productIds.includes(p.productId)) return { ok: false, code: 'unknown_product' }
  const purchaseMs = asNumber(p.purchaseDate)
  const who = identityDecision({
    appAccountToken: p.appAccountToken,
    userId: i.userId,
    identityFromToken: i.identityFromToken,
    purchaseMs,
    nowMs: i.nowMs,
  })
  if (who.ok === false) return { ok: false, code: who.code }
  const transactionId = String(p.transactionId)
  return {
    ok: true,
    tx: {
      productId: p.productId,
      transactionId,
      originalTransactionId: String(p.originalTransactionId || transactionId),
      purchaseMs,
      expiresMs: p.expiresDate ? asNumber(p.expiresDate) : null,
      isTrial: p.offerType === 1,
      isRefunded: !!p.revocationDate,
      // A signed transaction does not say whether auto-renew is on; the App Store webhook corrects it if it is off.
      autoRenew: true,
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------------------------------

/** "Not confirmed YET": the app keeps its progress screen and the purchase unfinished, and asks again. Never an error. */
export const pendingBody = (code?: string) => ({ valid: false, active: false, pending: true, ...(code ? { code } : {}) })

export const inactivePendingBody = (expiresAt: string | null, message: string) => ({
  valid: true,
  active: false,
  pending: true,
  ...(expiresAt ? { expires_at: expiresAt } : {}),
  message,
})

export const linkedElsewhereBody = () => ({ valid: false, active: false, error: LINKED_ELSEWHERE_ERROR })

/** The JSON answer for a rejected signed transaction. Identity and bundle problems are definitive; the rest is "pending". */
export function rejectionResponse(r: SignedRejection): { status: number; body: Record<string, unknown> } {
  switch (r.code) {
    case 'linked_elsewhere':
      return { status: 200, body: linkedElsewhereBody() }
    case 'wrong_bundle':
    case 'unknown_product':
    case 'malformed':
      return { status: 400, body: { valid: false, active: false, error: 'Invalid transaction' } }
    case 'unproven_identity':
      return { status: 200, body: { valid: false, active: false, error: 'Please sign in again to activate this purchase.' } }
    case 'not_recent':
      // Not recent and no account token: we cannot prove it is this member's fresh purchase. Restore handles old ones.
      return { status: 200, body: pendingBody('PURCHASE_NOT_RECENT') }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Apple server answers
// ---------------------------------------------------------------------------------------------------------------------

export type AppleServerApiOutcome = 'ok' | 'not_found' | 'transient' | 'unauthorized' | 'other'

/** What an App Store Server API HTTP status means for us. */
export function mapAppleServerApiStatus(status: number): AppleServerApiOutcome {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 404 || status === 400) return 'not_found'
  if (status === 429 || status >= 500) return 'transient'
  if (status === 401 || status === 403) return 'unauthorized'
  return 'other'
}

/** Apple's verifyReceipt "try again" statuses: they say nothing about the purchase. */
export const isTransientVerifyReceiptStatus = (status: number): boolean =>
  status === 21002 || status === 21005 || status === 21009 || (status >= 21100 && status <= 21199)

/** Apple's verifyReceipt answers that definitively say the subscription ended (only Restore may act on them). */
export const DEFINITIVE_VERIFY_FAILURES: readonly number[] = [21006, 21010]

/**
 * May this request downgrade the member? Only a Restore from a proven session, and only when Apple's answer is
 * definitive. A purchase check or a signed transaction NEVER downgrades.
 */
export const mayDowngrade = (kind: RequestKind, identityFromToken: boolean): boolean =>
  kind === 'restore' && identityFromToken

/** A receipt for another app must never activate ours. Only checked when the owner configured APPLE_BUNDLE_ID. */
export const receiptBundleMismatch = (receiptBundleId: unknown, expectedBundleId: string): boolean =>
  !!expectedBundleId && String(receiptBundleId ?? '') !== expectedBundleId
