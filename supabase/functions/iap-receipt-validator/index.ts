// Supabase Edge Function: iap-receipt-validator
// Handles Apple IAP receipt validation (sandbox + production)
// BULLETPROOF: Works with or without user session - uses user_id from request body as fallback
// by Henry Dean Bondah, updated for session-independent activation

import { ALL_PRODUCT_IDS, amountForProduct, planPricesFromConfig, periodForProduct, tierForProduct } from '../_shared/premium-plans.ts'
import { tierColumnFields } from '../_shared/tier-column.ts'
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { verifyAppleSignedPayload } from '../_shared/apple-jws-verify.ts'
import { lookupTransaction, readAppStoreCredentials } from '../_shared/apple-server-api.ts'
import {
  DEFINITIVE_VERIFY_FAILURES,
  activationTxFromReceipt,
  classifyRequest,
  effectiveTransaction,
  findTransaction,
  inactivePendingBody,
  isActiveTx,
  isTransientVerifyReceiptStatus,
  mayDowngrade,
  newestTransaction,
  pendingBody,
  receiptBundleMismatch,
  rejectionResponse,
  resolveExpiryMs,
  validateSignedTransaction,
  wantsExactTransaction,
  linkedElsewhereBody,
  type ActivationTx,
  type ReceiptTx,
  type SignedTransactionPayload,
} from '../_shared/iap-purchase-check.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const APPLE_SHARED_SECRET = Deno.env.get('APPLE_SHARED_SECRET') || ''
const APPLE_ENVIRONMENT = Deno.env.get('APPLE_ENVIRONMENT') || 'auto' // "sandbox" | "production" | "auto"
// Optional. When set, a receipt for a different app is rejected. The signed-transaction checks always use a bundle id:
// this one, or our own as the default (Apple signs every developer's transactions, so the bundle must be checked).
const APPLE_BUNDLE_ID = Deno.env.get('APPLE_BUNDLE_ID') || ''
const OUR_BUNDLE_ID = APPLE_BUNDLE_ID || 'com.driplove.dating'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  })
}

/**
 * Validate Apple receipt (sandbox or production)
 */
async function validateReceiptWithApple(receiptData: string, isProduction: boolean) {
  const url = isProduction
    ? 'https://buy.itunes.apple.com/verifyReceipt'
    : 'https://sandbox.itunes.apple.com/verifyReceipt'

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 45000)

    console.log(`[IAP-RECEIPT-VALIDATOR] Validating with ${isProduction ? 'PRODUCTION' : 'SANDBOX'} endpoint...`)

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        'receipt-data': receiptData,
        'password': APPLE_SHARED_SECRET,
        'exclude-old-transactions': true,
      }),
      signal: controller.signal,
    })

    clearTimeout(timeoutId)
    const result = await response.json()

    console.log('[IAP-RECEIPT-VALIDATOR] Apple response:', {
      status: result.status,
      environment: isProduction ? 'production' : 'sandbox',
      hasReceipt: !!result.receipt,
      hasLatestReceiptInfo: !!result.latest_receipt_info,
    })

    return result
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      console.error('[IAP-RECEIPT-VALIDATOR] Timeout after 45s')
      throw new Error('Receipt validation timeout')
    }
    console.error('[IAP-RECEIPT-VALIDATOR] Error validating with Apple:', err)
    throw err
  }
}

type Db = ReturnType<typeof createClient>
type Reply = { status: number; body: Record<string, unknown> }

/**
 * Activates ONE active subscription transaction for a member: idempotency, the unauthenticated-activation guard, the
 * user_subscriptions upsert, and the payment + commission record. Every route (receipt, restore, signed transaction,
 * App Store Server API) ends here, so the invariants live in one place. Only called for an ACTIVE transaction.
 */
async function activate(a: {
  db: Db
  userId: string
  identityFromToken: boolean
  tx: ActivationTx
  /** The Apple receipt the member's device sent, if any (stored so subscription-checker can re-verify later). */
  receiptData?: string
}): Promise<Reply> {
  const { db, userId, identityFromToken, tx, receiptData } = a
  const expiresDate = new Date(resolveExpiryMs(tx, Date.now()))
  const tier = tierForProduct(tx.productId)
  const period = periodForProduct(tx.productId)
  const ok = (extra: Record<string, unknown> = {}): Reply => ({
    status: 200,
    body: {
      valid: true,
      active: true,
      expires_at: expiresDate.toISOString(),
      transaction_id: tx.transactionId,
      tier,
      period,
      ...extra,
    },
  })

  // IDEMPOTENCY: this transaction was already processed - only while Apple still says it is active AND our row still
  // grants Premium up to (at least) Apple's expiry.
  const { data: existingSub } = await db
    .from('user_subscriptions')
    .select('id, provider_transaction_id, expires_at, plan_name, status')
    .eq('user_id', userId)
    .eq('provider_transaction_id', tx.transactionId)
    .maybeSingle()

  const existingIsLive = !!existingSub &&
    existingSub.plan_name === 'premium' &&
    ['active', 'cancelled', 'payment_pending'].includes(existingSub.status) &&
    !!existingSub.expires_at && new Date(existingSub.expires_at) >= expiresDate

  if (existingIsLive) {
    console.log('ℹ️ [IAP-RECEIPT-VALIDATOR] Transaction already processed, skipping update')
    return { status: 200, body: { ...ok().body, expires_at: existingSub.expires_at, already_processed: true } }
  }

  // Unauthenticated (body user_id) activation must not overwrite an account that already has a live subscription from a
  // different purchase.
  if (!identityFromToken) {
    const { data: liveSub } = await db
      .from('user_subscriptions')
      .select('status, expires_at, original_transaction_id, provider_transaction_id')
      .eq('user_id', userId)
      .maybeSingle()
    const liveAndDifferent =
      liveSub &&
      ['active', 'cancelled', 'payment_pending'].includes(liveSub.status) &&
      liveSub.expires_at && new Date(liveSub.expires_at) > new Date() &&
      liveSub.original_transaction_id !== tx.originalTransactionId &&
      liveSub.provider_transaction_id !== tx.transactionId
    if (liveAndDifferent) {
      console.warn('🚫 [IAP-RECEIPT-VALIDATOR] Unauthenticated activation refused: account already has a live subscription')
      return { status: 200, body: { valid: false, active: false, error: 'Please sign in again to activate this purchase.' } }
    }
  }

  const { error } = await db
    .from('user_subscriptions')
    .upsert({
      user_id: userId,
      plan_name: 'premium',
      ...(await tierColumnFields(db, tier, period)),
      status: tx.autoRenew ? 'active' : 'cancelled',
      starts_at: new Date().toISOString(),
      expires_at: expiresDate.toISOString(),
      next_billing_date: expiresDate.toISOString(),
      provider_transaction_id: tx.transactionId,
      original_transaction_id: tx.originalTransactionId,
      auto_renew: tx.autoRenew,
      payment_method: 'apple',
      is_trial: tx.isTrial,
      // Lets subscription-checker re-verify this subscription with Apple later instead of only re-reading our own
      // expires_at (see 20260926220000_store_apple_receipt_for_reverification.sql). Only when a receipt was sent: a
      // signed-transaction activation must not wipe a receipt we already hold.
      ...(receiptData ? { latest_receipt_data: receiptData } : {}),
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' })

  if (error) {
    // A DB trigger (prevent_shared_iap_subscription) blocks activating premium on this account when the same Apple
    // subscription is already active on a DIFFERENT account. Surface that as a normal "not valid" result (200).
    if (error.message?.includes('IAP_SUBSCRIPTION_ALREADY_LINKED')) {
      console.warn('🚫 [IAP-RECEIPT-VALIDATOR] Subscription already linked to a different account:', userId)
      return { status: 200, body: linkedElsewhereBody() }
    }
    console.error('🔥 Supabase update error:', error)
    return { status: 500, body: { error: 'Failed to update subscription' } }
  }

  console.log('✅ [IAP-RECEIPT-VALIDATOR] Premium activated for user:', userId)

  // Record the payment and process the referral commission - only for a transaction that actually charged the user. A
  // trial/intro transaction charged $0 (the real post-trial charge fires DID_RENEW on apple-app-store-webhook).
  if (tx.isTrial) {
    console.log('[IAP-RECEIPT-VALIDATOR] Trial/intro transaction - skipping commission until a real charge occurs')
    return ok()
  }

  try {
    // One Apple transaction is recorded once: apple-app-store-webhook records the same transaction as apple_<id>
    // (renewals, resubscribes), this function as iap_<id>. Skip when either already exists.
    const { data: alreadyRecorded } = await db
      .from('subscription_payments')
      .select('id')
      .in('transaction_id', [`iap_${tx.transactionId}`, `apple_${tx.transactionId}`])
      .limit(1)
    if (alreadyRecorded && alreadyRecorded.length > 0) {
      console.log('[IAP-RECEIPT-VALIDATOR] Payment for this transaction already recorded, skipping')
      return ok()
    }

    const { data: profile } = await db.from('profiles').select('country_code').eq('id', userId).single()
    const userCountry = profile?.country_code || 'GH'

    const { data: paymentConfig } = await db
      .from('payment_config')
      .select('premium_price_monthly, currency, country_prices, default_international_price, gold_price, silver_week_price, gold_week_price')
      .single()

    let paymentAmount = paymentConfig?.premium_price_monthly || 56
    let paymentCurrency = paymentConfig?.currency || 'GHS'
    if (paymentConfig?.country_prices && typeof paymentConfig.country_prices === 'object') {
      const countryPrices = paymentConfig.country_prices as Record<string, { price: number; currency: string }>
      if (countryPrices[userCountry]) {
        paymentAmount = countryPrices[userCountry].price
        paymentCurrency = countryPrices[userCountry].currency
      }
    }

    const amount = amountForProduct(paymentAmount, tx.productId, planPricesFromConfig(paymentConfig as Record<string, unknown> | null))
    const { data: paymentRecord, error: paymentError } = await db
      .from('subscription_payments')
      .insert({
        user_id: userId,
        amount,
        currency: paymentCurrency,
        payment_method: 'apple',
        transaction_id: `iap_${tx.transactionId}`,
      })
      .select('id')
      .single()

    if (paymentError) {
      console.error('[IAP-RECEIPT-VALIDATOR] Error recording payment:', paymentError)
    } else if (paymentRecord?.id) {
      const { data: commissionResult, error: commissionError } = await db.rpc('process_referral_commission', {
        p_user_id: userId,
        p_payment_amount: amount,
        p_payment_id: paymentRecord.id,
      })
      if (commissionError) console.error('[IAP-RECEIPT-VALIDATOR] Error processing commission:', commissionError)
      else console.log('[IAP-RECEIPT-VALIDATOR] Commission result:', commissionResult)
    }
  } catch (commErr) {
    console.error('[IAP-RECEIPT-VALIDATOR] Payment/commission processing failed:', commErr)
  }

  return ok()
}

const reply = (r: Reply) => json(r.status, r.body)

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    console.log('🔍 [IAP-RECEIPT-VALIDATOR] New request')

    const supabaseClient = createClient(SUPABASE_URL ?? '', SUPABASE_SERVICE_ROLE_KEY ?? '')

    // 1️⃣ Parse request body FIRST to get user_id fallback
    const requestBody = await req.json()
    const { receiptData, productId, user_id: bodyUserId } = requestBody
    const kind = classifyRequest(requestBody)

    if (kind === 'invalid') return json(400, { error: 'Receipt data required' })

    // 2️⃣ Try to get user from auth header, but DON'T FAIL if missing - use bodyUserId as fallback
    let userId: string | null = null
    // True only when the user id was proven by a valid session token. The body user_id fallback below is
    // unauthenticated (anyone holding the public anon key can send any id), so it may only ever ADD access for a receipt
    // Apple verified - it must never downgrade or overwrite another user's account.
    let identityFromToken = false
    const authHeader = req.headers.get('Authorization')

    if (authHeader) {
      const token = authHeader.replace('Bearer ', '')
      const { data: userData, error: userError } = await supabaseClient.auth.getUser(token)
      if (!userError && userData.user) {
        userId = userData.user.id
        identityFromToken = true
        console.log('[IAP-RECEIPT-VALIDATOR] User authenticated via token:', userId)
      }
    }

    // 3️⃣ Fallback to user_id from request body (for session-expired scenarios)
    if (!userId && bodyUserId && typeof bodyUserId === 'string') {
      const { data: profileData, error: profileError } = await supabaseClient
        .from('profiles')
        .select('id')
        .eq('id', bodyUserId)
        .single()

      if (!profileError && profileData) {
        userId = bodyUserId
        console.log('[IAP-RECEIPT-VALIDATOR] User identified via body user_id:', userId)
      }
    }

    if (!userId) {
      console.error('[IAP-RECEIPT-VALIDATOR] No valid user identification found')
      return json(401, { error: 'User identification required (auth token or valid user_id)' })
    }
    const uid: string = userId

    console.log('🧾 Request kind:', kind, 'product:', productId, 'user:', uid)

    // An Apple-signed transaction (from the receipt route's fallback or sent directly by StoreKit 2): check it is OUR
    // app's, one of OUR products, and THIS member's, then activate that transaction. Never downgrades.
    const settleSigned = async (payload: SignedTransactionPayload): Promise<Reply> => {
      const checked = validateSignedTransaction({
        payload,
        expectedBundleId: OUR_BUNDLE_ID,
        userId: uid,
        identityFromToken,
        nowMs: Date.now(),
        productIds: ALL_PRODUCT_IDS,
      })
      if (checked.ok === false) {
        console.warn('[IAP-RECEIPT-VALIDATOR] Signed transaction rejected:', checked.code)
        return rejectionResponse(checked)
      }
      if (!isActiveTx(checked.tx, Date.now())) {
        return { status: 200, body: inactivePendingBody(new Date(resolveExpiryMs(checked.tx, Date.now())).toISOString(), checked.tx.isRefunded ? 'Subscription refunded' : 'Subscription expired') }
      }
      return activate({ db: supabaseClient, userId: uid, identityFromToken, tx: checked.tx })
    }

    // ---- StoreKit 2: the app sent the signed transaction itself ----------------------------------------------------
    if (kind === 'signed') {
      let payload: SignedTransactionPayload
      try {
        payload = await verifyAppleSignedPayload<SignedTransactionPayload>(requestBody.signedTransaction)
      } catch (err) {
        console.warn('[IAP-RECEIPT-VALIDATOR] Signed transaction failed verification:', (err as Error)?.message)
        return json(400, { valid: false, active: false, error: 'Invalid transaction' })
      }
      return reply(await settleSigned(payload))
    }

    const isPurchaseCheck = kind === 'purchase_check'

    // 4️⃣ Decide initial environment
    let isProductionStart = true
    if (APPLE_ENVIRONMENT === 'sandbox') isProductionStart = false
    else if (APPLE_ENVIRONMENT === 'production') isProductionStart = true

    // 5️⃣ Validate with Apple. (A purchase check treats "Apple unreachable" as transient, never a failure.)
    let appleResponse
    try {
      appleResponse = await validateReceiptWithApple(receiptData, isProductionStart)

      // 6️⃣ Handle sandbox/production mismatch
      if (appleResponse.status === 21007) {
        console.log('↩️ Sandbox receipt detected (21007) → retrying SANDBOX')
        appleResponse = await validateReceiptWithApple(receiptData, false)
      } else if (appleResponse.status === 21008) {
        console.log('↩️ Production receipt detected (21008) → retrying PRODUCTION')
        appleResponse = await validateReceiptWithApple(receiptData, true)
      } else if (APPLE_ENVIRONMENT === 'sandbox' && appleResponse.status !== 0) {
        console.log('🔁 Force sandbox retry (APPLE_ENVIRONMENT=sandbox)')
        appleResponse = await validateReceiptWithApple(receiptData, false)
      }
    } catch (err) {
      if (!isPurchaseCheck) throw err
      console.warn('[IAP-RECEIPT-VALIDATOR] Apple unreachable during a purchase check:', (err as Error)?.message)
      return json(503, { valid: false, transient: true, error: 'Apple is temporarily unavailable' })
    }

    console.log('✅ Final Apple status:', appleResponse.status)

    // Transactions we can see in the receipt (empty when Apple rejected it - a purchase check then asks Apple by id).
    let allTransactions: ReceiptTx[] = []

    if (appleResponse.status !== 0) {
      console.error('[❌] Receipt validation failed:', appleResponse.status)
      const status = Number(appleResponse.status)

      if (isPurchaseCheck) {
        // A purchase check NEVER downgrades, and a receipt Apple cannot read says nothing about the purchase.
        if (isTransientVerifyReceiptStatus(status)) {
          return json(503, { valid: false, transient: true, status, error: 'Apple is temporarily unavailable' })
        }
        // fall through: ask Apple about the transaction directly below
      } else {
        // Only a proven session may downgrade, and only on Apple's DEFINITIVE answers (21006 expired, 21010 account not
        // found). Anything else says nothing about the member's subscription.
        if (mayDowngrade(kind, identityFromToken) && DEFINITIVE_VERIFY_FAILURES.includes(status)) {
          await supabaseClient.rpc('handle_payment_failure', {
            p_user_id: uid,
            p_reason: `IAP validation failed: status ${appleResponse.status}`,
          })
        }
        // Apple's "try again" answers: 503 + transient so the app does NOT finish the transaction.
        if (isTransientVerifyReceiptStatus(status)) {
          return json(503, { valid: false, transient: true, status: appleResponse.status, error: 'Apple is temporarily unavailable' })
        }
        return json(400, { valid: false, status: appleResponse.status, error: 'Invalid receipt' })
      }
    } else {
      // A receipt for another app must never activate ours (only when APPLE_BUNDLE_ID is configured).
      if (receiptBundleMismatch(appleResponse.receipt?.bundle_id, APPLE_BUNDLE_ID)) {
        console.warn('[IAP-RECEIPT-VALIDATOR] Receipt belongs to a different app')
        return json(400, { valid: false, status: appleResponse.status, error: 'Invalid receipt' })
      }
      allTransactions = [
        ...(appleResponse.receipt?.in_app || []),
        ...(appleResponse.latest_receipt_info || []),
      ]
    }

    // 7️⃣ Process the receipt. Accept all possible product IDs (Apple and Google formats).
    const VALID_PRODUCT_IDS: readonly string[] = ALL_PRODUCT_IDS
    const relevantTxs = allTransactions.filter(
      (tx) => VALID_PRODUCT_IDS.includes(tx.product_id ?? '') || tx.product_id === productId,
    )

    // Auto-renew state of a subscription from pending_renewal_info ('1' on, '0' off). Off but still within expiry =
    // cancelled (keeps Premium until expires_at). No entry => assume on, as before.
    const autoRenewFor = (originalTransactionId: string): boolean => {
      const renewalEntry = Array.isArray(appleResponse.pending_renewal_info)
        ? appleResponse.pending_renewal_info.find((p: { original_transaction_id?: string }) =>
          p?.original_transaction_id === originalTransactionId)
        : undefined
      return renewalEntry?.auto_renew_status !== undefined ? String(renewalEntry.auto_renew_status) === '1' : true
    }
    const toActivationTx = (tx: ReceiptTx): ActivationTx =>
      activationTxFromReceipt(relevantTxs, tx, autoRenewFor(String(tx.original_transaction_id || tx.transaction_id || '')))

    // ---- PURCHASE CHECK: "confirm THIS transaction" ----------------------------------------------------------------
    if (isPurchaseCheck) {
      const matched = findTransaction(relevantTxs, requestBody.transactionId)

      if (matched) {
        // The member's own purchase is in the receipt: activate it (or, if that subscription has renewed since, its
        // newest period).
        const tx = toActivationTx(effectiveTransaction(relevantTxs, matched))
        if (!isActiveTx(tx, Date.now())) {
          return json(200, inactivePendingBody(new Date(resolveExpiryMs(tx, Date.now())).toISOString(), tx.isRefunded ? 'Subscription refunded' : 'Subscription expired'))
        }
        return reply(await activate({ db: supabaseClient, userId: uid, identityFromToken, tx, receiptData }))
      }

      // Not in the receipt: the app's copy was loaded before the purchase. Ask Apple for the transaction by id.
      const creds = readAppStoreCredentials(Deno.env)
      if (creds) {
        const found = await lookupTransaction(String(requestBody.transactionId), creds)
        if (found.kind === 'transient') return json(503, { valid: false, transient: true, error: 'Apple is temporarily unavailable' })
        if (found.kind === 'found') {
          let payload: SignedTransactionPayload | null = null
          try {
            payload = await verifyAppleSignedPayload<SignedTransactionPayload>(found.signedTransactionInfo)
          } catch (err) {
            console.warn('[IAP-RECEIPT-VALIDATOR] signedTransactionInfo failed verification:', (err as Error)?.message)
          }
          if (payload) return reply(await settleSigned(payload))
        }
        // not_found / unauthorized / failed: carry on as "not confirmed yet" (never a false failure)
        if (found.kind === 'unauthorized') console.error('[IAP-RECEIPT-VALIDATOR] App Store Server API credentials were refused - check the APPLE_IAP_* secrets')
      }

      if (relevantTxs.length === 0) {
        // Nothing relevant in the receipt (typically a stale one): not confirmed YET, not an error.
        return json(200, pendingBody(wantsExactTransaction(requestBody) ? 'TRANSACTION_NOT_IN_RECEIPT' : undefined))
      }

      if (wantsExactTransaction(requestBody)) {
        // New app versions: the transaction must be the one they named; otherwise "not yet" so they re-read the receipt.
        return json(200, pendingBody('TRANSACTION_NOT_IN_RECEIPT'))
      }

      // Old app versions / allow_unmatched: keep the previous "newest subscription" behaviour, but a stale receipt can
      // never downgrade a member, so an expired newest transaction only answers "not active".
      const newest = toActivationTx(newestTransaction(relevantTxs) as ReceiptTx)
      if (!isActiveTx(newest, Date.now())) {
        return json(200, inactivePendingBody(new Date(resolveExpiryMs(newest, Date.now())).toISOString(), newest.isRefunded ? 'Subscription refunded' : 'Subscription expired'))
      }
      return reply(await activate({ db: supabaseClient, userId: uid, identityFromToken, tx: newest, receiptData }))
    }

    // ---- RESTORE: "what does this Apple account own?" (unchanged behaviour) ----------------------------------------
    if (relevantTxs.length === 0) {
      console.warn('⚠️ No matching transactions found for product IDs:', VALID_PRODUCT_IDS)
      return json(400, { valid: false, error: 'No relevant transactions found' })
    }

    const latestRaw = newestTransaction(relevantTxs) as ReceiptTx
    const latest = toActivationTx(latestRaw)
    const expiresDate = new Date(resolveExpiryMs(latest, Date.now()))
    const isRefunded = latest.isRefunded
    const isActive = isActiveTx(latest, Date.now())

    console.log('🧩 Transaction:', {
      productId: latest.productId,
      transactionId: latest.transactionId,
      expires: expiresDate.toISOString(),
      isActive,
      isRefunded,
      autoRenew: latest.autoRenew,
    })

    if (isActive) {
      return reply(await activate({ db: supabaseClient, userId: uid, identityFromToken, tx: latest, receiptData }))
    }

    // Expired (only a proven session may downgrade) - but not while Apple is still retrying the renewal inside its
    // billing grace period: the member keeps Premium until that ends. A refund never keeps Premium through a grace period.
    const inGracePeriod = !isRefunded && Array.isArray(appleResponse.pending_renewal_info) &&
      appleResponse.pending_renewal_info.some((p: { grace_period_expires_date_ms?: string }) =>
        !!p?.grace_period_expires_date_ms && parseInt(p.grace_period_expires_date_ms) > Date.now())
    if (mayDowngrade(kind, identityFromToken) && !inGracePeriod) {
      await supabaseClient.rpc('handle_payment_failure', {
        p_user_id: uid,
        p_reason: isRefunded ? 'IAP subscription refunded' : 'IAP subscription expired',
      })
    }

    return json(200, {
      valid: true,
      active: false,
      expires_at: expiresDate.toISOString(),
      message: isRefunded ? 'Subscription refunded' : 'Subscription expired',
    })
  } catch (err) {
    console.error('💥 [IAP-RECEIPT-VALIDATOR] Error:', err)
    return json(500, { error: 'Internal server error' })
  }
})
