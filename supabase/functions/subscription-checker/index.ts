// Supabase Edge Function: subscription-checker
// Periodically checks and updates subscription statuses
// ENHANCED: Now also handles Google subscription activation/sync (not just expiry)
// Runs hourly via cron job

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { isCronAuthorized } from '../_shared/caller-auth.ts'
import { GOOGLE_SUBSCRIPTION_IDS, periodForProduct, tierForProduct } from '../_shared/premium-plans.ts'
import { tierColumnFields } from '../_shared/tier-column.ts'
import { cancelledTrialFields, isCancelledFreeTrial, revokeGoogleSubscription } from '../_shared/google-trial.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const GOOGLE_PACKAGE_NAME = Deno.env.get('GOOGLE_PACKAGE_NAME') || 'com.driplove.dating'
const APPLE_SHARED_SECRET = Deno.env.get('APPLE_SHARED_SECRET') || ''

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

// ========== Google API Authentication (for subscription sync) ==========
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

async function getAndroidPublisherAccessToken(): Promise<string | null> {
  try {
    const base64Json = Deno.env.get('GOOGLE_PLAY_SERVICE_ACCOUNT') ||
                       Deno.env.get('FIREBASE_SERVICE_ACCOUNT')
    if (!base64Json) {
      console.log('[SUBSCRIPTION-CHECKER] No Google service account configured')
      return null
    }
    const serviceAccountJson = atob(base64Json)
    const serviceAccount = JSON.parse(serviceAccountJson)
    return await generateAccessToken(serviceAccount, 'https://www.googleapis.com/auth/androidpublisher')
  } catch (error) {
    console.error('[SUBSCRIPTION-CHECKER] Failed to get Google access token:', error)
    return null
  }
}

async function verifyGoogleSubscription(
  accessToken: string,
  purchaseToken: string
): Promise<{ expiryTimeMillis: number; autoRenewing: boolean; paymentState?: number; subscriptionId?: string; productId?: string; replaced?: boolean } | null> {
  const shortToken = purchaseToken.slice(0, 12)
  const v3Url = (subId: string) =>
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${GOOGLE_PACKAGE_NAME}/purchases/subscriptions/${encodeURIComponent(subId)}/tokens/${encodeURIComponent(purchaseToken)}`

  // v2 (token-only) first: lineItems[0].productId is Google's own word on the product, so a Gold token is never read as
  // Silver because premium_monthly happened to be tried first. v3 is then asked for exactly that product, only for
  // paymentState (free trial) and cancelReason.
  try {
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${GOOGLE_PACKAGE_NAME}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`
    const response = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } })
    if (response.ok) {
      const data = await response.json()
      const firstLineItem = Array.isArray(data.lineItems) ? data.lineItems[0] : null
      const expiryTime = firstLineItem?.expiryTime
      const productId = typeof firstLineItem?.productId === 'string' && firstLineItem.productId ? firstLineItem.productId : undefined
      let v3: any = null
      if (productId) {
        try {
          const v3Response = await fetch(v3Url(productId), { headers: { Authorization: `Bearer ${accessToken}` } })
          if (v3Response.ok) v3 = await v3Response.json()
          else console.log(`[SUBSCRIPTION-CHECKER] Google v3/${productId} for token ${shortToken}...: ${v3Response.status} ${await v3Response.text()}`)
        } catch (err) {
          console.error(`[SUBSCRIPTION-CHECKER] Google v3/${productId} fetch threw for token ${shortToken}...:`, err)
        }
      }
      return {
        expiryTimeMillis: expiryTime ? Date.parse(expiryTime) : 0,
        autoRenewing: firstLineItem?.autoRenewingPlan?.autoRenewEnabled === true,
        paymentState: typeof v3?.paymentState === 'number' ? v3.paymentState : undefined,
        subscriptionId: productId,
        productId,
        replaced: !!data.canceledStateContext?.replacementCancellation || v3?.cancelReason === 2,
      }
    }
    console.error(`[SUBSCRIPTION-CHECKER] Google v2 for token ${shortToken}...: ${response.status} ${await response.text()}`)
  } catch (err) {
    console.error(`[SUBSCRIPTION-CHECKER] Google v2 fetch threw for token ${shortToken}...:`, err)
  }

  // Fallback: v3 over the known ids. v3 answers for whichever id it is given, so the matched id is only used to revoke;
  // it never decides the tier (productId stays unset => plan columns untouched).
  for (const subId of GOOGLE_SUBSCRIPTION_IDS) {
    try {
      const response = await fetch(v3Url(subId), { headers: { Authorization: `Bearer ${accessToken}` } })
      if (response.ok) {
        const data = await response.json()
        return {
          expiryTimeMillis: Number(data.expiryTimeMillis),
          autoRenewing: data.autoRenewing === true,
          paymentState: typeof data.paymentState === 'number' ? data.paymentState : undefined,
          subscriptionId: subId,
          replaced: data.cancelReason === 2,
        }
      }
      // Logged (not swallowed) so a 404 (wrong subId, expected here) can be told
      // apart from a 401/403 (bad credentials) or 5xx.
      console.log(`[SUBSCRIPTION-CHECKER] Google v3/${subId} for token ${shortToken}...: ${response.status} ${await response.text()}`)
    } catch (err) {
      console.error(`[SUBSCRIPTION-CHECKER] Google v3/${subId} fetch threw for token ${shortToken}...:`, err)
    }
  }

  return null
}

// ========== Apple Receipt Validation (for subscription sync) ==========
async function validateAppleReceipt(
  receiptData: string,
  isProduction: boolean
): Promise<{ expiryTimeMillis: number; autoRenewing: boolean; transactionId: string; productId?: string; refunded: boolean } | null> {
  const url = isProduction
    ? 'https://buy.itunes.apple.com/verifyReceipt'
    : 'https://sandbox.itunes.apple.com/verifyReceipt'

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        'receipt-data': receiptData,
        'password': APPLE_SHARED_SECRET,
        'exclude-old-transactions': true,
      }),
    })

    const result = await response.json()
    
    // Handle sandbox/production mismatch
    if (result.status === 21007) {
      return validateAppleReceipt(receiptData, false)
    } else if (result.status === 21008) {
      return validateAppleReceipt(receiptData, true)
    }
    
    if (result.status !== 0) {
      return null
    }
    
    // Get latest transaction info
    const allTransactions = [
      ...(result.receipt?.in_app || []),
      ...(result.latest_receipt_info || []),
    ]
    
    if (allTransactions.length === 0) return null
    
    // Sort by latest purchase
    allTransactions.sort((a, b) =>
      parseInt(b.purchase_date_ms || '0') - parseInt(a.purchase_date_ms || '0')
    )
    
    const latest = allTransactions[0]
    const expiresDateMs = latest.expires_date_ms
    
    if (!expiresDateMs) return null

    // Auto-renew comes from pending_renewal_info ('1' on / '0' off) for this subscription; without an entry, keep
    // the old reading.
    const originalTransactionId = latest.original_transaction_id || latest.transaction_id
    const renewalEntry = Array.isArray(result.pending_renewal_info)
      ? result.pending_renewal_info.find((p: { original_transaction_id?: string }) =>
        p?.original_transaction_id === originalTransactionId)
      : undefined
    const autoRenewing = renewalEntry?.auto_renew_status !== undefined
      ? String(renewalEntry.auto_renew_status) === '1'
      : latest.is_in_billing_retry_period !== 'true'

    // Refunded: cancellation_date on any copy of the latest transaction (in_app and latest_receipt_info can both hold it).
    const refunded = allTransactions.some((tx) =>
      tx.transaction_id === latest.transaction_id && (!!tx.cancellation_date_ms || !!tx.cancellation_date))

    return {
      expiryTimeMillis: parseInt(expiresDateMs),
      autoRenewing,
      transactionId: latest.transaction_id,
      productId: typeof latest.product_id === 'string' ? latest.product_id : undefined,
      refunded,
    }
  } catch (err) {
    console.error('[SUBSCRIPTION-CHECKER] Apple validation error:', err)
    return null
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    console.log('[SUBSCRIPTION-CHECKER] Starting subscription status check at', new Date().toISOString())
    
    const supabase = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!)

    // Cron-only endpoint: it calls the Google/Apple APIs for every subscriber, so
    // it must not be triggerable by arbitrary callers.
    if (!(await isCronAuthorized(req, supabase, 'subscription_cron_secret'))) {
      return json(401, { error: 'Unauthorized' })
    }
    
    // ========== STEP 1: Handle expired subscriptions ==========
    const { data: beforeCheck } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, status, plan_name, expires_at, auto_renew, payment_method')
      .eq('status', 'active')
      .eq('plan_name', 'premium')
      .not('expires_at', 'is', null)
      .lt('expires_at', new Date().toISOString())
    
    const needsProcessingCount = beforeCheck?.length || 0
    console.log(`[SUBSCRIPTION-CHECKER] Found ${needsProcessingCount} expired subscriptions that need processing`)
    
    if (beforeCheck && beforeCheck.length > 0) {
      console.log('[SUBSCRIPTION-CHECKER] Subscriptions to process:', beforeCheck.map(s => ({
        user_id: s.user_id,
        plan_name: s.plan_name,
        status: s.status,
        expires_at: s.expires_at,
        auto_renew: s.auto_renew,
        payment_method: s.payment_method
      })))
    }
    
    // Run the subscription expiry handler
    const { error: expiryError } = await supabase.rpc('handle_subscription_expiry')
    
    if (expiryError) {
      console.error('[SUBSCRIPTION-CHECKER] Error handling subscription expiry:', expiryError)
    } else {
      console.log('[SUBSCRIPTION-CHECKER] handle_subscription_expiry RPC completed successfully')
    }

    // ========== STEP 2: Sync Google Play subscriptions ==========
    // This catches missed webhooks and ensures DB matches Google's actual state
    let googleSyncStats = { checked: 0, activated: 0, updated: 0, errors: 0 }
    
    const googleAccessToken = await getAndroidPublisherAccessToken()
    
    if (googleAccessToken) {
      console.log('[SUBSCRIPTION-CHECKER] Syncing Google Play subscriptions...')
      
      // Get all Google subscriptions that might need syncing
      const { data: googleSubs } = await supabase
        .from('user_subscriptions')
        .select('id, user_id, provider_transaction_id, expires_at, status, plan_name, auto_renew')
        .eq('payment_method', 'google')
        .in('status', ['active', 'cancelled', 'payment_pending', 'expired', 'payment_failed'])
        .not('provider_transaction_id', 'is', null)
      
      if (googleSubs && googleSubs.length > 0) {
        console.log(`[SUBSCRIPTION-CHECKER] Found ${googleSubs.length} Google subscriptions to check`)
        googleSyncStats.checked = googleSubs.length
        
        for (const sub of googleSubs) {
          try {
            const purchaseToken = sub.provider_transaction_id
            if (!purchaseToken) continue
            
            const googleData = await verifyGoogleSubscription(googleAccessToken, purchaseToken)
            
            if (!googleData) {
              console.log(`[SUBSCRIPTION-CHECKER] Could not verify Google subscription for user ${sub.user_id}`)
              googleSyncStats.errors++
              continue
            }

            // Cancelled during the free trial: Premium ends now (see
            // _shared/google-trial.ts). Also never re-activate it below, even
            // while Google still lists the trial as running. (A token replaced by a
            // plan switch is not a cancellation by the member.)
            if (isCancelledFreeTrial(googleData) && !googleData.replaced) {
              if (sub.plan_name === 'premium') {
                const revoked = googleData.subscriptionId
                  ? await revokeGoogleSubscription(googleAccessToken, GOOGLE_PACKAGE_NAME, googleData.subscriptionId, purchaseToken)
                  : false
                const { error } = await supabase.from('user_subscriptions').update(cancelledTrialFields()).eq('id', sub.id)
                if (!error) {
                  googleSyncStats.updated++
                  console.log(`[SUBSCRIPTION-CHECKER] ⏹️ Free trial cancelled - Premium ended for user ${sub.user_id} (revoked at Google: ${revoked})`)
                } else {
                  googleSyncStats.errors++
                }
              }
              continue
            }
            
            // tier + billing period of the product GOOGLE confirmed for this token (nothing when it did not say)
            const googlePlanFields = googleData.productId
              ? await tierColumnFields(supabase, tierForProduct(googleData.productId), periodForProduct(googleData.productId))
              : {}

            const nowMs = Date.now()
            const isActiveOnGoogle = googleData.expiryTimeMillis > nowMs
            const googleExpiresAt = new Date(googleData.expiryTimeMillis).toISOString()
            const desiredStatus = isActiveOnGoogle
              ? (googleData.autoRenewing ? 'active' : 'cancelled')
              : sub.status

            // Guard against NULL/invalid expires_at values
            const dbExpiresAtMs = sub.expires_at ? new Date(sub.expires_at).getTime() : NaN
            const dbHasValidExpiry = Number.isFinite(dbExpiresAtMs)
            const dbStillEntitled = dbHasValidExpiry && dbExpiresAtMs > nowMs
            
            // Check if we need to update
            const statusMismatch = isActiveOnGoogle && sub.status !== desiredStatus
            const expiryMismatch = isActiveOnGoogle && dbHasValidExpiry && Math.abs(dbExpiresAtMs - googleData.expiryTimeMillis) > 60000 // 1 min tolerance
            // IMPORTANT SAFEGUARD:
            // Never downgrade a user if our DB says they still have time left.
            // External APIs can be stale/momentarily inconsistent.
            const shouldBeExpired = !isActiveOnGoogle && sub.status === 'active' && !dbStillEntitled
            
            if (statusMismatch) {
              // ACTIVATION: User is active on Google but not in our DB
              console.log(`[SUBSCRIPTION-CHECKER] 🔄 Activating subscription for user ${sub.user_id}`)
              
              const { error } = await supabase
                .from('user_subscriptions')
                .update({
                  status: desiredStatus,
                  plan_name: 'premium',
                  ...googlePlanFields,
                  expires_at: googleExpiresAt,
                  next_billing_date: googleExpiresAt,
                  auto_renew: googleData.autoRenewing,
                  payment_attempts: 0,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', sub.id)
              
              if (!error) {
                googleSyncStats.activated++
                console.log(`[SUBSCRIPTION-CHECKER] ✅ Activated user ${sub.user_id} until ${googleExpiresAt}`)
              } else {
                googleSyncStats.errors++
              }
            } else if (expiryMismatch && isActiveOnGoogle) {
              // UPDATE: Expiry dates don't match
              console.log(`[SUBSCRIPTION-CHECKER] 📅 Updating expiry for user ${sub.user_id}`)
              
              const { error } = await supabase
                .from('user_subscriptions')
                .update({
                  ...googlePlanFields,
                  expires_at: googleExpiresAt,
                  next_billing_date: googleExpiresAt,
                  auto_renew: googleData.autoRenewing,
                  status: desiredStatus,
                  updated_at: new Date().toISOString(),
                })
                .eq('id', sub.id)
              
              if (!error) {
                googleSyncStats.updated++
              } else {
                googleSyncStats.errors++
              }
            } else if (!isActiveOnGoogle && sub.status === 'active' && dbStillEntitled) {
              // SAFEGUARD: DB shows user still entitled; do not expire.
              console.warn(
                `[SUBSCRIPTION-CHECKER] 🛡️ Skipping Google expiry for user ${sub.user_id} (DB expires_at=${sub.expires_at}, Google says inactive)`
              )
            } else if (shouldBeExpired) {
              // EXPIRY: Google says expired and DB also shows no remaining entitlement
              console.log(`[SUBSCRIPTION-CHECKER] ⏰ Expiring subscription for user ${sub.user_id}`)
              
              const newStatus = sub.auto_renew ? 'payment_failed' : 'expired'
              const { error } = await supabase
                .from('user_subscriptions')
                .update({
                  status: newStatus,
                  plan_name: 'free',
                  updated_at: new Date().toISOString(),
                })
                .eq('id', sub.id)
              
              if (!error) {
                googleSyncStats.updated++
              } else {
                googleSyncStats.errors++
              }
            }
          } catch (err) {
            console.error(`[SUBSCRIPTION-CHECKER] Error syncing user ${sub.user_id}:`, err)
            googleSyncStats.errors++
          }
        }
      }
      
      console.log('[SUBSCRIPTION-CHECKER] Google sync complete:', googleSyncStats)
    }

    // ========== STEP 2B: Sync Apple App Store subscriptions ==========
    // This catches missed webhooks and ensures DB matches Apple's actual state
    let appleSyncStats = { checked: 0, activated: 0, updated: 0, errors: 0 }
    
    if (APPLE_SHARED_SECRET) {
      console.log('[SUBSCRIPTION-CHECKER] Syncing Apple App Store subscriptions...')

      // Only subscriptions with a stored receipt can be re-validated - older
      // rows from before latest_receipt_data existed just fall through to
      // the expiry-date check below, same as before.
      const { data: appleSubs } = await supabase
        .from('user_subscriptions')
        .select('id, user_id, provider_transaction_id, expires_at, status, plan_name, auto_renew, latest_receipt_data')
        .eq('payment_method', 'apple')
        .in('status', ['active', 'cancelled', 'payment_pending', 'expired', 'payment_failed'])

      if (appleSubs && appleSubs.length > 0) {
        console.log(`[SUBSCRIPTION-CHECKER] Found ${appleSubs.length} Apple subscriptions to check`)
        appleSyncStats.checked = appleSubs.length

        for (const sub of appleSubs) {
          try {
            const nowMs = Date.now()
            const dbExpiresAtMs = sub.expires_at ? new Date(sub.expires_at).getTime() : NaN
            const dbHasValidExpiry = Number.isFinite(dbExpiresAtMs)
            const dbStillEntitled = dbHasValidExpiry && dbExpiresAtMs > nowMs
            const isExpiredInDb = dbHasValidExpiry && dbExpiresAtMs < nowMs
            const isActiveInDb = sub.status === 'active'

            if (sub.latest_receipt_data) {
              // Real re-verification against Apple's servers - the same
              // receipt blob can be re-submitted indefinitely and always
              // returns the subscription's current, live status.
              const appleData = await validateAppleReceipt(sub.latest_receipt_data, true)

              if (!appleData) {
                console.log(`[SUBSCRIPTION-CHECKER] Could not verify Apple receipt for user ${sub.user_id}`)
                appleSyncStats.errors++
                continue
              }

              // A refunded latest transaction is not active even while its expires_date is still in the future.
              const isActiveOnApple = !appleData.refunded && appleData.expiryTimeMillis > nowMs
              const appleExpiresAt = new Date(appleData.expiryTimeMillis).toISOString()

              // Refunded (a missed REFUND webhook): end Premium now, exactly as apple-app-store-webhook's REFUND does.
              // The "DB still entitled" safeguard below is for a momentarily stale Apple answer, not for a refund.
              if (appleData.refunded) {
                if (sub.plan_name === 'premium' && ['active', 'cancelled', 'payment_pending'].includes(sub.status)) {
                  console.log(`[SUBSCRIPTION-CHECKER] 💰 Apple transaction refunded - ending Premium for user ${sub.user_id}`)
                  const { error } = await supabase
                    .from('user_subscriptions')
                    .update({ status: 'refunded', plan_name: 'free', auto_renew: false, updated_at: new Date().toISOString() })
                    .eq('id', sub.id)
                  if (!error) appleSyncStats.updated++
                  else appleSyncStats.errors++
                }
                continue
              }
              const desiredStatus = isActiveOnApple
                ? (appleData.autoRenewing ? 'active' : 'cancelled')
                : sub.status

              const statusMismatch = isActiveOnApple && sub.status !== desiredStatus
              const expiryMismatch = isActiveOnApple && dbHasValidExpiry && Math.abs(dbExpiresAtMs - appleData.expiryTimeMillis) > 60000
              const shouldBeExpired = !isActiveOnApple && sub.status === 'active' && !dbStillEntitled

              if (statusMismatch || expiryMismatch) {
                console.log(`[SUBSCRIPTION-CHECKER] 🔄 ${statusMismatch ? 'Activating' : 'Updating expiry for'} Apple subscription for user ${sub.user_id}`)
                const applePlanFields = appleData.productId
                  ? await tierColumnFields(supabase, tierForProduct(appleData.productId), periodForProduct(appleData.productId))
                  : {}
                const { error } = await supabase
                  .from('user_subscriptions')
                  .update({
                    status: desiredStatus,
                    plan_name: 'premium',
                    ...applePlanFields,
                    expires_at: appleExpiresAt,
                    next_billing_date: appleExpiresAt,
                    auto_renew: appleData.autoRenewing,
                    provider_transaction_id: appleData.transactionId,
                    payment_attempts: 0,
                    is_trial: false,
                    updated_at: new Date().toISOString(),
                  })
                  .eq('id', sub.id)

                if (!error) {
                  statusMismatch ? appleSyncStats.activated++ : appleSyncStats.updated++
                } else {
                  appleSyncStats.errors++
                }
              } else if (!isActiveOnApple && sub.status === 'active' && dbStillEntitled) {
                console.warn(`[SUBSCRIPTION-CHECKER] 🛡️ Skipping Apple expiry for user ${sub.user_id} (DB still entitled, Apple says inactive)`)
              } else if (shouldBeExpired) {
                console.log(`[SUBSCRIPTION-CHECKER] ⏰ Expiring Apple subscription for user ${sub.user_id}`)
                const newStatus = sub.auto_renew ? 'payment_failed' : 'expired'
                const { error } = await supabase
                  .from('user_subscriptions')
                  .update({ status: newStatus, plan_name: 'free', updated_at: new Date().toISOString() })
                  .eq('id', sub.id)
                if (!error) appleSyncStats.updated++
                else appleSyncStats.errors++
              }
              continue
            }

            // No stored receipt (row predates latest_receipt_data, or the
            // client never re-validated) - fall back to the old, honest
            // "we can't check, just look at our own expiry" behavior.
            if (isExpiredInDb && isActiveInDb) {
              console.log(`[SUBSCRIPTION-CHECKER] ⏰ Expiring Apple subscription for user ${sub.user_id} (no stored receipt to re-verify)`)
              const newStatus = sub.auto_renew ? 'payment_failed' : 'expired'
              const { error } = await supabase
                .from('user_subscriptions')
                .update({ status: newStatus, plan_name: 'free', updated_at: new Date().toISOString() })
                .eq('id', sub.id)
              if (!error) appleSyncStats.updated++
              else appleSyncStats.errors++
            }
          } catch (err) {
            console.error(`[SUBSCRIPTION-CHECKER] Error syncing Apple user ${sub.user_id}:`, err)
            appleSyncStats.errors++
          }
        }
      }

      console.log('[SUBSCRIPTION-CHECKER] Apple sync complete:', appleSyncStats)
    } else {
      console.log('[SUBSCRIPTION-CHECKER] Skipping Apple sync (no APPLE_SHARED_SECRET)')
    }

    // ========== STEP 2C: Sync Paystack subscriptions ==========
    // Check for Paystack subscriptions that might be stuck
    let paystackSyncStats = { checked: 0, activated: 0, updated: 0, errors: 0 }
    
    console.log('[SUBSCRIPTION-CHECKER] Syncing Paystack subscriptions...')
    
    // Get all Paystack subscriptions that might need syncing. This was
    // missing .eq('payment_method', 'paystack') entirely, so it re-scanned
    // and re-processed every single subscription in the whole table on top
    // of the dedicated Google/Apple loops above - most of the function's
    // runtime (and a real contributor to this call exceeding pg_net's 5s
    // default timeout) was this redundant full-table pass.
    const { data: paystackSubs } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, provider_transaction_id, expires_at, status, plan_name, auto_renew, payment_attempts')
      .eq('payment_method', 'paystack')
    if (paystackSubs && paystackSubs.length > 0) {
      console.log(`[SUBSCRIPTION-CHECKER] Found ${paystackSubs.length} Paystack subscriptions to check`)
      paystackSyncStats.checked = paystackSubs.length
      
      // For Paystack, check based on expiry dates and payment status
      // Paystack relies on webhook notifications and the recurring billing system
      for (const sub of paystackSubs) {
        try {
          const dbExpiresAt = new Date(sub.expires_at).getTime()
          const now = Date.now()
          const isExpiredInDb = dbExpiresAt < now
          const isActiveInDb = sub.status === 'active'
          // Unified cancellation flag: either explicit status='cancelled' or auto_renew=false
          const hasCancellationRequested = sub.status === 'cancelled' || sub.auto_renew === false
          
          // Check for stuck subscriptions (expired but still active)
          // This includes both cancellation_requested=true and old status='cancelled'
          if (isExpiredInDb && isActiveInDb) {
            console.log(`[SUBSCRIPTION-CHECKER] ⏰ Expiring Paystack subscription for user ${sub.user_id}`)
            
            const newStatus = sub.auto_renew && !hasCancellationRequested ? 'payment_failed' : 'expired'
            const { error } = await supabase
              .from('user_subscriptions')
              .update({
                status: newStatus,
                plan_name: 'free',
                updated_at: new Date().toISOString(),
              })
              .eq('id', sub.id)
            
            if (!error) {
              paystackSyncStats.updated++
            } else {
              paystackSyncStats.errors++
            }
          }
          
          // Check for old status='cancelled' that are also expired
          if (sub.status === 'cancelled' && isExpiredInDb) {
            console.log(`[SUBSCRIPTION-CHECKER] ⏰ Migrating old cancelled status for user ${sub.user_id}`)
            
            const { error } = await supabase
              .from('user_subscriptions')
              .update({
                status: 'expired',
                plan_name: 'free',
                updated_at: new Date().toISOString(),
              })
              .eq('id', sub.id)
            
            if (!error) {
              paystackSyncStats.updated++
            } else {
              paystackSyncStats.errors++
            }
          }
          
          // Check for payment_pending that should be activated
          // (webhook might have been missed)
          if (sub.status === 'payment_pending' && !isExpiredInDb && sub.payment_attempts < 3) {
            console.log(`[SUBSCRIPTION-CHECKER] 🔄 Checking payment_pending for user ${sub.user_id}`)
            // For now, just log - in the future, could verify with Paystack API
          }
        } catch (err) {
          console.error(`[SUBSCRIPTION-CHECKER] Error syncing Paystack user ${sub.user_id}:`, err)
          paystackSyncStats.errors++
        }
      }
    }
    
    console.log('[SUBSCRIPTION-CHECKER] Paystack sync complete:', paystackSyncStats)

    // ========== STEP 3: Get stats of what was updated ==========
    const { data: expiredSubscriptions } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, status, plan_name, expires_at, payment_method')
      .in('status', ['expired', 'payment_failed'])
      .gte('updated_at', new Date(Date.now() - 5 * 60000).toISOString())
    
    const expiredCount = expiredSubscriptions?.length || 0
    console.log(`[SUBSCRIPTION-CHECKER] Processed ${expiredCount} expired/failed subscriptions in last 5 min`)

    // ========== STEP 4: Check for subscriptions expiring soon ==========
    const { data: soonToExpire } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, expires_at, payment_method, auto_renew')
      .eq('status', 'active')
      .eq('plan_name', 'premium')
      .not('expires_at', 'is', null)
      .lte('expires_at', new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString())
      .gte('expires_at', new Date().toISOString())

    const soonToExpireCount = soonToExpire?.length || 0
    console.log(`[SUBSCRIPTION-CHECKER] Found ${soonToExpireCount} subscriptions expiring within 24 hours`)
    
    // ========== STEP 5: Fix stuck subscriptions ==========
    const { data: stuckSubscriptions } = await supabase
      .from('user_subscriptions')
      .select('id, user_id, status, plan_name, expires_at, payment_method, auto_renew')
      .eq('status', 'active')
      .eq('plan_name', 'premium')
      .not('expires_at', 'is', null)
      .lt('expires_at', new Date().toISOString())
    
    let stuckFixed = 0
    if (stuckSubscriptions && stuckSubscriptions.length > 0) {
      console.warn(`[SUBSCRIPTION-CHECKER] WARNING: Found ${stuckSubscriptions.length} stuck subscriptions!`)
      
      for (const sub of stuckSubscriptions) {
        const newStatus = sub.auto_renew ? 'payment_failed' : 'expired'
        const { error: updateError } = await supabase
          .from('user_subscriptions')
          .update({
            status: newStatus,
            plan_name: 'free',
            updated_at: new Date().toISOString()
          })
          .eq('id', sub.id)
        
        if (!updateError) {
          stuckFixed++
          console.log(`[SUBSCRIPTION-CHECKER] Fixed stuck subscription ${sub.id} -> ${newStatus}`)
        }
      }
    }
    
    return json(200, {
      message: 'Subscription check completed',
      found_expired: needsProcessingCount,
      processed: expiredCount,
      expiring_soon: soonToExpireCount,
      stuck_fixed: stuckFixed,
      google_sync: googleSyncStats,
      apple_sync: appleSyncStats,
      paystack_sync: paystackSyncStats,
      timestamp: new Date().toISOString()
    })
  } catch (error) {
    console.error('[SUBSCRIPTION-CHECKER] Error:', error)
    return json(500, { error: 'Internal server error', details: String(error) })
  }
})
