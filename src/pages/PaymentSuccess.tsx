
import { COMPANY } from '@/components/legal/legalInfo';
import React, { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Crown, Heart, RotateCcw, Users, AlertCircle, ArrowLeft, Globe, Circle, SlidersHorizontal, Zap, Sparkles, ChevronRight } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import HoppingLogo from '@/components/HoppingLogo';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import { refreshMemberTier } from '@/hooks/useGoldMember';
import {
  GOLD_BOOST_MIN, GOLD_COUNTRIES, GOLD_HELLOS, SILVER_BOOST_MIN, SILVER_COUNTRIES, SILVER_HELLOS, SILVER_LIKERS, SILVER_SWIPES, SILVER_UNDOS,
} from '@/constants/premiumPlans';

// What the member just bought, from the same numbers as the Premium page (src/constants/premiumPlans.ts).
type Bought = 'silver' | 'gold';
const featuresFor = (tier: Bought) =>
  tier === 'gold'
    ? [
        { name: 'Unlimited swipes', icon: Heart },
        { name: 'Unlimited undos', icon: RotateCcw },
        { name: 'See everyone who liked you', icon: Users },
        { name: `${GOLD_BOOST_MIN}-min Boost, any time`, icon: Zap },
        { name: `${GOLD_HELLOS} hellos a week`, icon: Sparkles },
        { name: `${GOLD_COUNTRIES} extra countries`, icon: Globe },
        { name: 'Priority placement', icon: Crown },
        { name: 'Circle Up and filters', icon: SlidersHorizontal },
      ]
    : [
        { name: `${SILVER_SWIPES} swipes a day`, icon: Heart },
        { name: `${SILVER_UNDOS} undos a day`, icon: RotateCcw },
        { name: `Your latest ${SILVER_LIKERS} likes`, icon: Users },
        { name: `${SILVER_BOOST_MIN}-min Boost, any time`, icon: Zap },
        { name: `${SILVER_HELLOS} hellos a week`, icon: Sparkles },
        { name: `${SILVER_COUNTRIES} extra countries`, icon: Globe },
        { name: 'Circle Up', icon: Circle },
        { name: 'Filtered search', icon: SlidersHorizontal },
      ];

// Single source of truth for entitlement (grace period, cancelled-until-expiry, payment_pending).
const isPremiumActive = isEntitledToPremium;

// The tier src/iap.ts / src/iap-google.ts just validated (kept for 3 minutes, and removed as soon as the wait ends), or null.
function readExpectedPlan(): Bought | null {
  try {
    const raw = localStorage.getItem('driplove_iap_expected_plan');
    const parsed = raw ? (JSON.parse(raw) as { plan?: string; at?: number }) : null;
    if (parsed && typeof parsed.at === 'number' && Date.now() - parsed.at < 3 * 60 * 1000 && (parsed.plan === 'gold' || parsed.plan === 'silver')) return parsed.plan;
  } catch {
    // ignore
  }
  return null;
}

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

  // Waits until the member's newest subscription row is entitled AND (when we know which tier was bought) shows that tier.
  // A Silver member buying Gold is already "premium", so entitlement alone is true at once, before the Gold row exists. If the
  // expected tier never shows within the timeout but an entitled row does, that tier is reported rather than failing the page.
  // Tolerates the `tier` column not existing yet (older database): then any entitled row counts, shown as Silver.
  const waitForPremiumActivation = useCallback(async (userId: string, expectedTier: Bought | null = null, timeoutMs = 15000): Promise<{ activated: boolean; tier: Bought }> => {
    const start = Date.now();
    let entitledTier: Bought | null = null;
    let withTier = true;
    // The server has normally written the plan before this page opens, so the first read is immediate and the next ones come
    // quickly (0.3 s, 0.5 s, ... settling at 1 s) instead of every 1.5 s: a member should never sit on a spinner.
    const delays = [300, 500, 700];
    let attempt = 0;
    while (Date.now() - start < timeoutMs) {
      const { data, error } = await supabase
        .from('user_subscriptions')
        .select(withTier ? 'plan_name, status, expires_at, tier' : 'plan_name, status, expires_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error && withTier) {
        withTier = false; // no tier column here: read again without it right away
        continue;
      }
      if (!error && isPremiumActive(data as { plan_name?: string; status?: string; expires_at?: string | null } | null)) {
        const tier: Bought = (data as { tier?: string } | null)?.tier === 'gold' ? 'gold' : 'silver';
        entitledTier = tier;
        if (!expectedTier || tier === expectedTier) return { activated: true, tier };
      }

      await new Promise((r) => setTimeout(r, delays[attempt++] ?? 1000));
    }
    return entitledTier ? { activated: true, tier: entitledTier } : { activated: false, tier: 'silver' };
  }, []);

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
          void refreshMemberTier(); // the rest of the app switches to the new plan now, not on its next poll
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

        void refreshMemberTier();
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
  }, [location.search, toast, navigate, isAuthenticated, waitForPremiumActivation]);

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
    <div
      className="min-h-fill flex flex-col items-center justify-center px-4 py-8 text-white"
      style={{
        background: 'radial-gradient(120% 70% at 50% 0%, rgba(236,72,153,0.28) 0%, rgba(168,85,247,0.14) 38%, #07030a 72%)' }}
    >
      <div className="w-full max-w-md animate-fade-in">
        <div className="flex flex-col items-center text-center">
          <span
            className="grid h-16 w-16 place-items-center rounded-full shadow-[0_10px_40px_-8px_rgba(236,72,153,0.7)]"
            style={{ background: bought === 'gold' ? 'linear-gradient(135deg, #fcd34d 0%, #f59e0b 100%)' : 'linear-gradient(135deg, #f1f5f9 0%, #94a3b8 100%)' }}
            aria-hidden="true"
          >
            <Crown className={`h-8 w-8 ${bought === 'gold' ? 'text-amber-900' : 'text-slate-700'}`} />
          </span>
          <h1 className="mt-4 text-[26px] font-extrabold leading-tight tracking-tight">{bought === 'gold' ? "You're on Gold" : "You're on Silver"}</h1>
          <p className="mt-1.5 text-[15px] text-white/65">Payment confirmed. All of this is now yours.</p>
        </div>

        <ul className="mt-6 grid grid-cols-2 gap-2.5">
          {featuresFor(bought).map((feature) => (
            <li key={feature.name} className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.05] px-3 py-2.5">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-pink-500/15 text-pink-300" aria-hidden="true">
                <feature.icon className="h-4 w-4" />
              </span>
              <span className="text-[13px] font-semibold leading-tight text-white/90">{feature.name}</span>
            </li>
          ))}
        </ul>

        {error && <div className="mt-4 text-center text-xs font-semibold text-red-300">{error}</div>}

        {/* Main next step: pick the countries to meet people in (opens Profile > preferences > Unlock countries). */}
        <button
          type="button"
          disabled={!ready}
          onClick={() => leave('/?tab=profile&premium=activated&open=countries')}
          className="dl-press dl-focus mt-6 flex w-full items-center gap-3 rounded-2xl bg-brand-gradient px-4 py-3.5 text-left shadow-dl-brand transition-opacity disabled:opacity-50"
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/20" aria-hidden="true">
            <Globe className="h-5 w-5 text-white" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[16px] font-bold leading-tight">Explore overseas</span>
            <span className="mt-0.5 block text-[13px] leading-tight text-white/80">{`Pick up to ${bought === 'gold' ? GOLD_COUNTRIES : SILVER_COUNTRIES} countries to meet people in`}</span>
          </span>
          <ChevronRight className="h-5 w-5 shrink-0 text-white/85" aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={!ready}
          onClick={() => leave('/?premium=activated')}
          className="dl-focus mt-2 w-full rounded-2xl py-3 text-[14px] font-semibold text-white/70 transition-colors hover:text-white disabled:opacity-50"
        >
          Maybe later, start swiping
        </button>
      </div>
    </div>
  );
};

export default PaymentSuccess;
