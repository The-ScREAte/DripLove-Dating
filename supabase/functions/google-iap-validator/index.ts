// Supabase Edge Function: google-iap-validator
// Handles Google Play IAP receipt validation
// BULLETPROOF: Works with or without user session - uses user_id from request body as fallback
// by Henry Dean Bondah, updated for session-independent activation

import { amountForProduct, tierForProduct } from '../_shared/premium-plans.ts'
import { tierColumnFields } from '../_shared/tier-column.ts'
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { isCancelledFreeTrial } from '../_shared/google-trial.ts'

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
    const VALID_PRODUCT_IDS = [
      // Apple product IDs
      'com.driplove.dating.premium.monthlysub2',
      'com.driplove.dating.premium.monthlysub3',
      // Google Play product IDs
      'premium_monthly',
      'monthly',  // Base plan ID (Google Play Billing v5+)
      'com.driplove.dating.premium.monthly',
      'premium_monthly:monthly',  // Composite format
      'premium_gold',  // Gold tier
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
    // - v3 purchases.subscriptions.get (needs subscriptionId)
    // - v3 purchases.subscriptionsv2.get (token-only; best for new base-plan / offer configs)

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
    let lastError: { status: number; body: any; hint?: string; subscriptionId?: string; url?: string } | null = null

    // 4a) Try v3 endpoint with multiple candidate subscription IDs
    for (const subscriptionId of subscriptionIds) {
      console.log('🌐 [GOOGLE-IAP-VALIDATOR] Calling Google API (v3 subscriptions):', { packageName, subscriptionId })
      const { resp, body, url } = await fetchV3(subscriptionId)

      if (resp.ok) {
        googleJson = body
        source = 'v3'
        lastError = null
        break
      }

      console.warn('⚠️ [GOOGLE-IAP-VALIDATOR] Google API v3 attempt failed:', {
        subscriptionId,
        status: resp.status,
      })
      lastError = { status: resp.status, body, subscriptionId, url }

      // If token-only endpoint is required, v3 often returns 404/400.
      // Don’t keep looping forever; we’ll fall back to v2 afterwards.
    }

    // 4b) Fallback to v2 token-only endpoint
    if (!googleJson) {
      console.log('🔁 [GOOGLE-IAP-VALIDATOR] Falling back to Google API (v2 token-only)')
      const { resp, body, url } = await fetchV2()

      if (resp.ok) {
        googleJson = body
        source = 'v2'
        lastError = null
      } else {
        lastError = {
          status: resp.status,
          body,
          url,
          hint:
            'If this is consistently 401/403, confirm the service account has access to the Play Console app and has Android Publisher permissions.',
        }
      }
    }

    if (!googleJson) {
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Google API error:', lastError)
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Tried subscription IDs:', subscriptionIds)
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Original productId:', productId)
      return json(200, {
        valid: false,
        active: false,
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
    // 3 = pending deferred. Only the v3 endpoint exposes it; the v2 fallback
    // (SubscriptionPurchaseV2) has no equivalent field, so it stays unknown
    // there and commissioning falls back to the pre-existing behavior.
    let paymentState: number | null = null

    if (source === 'v3') {
      expiryTimeMillis = Number(googleJson?.expiryTimeMillis)
      startTimeMillis = Number(googleJson?.startTimeMillis)
      autoRenew = typeof googleJson?.autoRenewing === 'boolean' ? googleJson.autoRenewing : true
      paymentState = typeof googleJson?.paymentState === 'number' ? googleJson.paymentState : null
    } else {
      // SubscriptionPurchaseV2
      const firstLineItem = Array.isArray(googleJson?.lineItems) ? googleJson.lineItems[0] : null
      const expiryTime = firstLineItem?.expiryTime
      const startTime = firstLineItem?.startTime

      const expiryMs = expiryTime ? Date.parse(expiryTime) : NaN
      const startMs = startTime ? Date.parse(startTime) : NaN

      expiryTimeMillis = Number.isFinite(expiryMs) ? expiryMs : null
      startTimeMillis = Number.isFinite(startMs) ? startMs : null

      // Heuristic: if there is an autoRenewingPlan present, treat it as auto-renewing.
      autoRenew = !!firstLineItem?.autoRenewingPlan
    }

    if (!expiryTimeMillis || !Number.isFinite(expiryTimeMillis)) {
      console.error('❌ [GOOGLE-IAP-VALIDATOR] Missing/invalid expiry time:', { source, googleJson })
      return json(200, { valid: false, active: false, error: 'Invalid Google response' })
    }

    const now = Date.now()
    const isActive = expiryTimeMillis > now
    const expiresAt = new Date(expiryTimeMillis).toISOString()
    const startsAt = startTimeMillis && Number.isFinite(startTimeMillis)
      ? new Date(startTimeMillis).toISOString()
      : new Date().toISOString()

    if (!isActive) {
      console.log('ℹ️ [GOOGLE-IAP-VALIDATOR] Subscription not active per Google:', { expiresAt, source })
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

    // Unauthenticated (body user_id) activation must not overwrite an account
    // that already has a live subscription from a different purchase.
    if (!identityFromToken) {
      const { data: liveSub } = await supabaseClient
        .from('user_subscriptions')
        .select('status, expires_at, provider_transaction_id')
        .eq('user_id', userId)
        .maybeSingle()
      const liveAndDifferent =
        liveSub &&
        ['active', 'cancelled', 'payment_pending'].includes(liveSub.status) &&
        liveSub.expires_at && new Date(liveSub.expires_at) > new Date() &&
        liveSub.provider_transaction_id !== purchaseToken
      if (liveAndDifferent) {
        console.warn('🚫 [GOOGLE-IAP-VALIDATOR] Unauthenticated activation refused: account already has a live subscription')
        return json(200, { valid: false, active: false, error: 'Please sign in again to activate this purchase.' })
      }
    }

    // 6️⃣ Update Supabase subscription ONLY after Google confirms active
    const { error: upsertError } = await supabaseClient
      .from('user_subscriptions')
      .upsert({
        user_id: userId,
        plan_name: 'premium',
        ...(await tierColumnFields(supabaseClient, tierForProduct(productId))),
        status: 'active',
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
        is_trial: paymentState === 0 || paymentState === 2,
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

    // 7️⃣ Record payment and process referral commission for Google IAP - but
    // only for a transaction that actually charged the user. paymentState 2
    // is a free trial ($0 charged); crediting commission here would pay a
    // promoter out of revenue that doesn't exist yet, and if the user
    // cancels before the trial converts, it never will. The real post-trial
    // charge arrives via RTDN on google-play-webhook, which already
    // commissions it.
    if (paymentState === 2 || paymentState === 0) {
      console.log('[GOOGLE-IAP-VALIDATOR] Trial/pending paymentState - skipping commission until a real charge occurs:', paymentState)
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
        .select('premium_price_monthly, currency, country_prices')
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
          amount: amountForProduct(paymentAmount, productId),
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
          p_payment_amount: amountForProduct(paymentAmount, productId),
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
