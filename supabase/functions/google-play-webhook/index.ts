// Supabase Edge Function: google-play-webhook
// Handles Google Play Real-time Developer Notifications (RTDN)
// Detects subscription cancellations, renewals, and expirations in real-time
// FIXED: Now verifies with Google API for accurate expiry times

import { amountForProduct, GOOGLE_SUBSCRIPTION_IDS, periodForProduct, planPricesFromConfig, tierForProduct } from '../_shared/premium-plans.ts'
import { tierColumnFields } from '../_shared/tier-column.ts'
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { timingSafeEqual } from '../_shared/caller-auth.ts'
import { cancelledTrialFields, isCancelledFreeTrial, revokeGoogleSubscription } from '../_shared/google-trial.ts'
import { entitlementFromGoogleState, normalizeGoogleState, type GoogleSubscriptionState } from '../_shared/google-subscription-state.ts'
import { isAuthenticPubSubPush } from '../_shared/pubsub-push-auth.ts'
import { markNotificationProcessed, wasNotificationProcessed } from '../_shared/notification-log.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const GOOGLE_PACKAGE_NAME = Deno.env.get('GOOGLE_PACKAGE_NAME') || 'com.driplove.dating'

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

// Notification types from Google Play
const NOTIFICATION_TYPES = {
  SUBSCRIPTION_RECOVERED: 1,
  SUBSCRIPTION_RENEWED: 2,
  SUBSCRIPTION_CANCELED: 3,
  SUBSCRIPTION_PURCHASED: 4,
  SUBSCRIPTION_ON_HOLD: 5,
  SUBSCRIPTION_IN_GRACE_PERIOD: 6,
  SUBSCRIPTION_RESTARTED: 7,
  SUBSCRIPTION_PRICE_CHANGE_CONFIRMED: 8,
  SUBSCRIPTION_DEFERRED: 9,
  SUBSCRIPTION_PAUSED: 10,
  SUBSCRIPTION_PAUSE_SCHEDULE_CHANGED: 11,
  SUBSCRIPTION_REVOKED: 12,
  SUBSCRIPTION_EXPIRED: 13,
}

// ========== Google API Authentication ==========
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
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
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
  const header = { alg: 'RS256', typ: 'JWT' }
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
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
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
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  })

  const tokenData = await tokenResponse.json()
  if (!tokenResponse.ok || !tokenData?.access_token) {
    throw new Error(`Failed to get Google OAuth token: ${tokenResponse.status}`)
  }
  return tokenData.access_token
}

async function getAndroidPublisherAccessToken(): Promise<string> {
  const base64Json = Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT') ||
                     Deno.env.get('FIREBASE_SERVICE_ACCOUNT')
  if (!base64Json) {
    throw new Error('Missing service account secret')
  }
  const serviceAccountJson = atob(base64Json)
  const serviceAccount = JSON.parse(serviceAccountJson)
  return await generateAccessToken(serviceAccount, 'https://www.googleapis.com/auth/androidpublisher')
}

// ========== Google API Verification ==========
interface GoogleSubscriptionData {
  expiryTimeMillis: number
  startTimeMillis: number
  autoRenewing: boolean
  paymentState?: number
  cancelReason?: number
  /** The subscription product the v3 lookup matched (needed to revoke). */
  subscriptionId?: string
  /** The product Google confirmed for this token: the v2 line item's productId (never a v3 URL guess). */
  productId?: string
  /** The older purchase this token replaced (plan switch / resubscribe), per Google. */
  linkedPurchaseToken?: string
  /** Google ended this token because a newer purchase replaced it (plan switch): its end is not the member's end. */
  replaced?: boolean
  /** Google's own subscriptionState (v2 only; 'UNKNOWN' on the older v3 answer). */
  subscriptionState: GoogleSubscriptionState
}

async function verifyWithGoogleAPI(
  accessToken: string,
  purchaseToken: string,
  subscriptionId?: string
): Promise<GoogleSubscriptionData | null> {
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${GOOGLE_PACKAGE_NAME}/purchases`
  const v3Url = (subId: string) => `${base}/subscriptions/${encodeURIComponent(subId)}/tokens/${encodeURIComponent(purchaseToken)}`
  const headers = { Authorization: `Bearer ${accessToken}` }

  // v2 token-only endpoint first: lineItems[0].productId is Google's own word on the product (tier + period).
  try {
    const response = await fetch(`${base}/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`, { headers })
    if (response.ok) {
      const data = await response.json()
      const firstLineItem = Array.isArray(data.lineItems) ? data.lineItems[0] : null
      const productId = typeof firstLineItem?.productId === 'string' && firstLineItem.productId ? firstLineItem.productId : undefined
      console.log(`[GOOGLE-WEBHOOK] ✅ Google API verified via v2 endpoint (product ${productId})`)

      // paymentState (free trial) and cancelReason exist only on v3: ask it for exactly this product.
      let v3: any = null
      if (productId) {
        try {
          const v3Response = await fetch(v3Url(productId), { headers })
          if (v3Response.ok) v3 = await v3Response.json()
          else console.warn(`[GOOGLE-WEBHOOK] v3 details for ${productId}: ${v3Response.status}`)
        } catch (err) {
          console.warn(`[GOOGLE-WEBHOOK] v3 details for ${productId} failed:`, err)
        }
      }

      const expiryMs = firstLineItem?.expiryTime ? Date.parse(firstLineItem.expiryTime) : NaN
      const startTime = data.startTime ?? firstLineItem?.startTime
      const startMs = startTime ? Date.parse(startTime) : NaN
      const linked = data.linkedPurchaseToken ?? v3?.linkedPurchaseToken
      return {
        expiryTimeMillis: Number.isFinite(expiryMs) ? expiryMs : 0,
        startTimeMillis: Number.isFinite(startMs) ? startMs : 0,
        autoRenewing: firstLineItem?.autoRenewingPlan?.autoRenewEnabled === true,
        paymentState: typeof v3?.paymentState === 'number' ? v3.paymentState : undefined,
        cancelReason: typeof v3?.cancelReason === 'number' ? v3.cancelReason : undefined,
        subscriptionId: productId,
        productId,
        linkedPurchaseToken: typeof linked === 'string' && linked ? linked : undefined,
        replaced: !!data.canceledStateContext?.replacementCancellation || v3?.cancelReason === 2,
        subscriptionState: normalizeGoogleState(data.subscriptionState),
      }
    }
    console.warn(`[GOOGLE-WEBHOOK] v2 endpoint: ${response.status}`)
  } catch (err) {
    console.warn('[GOOGLE-WEBHOOK] v2 endpoint failed:', err)
  }

  // Fallback: v3 with the notification's subscriptionId, then the known ids. v3 answers for whichever id it is given, so
  // the id that matched is only used to revoke; it never decides the tier (productId stays unset).
  const subscriptionIds = Array.from(new Set(subscriptionId
    ? [subscriptionId, ...GOOGLE_SUBSCRIPTION_IDS]
    : [...GOOGLE_SUBSCRIPTION_IDS]))
  for (const subId of subscriptionIds) {
    try {
      const response = await fetch(v3Url(subId), { headers })
      if (response.ok) {
        const data = await response.json()
        console.log(`[GOOGLE-WEBHOOK] ✅ Google API verified via v3 fallback with subscriptionId=${subId}`)
        return {
          expiryTimeMillis: Number(data.expiryTimeMillis),
          startTimeMillis: Number(data.startTimeMillis),
          autoRenewing: data.autoRenewing === true,
          paymentState: data.paymentState,
          cancelReason: data.cancelReason,
          subscriptionId: subId,
          linkedPurchaseToken: typeof data.linkedPurchaseToken === 'string' && data.linkedPurchaseToken ? data.linkedPurchaseToken : undefined,
          replaced: data.cancelReason === 2,
          subscriptionState: 'UNKNOWN',
        }
      }
    } catch (err) {
      console.warn(`[GOOGLE-WEBHOOK] v3 attempt failed for ${subId}:`, err)
    }
  }

  return null
}

// ========== Database Operations ==========
async function findUserByPurchaseToken(supabase: any, purchaseToken: string) {
  try {
    // Use maybeSingle() to handle duplicates gracefully
    const { data, error } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, status, plan_name, expires_at, auto_renew, payment_attempts, provider_transaction_id')
      .eq('provider_transaction_id', purchaseToken)
      .eq('payment_method', 'google')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    
    if (error) {
      console.log(`[GOOGLE-WEBHOOK] Error finding subscription:`, error)
      return null
    }
    
    if (!data) {
      console.log(`[GOOGLE-WEBHOOK] No subscription found for purchase token: ${purchaseToken?.substring(0, 20)}...`)
      return null
    }
    
    console.log(`[GOOGLE-WEBHOOK] Found subscription for user: ${data.user_id}`)
    return data
  } catch (error) {
    console.error('[GOOGLE-WEBHOOK] Error finding user:', error)
    return null
  }
}

// Records a subscription_payments row and processes referral commission for a
// real charge event (renewal, recovery, or restart). Without this, an
// influencer's commission_duration setting (e.g. "earn for 6 months") was
// meaningless for Android subscribers - the very first payment is commissioned
// by google-iap-validator at purchase time, but every subsequent charge (which
// arrives here via RTDN, never re-invoking the validator) was silently never
// commissioned. transactionTag must be unique per charge (e.g. includes the new
// expiry timestamp) so repeated notifications for the same charge don't insert
// duplicate payment rows.
async function recordPaymentAndCommission(
  supabase: any,
  userId: string,
  purchaseToken: string,
  transactionTag: string,
  productId?: string
) {
  try {
    const { data: profile } = await supabase
      .from('profiles')
      .select('country_code')
      .eq('id', userId)
      .single()

    const userCountry = profile?.country_code || 'US'

    const { data: paymentConfig } = await supabase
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

    const { data: paymentRecord, error: paymentError } = await supabase
      .from('subscription_payments')
      .insert({
        user_id: userId,
        amount: amountForProduct(paymentAmount, productId, planPricesFromConfig(paymentConfig as Record<string, unknown> | null)),
        currency: paymentCurrency,
        payment_method: 'google',
        transaction_id: `google_${transactionTag}_${purchaseToken.slice(-16)}`,
      })
      .select('id')
      .single()

    if (!paymentError && paymentRecord?.id) {
      await supabase.rpc('process_referral_commission', {
        p_user_id: userId,
        p_payment_amount: amountForProduct(paymentAmount, productId, planPricesFromConfig(paymentConfig as Record<string, unknown> | null)),
        p_payment_id: paymentRecord.id,
      })
    } else if (paymentError) {
      console.error('[GOOGLE-WEBHOOK] Error recording payment:', paymentError)
    }
  } catch (err) {
    console.error('[GOOGLE-WEBHOOK] Payment/commission processing failed:', err)
  }
}

async function updateSubscriptionByToken(
  supabase: any,
  purchaseToken: string,
  updates: Record<string, any>
) {
  // Update by provider_transaction_id to avoid hitting wrong rows
  const { error } = await supabase
    .from('user_subscriptions')
    .update({
      ...updates,
      updated_at: new Date().toISOString()
    })
    .eq('provider_transaction_id', purchaseToken)
    .eq('payment_method', 'google')

  return { error }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    console.log('🔍 [GOOGLE-WEBHOOK] Webhook received')

    // Authenticate the Pub/Sub push. This endpoint has verify_jwt = false, so without authentication anyone could post a
    // forged notification. Two ways, either is enough:
    //  - OIDC (preferred): the push subscription's authentication sends a Google-signed token. Set RTDN_PUSH_AUDIENCE to the
    //    audience configured on the subscription (and RTDN_PUSH_SERVICE_ACCOUNT to its service-account email).
    //  - A shared secret: RTDN_PUSH_SECRET, put on the push endpoint URL as ?token=<secret>.
    // When neither is configured the push is not authenticated (warned below); the fail-safe further down still guarantees a
    // forged notification can never grant or extend premium, because every grant is re-read from Google itself.
    const rtdnSecret = Deno.env.get('RTDN_PUSH_SECRET')
    const pushAudience = Deno.env.get('RTDN_PUSH_AUDIENCE')
    if (rtdnSecret || pushAudience) {
      const provided = new URL(req.url).searchParams.get('token') ?? req.headers.get('x-rtdn-secret') ?? ''
      const secretOk = !!rtdnSecret && timingSafeEqual(provided, rtdnSecret)
      const oidcOk = !secretOk && !!pushAudience && await isAuthenticPubSubPush(req.headers.get('authorization'), {
        audience: pushAudience,
        serviceAccountEmail: Deno.env.get('RTDN_PUSH_SERVICE_ACCOUNT'),
      })
      if (!secretOk && !oidcOk) {
        console.warn('[GOOGLE-WEBHOOK] Rejected push: no valid secret or Google OIDC token')
        return json(401, { error: 'Unauthorized' })
      }
    } else {
      console.warn('[GOOGLE-WEBHOOK] Neither RTDN_PUSH_AUDIENCE nor RTDN_PUSH_SECRET is set - push sender is not authenticated')
    }
    
    // A body that is not a Pub/Sub message at all can never succeed on a retry: acknowledge it. (Real failures below return 500.)
    let notification: any
    try {
      notification = JSON.parse(await req.text())
    } catch {
      console.warn('[GOOGLE-WEBHOOK] Body is not JSON - acknowledged')
      return json(200, { message: 'Malformed body, acknowledged' })
    }
    
    console.log('[GOOGLE-WEBHOOK] Notification:', JSON.stringify(notification, null, 2))
    
    // Google sends notifications in this format:
    // { message: { data: "base64-encoded-json", messageId: "...", publishTime: "..." } }
    const messageData = notification.message?.data
    
    if (!messageData) {
      console.log('[GOOGLE-WEBHOOK] No message data found')
      // Return 200 to acknowledge - don't want Google retrying forever
      return json(200, { message: 'No message data found, acknowledged' })
    }
    
    // Decode base64 data
    let rtdnData: any
    try {
      rtdnData = JSON.parse(atob(messageData))
    } catch {
      console.warn('[GOOGLE-WEBHOOK] Message data is not a notification - acknowledged')
      return json(200, { message: 'Malformed message, acknowledged' })
    }
    
    console.log('[GOOGLE-WEBHOOK] Decoded RTDN:', JSON.stringify(rtdnData, null, 2))
    
    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!)

    // The same Pub/Sub message twice changes nothing (Pub/Sub delivers at least once).
    const pubsubMessageId: string | null = typeof notification.message?.messageId === 'string' ? notification.message.messageId : null
    if (await wasNotificationProcessed(supabase, 'google', pubsubMessageId)) {
      console.log('[GOOGLE-WEBHOOK] Message already processed, skipping:', pubsubMessageId)
      return json(200, { message: 'Duplicate notification, already processed' })
    }

    // A refunded / charged-back purchase (Google "voided purchases"): Premium ends NOW, whatever the subscription's end date was.
    const voided = rtdnData.voidedPurchaseNotification
    if (voided) {
      if (rtdnData.packageName !== GOOGLE_PACKAGE_NAME) return json(200, { message: 'Package name mismatch, acknowledged' })
      // productType 1 = subscription, 2 = one-time product (we sell none)
      if (voided.productType !== undefined && Number(voided.productType) !== 1) return json(200, { message: 'Not a subscription, acknowledged' })
      const voidedSub = typeof voided.purchaseToken === 'string' ? await findUserByPurchaseToken(supabase, voided.purchaseToken) : null
      if (!voidedSub) return json(200, { message: 'Voided purchase not found, acknowledged' })
      const { data: voidedOk, error: voidedError } = await supabase.rpc('handle_payment_failure', {
        p_user_id: voidedSub.user_id,
        p_reason: 'Google Play purchase voided (refund or chargeback)',
      })
      if (voidedError || voidedOk === false) {
        console.error('[GOOGLE-WEBHOOK] Error handling voided purchase:', voidedError)
        return json(500, { error: 'Failed to handle voided purchase' })
      }
      console.log('[GOOGLE-WEBHOOK] ✅ Voided purchase: Premium removed for', voidedSub.user_id)
      await markNotificationProcessed(supabase, 'google', pubsubMessageId)
      return json(200, { success: true, message: 'Voided purchase processed' })
    }
    
    // Extract subscription notification
    const subscriptionNotification = rtdnData.subscriptionNotification
    
    if (!subscriptionNotification) {
      console.log('[GOOGLE-WEBHOOK] No subscription notification found')
      return json(200, { message: 'Not a subscription notification' })
    }
    
    const {
      notificationType,
      purchaseToken,
      subscriptionId,
    } = subscriptionNotification
    
    const packageName = rtdnData.packageName
    const notificationTypeName = Object.keys(NOTIFICATION_TYPES).find(
      key => NOTIFICATION_TYPES[key as keyof typeof NOTIFICATION_TYPES] === notificationType
    )
    
    console.log('[GOOGLE-WEBHOOK] Processing notification:', {
      type: notificationType,
      typeName: notificationTypeName,
      purchaseToken: purchaseToken?.substring(0, 20) + '...',
      subscriptionId,
      packageName,
    })
    
    // Verify package name
    if (packageName !== GOOGLE_PACKAGE_NAME) {
      console.warn('[GOOGLE-WEBHOOK] Package name mismatch:', packageName, 'vs', GOOGLE_PACKAGE_NAME)
      // Still return 200 to prevent retries
      return json(200, { message: 'Package name mismatch, acknowledged' })
    }

    // Get Google API access token for verification
    let accessToken: string | null = null
    let googleData: GoogleSubscriptionData | null = null
    
    try {
      accessToken = await getAndroidPublisherAccessToken()
      googleData = await verifyWithGoogleAPI(accessToken, purchaseToken, subscriptionId)
    } catch (err) {
      console.error('[GOOGLE-WEBHOOK] Failed to verify with Google API:', err)
      // Continue processing - we'll use fallback logic
    }

    // Find user subscription
    let subscription = await findUserByPurchaseToken(supabase, purchaseToken)

    // Plan switch (Silver <-> Gold, week <-> month) or resubscribe: Google issued a NEW token linked to an older one. If the
    // new token never reached google-iap-validator, our row still carries the old token: move it onto the new one, so
    // this notification (and every later one for the new token) finds the member, and the old token's end no longer
    // decides their Premium. Tier, period and expiry are then written below from Google's data for the new token.
    if (!subscription && googleData?.linkedPurchaseToken && googleData.linkedPurchaseToken !== purchaseToken) {
      const previous = await findUserByPurchaseToken(supabase, googleData.linkedPurchaseToken)
      if (previous) {
        const { error: moveError } = await supabase
          .from('user_subscriptions')
          .update({ provider_transaction_id: purchaseToken, updated_at: new Date().toISOString() })
          .eq('id', previous.id)
        if (moveError?.message?.includes('IAP_SUBSCRIPTION_ALREADY_LINKED')) {
          // The new token already grants Premium on another account: leave both rows as they are.
          console.warn('[GOOGLE-WEBHOOK] Replacing token is already linked to another account - not moving the subscription')
        } else if (moveError) {
          console.error('[GOOGLE-WEBHOOK] Could not move the subscription onto the replacing token - asking Pub/Sub to retry:', moveError)
          return json(500, { error: 'Failed to move subscription to the new purchase token, retry' })
        } else {
          console.log(`[GOOGLE-WEBHOOK] 🔁 Moved user ${previous.user_id}'s subscription from the replaced token to the new one`)
          subscription = { ...previous, provider_transaction_id: purchaseToken }
        }
      }
    }

    // The product GOOGLE confirmed for this token decides tier + billing period and the recorded amount (the notification's
    // own subscriptionId is only a fallback for the amount). No confirmation => the plan columns are left untouched.
    const verifiedProductId: string | null = googleData?.productId ?? null
    const planFields: Record<string, string> = verifiedProductId
      ? await tierColumnFields(supabase, tierForProduct(verifiedProductId), periodForProduct(verifiedProductId))
      : {}
    const paidProductId: string | undefined = verifiedProductId ?? subscriptionId
    
    // Handle different notification types
    switch (notificationType) {
      case NOTIFICATION_TYPES.SUBSCRIPTION_PURCHASED:
        console.log(`[GOOGLE-WEBHOOK] 🆕 New subscription purchased`)
        
        // For new purchases, the subscription may not exist yet in our DB
        // The google-iap-validator handles initial creation
        // But if we have the data, we can verify/update
        if (googleData && subscription) {
          const expiresAt = new Date(googleData.expiryTimeMillis).toISOString()
          const startsAt = new Date(googleData.startTimeMillis).toISOString()
          
          const { error } = await updateSubscriptionByToken(supabase, purchaseToken, {
            status: 'active',
            plan_name: 'premium',
            ...planFields,
            expires_at: expiresAt,
            starts_at: startsAt,
            next_billing_date: expiresAt,
            auto_renew: googleData.autoRenewing,
            payment_attempts: 0,
          })
          
          if (error) {
            console.error('[GOOGLE-WEBHOOK] Error updating purchase:', error)
          } else {
            console.log('[GOOGLE-WEBHOOK] ✅ Purchase confirmed until:', expiresAt)
          }
        } else if (!subscription) {
          // Log that we received a PURCHASED event but don't have the subscription yet
          // This is normal - the app's validator should create it
          console.log('[GOOGLE-WEBHOOK] ℹ️ PURCHASED event but subscription not in DB yet (will be created by validator)')
        }
        break

      case NOTIFICATION_TYPES.SUBSCRIPTION_RENEWED:
        console.log(`[GOOGLE-WEBHOOK] 🔄 Subscription renewed`)
        
        if (!subscription) {
          console.log('[GOOGLE-WEBHOOK] ⚠️ Subscription not found for renewal - logging for investigation')
          // Return 200 to prevent retries, but log the issue
          return json(200, { 
            message: 'Renewal notification received but subscription not found',
            purchaseToken: purchaseToken?.substring(0, 20) + '...'
          })
        }
        
        // The expiry must come from Google itself. A renewal is never granted from
        // an estimate: an unauthenticated/forged notification (or an already
        // expired purchase token) used to get a free 30 days through the old
        // "estimate 30 days from now" fallback.
        if (!googleData) {
          console.error('[GOOGLE-WEBHOOK] Renewal could not be verified with the Google API - asking Pub/Sub to retry')
          return json(500, { error: 'Could not verify renewal with Google, retry' })
        }
        if (googleData.expiryTimeMillis <= Date.now()) {
          console.warn('[GOOGLE-WEBHOOK] Renewal notification but Google reports the subscription is not active - ignoring')
          return json(200, { message: 'Renewal not confirmed by Google, ignored' })
        }
        const newExpiry: Date = new Date(googleData.expiryTimeMillis)
        const autoRenew: boolean = googleData.autoRenewing
        console.log('[GOOGLE-WEBHOOK] Using Google API expiry:', newExpiry.toISOString())
        
        const { error: renewError } = await updateSubscriptionByToken(supabase, purchaseToken, {
          // If user has turned off auto-renew in Play Store, mark as cancelled (still premium until expires_at)
          status: autoRenew ? 'active' : 'cancelled',
          plan_name: 'premium',
          ...planFields,
          expires_at: newExpiry.toISOString(),
          next_billing_date: newExpiry.toISOString(),
          payment_attempts: 0,
          auto_renew: autoRenew,
          // RENEWED always means Google actually charged the card - clear any
          // trial flag so this converts from "Pending (Trial)" to Premium.
          is_trial: false,
        })
        
        if (renewError) {
          console.error('[GOOGLE-WEBHOOK] Error renewing subscription:', renewError)
          return json(500, { error: 'Failed to renew subscription' })
        }

        console.log('[GOOGLE-WEBHOOK] ✅ Subscription renewed until:', newExpiry.toISOString())

        await recordPaymentAndCommission(
          supabase,
          subscription.user_id,
          purchaseToken,
          `renew_${newExpiry.getTime()}`,
          paidProductId
        )
        break
      
      case NOTIFICATION_TYPES.SUBSCRIPTION_CANCELED:
        console.log(`[GOOGLE-WEBHOOK] 🚫 Subscription canceled via Play Store`)
        
        if (!subscription) {
          return json(200, { message: 'Subscription not found for cancellation' })
        }

        // Cancelled during the free trial: Premium ends now, not at the end of
        // the trial (see _shared/google-trial.ts). A token replaced by a plan
        // switch is not a cancellation by the member.
        if (accessToken && isCancelledFreeTrial(googleData) && !googleData?.replaced) {
          const revoked = googleData?.subscriptionId
            ? await revokeGoogleSubscription(accessToken, GOOGLE_PACKAGE_NAME, googleData.subscriptionId, purchaseToken)
            : false
          const { error: trialError } = await updateSubscriptionByToken(supabase, purchaseToken, cancelledTrialFields())
          if (trialError) {
            console.error('[GOOGLE-WEBHOOK] Error ending cancelled free trial:', trialError)
            return json(500, { error: 'Failed to end free trial' })
          }
          console.log(`[GOOGLE-WEBHOOK] ⏹️ Free trial cancelled - Premium ended now for user ${subscription.user_id} (revoked at Google: ${revoked})`)
          break
        }

        // Get actual expiry from Google - user keeps access until then
        let cancelExpiry = subscription.expires_at
        if (googleData && googleData.expiryTimeMillis > Date.now()) {
          cancelExpiry = new Date(googleData.expiryTimeMillis).toISOString()
        }
        
        const { error: cancelError } = await updateSubscriptionByToken(supabase, purchaseToken, {
          status: 'cancelled',
          auto_renew: false,
          expires_at: cancelExpiry, // Keep access until actual expiry
        })
        
        if (cancelError) {
          console.error('[GOOGLE-WEBHOOK] Error updating subscription:', cancelError)
          return json(500, { error: 'Failed to update subscription' })
        }
        
        console.log('[GOOGLE-WEBHOOK] ✅ Cancellation requested, user keeps premium until:', cancelExpiry)
        break
      
      case NOTIFICATION_TYPES.SUBSCRIPTION_EXPIRED:
        console.log(`[GOOGLE-WEBHOOK] ⏰ Subscription expired`)
        
        if (!subscription) {
          return json(200, { message: 'Subscription not found for expiration' })
        }
        
        // Verify it's actually expired via Google API
        if (googleData && googleData.expiryTimeMillis > Date.now()) {
          // Google says it's still active! Don't expire it
          console.warn('[GOOGLE-WEBHOOK] ⚠️ Received EXPIRED but Google API says still active')
          const { error } = await updateSubscriptionByToken(supabase, purchaseToken, {
            status: googleData.autoRenewing ? 'active' : 'cancelled',
            expires_at: new Date(googleData.expiryTimeMillis).toISOString(),
            auto_renew: googleData.autoRenewing,
          })
          if (!error) {
            console.log('[GOOGLE-WEBHOOK] ✅ Corrected to active based on Google API')
          }
          break
        }

        // Plan switch: Google ended this token because a newer purchase replaced it, so this is not the member's end
        // (the replacing token's notifications move the row onto it - see above).
        if (googleData?.replaced) {
          console.warn(`[GOOGLE-WEBHOOK] 🛡️ Skipping downgrade on EXPIRED: Google reports this token was replaced by a newer purchase (user ${subscription.user_id})`)
          break
        }

        // SAFEGUARD: if our DB still shows entitlement time remaining, do NOT downgrade.
        // This prevents wrong expirations when Google API verification is temporarily unavailable/stale.
        const dbExpiryMs = subscription.expires_at ? new Date(subscription.expires_at).getTime() : NaN
        const dbStillEntitled = Number.isFinite(dbExpiryMs) && dbExpiryMs > Date.now()
        if (dbStillEntitled) {
          console.warn(
            `[GOOGLE-WEBHOOK] 🛡️ Skipping downgrade on EXPIRED: DB expires_at=${subscription.expires_at} still in future for user ${subscription.user_id}`
          )
          // Keep them active/premium; the hourly subscription-checker will reconcile once Google API is available.
          await updateSubscriptionByToken(supabase, purchaseToken, {
            status: subscription.auto_renew ? 'active' : 'cancelled',
            plan_name: 'premium',
          })
          break
        }
        
        // Downgrade to free
        const { error: expireError } = await supabase.rpc('handle_payment_failure', {
          p_user_id: subscription.user_id,
          p_reason: 'Google Play subscription expired (RTDN notification)'
        })
        
        if (expireError) {
          console.error('[GOOGLE-WEBHOOK] Error handling expiration:', expireError)
          return json(500, { error: 'Failed to handle expiration' })
        }
        
        console.log('[GOOGLE-WEBHOOK] ✅ Subscription expired and downgraded')
        break
      
      case NOTIFICATION_TYPES.SUBSCRIPTION_REVOKED:
        console.log(`[GOOGLE-WEBHOOK] ⚠️ Subscription revoked`)
        
        if (!subscription) {
          return json(200, { message: 'Subscription not found for revocation' })
        }
        
        // Immediate downgrade for revoked subscriptions (refund/chargeback)
        const { data: revokeOk, error: revokeError } = await supabase.rpc('handle_payment_failure', {
          p_user_id: subscription.user_id,
          p_reason: 'Google Play subscription revoked (refund or chargeback)'
        })
        
        if (revokeError || revokeOk === false) {
          console.error('[GOOGLE-WEBHOOK] Error handling revocation:', revokeError)
          return json(500, { error: 'Failed to handle revocation' })
        }
        
        console.log('[GOOGLE-WEBHOOK] ✅ Subscription revoked and downgraded')
        break
      
      case NOTIFICATION_TYPES.SUBSCRIPTION_ON_HOLD:
      case NOTIFICATION_TYPES.SUBSCRIPTION_IN_GRACE_PERIOD:
        console.log(`[GOOGLE-WEBHOOK] ⏸️ Subscription on hold/grace period`)
        
        if (!subscription) {
          return json(200, { message: 'Subscription not found' })
        }
        
        // Mark as payment pending but DON'T immediately revoke access.
        // Google extends expiryTimeMillis to the real grace-period end date
        // once a subscription enters grace/hold - previously this comment
        // claimed "grace period extends access" but nothing here actually
        // read that extended date, so expires_at stayed at its original
        // value and get_current_subscription_status's status-list check
        // (before payment_pending was added to it) cut access immediately.
        let holdExpiresAt = subscription.expires_at
        if (googleData && googleData.expiryTimeMillis > Date.now()) {
          holdExpiresAt = new Date(googleData.expiryTimeMillis).toISOString()
        }

        const { error: holdError } = await updateSubscriptionByToken(supabase, purchaseToken, {
          status: 'payment_pending',
          plan_name: 'premium',
          expires_at: holdExpiresAt,
          payment_attempts: (subscription.payment_attempts || 0) + 1,
        })
        
        if (holdError) {
          console.error('[GOOGLE-WEBHOOK] Error updating hold status:', holdError)
        }
        break
      
      case NOTIFICATION_TYPES.SUBSCRIPTION_RECOVERED:
      case NOTIFICATION_TYPES.SUBSCRIPTION_RESTARTED:
        console.log(`[GOOGLE-WEBHOOK] ✅ Subscription recovered/restarted`)
        
        if (!subscription) {
          console.log('[GOOGLE-WEBHOOK] ⚠️ Subscription not found for recovery')
          return json(200, { message: 'Subscription not found for recovery' })
        }
        
        // Same rule as renewals: only Google's own expiry can re-activate access.
        if (!googleData) {
          console.error('[GOOGLE-WEBHOOK] Recovery could not be verified with the Google API - asking Pub/Sub to retry')
          return json(500, { error: 'Could not verify recovery with Google, retry' })
        }
        if (googleData.expiryTimeMillis <= Date.now()) {
          console.warn('[GOOGLE-WEBHOOK] Recovery notification but Google reports the subscription is not active - ignoring')
          return json(200, { message: 'Recovery not confirmed by Google, ignored' })
        }
        const recoveryExpiry: string = new Date(googleData.expiryTimeMillis).toISOString()
        const recoveryAutoRenew: boolean = googleData.autoRenewing
        
        const { error: recoverError } = await updateSubscriptionByToken(supabase, purchaseToken, {
          status: 'active',
          plan_name: 'premium',
          ...planFields,
          expires_at: recoveryExpiry,
          next_billing_date: recoveryExpiry,
          payment_attempts: 0,
          auto_renew: recoveryAutoRenew,
        })
        
        if (recoverError) {
          console.error('[GOOGLE-WEBHOOK] Error recovering subscription:', recoverError)
        } else {
          console.log('[GOOGLE-WEBHOOK] ✅ Subscription recovered until:', recoveryExpiry)

          // SUBSCRIPTION_RECOVERED (billing retry succeeded) and
          // SUBSCRIPTION_RESTARTED (user resubscribed before expiry) both
          // represent a real charge, same as a normal renewal.
          await recordPaymentAndCommission(
            supabase,
            subscription.user_id,
            purchaseToken,
            `recover_${new Date(recoveryExpiry).getTime()}`,
            paidProductId
          )
        }
        break
      
      default:
        console.log(`[GOOGLE-WEBHOOK] Unhandled notification type: ${notificationType} (${notificationTypeName})`)
    }
    
    // Google's own subscriptionState has the last word on EVERY notification (never the notification type alone): the answer
    // above was read fresh from subscriptionsv2.get. ACTIVE / IN_GRACE_PERIOD keep Premium on, CANCELED keeps it until the
    // expiry time, ON_HOLD / PAUSED / EXPIRED take it off. A token Google replaced (plan switch) is not the member's end, and
    // a cancelled free trial / a revocation already ended Premium above.
    if (subscription && googleData && !googleData.replaced
        && notificationType !== NOTIFICATION_TYPES.SUBSCRIPTION_REVOKED
        && !(accessToken && isCancelledFreeTrial(googleData))) {
      const entitlement = entitlementFromGoogleState(googleData.subscriptionState, googleData.expiryTimeMillis, Date.now())
      if (entitlement) {
        const entitledNow = entitlement.entitled
        const stateFields: Record<string, unknown> = entitledNow
          ? {
              status: entitlement.status,
              plan_name: 'premium',
              ...planFields,
              auto_renew: googleData.autoRenewing,
              ...(googleData.expiryTimeMillis > Date.now()
                ? { expires_at: new Date(googleData.expiryTimeMillis).toISOString(), next_billing_date: new Date(googleData.expiryTimeMillis).toISOString() }
                : {}),
            }
          : { status: entitlement.status, plan_name: 'free', auto_renew: false }
        const { error: stateError } = await updateSubscriptionByToken(supabase, purchaseToken, stateFields)
        if (stateError) {
          console.error('[GOOGLE-WEBHOOK] Error applying Google subscriptionState:', stateError)
          return json(500, { error: 'Failed to apply subscription state, retry' })
        }
        console.log(`[GOOGLE-WEBHOOK] State ${googleData.subscriptionState} -> ${entitlement.status} (entitled: ${entitledNow})`)
      }
    }

    await markNotificationProcessed(supabase, 'google', pubsubMessageId)

    // Always return 200 to acknowledge receipt - prevents Google from retrying
    return json(200, { 
      success: true,
      message: 'Notification processed',
      notificationType: notificationTypeName,
      verifiedWithGoogle: !!googleData,
    })
    
  } catch (err) {
    console.error('💥 [GOOGLE-WEBHOOK] Error:', err)
    // An unexpected failure is NOT acknowledged: Pub/Sub delivers it again (the notification log stops anything being applied
    // twice, and a notification is only logged after it has been fully processed).
    return json(500, {
      error: 'Internal error, retry',
      details: String(err)
    })
  }
})
