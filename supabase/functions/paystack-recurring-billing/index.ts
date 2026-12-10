// Supabase Edge Function: paystack-recurring-billing
// Processes recurring charges for subscriptions using saved authorization codes
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-nocheck
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { getPaystackSecretKey } from '../_shared/paystack-utils.ts'
import { claimPaymentReference, renewalPlanAmountGhs, signWebPlan, webPeriodDays, webPlanSigningKey } from '../_shared/payment-guards.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const EXCHANGE_RATE_API = 'https://api.exchangerate-api.com/v4/latest'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'content-type': 'application/json' },
  })
}

function generateReference(): string {
  return `RC_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`
}

// Get current exchange rate from USD to GHS
async function getExchangeRate(fromCurrency: string, toCurrency: string): Promise<number | null> {
  try {
    if (fromCurrency === toCurrency) {
      return 1
    }

    const response = await fetch(`${EXCHANGE_RATE_API}/${fromCurrency}`)
    if (!response.ok) {
      throw new Error(`Exchange rate API failed: ${response.status}`)
    }

    const data = await response.json()
    const rate = data.rates?.[toCurrency]

    if (!rate) {
      console.error(`[PAYSTACK-RECURRING] Rate not found for ${toCurrency}`)
      return null
    }

    console.log(`[PAYSTACK-RECURRING] Exchange rate: 1 ${fromCurrency} = ${rate} ${toCurrency}`)
    return rate
  } catch (error) {
    console.error('[PAYSTACK-RECURRING] Error fetching exchange rate:', error)
    return null
  }
}

// Get current pricing from admin configuration
async function getCurrentPricing(supabase: any): Promise<{ price: number; currency: string; ghsAmount: number } | null> {
  try {
    const { data, error } = await supabase
      .from('payment_config')
      .select('default_international_price, default_international_currency')
      .order('created_at', { ascending: false })
      .limit(1)
      .single()

    if (error || !data) {
      console.error('[PAYSTACK-RECURRING] Error fetching payment config:', error)
      return null
    }

    const price = data.default_international_price || 5
    const currency = data.default_international_currency || 'USD'

    // Convert to GHS using current exchange rate
    if (currency === 'GHS') {
      return { price, currency, ghsAmount: price }
    }

    const rate = await getExchangeRate(currency, 'GHS')
    if (!rate) {
      // Fallback rates if API fails
      const fallbackRates: Record<string, number> = {
        USD: 16,
        EUR: 17,
        GBP: 20,
      }
      const fallbackRate = fallbackRates[currency] || 16
      const ghsAmount = Math.round(price * fallbackRate)
      console.log(`[PAYSTACK-RECURRING] Using fallback rate: ${price} ${currency} = ${ghsAmount} GHS`)
      return { price, currency, ghsAmount }
    }

    const ghsAmount = Math.round(price * rate)
    console.log(`[PAYSTACK-RECURRING] Current pricing: ${price} ${currency} = ${ghsAmount} GHS`)
    return { price, currency, ghsAmount }
  } catch (error) {
    console.error('[PAYSTACK-RECURRING] Error getting current pricing:', error)
    return null
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders })
  }

  console.log('[PAYSTACK-RECURRING] Starting recurring billing run')

  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    
    // Get the appropriate Paystack secret key based on mode in database
    const PAYSTACK_SECRET_KEY = await getPaystackSecretKey()
    console.log('[PAYSTACK-RECURRING] Paystack key loaded based on app_settings mode')

    // Verify cron secret
    const cronSecret = req.headers.get('x-cron-secret')
    if (cronSecret) {
      const { data: secretRow, error: secretError } = await supabase
        .from('internal_secrets')
        .select('value')
        .eq('key', 'paystack_billing_cron_secret')
        .single()

      if (secretError || !secretRow || secretRow.value !== cronSecret) {
        console.log('[PAYSTACK-RECURRING] Invalid cron secret')
        return json(401, { error: 'Invalid cron secret' })
      }
    } else {
      // If no cron secret, require admin JWT
      const authHeader = req.headers.get('Authorization')
      if (!authHeader) {
        return json(401, { error: 'No authorization' })
      }

      const anonClient = createClient(SUPABASE_URL, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authHeader } },
      })

      const { data: authData, error: authError } = await anonClient.auth.getUser()
      if (authError || !authData?.user) {
        return json(401, { error: 'Unauthorized' })
      }

      const { data: profile } = await supabase
        .from('profiles')
        .select('is_admin')
        .eq('id', authData.user.id)
        .single()

      if (!profile?.is_admin) {
        return json(403, { error: 'Admin access required' })
      }
    }

    // Find all active subscriptions due for renewal (next_billing_date <= now)
    const now = new Date().toISOString()
    
    const { data: dueSubscriptions, error: subError } = await supabase
      .from('user_subscriptions')
      .select('*') // includes tier once the column exists
      .eq('status', 'active')
      .eq('auto_renew', true)
      .eq('payment_method', 'paystack')
      .eq('plan_name', 'premium')
      .not('next_billing_date', 'is', null)
      .lte('next_billing_date', now)

    if (subError) {
      console.error('[PAYSTACK-RECURRING] Error fetching subscriptions:', subError)
      return json(500, { error: 'Failed to fetch subscriptions' })
    }

    console.log(`[PAYSTACK-RECURRING] Found ${dueSubscriptions?.length || 0} subscriptions due for renewal`)

    if (!dueSubscriptions || dueSubscriptions.length === 0) {
      return json(200, { 
        message: 'No subscriptions due',
        processed: 0,
        charged: 0,
        failed: 0
      })
    }

    let processed = 0
    let charged = 0
    let failed = 0

    // Get current pricing once for all subscriptions
    const currentPricing = await getCurrentPricing(supabase)
    if (!currentPricing) {
      console.error('[PAYSTACK-RECURRING] Failed to get current pricing')
      return json(500, { error: 'Failed to fetch current pricing' })
    }

    console.log(`[PAYSTACK-RECURRING] Using current pricing: ${currentPricing.ghsAmount} GHS`)

    for (const sub of dueSubscriptions) {
      processed++
      console.log(`[PAYSTACK-RECURRING] Processing subscription for user ${sub.user_id}`)
      
      // No extra cancellation flag needed: cancelled subscriptions have auto_renew=false and won't be selected above.

      // Get the user's active authorization
      const { data: authData } = await supabase
        .from('paystack_authorizations')
        .select('*')
        .eq('user_id', sub.user_id)
        .eq('status', 'active')
        .order('created_at', { ascending: false })
        .limit(1)
        .single()

      if (!authData) {
        console.log(`[PAYSTACK-RECURRING] No active authorization for user ${sub.user_id}`)
        failed++
        continue
      }

      // Get user email
      const { data: profile } = await supabase
        .from('profiles')
        .select('email')
        .eq('id', sub.user_id)
        .single()

      if (!profile?.email) {
        console.log(`[PAYSTACK-RECURRING] No email for user ${sub.user_id}`)
        failed++
        continue
      }

      const reference = generateReference()

      // Use current pricing instead of saved authorization amount. The member renews on their exact plan: tier (gold/silver)
      // and billing_period (week/month); a row without them (older database, older member) is Silver month.
      const subTier: 'silver' | 'gold' = (sub as { tier?: string }).tier === 'gold' ? 'gold' : 'silver'
      const subPeriod: 'week' | 'month' = (sub as { billing_period?: string }).billing_period === 'week' ? 'week' : 'month'
      // Every plan renews at its own configured price for this member (regional discount included), at the LIVE exchange rate.
      // A plan with no web price, or no live rate right now, is not charged this run (never another plan's price, never a
      // guessed rate); the cron tries again next hour.
      const planAmount = await renewalPlanAmountGhs(supabase, subTier, subPeriod, sub.user_id)
      if (!planAmount) {
        console.warn(`[PAYSTACK-RECURRING] No web price or no live rate for ${subTier}/${subPeriod}, skipping user ${sub.user_id} this run`)
        failed++
        continue
      }
      const chargeAmountGHS = planAmount
      const chargeAmountKobo = chargeAmountGHS * 100 // Convert to kobo (Paystack's smallest unit)

      // IDEMPOTENCY CHECK: Prevent double charges within same billing cycle
      // Check if we already have a successful charge for this user within last 24 hours
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const { data: recentCharges } = await supabase
        .from('paystack_charge_attempts')
        .select('id, status, created_at')
        .eq('user_id', sub.user_id)
        .eq('status', 'success')
        .gte('created_at', twentyFourHoursAgo)
        .limit(1)

      if (recentCharges && recentCharges.length > 0) {
        console.log(`[PAYSTACK-RECURRING] Skipping user ${sub.user_id} - already charged within 24h`)
        continue
      }

      // Create charge attempt record FIRST (for idempotency)
      const { error: attemptError } = await supabase
        .from('paystack_charge_attempts')
        .insert({
          user_id: sub.user_id,
          subscription_id: sub.id,
          reference,
          amount: chargeAmountKobo,
          currency: 'GHS',
          status: 'pending',
        })

      if (attemptError) {
        console.error(`[PAYSTACK-RECURRING] Failed to create charge attempt:`, attemptError)
        failed++
        continue
      }

      // Charge using Paystack charge_authorization API
      try {
        const chargeResponse = await fetch('https://api.paystack.co/transaction/charge_authorization', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${PAYSTACK_SECRET_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            authorization_code: authData.authorization_code,
            email: profile.email,
            amount: chargeAmountKobo, // Use current pricing in kobo
            currency: 'GHS',
            reference,
            metadata: {
              pricing_source: `${currentPricing.price} ${currentPricing.currency} (current admin pricing)`,
              ghs_amount: chargeAmountGHS,
              renewal: true,
              tier: subTier,
              period: subPeriod,
              // lets the webhook (which sees this same charge) trust the plan instead of re-deciding it from the amount
              plan_sig: webPlanSigningKey()
                ? await signWebPlan(webPlanSigningKey(), { userId: sub.user_id, tier: subTier, period: subPeriod, amountMinor: chargeAmountKobo, currency: 'GHS' })
                : null,
            },
          }),
        })

        const chargeData = await chargeResponse.json()
        console.log(`[PAYSTACK-RECURRING] Charge response for ${sub.user_id}:`, chargeData)

        if (chargeData.status && chargeData.data?.status === 'success') {
          // Payment successful. The Paystack webhook (charge.success) fires for
          // this same charge too, so the reference is claimed first: whichever
          // path claims it extends the subscription, the other skips.
          const claim = await claimPaymentReference(supabase, {
            user_id: sub.user_id,
            subscription_id: sub.id,
            amount: chargeAmountGHS, // GHS amount (not kobo)
            currency: 'GHS',
            payment_method: 'paystack',
            transaction_id: reference,
          })

          if (claim.claimed) {
            const nextExpiry = new Date()
            nextExpiry.setDate(nextExpiry.getDate() + webPeriodDays(subPeriod))

            await supabase
              .from('user_subscriptions')
              .update({
                // Ensure renewal always keeps the user on premium
                status: 'active',
                plan_name: 'premium',
                expires_at: nextExpiry.toISOString(),
                next_billing_date: nextExpiry.toISOString(),
                payment_attempts: 0,
                updated_at: new Date().toISOString(),
              })
              .eq('id', sub.id)
          } else {
            console.log(`[PAYSTACK-RECURRING] Reference ${reference} already processed by the webhook, not extending again`)
          }

          await supabase
            .from('paystack_charge_attempts')
            .update({
              status: 'success',
              gateway_response: chargeData.data?.gateway_response || 'Success',
              paystack_response: chargeData,
              updated_at: new Date().toISOString(),
            })
            .eq('reference', reference)

          charged++
          console.log(`[PAYSTACK-RECURRING] Successfully charged user ${sub.user_id}`)
        } else {
          // Payment failed
          const currentAttempts = (sub.payment_attempts || 0) + 1

          await supabase
            .from('user_subscriptions')
            .update({
              payment_attempts: currentAttempts,
              updated_at: new Date().toISOString(),
            })
            .eq('id', sub.id)

          await supabase
            .from('paystack_charge_attempts')
            .update({
              status: 'failed',
              gateway_response: chargeData.data?.gateway_response || chargeData.message || 'Failed',
              paystack_response: chargeData,
              updated_at: new Date().toISOString(),
            })
            .eq('reference', reference)

          // If 3+ failed attempts, cancel subscription
          if (currentAttempts >= 3) {
            console.log(`[PAYSTACK-RECURRING] 3 failed attempts for user ${sub.user_id}, cancelling`)
            await supabase.rpc('handle_payment_failure', {
              p_user_id: sub.user_id,
              p_reason: `Recurring charge failed after ${currentAttempts} attempts: ${chargeData.message || 'Unknown error'}`,
            })

            // Disable the authorization
            await supabase
              .from('paystack_authorizations')
              .update({ status: 'disabled', updated_at: new Date().toISOString() })
              .eq('id', authData.id)
          }

          failed++
          console.log(`[PAYSTACK-RECURRING] Charge failed for user ${sub.user_id}: ${chargeData.message}`)
        }
      } catch (chargeError) {
        console.error(`[PAYSTACK-RECURRING] Exception charging user ${sub.user_id}:`, chargeError)
        
        await supabase
          .from('paystack_charge_attempts')
          .update({
            status: 'failed',
            gateway_response: (chargeError as Error).message,
            updated_at: new Date().toISOString(),
          })
          .eq('reference', reference)

        failed++
      }
    }

    console.log(`[PAYSTACK-RECURRING] Billing run complete: processed=${processed}, charged=${charged}, failed=${failed}`)

    return json(200, {
      message: 'Billing run complete',
      processed,
      charged,
      failed,
    })
  } catch (error) {
    console.error('[PAYSTACK-RECURRING] Fatal error:', error)
    return json(500, { error: 'Server error', details: (error as Error).message })
  }
})
