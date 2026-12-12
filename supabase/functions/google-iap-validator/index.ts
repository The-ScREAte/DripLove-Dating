// Supabase Edge Function: google-iap-validator
// Handles Google Play IAP receipt validation
// BULLETPROOF: Works with or without user session - uses user_id from request body as fallback
// by Henry Dean Bondah, updated for session-independent activation

import { ALL_PRODUCT_IDS, amountForProduct, periodForProduct, planPricesFromConfig, tierForProduct } from '../_shared/premium-plans.ts'
import { tierColumnFields } from '../_shared/tier-column.ts'
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { acknowledgeGoogleSubscription, isCancelledFreeTrial } from '../_shared/google-trial.ts'
import { entitlementFromGoogleState, isPendingGooglePurchase, normalizeGoogleState } from '../_shared/google-subscription-state.ts'
import { googleAccountIdOf, purchaseBelongsToMember } from '../_shared/google-account-match.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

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

function base64UrlEncode(data: string | ArrayBuffer): string {
  let base64: string

  if (typeof data === 'string') {
    base64 = btoa(data)
  } else {
    const bytes = new Uint8Array(data)
    let binary = ''
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i])
    }
    base64 = btoa(binary)
  }

  return base64
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '')
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s/g, '')

  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

async function generateAccessToken(serviceAccount: any, scope: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const expiry = now + 3600

  const header = {
    alg: 'RS256',
    typ: 'JWT',
  }

  const payload = {
    iss: serviceAccount.client_email,
    sub: serviceAccount.client_email,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: expiry,
    scope,
  }

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(serviceAccount.private_key),
    {
      name: 'RSASSA-PKCS1-v1_5',
      hash: 'SHA-256',
    },
    false,
    ['sign'],
  )

  const encodedHeader = base64UrlEncode(JSON.stringify(header))
  const encodedPayload = base64UrlEncode(JSON.stringify(payload))
  const signatureInput = `${encodedHeader}.${encodedPayload}`

  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    privateKey,
    new TextEncoder().encode(signatureInput),
  )

  const encodedSignature = base64UrlEncode(signature)
  const jwt = `${signatureInput}.${encodedSignature}`

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  })

  const tokenData = await tokenResponse.json()
  if (!tokenResponse.ok || !tokenData?.access_token) {
    throw new Error(`Failed to get Google OAuth token: ${tokenResponse.status} ${JSON.stringify(tokenData)}`)
  }

  return tokenData.access_token
}

async function getAndroidPublisherAccessToken(): Promise<string> {
  const base64Json =
    Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT') ||
    Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT_BASE64') ||
    Deno.env.get('FIREBASE_SERVICE_ACCOUNT') ||
    Deno.env.get('FCM_CREDENTIALS')

  if (!base64Json) {
    throw new Error('Missing service account secret. Set GOOGLE_PLAY_SERVICE_ACCOUNT (base64 JSON).')
  }

  const serviceAccountJson = atob(base64Json)
  const serviceAccount = JSON.parse(serviceAccountJson)
  return await generateAccessToken(serviceAccount, 'https://www.googleapis.com/auth/androidpublisher')
}

function candidateSubscriptionIds(productId: string): string[] {
  const raw = (productId || '').trim()
  const candidates: string[] = []

  if (raw) candidates.push(raw)

  // Legacy mapping (some clients may still send the fully-qualified string)
  if (raw === 'com.driplove.dating.premium.monthly') {
    candidates.push('premium_monthly')
  }
  
  // Google Play Billing v5+ mapping: base plan ID -> subscription ID
  if (raw === 'monthly') {
    candidates.push('premium_monthly')  // Try the full subscription ID
  }
  
  // Also try the reverse: subscription ID -> base plan ID
  if (raw === 'premium_monthly') {
    candidates.push('monthly')  // Try the base plan ID
  }
  
  // Handle composite format: subscriptionId:basePlanId
  if (raw.includes(':')) {
    const [subId, planId] = raw.split(':')
    if (subId) candidates.push(subId)
    if (planId) candidates.push(planId)
  }

  // Dedupe while preserving order
  return Array.from(new Set(candidates))
}

/** A Google API status that says "try again later" (server trouble, rate limit, our credentials), not "no such purchase". */
function isTransientGoogleStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429 || status === 401 || status === 403 || status === 0
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    console.log('🔍 [GOOGLE-IAP-VALIDATOR] New request')

    const supabaseClient = createClient(SUPABASE_URL ?? '', SUPABASE_SERVICE_ROLE_KEY ?? '')

    // 1️⃣ Parse request body FIRST to get user_id fallback
    const requestBody = await req.json()
    const { productId, purchaseToken, transactionId } = requestBody
    const bodyUserId = (requestBody?.user_id || requestBody?.userId) as string | undefined
    
    console.log('🧾 [GOOGLE-IAP-VALIDATOR] Validating purchase:', {
      productId,
      hasPurchaseToken: !!purchaseToken,
      hasTransactionId: !!transactionId,
      hasBodyUserId: !!bodyUserId,
    })

    // 2️⃣ Try to get user from auth header, but DON'T FAIL if missing - use bodyUserId as fallback
    let userId: string | null = null
    // True only when the user id was proven by a valid session token. The body
    // user_id fallback below is unauthenticated, so it may only add access for a
    // purchase Google verified and must never overwrite an account that already
    // has a live subscription from a different purchase.
    let identityFromToken = false
    const authHeader = req.headers.get('Authorization')
    
    if (authHeader) {
      const token = authHeader.replace('Bearer ', '')
      const { data: userData, error: userError } = await supabaseClient.auth.getUser(token)
      if (!userError && userData.user) {
        userId = userData.user.id
        identityFromToken = true
        console.log('[GOOGLE-IAP-VALIDATOR] User authenticated via token:', userId)
      }
    }

    // 3️⃣ Fallback to user_id from request body (for session-expired scenarios)
    if (!userId && bodyUserId && typeof bodyUserId === 'string') {
      // Verify the user exists in our database before accepting
      const { data: profileData, error: profileError } = await supabaseClient
        .from('profiles')
        .select('id')
        .eq('id', bodyUserId)
        .single()
      
      if (!profileError && profileData) {
        userId = bodyUserId
        console.log('[GOOGLE-IAP-VALIDATOR] User identified via body user_id:', userId)
      }
    }

    if (!userId) {
      console.error('[GOOGLE-IAP-VALIDATOR] No valid user identification found')
      return json(401, { error: 'User identification required (auth token or valid user_id)' })
    }

    // Accept all possible product IDs (Apple and Google formats)
    const VALID_PRODUCT_IDS: readonly string[] = [
      ...ALL_PRODUCT_IDS, // both stores: Silver / Gold x week / month, plus the legacy Silver aliases
      'premium_monthly:monthly',  // Composite format
    ]

    const isValidProduct = VALID_PRODUCT_IDS.includes(productId) || 
                           productId?.includes('premium') ||
                           productId?.includes('monthly')
    
    if (!isValidProduct) {
      console.warn('⚠️ [GOOGLE-IAP-VALIDATOR] Invalid product ID:', productId)
      return json(400, { valid: false, error: 'Invalid product ID' })
    }

    if (!purchaseToken || typeof purchaseToken !== 'string') {
      return json(400, { valid: false, error: 'Missing purchaseToken' })
    }

    // 4️⃣ Verify with Google Play Developer API
    const packageName = Deno.env.get('GOOGLE_PACKAGE_NAME') || 'com.driplove.dating'

    console.log('🔐 [GOOGLE-IAP-VALIDATOR] Fetching Android Publisher access token')
    const accessToken = await getAndroidPublisherAccessToken()

    // Google has 2 subscription verification endpoints:
    // - v3 purchases.subscriptionsv2.get (token-only): its lineItems[0].productId is GOOGLE's own word on which product
    //   this token is, so it comes first and decides tier, period and recorded amount.
    // - v3 purchases.subscriptions.get (needs a subscription id in the URL, and answers for whichever id it is given): asked
    //   with the product v2 confirmed, only for paymentState (free trial / pending). It is the fallback lookup (over the
    //   candidate ids) only when v2 refuses the token.
    // Google unavailable (5xx, 429, auth, network) => 503 {transient:true}: the app keeps the purchase unacknowledged and
    // retries, instead of acknowledging a charge that never got Premium (Google refunds a purchase never acknowledged).

    const subscriptionIds = candidateSubscriptionIds(productId)

    const fetchV3 = async (subscriptionId: string) => {
      const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptions/${encodeURIComponent(subscriptionId)}/tokens/${encodeURIComponent(purchaseToken)}`
      const resp = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      const body = await resp.json().catch(() => null)
      return { resp, body, url }
    }

    const fetchV2 = async () => {
      const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`
      const resp = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
      })
      const body = await resp.json().catch(() => null)
      return { resp, body, url }
    }

    let googleJson: any = null
    let source: 'v3' | 'v2' | null = null
    // The product Google itself says this token belongs to. The tier and the recorded amount come from THIS, never from the
    // productId in the request (a Silver subscriber could otherwise claim Gold by sending productId 'premium_gold').
    let verifiedSubscriptionId: string | null = null
    // v3 answer for the product v2 confirmed (paymentState lives only there)
    let v3Details: any = null
    // Google could not answer right now (as opposed to answering "no")
    let googleUnavailable = false
    let lastError: { status: number; body: any; hint?: string; subscriptionId?: string; url?: string } | null = null

    // 4a) v2 token-only endpoint first
    try {
      console.log('🌐 [GOOGLE-IAP-VALIDATOR] Calling Google API (v2 token-only)')
      const { resp, body, url } = await fetchV2()
      if (resp.ok) {
        googleJson = body
        source = 'v2'
        const lineProduct = body?.lineItems?.[0]?.productId
        verifiedSubscriptionId = typeof lineProduct === 'string' && lineProduct ? lineProduct : null
      } else {
        if (isTransientGoogleStatus(resp.status)) googleUnavailable = true
        lastError = {
          status: resp.status,
          body,
          url,
          hint:
            'If this is consistently 401/403, confirm the service account has access to the Play Console app and has Android Publisher permissions.',
        }
      }
    } catch (err) {
      googleUnavailable = true
      lastError = { status: 0, body: String(err) }
    }

    if (googleJson && verifiedSubscriptionId) {
      // 4b) paymentState (free trial / pending) for exactly the product v2 confirmed
      try {
        const { resp, body } = await fetchV3(verifiedSubscriptionId)
        if (resp.ok) v3Details = body
        else if (isTransientGoogleStatus(resp.status)) googleUnavailable = true
        else console.warn('⚠️ [GOOGLE-IAP-VALIDATOR] v3 paymentState lookup failed:', { subscriptionId: verifiedSubscriptionId, status: resp.status })
      } catch (err) {
        googleUnavailable = true
        lastError = { status: 0, body: String(err), subscriptionId: verifiedSubscriptionId }
      }
    } else if (!googleJson && !googleUnavailable) {
      // 4c) v2 refused the token: fall back to v3 with the candidate subscription IDs
      let fallbackUnavailable = false
      for (const subscriptionId of subscriptionIds) {
        console.log('🌐 [GOOGLE-IAP-VALIDATOR] Falling back to Google API (v3 subscriptions):', { packageName, subscriptionId })
        try {
          const { resp, body, url } = await fetchV3(subscriptionId)
          if (resp.ok) {
            googleJson = body
            source = 'v3'
            verifiedSubscriptionId = subscriptionId
            lastError = null
            break
          }
          console.warn('⚠️ [GOOGLE-IAP-VALIDATOR] Google API v3 attempt failed:', { subscriptionId, status: resp.status })
          if (isTransientGoogleStatus(resp.status)) fallbackUnavailable = true
          lastError = { status: resp.status, body, subscriptionId, url }
        } catch (err) {
          fallbackUnavailable = true
          lastError = { status: 0, body: String(err), subscriptionId }
        }
      }
      if (!googleJson && fallbackUnavailable) googleUnavailable = true
    }

    // The product that decides tier, period and recorded amount is the one GOOGLE confirmed for this token. The client's
    // productId is never used for that: with no confirmation the purchase is treated as Silver monthly.
    const billedProductId: string = verifiedSubscriptionId ?? 'premium_monthly'

    if (googleUnavailable) {
      // Google did not give a definitive answer: never report "invalid" for a purchase we simply could not check.
      console.error('⏳ [GOOGLE-IAP-VALIDATOR] Google API unavailable, asking the app to retry:', lastError)
      return json(503, {
        valid: false,
        active: false,
        transient: true,
        error: 'Google verification is temporarily unavailable. Please try again.',
      })
    }

    if (!googleJson) {
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Google API error:', lastError)
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Tried subscription IDs:', subscriptionIds)
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Original productId:', productId)
      return json(200, {
        valid: false,
        active: false,
        // Google answered: this token is not a subscription of this app (the app may acknowledge it)
        definitive: true,
        error: 'Google verification failed',
        details: lastError,
        triedSubscriptionIds: subscriptionIds,
        originalProductId: productId,
      })
    }

    // Normalize into { expiryTimeMillis, startTimeMillis, autoRenewing }
    let expiryTimeMillis: number | null = null
    let startTimeMillis: number | null = null
    let autoRenew: boolean = true
    // paymentState: 0 = pending, 1 = received (real charge), 2 = free trial,
    // 3 = pending deferred. Only the v3 endpoint exposes it (SubscriptionPurchaseV2
    // has no equivalent field); when v3 had no answer it stays unknown and
    // commissioning falls back to the pre-existing behavior.
    let paymentState: number | null = null
    // The older purchase this token replaced (plan switch / resubscribe), per Google.
    let linkedPurchaseToken: string | null = null

    if (source === 'v3') {
      expiryTimeMillis = Number(googleJson?.expiryTimeMillis)
      startTimeMillis = Number(googleJson?.startTimeMillis)
      autoRenew = typeof googleJson?.autoRenewing === 'boolean' ? googleJson.autoRenewing : true
      paymentState = typeof googleJson?.paymentState === 'number' ? googleJson.paymentState : null
      linkedPurchaseToken = typeof googleJson?.linkedPurchaseToken === 'string' ? googleJson.linkedPurchaseToken : null
    } else {
      // SubscriptionPurchaseV2
      const firstLineItem = Array.isArray(googleJson?.lineItems) ? googleJson.lineItems[0] : null
      const expiryTime = firstLineItem?.expiryTime
      const startTime = googleJson?.startTime ?? firstLineItem?.startTime

      const expiryMs = expiryTime ? Date.parse(expiryTime) : NaN
      const startMs = startTime ? Date.parse(startTime) : NaN

      expiryTimeMillis = Number.isFinite(expiryMs) ? expiryMs : null
      startTimeMillis = Number.isFinite(startMs) ? startMs : null

      // autoRenewingPlan is present on every auto-renewing plan, cancelled or not: autoRenewEnabled is the actual state.
      autoRenew = firstLineItem?.autoRenewingPlan?.autoRenewEnabled === true
      paymentState = typeof v3Details?.paymentState === 'number' ? v3Details.paymentState : null
      const linked = googleJson?.linkedPurchaseToken ?? v3Details?.linkedPurchaseToken
      linkedPurchaseToken = typeof linked === 'string' && linked ? linked : null
    }

    if (!expiryTimeMillis || !Number.isFinite(expiryTimeMillis)) {
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Missing/invalid expiry time:', { source, googleJson })
      return json(200, { valid: false, active: false, error: 'Invalid Google response' })
    }

    // Google's own state of this purchase (v2 only). A purchase that is still PENDING (Google is waiting for the payment) is
    // NEVER granted - and never acknowledged: it stays as it is until Google reports it paid. A hold / pause / expiry is not Premium either.
    const subscriptionState = source === 'v2' ? normalizeGoogleState(googleJson?.subscriptionState) : 'UNKNOWN'
    if (isPendingGooglePurchase(subscriptionState, paymentState)) {
      console.log('⏳ [GOOGLE-IAP-VALIDATOR] Purchase is still pending at Google - not granting:', { subscriptionState, paymentState })
      return json(200, {
        valid: false,
        active: false,
        pending: true,
        error: 'Your payment is still pending. Premium starts as soon as Google Play confirms it.',
        transaction_id: transactionId || purchaseToken,
        purchaseToken,
      })
    }
    const entitlement = entitlementFromGoogleState(subscriptionState, expiryTimeMillis, Date.now())

    const now = Date.now()
    const isActive = expiryTimeMillis > now && !(entitlement && !entitlement.entitled)
    const expiresAt = new Date(expiryTimeMillis).toISOString()
    const startsAt = startTimeMillis && Number.isFinite(startTimeMillis)
      ? new Date(startTimeMillis).toISOString()
      : new Date().toISOString()

    // Google refunds a purchase that is not acknowledged within 3 days, and the app may be closed before it can do it: once
    // Premium is granted the server acknowledges too (harmless when the app already did; skipped when Google says it is done).
    const alreadyAcknowledged = googleJson?.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' || googleJson?.acknowledgementState === 1
    const acknowledgeNow = async () => {
      if (alreadyAcknowledged || !verifiedSubscriptionId) return
      const done = await acknowledgeGoogleSubscription(accessToken, packageName, verifiedSubscriptionId, purchaseToken)
      console.log('[GOOGLE-IAP-VALIDATOR] Server acknowledge:', done)
    }

    if (!isActive) {
      console.log('ℹ️ [GOOGLE-IAP-VALIDATOR] Subscription not active per Google:', { expiresAt, source, subscriptionState })
      return json(200, {
        valid: true,
        active: false,
        expiresDate: expiresAt,
        expires_at: expiresAt,
        transaction_id: transactionId || purchaseToken,
        purchaseToken,
      })
    }

    // Cancelled during the free trial: Premium already ended (see
    // _shared/google-trial.ts). Don't grant it again from a restore or re-check
    // while Google still lists the trial until its end date.
    if (isCancelledFreeTrial({ paymentState, autoRenewing: autoRenew })) {
      console.log('ℹ️ [GOOGLE-IAP-VALIDATOR] Free trial was cancelled - not granting Premium')
      return json(200, {
        valid: true,
        active: false,
        trial_cancelled: true,
        transaction_id: transactionId || purchaseToken,
        purchaseToken,
      })
    }

    // 5️⃣ IDEMPOTENCY CHECK: Check if this purchase token was already processed
    const { data: existingSub } = await supabaseClient
      .from('user_subscriptions')
      .select('id, provider_transaction_id, expires_at')
      .eq('user_id', userId)
      .eq('provider_transaction_id', purchaseToken)
      .single()

    if (existingSub && new Date(existingSub.expires_at) >= new Date(expiresAt)) {
      console.log('ℹ️ [GOOGLE-IAP-VALIDATOR] Purchase already processed, skipping update')
      await acknowledgeNow()
      return json(200, {
        valid: true,
        active: true,
        expiresDate: existingSub.expires_at,
        expires_at: existingSub.expires_at,
        transaction_id: transactionId || purchaseToken,
        purchaseToken,
        already_processed: true,
      })
    }

    // The member's subscription before this write. A plan switch (Silver <-> Gold, week <-> month) is a NEW token that
    // Google links to the one this row carries (linkedPurchaseToken): the upsert below moves the row onto the new token.
    const { data: liveSub } = await supabaseClient
      .from('user_subscriptions')
      .select('status, expires_at, provider_transaction_id')
      .eq('user_id', userId)
      .maybeSingle()
    const liveNow =
      !!liveSub &&
      ['active', 'cancelled', 'payment_pending'].includes(liveSub.status) &&
      !!liveSub.expires_at && new Date(liveSub.expires_at) > new Date()
    // Switched plan while the old one was still running: Google charged nothing now (IMMEDIATE_WITH_TIME_PRORATION credits
    // the unused time), so no payment / commission is recorded for it; the next renewal is commissioned by the webhook.
    const isPlanSwitch = liveNow && !!linkedPurchaseToken && liveSub?.provider_transaction_id === linkedPurchaseToken

    // Unauthenticated (body user_id) activation must not overwrite an account
    // that already has a live subscription from a different purchase (the purchase that replaced it is the same one).
    if (!identityFromToken) {
      const liveAndDifferent =
        liveNow &&
        liveSub?.provider_transaction_id !== purchaseToken &&
        liveSub?.provider_transaction_id !== linkedPurchaseToken
      if (liveAndDifferent) {
        console.warn('🚫 [GOOGLE-IAP-VALIDATOR] Unauthenticated activation refused: account already has a live subscription')
        return json(200, { valid: false, active: false, error: 'Please sign in again to activate this purchase.' })
      }
      // Google can say which account made the purchase: a user id sent by the app (not proven by a sign-in) must be that one.
      if (!purchaseBelongsToMember(googleAccountIdOf(googleJson), userId)) {
        console.warn('🚫 [GOOGLE-IAP-VALIDATOR] Unauthenticated activation refused: the purchase belongs to another account at Google')
        return json(200, { valid: false, active: false, error: 'Please sign in again to activate this purchase.' })
      }
    }

    // 6️⃣ Update Supabase subscription ONLY after Google confirms active
    const { error: upsertError } = await supabaseClient
      .from('user_subscriptions')
      .upsert({
        user_id: userId,
        plan_name: 'premium',
        ...(await tierColumnFields(supabaseClient, tierForProduct(billedProductId), periodForProduct(billedProductId))),
        // Google's own state: cancelled but still running -> 'cancelled' (the page says "Ends on"), a billing retry -> 'payment_pending'
        status: entitlement?.status ?? 'active',
        starts_at: startsAt,
        expires_at: expiresAt,
        next_billing_date: expiresAt,
        provider_transaction_id: purchaseToken,
        auto_renew: autoRenew,
        payment_method: 'google',
        payment_attempts: 0,
        // paymentState 0 (pending) or 2 (free trial) means no real charge has
        // happened yet - flag it so the admin/promoter dashboards show
        // "Pending (Trial)" instead of counting this as a paid Premium user.
        is_trial: paymentState === 2,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' })

    if (upsertError) {
      // A DB trigger (prevent_shared_iap_subscription) blocks activating
      // premium on this account when the same Google purchaseToken is
      // already active on a DIFFERENT account -- a device's Play Store
      // purchases are shared across every app account signed in on it, so
      // without this check one paid subscription could unlock premium for
      // unlimited accounts. Surface that as a normal "not valid" result
      // (200) rather than a server error (500).
      if (upsertError.message?.includes('IAP_SUBSCRIPTION_ALREADY_LINKED')) {
        console.warn('🚫 [GOOGLE-IAP-VALIDATOR] Subscription already linked to a different account:', userId)
        return json(200, {
          valid: false,
          active: false,
          error: 'This subscription is already linked to a different account. Please use the original account, or contact support.',
        })
      }
      console.error('🔥 [GOOGLE-IAP-VALIDATOR] Supabase update error:', upsertError)
      return json(500, { error: 'Failed to update subscription', details: upsertError.message })
    }

    console.log('✅ [GOOGLE-IAP-VALIDATOR] Subscription activated for user:', userId)
    await acknowledgeNow()

    // 7️⃣ Record payment and process referral commission for Google IAP - but
    // only for a transaction that actually charged the user. paymentState 2
    // is a free trial ($0 charged); crediting commission here would pay a
    // promoter out of revenue that doesn't exist yet, and if the user
    // cancels before the trial converts, it never will. The real post-trial
    // charge arrives via RTDN on google-play-webhook, which already
    // commissions it.
    if (paymentState === 2 || paymentState === 0 || isPlanSwitch) {
      console.log('[GOOGLE-IAP-VALIDATOR] Trial/pending paymentState or plan switch - skipping commission until a real charge occurs:', { paymentState, isPlanSwitch })
      return json(200, {
        valid: true,
        active: true,
        expiresDate: expiresAt,
        expires_at: expiresAt,
        transaction_id: transactionId || purchaseToken,
        purchaseToken,
      })
    }

    try {
      // Get premium price from payment_config for the user's country
      const { data: profile } = await supabaseClient
        .from('profiles')
        .select('country_code')
        .eq('id', userId)
        .single()
      
      const userCountry = profile?.country_code || 'GH'
      
      // Get payment config to determine price
      const { data: paymentConfig } = await supabaseClient
        .from('payment_config')
        .select('premium_price_monthly, currency, country_prices, default_international_price, gold_price, silver_week_price, gold_week_price')
        .single()
      
      // Determine price based on country (default to GHS price)
      let paymentAmount = paymentConfig?.premium_price_monthly || 56
      let paymentCurrency = paymentConfig?.currency || 'GHS'
      
      // Check for country-specific pricing
      if (paymentConfig?.country_prices && typeof paymentConfig.country_prices === 'object') {
        const countryPrices = paymentConfig.country_prices as Record<string, { price: number; currency: string }>
        if (countryPrices[userCountry]) {
          paymentAmount = countryPrices[userCountry].price
          paymentCurrency = countryPrices[userCountry].currency
        }
      }
      
      // Record the payment
      const { data: paymentRecord, error: paymentError } = await supabaseClient
        .from('subscription_payments')
        .insert({
          user_id: userId,
          amount: amountForProduct(paymentAmount, billedProductId, planPricesFromConfig(paymentConfig as Record<string, unknown> | null)),
          currency: paymentCurrency,
          payment_method: 'google',
          transaction_id: `google_${transactionId || purchaseToken}`,
        })
        .select('id')
        .single()

      if (paymentError) {
        console.error('[GOOGLE-IAP-VALIDATOR] Error recording payment:', paymentError)
      } else if (paymentRecord?.id) {
        // Process referral commission
        const { data: commissionResult, error: commissionError } = await supabaseClient.rpc('process_referral_commission', {
          p_user_id: userId,
          p_payment_amount: amountForProduct(paymentAmount, billedProductId, planPricesFromConfig(paymentConfig as Record<string, unknown> | null)),
          p_payment_id: paymentRecord.id
        })
        
        if (commissionError) {
          console.error('[GOOGLE-IAP-VALIDATOR] Error processing commission:', commissionError)
        } else {
          console.log('[GOOGLE-IAP-VALIDATOR] Commission result:', commissionResult)
        }
      }
    } catch (commErr) {
      console.error('[GOOGLE-IAP-VALIDATOR] Payment/commission processing failed:', commErr)
    }

    return json(200, {
      valid: true,
      active: true,
      expiresDate: expiresAt,
      expires_at: expiresAt,
      transaction_id: transactionId || purchaseToken,
      purchaseToken,
    })

  } catch (err) {
    console.error('💥 [GOOGLE-IAP-VALIDATOR] Error:', err)
    return json(500, { error: 'Internal server error' })
  }
})
