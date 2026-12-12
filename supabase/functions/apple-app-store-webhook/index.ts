// Supabase Edge Function: apple-app-store-webhook
// Receives App Store Server Notifications V2 for subscription events and
// keeps user_subscriptions in sync with what Apple is actually doing -
// most importantly, extending expires_at on DID_RENEW so a subscriber who
// doesn't cancel during their free trial (or a paid period) stays premium
// once Apple auto-renews and charges them, instead of getting silently
// downgraded to free by get_current_subscription_status the moment the
// *original* expires_at passes.
//
// Docs: https://developer.apple.com/documentation/appstoreservernotifications
//
// IMPORTANT: Apple retired the old V1 notification format (plain JSON body
// with a `notification_type` field) years ago. What Apple actually POSTs
// today is V2: a single `{ "signedPayload": "<JWS>" }` body, where that JWS
// - and the nested signedTransactionInfo/signedRenewalInfo JWS strings
// inside it - are cryptographically signed and must be verified against
// Apple's real root certificate before being trusted. See
// ../_shared/apple-jws-verify.ts for that verification.

import { amountForProduct, planPricesFromConfig, periodForProduct, periodDays, tierForProduct } from '../_shared/premium-plans.ts'
import { tierColumnFields } from '../_shared/tier-column.ts'
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { verifyAppleSignedPayload } from '../_shared/apple-jws-verify.ts'
import { appleNotificationRejection } from '../_shared/apple-notification-guards.ts'
import { markNotificationProcessed, wasNotificationProcessed } from '../_shared/notification-log.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
// The app this webhook is for (notifications for any other bundle are ignored) and, optionally, the one environment to accept
// ('Production' once Sandbox testing is over; unset accepts both).
const APPLE_BUNDLE_ID = Deno.env.get('APPLE_BUNDLE_ID') || 'com.driplove.dating'
const APPLE_ALLOWED_ENVIRONMENT = Deno.env.get('APPLE_WEBHOOK_ENVIRONMENT') || null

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

// A notification is about ONE Apple subscription. The member's row keeps the old Apple ids after they move to Google (or to a
// different Apple subscription), so a write must only touch the row while it still IS this Apple subscription.
const thisAppleSubscription = (originalTransactionId: string) =>
  `original_transaction_id.eq.${originalTransactionId},provider_transaction_id.eq.${originalTransactionId}`

interface ResponseBodyV2DecodedPayload {
  notificationType: string
  subtype?: string
  notificationUUID?: string
  data?: {
    appAppleId?: number
    bundleId?: string
    environment?: 'Sandbox' | 'Production'
    signedTransactionInfo?: string
    signedRenewalInfo?: string
  }
}

interface JWSTransactionDecodedPayload {
  transactionId: string
  originalTransactionId: string
  productId: string
  bundleId?: string
  purchaseDate?: number
  expiresDate?: number
  environment?: 'Sandbox' | 'Production'
  transactionReason?: 'PURCHASE' | 'RENEWAL'
  // The UUID the app attached at purchase time: src/iap.ts buyPlan sets store.applicationUsername to the signed-in
  // user's id (a UUID), which StoreKit returns here as appAccountToken. Empty for purchases made before that.
  appAccountToken?: string
  // 1 = introductory offer (free trial / intro price), 2 = promotional, 3 = offer code, 4 = win-back.
  offerType?: number
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface JWSRenewalInfoDecodedPayload {
  originalTransactionId: string
  autoRenewProductId?: string
  autoRenewStatus?: number // 0 = off, 1 = on
  // Present when Apple has put a failed renewal into Billing Grace Period -
  // the real date access should be kept until, while Apple keeps retrying
  // the charge. DID_FAIL_TO_RENEW used to just log and do nothing with
  // this, leaving expires_at at its original (already-passed-or-passing)
  // value, so a subscriber Apple was still actively retrying for could get
  // cut off by our own expiry check well before Apple's own grace period
  // ended.
  gracePeriodExpiresDate?: number
}

// deno-lint-ignore no-explicit-any
async function recordPaymentAndCommission(
  supabase: any,
  userId: string,
  transactionId: string,
  productId?: string,
) {
  try {
    // One Apple transaction is recorded once: iap-receipt-validator records the same transaction as iap_<id>
    // (in-app purchase / resubscribe validated by the app), this webhook as apple_<id>. Skip when either exists.
    const { data: alreadyRecorded } = await supabase
      .from('subscription_payments')
      .select('id')
      .in('transaction_id', [`apple_${transactionId}`, `iap_${transactionId}`])
      .limit(1)
    if (Array.isArray(alreadyRecorded) && alreadyRecorded.length > 0) {
      console.log('[APPLE-WEBHOOK] Payment for this transaction already recorded, skipping:', transactionId)
      return
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('country_code')
      .eq('id', userId)
      .single()

    const userCountry = (profile as { country_code?: string } | null)?.country_code || 'GH'

    const { data: paymentConfig } = await supabase
      .from('payment_config')
      .select('premium_price_monthly, currency, country_prices, default_international_price, gold_price, silver_week_price, gold_week_price')
      .single()

    const config = paymentConfig as { premium_price_monthly?: number; currency?: string; country_prices?: unknown } | null
    let paymentAmount = config?.premium_price_monthly || 56
    let paymentCurrency = config?.currency || 'GHS'

    if (config?.country_prices && typeof config.country_prices === 'object') {
      const countryPrices = config.country_prices as Record<string, { price: number; currency: string }>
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
        payment_method: 'apple',
        transaction_id: `apple_${transactionId}`,
      })
      .select('id')
      .single()

    if (!paymentError && (paymentRecord as { id?: string } | null)?.id) {
      await supabase.rpc('process_referral_commission', {
        p_user_id: userId,
        p_payment_amount: amountForProduct(paymentAmount, productId, planPricesFromConfig(paymentConfig as Record<string, unknown> | null)),
        p_payment_id: (paymentRecord as { id: string }).id,
      })
    }
  } catch (err) {
    console.error('[APPLE-WEBHOOK] Payment/commission recording failed:', err)
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  try {
    console.log('[APPLE-WEBHOOK] 🍎 Received App Store Server Notification')

    const supabase = createClient(SUPABASE_URL ?? '', SUPABASE_SERVICE_ROLE_KEY ?? '')
    const body = await req.json()

    const signedPayload = body?.signedPayload
    if (!signedPayload || typeof signedPayload !== 'string') {
      console.warn('[APPLE-WEBHOOK] No signedPayload in request body - not a valid V2 notification')
      return json(200, { message: 'No signedPayload, acknowledged' })
    }

    // 1) Verify + decode the outer notification envelope.
    let outer: ResponseBodyV2DecodedPayload
    try {
      outer = await verifyAppleSignedPayload<ResponseBodyV2DecodedPayload>(signedPayload)
    } catch (err) {
      console.error('[APPLE-WEBHOOK] ❌ signedPayload failed signature verification:', err)
      // Acknowledge with 200 anyway - Apple retries on non-2xx, and a forged
      // or malformed payload will never pass verification no matter how
      // many times it's retried. Returning an error status here would just
      // make Apple hammer this endpoint pointlessly.
      return json(200, { message: 'Signature verification failed, acknowledged' })
    }

    const notificationType = outer.notificationType
    const subtype = outer.subtype
    console.log('[APPLE-WEBHOOK] Notification type:', notificationType, 'subtype:', subtype)

    if (notificationType === 'TEST') {
      console.log('[APPLE-WEBHOOK] ✅ Test notification received and verified successfully')
      return json(200, { message: 'Test notification acknowledged' })
    }

    if (!outer.data?.signedTransactionInfo) {
      console.warn('[APPLE-WEBHOOK] No signedTransactionInfo in notification data')
      return json(200, { message: 'No transaction info' })
    }

    // The same notification twice changes nothing: Apple redelivers on any non-2xx (and sometimes anyway).
    if (await wasNotificationProcessed(supabase, 'apple', outer.notificationUUID)) {
      console.log('[APPLE-WEBHOOK] Notification already processed, skipping:', outer.notificationUUID)
      return json(200, { message: 'Duplicate notification, already processed' })
    }

    // 2) Verify + decode the nested transaction (and renewal, if present) info.
    // These are separately-signed JWS strings, not just base64 JSON, so they
    // go through the same real verification as the outer envelope. One that fails is as forged as a bad envelope: it is
    // acknowledged and ignored (a retry can never make it valid).
    let transactionInfo: JWSTransactionDecodedPayload
    let renewalInfo: JWSRenewalInfoDecodedPayload | null
    try {
      transactionInfo = await verifyAppleSignedPayload<JWSTransactionDecodedPayload>(outer.data.signedTransactionInfo)
      renewalInfo = outer.data.signedRenewalInfo
        ? await verifyAppleSignedPayload<JWSRenewalInfoDecodedPayload>(outer.data.signedRenewalInfo)
        : null
    } catch (err) {
      console.error('[APPLE-WEBHOOK] ❌ nested transaction/renewal info failed signature verification:', err)
      return json(200, { message: 'Signature verification failed, acknowledged' })
    }

    // Verified is not the same as ours: it must be for this app, and its environment must be consistent.
    const rejection = appleNotificationRejection(outer, transactionInfo, APPLE_BUNDLE_ID, APPLE_ALLOWED_ENVIRONMENT)
    if (rejection) {
      console.warn('[APPLE-WEBHOOK] Notification ignored:', rejection)
      return json(200, { message: 'Notification not for this app or environment, acknowledged' })
    }

    const originalTransactionId = transactionInfo.originalTransactionId
    const transactionId = transactionInfo.transactionId
    const productId = transactionInfo.productId
    const expiresDateMs = transactionInfo.expiresDate

    console.log('[APPLE-WEBHOOK] Transaction:', {
      originalTransactionId,
      transactionId,
      productId,
      expires: expiresDateMs ? new Date(expiresDateMs).toISOString() : 'none',
    })

    if (!originalTransactionId) {
      console.warn('[APPLE-WEBHOOK] No originalTransactionId in transaction info')
      return json(200, { message: 'No originalTransactionId' })
    }

    // 3) Find the user this subscription belongs to. originalTransactionId
    // is stable across every renewal of a given subscription (transactionId
    // changes each time) - matching only on the old transactionId is why the
    // previous (V1-format) webhook never found the right row on renewal.
    const { data: existingSub, error: findError } = await supabase
      .from('user_subscriptions')
      .select('user_id')
      .or(`original_transaction_id.eq.${originalTransactionId},provider_transaction_id.eq.${originalTransactionId}`)
      .maybeSingle()

    if (findError) {
      console.error('[APPLE-WEBHOOK] Error finding subscription:', findError)
      return json(200, { message: 'Lookup failed, acknowledged' })
    }

    let userId: string | undefined = existingSub?.user_id
    // A brand-new subscription (SUBSCRIBED) has no row yet until the app's validator call lands - and never gets one
    // if the app closed / lost network right after paying. The app attaches the member's user id as appAccountToken
    // (see src/iap.ts buyPlan), so use it to find the member. Purchases made before that carry no token: skipped.
    let foundViaAccountToken = false
    if (!userId && notificationType === 'SUBSCRIBED') {
      const token = transactionInfo.appAccountToken
      if (token && UUID_RE.test(token)) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('id')
          .eq('id', token.toLowerCase())
          .maybeSingle()
        if (profile?.id) {
          userId = profile.id as string
          foundViaAccountToken = true
          console.log('[APPLE-WEBHOOK] User found via appAccountToken:', userId)
        }
      }
    }

    if (!userId) {
      console.warn('[APPLE-WEBHOOK] No user found for originalTransactionId:', originalTransactionId)
      return json(200, { message: 'No user found' })
    }

    const response = await (async (): Promise<Response> => {
    switch (notificationType) {
      case 'SUBSCRIBED':
      case 'DID_RENEW':
      case 'OFFER_REDEEMED': {
        console.log(`[APPLE-WEBHOOK] ✅ Activating/extending subscription for user ${userId}`)

        const expiresAt = expiresDateMs
          ? new Date(expiresDateMs)
          : new Date(Date.now() + periodDays(periodForProduct(productId)) * 24 * 60 * 60 * 1000)

        // SUBSCRIBED with subtype INITIAL_BUY is the very first purchase,
        // which the client already flagged as trial-or-not via
        // iap-receipt-validator right after purchase completed - don't
        // clobber that here. DID_RENEW (including the real post-trial
        // conversion) and OFFER_REDEEMED always represent a genuine charge,
        // so is_trial is cleared unconditionally for those.
        const isInitialBuy = notificationType === 'SUBSCRIBED' && subtype === 'INITIAL_BUY'
        // Found via appAccountToken = the app's validator has not written this purchase (yet): this notification is
        // the first record of it, so it sets the trial flag itself (introductory offer = trial, same rule as the
        // validator) and records a paid INITIAL_BUY (the payment-row check stops a double record if the validator
        // lands later).
        const isIntroOffer = transactionInfo.offerType === 1

        const subscriptionFields = {
          plan_name: 'premium',
          ...(await tierColumnFields(supabase, tierForProduct(productId), periodForProduct(productId))),
          status: 'active',
          expires_at: expiresAt.toISOString(),
          next_billing_date: expiresAt.toISOString(),
          provider_transaction_id: transactionId,
          original_transaction_id: originalTransactionId,
          auto_renew: renewalInfo?.autoRenewStatus !== 0,
          payment_method: 'apple',
          payment_attempts: 0,
          updated_at: new Date().toISOString(),
          ...(foundViaAccountToken
            ? { is_trial: isIntroOffer }
            : isInitialBuy ? {} : { is_trial: false }),
        }

        // The member may have no user_subscriptions row at all yet when found via appAccountToken.
        const { error: updateError } = foundViaAccountToken
          ? await supabase
            .from('user_subscriptions')
            .upsert({ user_id: userId, starts_at: new Date().toISOString(), ...subscriptionFields }, { onConflict: 'user_id' })
          : await supabase
            .from('user_subscriptions')
            .update(subscriptionFields)
            .eq('user_id', userId)

        if (updateError) {
          // prevent_shared_iap_subscription: this Apple subscription is already live on a different account. That
          // never changes on a retry, so acknowledge instead of making Apple redeliver it.
          if (updateError.message?.includes('IAP_SUBSCRIPTION_ALREADY_LINKED')) {
            console.warn('[APPLE-WEBHOOK] Subscription already linked to a different account, not applied to:', userId)
            return json(200, { message: 'Already linked to another account' })
          }
          console.error('[APPLE-WEBHOOK] Error updating subscription:', updateError)
          return json(500, { error: 'Update failed' })
        }

        console.log(`[APPLE-WEBHOOK] ✅ Subscription active until ${expiresAt.toISOString()}`)

        // Record payment + commission for actual charges only - recording the
        // INITIAL_BUY transaction again here would double-commission it.
        if (!isInitialBuy || (foundViaAccountToken && !isIntroOffer)) {
          await recordPaymentAndCommission(supabase, userId, transactionId, productId)
        }

        return json(200, { message: 'Subscription activated', user_id: userId })
      }

      case 'DID_CHANGE_RENEWAL_PREF': {
        // UPGRADE (e.g. Silver -> Gold) takes effect immediately with a new transaction and billing period: apply the
        // new product's tier/period and expiry now. DOWNGRADE (or an empty subtype = the member reverted a pending
        // downgrade) only changes what renews next - DID_RENEW applies that product when it actually renews.
        if (subtype !== 'UPGRADE') {
          console.log(`[APPLE-WEBHOOK] Renewal preference changed for user ${userId} (subtype: ${subtype || 'none'}, next product: ${renewalInfo?.autoRenewProductId ?? 'unknown'}) - applied at renewal`)
          return json(200, { message: 'Renewal preference noted', user_id: userId })
        }

        console.log(`[APPLE-WEBHOOK] ⬆️ Upgrade to ${productId} for user ${userId}`)
        const { error: updateError } = await supabase
          .from('user_subscriptions')
          .update({
            plan_name: 'premium',
            ...(await tierColumnFields(supabase, tierForProduct(productId), periodForProduct(productId))),
            status: renewalInfo?.autoRenewStatus === 0 ? 'cancelled' : 'active',
            ...(expiresDateMs
              ? { expires_at: new Date(expiresDateMs).toISOString(), next_billing_date: new Date(expiresDateMs).toISOString() }
              : {}),
            provider_transaction_id: transactionId,
            original_transaction_id: originalTransactionId,
            auto_renew: renewalInfo?.autoRenewStatus !== 0,
            payment_method: 'apple',
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', userId)

        if (updateError) {
          console.error('[APPLE-WEBHOOK] Error applying upgrade:', updateError)
          return json(500, { error: 'Update failed' })
        }

        return json(200, { message: 'Upgrade applied', user_id: userId })
      }

      case 'DID_CHANGE_RENEWAL_STATUS': {
        const autoRenewOn = subtype === 'AUTO_RENEW_ENABLED' || renewalInfo?.autoRenewStatus === 1
        console.log(`[APPLE-WEBHOOK] ${autoRenewOn ? '🔄 Auto-renew re-enabled' : '⚠️ Auto-renew disabled (cancellation)'} for user ${userId}`)

        const { error: updateError } = await supabase
          .from('user_subscriptions')
          .update({
            // Cancellation: stop auto-renew but keep access until expires_at
            // (the frontend and get_current_subscription_status both already
            // treat 'cancelled' as still-premium-until-expiry).
            status: autoRenewOn ? 'active' : 'cancelled',
            auto_renew: autoRenewOn,
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', userId)
          .eq('payment_method', 'apple')
          .or(thisAppleSubscription(originalTransactionId))

        if (updateError) {
          console.error('[APPLE-WEBHOOK] Error updating renewal status:', updateError)
          return json(500, { error: 'Update failed' }) // let Apple deliver it again
        }

        return json(200, { message: 'Renewal status updated', user_id: userId })
      }

      case 'DID_FAIL_TO_RENEW': {
        console.log(`[APPLE-WEBHOOK] ⚠️ Renewal billing issue for user ${userId} (subtype: ${subtype})`)

        // Apple only puts this into Billing Grace Period when App Store
        // Connect has one configured, in which case gracePeriodExpiresDate
        // is the real date access should be kept until while Apple keeps
        // retrying the charge. No grace period configured -> no date -> do
        // nothing here, same as before (wait for GRACE_PERIOD_EXPIRED/EXPIRED).
        const gracePeriodEndMs = renewalInfo?.gracePeriodExpiresDate
        if (gracePeriodEndMs && gracePeriodEndMs > Date.now()) {
          const graceExpiresAt = new Date(gracePeriodEndMs)
          const { error: graceError } = await supabase
            .from('user_subscriptions')
            .update({
              // payment_pending, not 'active': mirrors google-play-webhook's
              // ON_HOLD/IN_GRACE_PERIOD handling of the identical situation -
              // both need get_current_subscription_status to treat this as
              // still-entitled-until-expires_at, same as active/cancelled.
              status: 'payment_pending',
              plan_name: 'premium',
              expires_at: graceExpiresAt.toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('user_id', userId)

          if (graceError) {
            console.error('[APPLE-WEBHOOK] Error extending grace period:', graceError)
            return json(500, { error: 'Update failed' }) // let Apple deliver it again
          } else {
            console.log(`[APPLE-WEBHOOK] 🕒 Grace period active for user ${userId} until ${graceExpiresAt.toISOString()}`)
          }
        }

        return json(200, { message: 'Renewal failure noted', user_id: userId })
      }

      case 'GRACE_PERIOD_EXPIRED':
      case 'EXPIRED': {
        console.log(`[APPLE-WEBHOOK] ❌ Subscription expired for user ${userId}`)
        // Ends THIS subscription now (the sweep below only gets to it 30+ minutes after its end date). Only when the row still
        // carries this Apple subscription and its end date has passed: a renewal that already landed is never undone.
        const { error: expireError } = await supabase
          .from('user_subscriptions')
          .update({
            status: notificationType === 'GRACE_PERIOD_EXPIRED' ? 'payment_failed' : 'expired',
            plan_name: 'free',
            auto_renew: false,
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', userId)
          .eq('payment_method', 'apple')
          .or(thisAppleSubscription(originalTransactionId))
          .lte('expires_at', new Date().toISOString())
        if (expireError) {
          console.error('[APPLE-WEBHOOK] Error ending expired subscription:', expireError)
          return json(500, { error: 'Update failed' })
        }
        await supabase.rpc('handle_subscription_expiry')
        return json(200, { message: 'Subscription expired', user_id: userId })
      }

      case 'REFUND':
      case 'REVOKE': {
        console.log(`[APPLE-WEBHOOK] 💰 Refund/revoke for user ${userId}`)

        const { error: updateError } = await supabase
          .from('user_subscriptions')
          .update({
            status: 'refunded',
            plan_name: 'free',
            auto_renew: false,
            updated_at: new Date().toISOString(),
          })
          .eq('user_id', userId)
          .eq('payment_method', 'apple')
          .or(thisAppleSubscription(originalTransactionId))

        if (updateError) {
          console.error('[APPLE-WEBHOOK] Error processing refund:', updateError)
          // a refund must never be lost: let Apple deliver it again
          return json(500, { error: 'Update failed' })
        }

        return json(200, { message: 'Refund processed', user_id: userId })
      }

      default:
        console.log(`[APPLE-WEBHOOK] Unhandled notification type: ${notificationType} (subtype: ${subtype})`)
        return json(200, { message: 'Notification acknowledged' })
    }
    })()

    // Applied (or deliberately ignored): remember it, so a redelivery is skipped. A failure (5xx) is NOT remembered, so Apple's retry runs.
    if (response.status === 200) await markNotificationProcessed(supabase, 'apple', outer.notificationUUID)
    return response
  } catch (err) {
    console.error('[APPLE-WEBHOOK] 💥 Error:', err)
    return json(500, { error: 'Internal error', details: String(err) })
  }
})
