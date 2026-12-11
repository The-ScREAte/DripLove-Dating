
import { COMPANY } from '@/components/legal/legalInfo';
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AlertCircle, ArrowLeft } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import HoppingLogo from '@/components/HoppingLogo';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import { readExpectedPlan, syncAppToNewPlan, waitForPremiumActivation } from '@/utils/premiumActivation';
import { PremiumUnlockedView } from '@/components/premium/PremiumUnlockedView';
import type { BoughtTier } from '@/components/premium/unlockedFeatures';

type Bought = BoughtTier;

// Single source of truth for entitlement (grace period, cancelled-until-expiry, payment_pending).
const isPremiumActive = isEntitledToPremium;

// Clear any IAP redirect flags to prevent loops
function clearIapRedirectFlags() {
  try {
    // Clear Google IAP flags
    if (typeof window !== 'undefined') {
      (window as any).googleIapRedirecting = false;
      (window as any).googleIapValidationInProgress = false;
      (window as any).googleIapPurchaseInitiated = false;
      // Clear Apple IAP flags
      (window as any).iapPurchaseInitiated = false;
    }
    // Clear localStorage pending flags
    localStorage.removeItem('driplove_google_iap_pending');
    localStorage.removeItem('driplove_google_iap_pending_ts');
    localStorage.removeItem('driplove_iap_user_id');
  } catch {
    // Ignore errors
  }
}

// Clear payment completed flag when leaving the success page
function clearPaymentCompletedFlag() {
  try {
    localStorage.removeItem('driplove_google_iap_completed');
    localStorage.removeItem('driplove_google_iap_completed_ts');
    localStorage.removeItem('driplove_iap_completed');
    localStorage.removeItem('driplove_iap_completed_ts');
    localStorage.removeItem('driplove_iap_expected_plan');
  } catch {
    // Ignore errors
  }
}

const PaymentSuccess: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const [upgrading, setUpgrading] = useState(false);
  const [upgradeSuccess, setUpgradeSuccess] = useState(false);
  const [bought, setBought] = useState<Bought>('silver');
  const [error, setError] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [redirectTimer, setRedirectTimer] = useState<ReturnType<typeof setTimeout> | null>(null);
  const [redirectCountdown, setRedirectCountdown] = useState<number | null>(null);

  // Clear IAP flags on mount to prevent redirect loops
  useEffect(() => {
    clearIapRedirectFlags();
  }, []);

  const getErrorMessage = (err: unknown): string | undefined => {
    if (err instanceof Error) return err.message
    if (typeof err !== 'object' || !err) return undefined
    if (!('message' in err)) return undefined
    const msg = (err as { message?: unknown }).message
    return typeof msg === 'string' ? msg : undefined
  }

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (redirectTimer) {
        clearTimeout(redirectTimer);
      }
    };
  }, [redirectTimer]);

  // Check authentication first
  useEffect(() => {
    const checkAuth = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.user) {
        // NOTE: There is no dedicated /auth route in this app (auth runs on '/').
        // If the user completes payment while their session expires, the webhook should still
        // activate premium server-side. We just need the user to log back in to see it.
        setIsAuthenticated(false);
        setIsLoading(false);
        setError("You were signed out while paying. Sign in again to see your Premium. If you paid, it will switch on by itself within a few minutes.");
        return;
      }
      setIsAuthenticated(true);
      setIsLoading(false);
    };
    
    checkAuth();
  }, [navigate, toast]);

  useEffect(() => {
    // Only proceed if authenticated
    if (!isAuthenticated) return;

    // Check for payment status in query params
    // Note: Some Paystack callback implementations may not append params with '&' when callback_url already
    // contains a query string. To be resilient, we also regex-scan the raw query.
    const params = new URLSearchParams(location.search);
    const rawQuery = location.search || '';
    const findFromRaw = (key: string): string | null => {
      const match = rawQuery.match(new RegExp(`[?&]${key}=([^&]+)`, 'i'));
      return match?.[1] ? decodeURIComponent(match[1]) : null;
    };

    const statusRaw = (params.get('status') || findFromRaw('status') || '').toLowerCase();
    // Normalize status (Paystack may return 'success' or 'successful')
    const status = statusRaw === 'success' ? 'successful' : statusRaw;
    const tx_ref = params.get('tx_ref') || findFromRaw('tx_ref');
    const transaction_id = params.get('transaction_id') || findFromRaw('transaction_id');
    const reference =
      params.get('reference') ||
      params.get('trxref') ||
      params.get('txref') ||
      params.get('tx_ref') ||
      findFromRaw('reference') ||
      findFromRaw('trxref') ||
      findFromRaw('txref');
    // Use transaction_id first, then reference - Paystack redirect uses reference
    const txnId = transaction_id || reference || null;

    // payment_type may be missing on web callback; fall back to localStorage from payment initiation.
    let payment_type = params.get('payment_type') || findFromRaw('payment_type') || '';
    if (!payment_type) {
      try {
        payment_type = window.localStorage.getItem('driplove_last_payment_type') || '';
      } catch {
        // ignore
      }
    }
    if (!payment_type) payment_type = 'subscription';

    // If Paystack returns without query params (common production issue), fall back to the reference
    // we stored during initialization. Only trust it if it's recent.
    let fallbackReference: string | null = null;
    try {
      const storedRef = window.localStorage.getItem('driplove_last_paystack_reference');
      const storedTsRaw = window.localStorage.getItem('driplove_last_payment_ts');
      const storedTs = storedTsRaw ? Number(storedTsRaw) : 0;
      const isRecent = Number.isFinite(storedTs) && storedTs > 0 && Date.now() - storedTs < 30 * 60 * 1000;
      if (storedRef && isRecent) fallbackReference = storedRef;
    } catch {
      // ignore
    }

    // If IAP (Apple or Google), the validator edge function has already verified the
    // receipt and activated the subscription server-side before this redirect ever
    // happened. Still do one last read here as defense-in-depth -- this page is the
    // only thing standing between "purchase succeeded" and the user seeing
    // confirmation, so it shouldn't blindly trust the URL query string alone.
    if ((payment_type === 'iap' || payment_type === 'restore') && status === 'successful') {
      setError(null);
      setUpgrading(true);
      (async () => {
        const { data: { session } } = await supabase.auth.getSession();
        const user = session?.user;
        if (!user) {
          // isAuthenticated already gates this effect, so this shouldn't happen --
          // but don't block a real success behind a redundant check either.
          setUpgrading(false);
          setUpgradeSuccess(true);
          return;
        }

        const expectedTier = readExpectedPlan();
        const { activated, tier } = await waitForPremiumActivation(user.id, expectedTier);
        try { localStorage.removeItem('driplove_iap_expected_plan'); } catch { /* ignore */ }
        setUpgrading(false);
        if (activated) {
          setUpgrading(true); // keep "confirming" up until the whole app is on the new plan
          await syncAppToNewPlan(user.id);
          setUpgrading(false);
          setBought(tier);
          setUpgradeSuccess(true);
        } else {
          setError(
            "Payment confirmed. Premium is taking a little longer to switch on. It should appear within a few minutes, so reopen the app shortly. If it doesn't, contact support."
          );
        }
      })();
      return;
    }

    // If no payment parameters, but we have a recent stored reference, try verifying anyway.
    // Otherwise, redirect home.
    if (!status && !tx_ref && !transaction_id && !txnId && !fallbackReference) {
      toast({
        title: 'No payment to show',
        description: 'This page opens after you pay for Premium.',
        variant: 'default',
      });
      navigate('/');
      return;
    }

    // Handle different payment statuses
    if (status === 'cancelled') {
      toast({
        title: 'Payment cancelled',
        description: 'Nothing was charged.',
        variant: 'default',
      });
      setTimeout(() => navigate('/'), 2000);
      return;
    }

    if (status === 'failed') {
      toast({
        title: "Payment didn't go through",
        description: 'Please try again.',
        variant: 'destructive',
      });
      setTimeout(() => navigate('/'), 2000);
      return;
    }

    // If status is missing but we have a reference, treat as "pending" and attempt verification.
    const effectiveTxnId = txnId || fallbackReference;
    const effectiveStatus = status || (effectiveTxnId ? 'successful' : '');

    if (effectiveStatus !== 'successful' || !effectiveTxnId) {
      setError("We couldn't confirm this payment. If money was taken, please contact support.");
      setRedirectCountdown(10);
      const timer = setTimeout(() => {
        navigate('/');
      }, 10000);
      setRedirectTimer(timer);

      const countdownInterval = setInterval(() => {
        setRedirectCountdown((prev) => {
          if (prev && prev > 1) {
            return prev - 1;
          } else {
            clearInterval(countdownInterval);
            return null;
          }
        });
      }, 1000);
      return;
    }

    // Paystack success path: verify server-side before granting premium.
    setUpgrading(true);
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) {
        setError('You were signed out while we checked this payment. Sign in again to see your Premium.');
        setUpgrading(false);
        setTimeout(() => navigate('/'), 2000);
        return;
      }

      try {
        const referenceToVerify = reference || txnId || fallbackReference;
        const { data: verifyData, error: verifyError } = await supabase.functions.invoke('paystack-verify', {
          body: {
            reference: referenceToVerify,
            payment_type: payment_type === 'one-time' ? 'one-time' : 'subscription',
          },
        });

        if (verifyError || !verifyData?.ok || !verifyData?.verified) {
          // the raw server reason goes to the log, not the screen
          console.error('paystack-verify did not confirm:', getErrorMessage(verifyError) || verifyData?.error);
          setError(
            `We couldn't confirm this payment yet. If money was taken, email ${COMPANY.email} with this reference: ${referenceToVerify}`
          );
          return;
        }

        // Wait for DB to reflect premium before showing activation as complete.
        const { activated, tier } = await waitForPremiumActivation(user.id);
        if (!activated) {
          setError(
            `Payment confirmed. Premium is taking longer than usual to switch on. If it doesn't appear soon, contact support with this reference: ${referenceToVerify}`
          );
          return;
        }

        await syncAppToNewPlan(user.id);
        setBought(tier);
        setUpgradeSuccess(true);

        // Clear stored reference on success to avoid stale replays.
        try {
          window.localStorage.removeItem('driplove_last_paystack_reference');
        } catch {
          // ignore
        }
      } catch (err: unknown) {
        console.error('Payment processing error:', err);
        setError(`We couldn't finish checking your payment. Check your connection and open this page again. If money was taken, email ${COMPANY.email}.`);
      } finally {
        setUpgrading(false);
      }
    })();
  }, [location.search, toast, navigate, isAuthenticated]);

  // Show loading while checking authentication
  if (isLoading) {
    return (
  <div className="min-h-fill flex flex-col items-center justify-center bg-gradient-to-br from-pink-400 via-purple-500 to-indigo-600 p-4">
        <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-md w-full text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-pink-500 mx-auto mb-4"></div>
          <p className="text-gray-600">One moment...</p>
        </div>
      </div>
    );
  }

  // Don't render anything if not authenticated (will redirect)
  if (!isAuthenticated) {
    return (
      <div className="min-h-fill flex flex-col items-center justify-center bg-gradient-to-br from-pink-400 via-purple-500 to-indigo-600 p-4">
        <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-md w-full text-center border-4 border-yellow-300/60 relative">
          <div className="absolute -top-10 left-1/2 -translate-x-1/2 bg-gradient-to-br from-yellow-300 to-yellow-500 rounded-full p-3 shadow-lg">
            <AlertCircle className="w-14 h-14 text-white" />
          </div>
          <h1 className="text-3xl font-extrabold mb-3 mt-8 text-gray-900 tracking-tight">Please sign in</h1>
          <div className="mb-6 text-gray-700 bg-yellow-50 p-4 rounded-lg border border-yellow-200">
            {error || 'Sign in to see and confirm your payment.'}
          </div>
          <Button variant="premium" size="lg" className="w-full"
            onClick={() => navigate('/')}
          >
            Go home
          </Button>
        </div>
      </div>
    );
  }

  // Show error state with option to go back
  if (error && !upgrading && !upgradeSuccess) {
    // "Payment confirmed. Premium is taking a little longer..." is a slow activation, not a failed payment: say so, and send the member
    // back into the app (where Premium switches on by itself) instead of offering to "try again".
    const slowActivation = error.startsWith('Payment confirmed');
    return (
  <div className="min-h-fill flex flex-col items-center justify-center bg-gradient-to-br from-red-400 via-pink-500 to-purple-600 p-4">
        <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-md w-full text-center border-4 border-red-300/60 relative">
          <div className="absolute -top-10 left-1/2 -translate-x-1/2 bg-gradient-to-br from-red-400 to-red-600 rounded-full p-3 shadow-lg">
            <AlertCircle className="w-14 h-14 text-white" />
          </div>
          <h1 className="text-3xl font-extrabold mb-3 mt-8 text-gray-900 tracking-tight">{slowActivation ? 'Payment received' : 'Payment problem'}</h1>
          <div className={slowActivation ? 'mb-6 text-amber-800 font-semibold bg-amber-50 p-4 rounded-lg border border-amber-200' : 'mb-6 text-red-600 font-semibold bg-red-50 p-4 rounded-lg border border-red-200'}>
            {error}
            {redirectCountdown && (
              <div className="mt-2 text-sm text-gray-600">
                Taking you home in {redirectCountdown}s...
              </div>
            )}
          </div>
          <div className="space-y-3">
            <Button variant="primary" size="lg" className="w-full"
              onClick={() => navigate('/')}
            >
              <ArrowLeft className="w-5 h-5 mr-2" />
              {slowActivation ? 'Back to DripLove' : 'Try again'}
            </Button>
            {/* on this white card the default (light-on-dark) "line" button was invisible */}
            {!slowActivation && (
              <Button variant="line" size="md" className="border-gray-300 text-gray-700 hover:bg-gray-100 hover:text-gray-900"
                onClick={() => navigate('/')}
              >
                Go home
              </Button>
            )}
          </div>
          <div className="mt-6 text-xs text-gray-400">
            Need help? Email {COMPANY.email} with your payment details.
          </div>
        </div>
      </div>
    );
  }

  // Show a clear "we're checking this" state while waitForPremiumActivation
  // polls in the background (up to 15s) - the success card used to render
  // immediately with just a small pulsing text line for this, easy to miss,
  // which is why a real activation that just took a few seconds looked
  // exactly like it had silently failed.
  if (upgrading && !upgradeSuccess) {
    return (
      <div className="min-h-fill flex flex-col items-center justify-center bg-gradient-to-br from-pink-400 via-purple-500 to-indigo-600 p-4">
        <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-md w-full text-center">
          <HoppingLogo size={72} className="mb-4" />
          <h1 className="text-xl font-bold text-gray-900 mb-1.5">Confirming your payment...</h1>
          <p className="text-sm text-gray-600">This usually takes just a few seconds.</p>
        </div>
      </div>
    );
  }

  // Show success state
  const leave = (to: string) => {
    clearPaymentCompletedFlag();
    navigate(to);
  };
  const ready = !upgrading && upgradeSuccess;
  return (
    <div className="min-h-fill bg-black">
      <PremiumUnlockedView
        tier={bought}
        state={ready ? 'ready' : 'confirming'}
        onContinue={() => leave('/')}
        onExplore={() => leave('/?tab=profile&premium=activated&open=countries')}
      />
    </div>
  );
};

export default PaymentSuccess;
