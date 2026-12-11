import { maybeRequestPaymentIssuePopup } from '@/components/premium/PaymentIssueDialog'
import { allProductIds } from '@/constants/premiumPlans';
import { useEffect, useState, useRef } from 'react'
import { supabase } from '@/integrations/supabase/client'
import { useToast } from '@/hooks/use-toast'
import { Capacitor } from '@capacitor/core'
import { readCachedPremiumStatus, writeCachedPremiumStatus, clearCachedPremiumStatus } from '@/utils/premiumStatusCache'

import { isPastGracePeriod } from '@/utils/subscriptionEntitlement'
import { fetchLatestSubscriptionRow, fetchSubscriptionStatus } from '@/utils/launchPrefetch'
import { onMemberTierChange } from '@/hooks/useGoldMember'
import { onSubscriptionUpdate } from '@/utils/subscriptionUpdates'
interface SubscriptionStatus {
  plan_name: string
  status: string
  expires_at: string | null
  is_active: boolean
  payment_method?: string
}

// Check if we should verify with the native store
const shouldVerifyWithStore = () => {
  return Capacitor.isNativePlatform() && 
         typeof window.CdvPurchase !== 'undefined' && 
         window.CdvPurchase?.store;
}

// Get payment method for current platform
const getExpectedPaymentMethod = (): string | null => {
  if (!Capacitor.isNativePlatform()) return null;
  return Capacitor.getPlatform() === 'android' ? 'google' : 'apple';
}

export function useEnhancedSubscription() {
  const [subscriptionStatus, setSubscriptionStatus] = useState<SubscriptionStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [hasShownExpiredNotification, setHasShownExpiredNotification] = useState(false)
  const hasVerifiedWithStore = useRef(false)
  // paid or not, as this copy of the state knows it right now (read by the live tier listener below)
  const premiumNowRef = useRef<boolean | null>(null)
  const currentUserIdRef = useRef<string | null>(null)
  const { toast } = useToast()

  // Verify subscription with native store (Apple/Google)
  const verifyWithNativeStore = async (userId: string, dbSubscription: any): Promise<boolean> => {
    if (!shouldVerifyWithStore() || hasVerifiedWithStore.current) return true;
    
    try {
      // @ts-ignore
      const { store } = window.CdvPurchase;
      if (!store) return true;
      
      const paymentMethod = getExpectedPaymentMethod();
      if (!paymentMethod) return true;
      
      // Only verify if this subscription was purchased via this platform
      if (dbSubscription?.payment_method !== paymentMethod) {
        return true;
      }

      hasVerifiedWithStore.current = true;
      
      // Check for owned products
      // every plan we sell, on both stores (an Annual subscriber must count as owning their product too)
      const PRODUCT_IDS = [...allProductIds('ios'), ...allProductIds('android')];
      
      let hasActiveStoreSubscription = false;
      
      for (const productId of PRODUCT_IDS) {
        try {
          const product = store.get?.(productId);
          if (product && product.owned) {
            hasActiveStoreSubscription = true;
            break;
          }
        } catch (err) {
          console.warn('[Subscription] Error checking product:', productId, err);
        }
      }
      
      // If DB says premium but store says not owned - subscription may have expired/been cancelled
      if (dbSubscription?.plan_name === 'premium' && dbSubscription?.status === 'active' && !hasActiveStoreSubscription) {
        // Check expiry date as final confirmation
        if (isPastGracePeriod(dbSubscription.expires_at)) {
          await supabase
            .from('user_subscriptions')
            .update({
              status: 'expired',
              plan_name: 'free',
              updated_at: new Date().toISOString()
            })
            .eq('user_id', userId);
          
          return false; // Subscription is no longer valid
        }
      }
      
      // Not past its end date: the member keeps Premium until expires_at (a purchase made a moment ago is often not
      // "owned" in the store's local list yet, and that must never flip a paid member back to Free).
      return true;
    } catch (error) {
      console.error('[Subscription] Store verification error:', error);
      return true; // Don't block on verification errors
    }
  }

  // fresh=false (mount, the 5-minute timer, token refresh): shares the answer other screens just asked for (see
  // utils/launchPrefetch.ts). refetch() - after a purchase, from the upgrade page - always asks the server again.
  const checkSubscription = async (fresh = false) => {
    try {
      // The stored session is enough to know whose plan to read (the reads below are checked by the server with
      // the same token); getUser() was one extra network round trip per screen using this hook.
      const { data: { session } } = await supabase.auth.getSession()
      const user = session?.user ?? null
      currentUserIdRef.current = user?.id ?? null
      if (!user) {
        setSubscriptionStatus({
          plan_name: 'free',
          status: 'active',
          expires_at: null,
          is_active: false,
          payment_method: undefined
        })
        setLoading(false)
        return
      }

      // Optimistically restore the last *confirmed* premium answer for this
      // device so subscribers don't see the non-premium state flash while
      // the lookups below are still in flight. Overwritten by the real
      // result a moment later; only a cached `true` is ever trusted.
      if (readCachedPremiumStatus(user.id) === true) {
        setSubscriptionStatus((prev) => prev ?? {
          plan_name: 'premium',
          status: 'active',
          expires_at: null,
          is_active: true,
          payment_method: undefined
        })
      }


      // First, quickly check user_subscriptions table for immediate feedback
      const { data: quickCheck } = await fetchLatestSubscriptionRow(user.id, { fresh })

      // Set loading to false immediately to show UI faster
      setLoading(false)

      if (quickCheck && quickCheck.plan_name === 'premium') {
        // Check if subscription has actually expired (regardless of status)
        // Users should keep access until expires_at date, even if cancelled.
        // Grace period matters here specifically: a renewal webhook landing
        // even a few seconds after expires_at shouldn't cost the user a
        // visible block in the meantime.
        const isExpired = isPastGracePeriod(quickCheck.expires_at)
        
        if (isExpired) {
          // Subscription has expired - update the database and set to free
          await supabase
            .from('user_subscriptions')
            .update({
              status: 'expired',
              plan_name: 'free',
              updated_at: new Date().toISOString()
            })
            .eq('user_id', user.id)

          setSubscriptionStatus({
            plan_name: 'free',
            status: 'expired',
            expires_at: quickCheck.expires_at,
            is_active: false,
            payment_method: quickCheck.payment_method
          })
          // Just moved off premium - drop the cached "premium" answer so
          // nothing on this device optimistically re-shows it again.
          clearCachedPremiumStatus(user.id)
        } else {
          // Not expired yet - user keeps premium access even if cancelled
          // Verify with native store if on mobile AND status is active
          const shouldVerifyStore = quickCheck.status === 'active';
          const storeValid = shouldVerifyStore ? await verifyWithNativeStore(user.id, quickCheck) : true;
          
          if (!storeValid) {
            // Store says subscription is not valid
            setSubscriptionStatus({
              plan_name: 'free',
              status: 'expired',
              expires_at: quickCheck.expires_at,
              is_active: false,
              payment_method: quickCheck.payment_method
            })
            clearCachedPremiumStatus(user.id)
          } else {
            // Premium access active until expires_at (even if cancelled)
            setSubscriptionStatus({
              plan_name: quickCheck.plan_name,
              status: quickCheck.status, // Can be 'active' or 'cancelled'
              expires_at: quickCheck.expires_at,
              is_active: true, // Access remains active until expiration
              payment_method: quickCheck.payment_method
            })
          }
        }
      } else {
        // Set to free immediately if no active premium found
        setSubscriptionStatus({
          plan_name: 'free',
          status: 'active',
          expires_at: null,
          is_active: false,
          payment_method: undefined
        })
      }

      // Now do the comprehensive check with the database function for accuracy
      const { data: statusData, error } = await fetchSubscriptionStatus(user.id, { fresh })
      const data = statusData as SubscriptionStatus[] | null

      if (error) {
        console.error('Subscription check failed:', error)
        // Keep the quick check result if comprehensive check fails
      } else if (Array.isArray(data) && data.length > 0) {
        const status = data[0]
        // Update with the comprehensive result
        setSubscriptionStatus(status)
        // A failed store renewal (billing retry) deserves one clear heads-up; the popup coordinator decides when.
        maybeRequestPaymentIssuePopup(status)
        // Confirmed answer - remember it for the optimistic seed above, or
        // drop it entirely the moment it's no longer premium.
        const isPremiumNow = status.plan_name === 'premium' && !!status.is_active
        if (isPremiumNow) {
          writeCachedPremiumStatus(user.id, true)
        } else {
          clearCachedPremiumStatus(user.id)
        }
      } else {
        // Comprehensive check found no subscription, confirm free status
        // (but don't change if quick check already set premium - avoid flicker)
        if (subscriptionStatus?.plan_name !== 'premium' || !subscriptionStatus?.is_active) {
          setSubscriptionStatus({
            plan_name: 'free',
            status: 'active',
            expires_at: null,
            is_active: false,
            payment_method: undefined
          })
          clearCachedPremiumStatus(user.id)
        }
      }
    } catch (error) {
      console.error('Subscription check failed:', error)
      // Keep existing status or set to free if none exists
      if (!subscriptionStatus) {
        setSubscriptionStatus({
          plan_name: 'free',
          status: 'active',
          expires_at: null,
          is_active: false,
          payment_method: undefined
        })
      }
    }
  }

  useEffect(() => {
    checkSubscription()
    const offPurchase = onSubscriptionUpdate(({ userId, subscription }) => {
      if (userId !== currentUserIdRef.current) return;
      premiumNowRef.current = true;
      setSubscriptionStatus({ ...subscription, is_active: true, payment_method: subscription.payment_method ?? undefined });
      setLoading(false);
    });
    
    // Recheck subscription status every 5 minutes
    const interval = setInterval(() => { void checkSubscription() }, 5 * 60 * 1000)
    
    // Every screen has its own copy of this state (MainApp, the plans page, the reminder pop-up...), and only the shared member
    // tier listens to the live subscription changes. When it says paid/free differently from this copy (bought or renewed on
    // another phone, a plan that ended), read the plan again so this screen follows within a moment instead of in 5 minutes.
    const offTier = onMemberTierChange((tier) => {
      if (!tier.loaded) return
      if (tier.premium !== premiumNowRef.current) void checkSubscription(true)
    })

    // Also listen for auth state changes
    const { data: { subscription: authSubscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        hasVerifiedWithStore.current = false; // Reset store verification flag on login
        checkSubscription()
      } else if (event === 'SIGNED_OUT') {
        hasVerifiedWithStore.current = false;
        setSubscriptionStatus({
          plan_name: 'free',
          status: 'active',
          expires_at: null,
          is_active: false,
          payment_method: undefined
        })
        setLoading(false)
      }
    })

    return () => {
      clearInterval(interval)
      offTier()
      offPurchase()
      authSubscription.unsubscribe()
    }
  }, [toast])

  useEffect(() => {
    premiumNowRef.current = subscriptionStatus ? subscriptionStatus.plan_name === 'premium' && !!subscriptionStatus.is_active : null
  }, [subscriptionStatus])

  return {
    subscriptionStatus,
    isActive: subscriptionStatus?.is_active || false,
    isPremium: subscriptionStatus?.plan_name === 'premium' && subscriptionStatus?.is_active,
    loading,
    refetch: () => checkSubscription(true)
  }
}
