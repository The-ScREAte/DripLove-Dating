import React, { useEffect, useState } from 'react';
import { supabase, SUPABASE_URL } from '@/integrations/supabase/client';
import { isIOS } from '@/utils/iap';
import { toast } from '@/hooks/use-toast';
import { Capacitor } from '@capacitor/core';

interface PaystackPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  amount: number; // GHS amount for Paystack
  currency?: string; // GHS for Paystack
  displayAmount?: number; // USD amount to show user
  displayCurrency?: string; // USD to show user
  email: string;
  onSuccess: () => void;
  paymentMethod?: 'card' | 'momo';
  isOneTime?: boolean; // New prop to distinguish one-time vs subscription
  /** Silver (default) or Gold. The server only honours Gold when the amount matches the Gold price. */
  tier?: 'silver' | 'gold';
}

// Helper to get Paystack public key based on mode
const getPaystackPublicKey = async (): Promise<string> => {
  try {
    // Fetch mode from database
    const { data, error } = await supabase
      .from('app_settings')
      .select('value')
      .eq('id', 'paystack_mode')
      .single();

    if (error || !data) {
      console.warn('Failed to fetch paystack_mode, using env fallback');
      return getEnvPublicKey();
    }

    const mode = (data.value as { mode?: string })?.mode || 'test';
    
    // Return the appropriate key based on mode
    const key = mode === 'live' 
      ? (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY_LIVE as string | undefined)
      : (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY_TEST as string | undefined);
    
    if (!key) {
      console.warn(`Missing VITE_PAYSTACK_PUBLIC_KEY_${mode.toUpperCase()}, using env fallback`);
      return getEnvPublicKey();
    }

    console.log(`[Paystack] Using ${mode} mode with public key`);
    return key;
  } catch (err) {
    console.error('Error fetching Paystack mode:', err);
    return getEnvPublicKey();
  }
};

// Fallback: use legacy env var or explicit mode-based env var
const getEnvPublicKey = (): string => {
  const mode = ((import.meta.env.VITE_PAYSTACK_MODE as string | undefined) || 'test').toLowerCase();
  return (
    (mode === 'test'
      ? (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY_TEST as string | undefined)
      : (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY_LIVE as string | undefined)) ||
    (import.meta.env.VITE_PAYSTACK_PUBLIC_KEY as string | undefined) ||
    ''
  );
};

const loadPaystackScript = () => {
  return new Promise((resolve, reject) => {
    if ((window as any).PaystackPop) {
      resolve(true);
      return;
    }
    if (document.getElementById('paystack-js')) {
      setTimeout(() => {
        if ((window as any).PaystackPop) {
          resolve(true);
        } else {
          reject('Paystack script loaded but PaystackPop not available');
        }
      }, 1000);
      return;
    }
    const script = document.createElement('script');
    script.id = 'paystack-js';
    script.src = 'https://js.paystack.co/v1/inline.js';
    script.onload = () => {
      setTimeout(() => {
        if ((window as any).PaystackPop) {
          resolve(true);
        } else {
          reject('Paystack script loaded but PaystackPop not available');
        }
      }, 500);
    };
    script.onerror = () => {
      reject('Paystack script failed to load');
    };
    document.head.appendChild(script);
  });
};

const PaystackPaymentModal: React.FC<PaystackPaymentModalProps> = ({ 
  isOpen, 
  onClose, 
  amount, 
  currency = 'GHS', 
  displayAmount,
  displayCurrency = 'USD',
  email, 
  onSuccess, 
  paymentMethod = 'card', 
  isOneTime = false,
  tier = 'silver' 
}) => {
  const [isLoading, setIsLoading] = useState(false);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'card' | 'momo'>(paymentMethod);
  const [paystackPublicKey, setPaystackPublicKey] = useState<string>('');

  // Prefetch on mount rather than waiting for `isOpen` - this component is
  // already mounted (just hidden) as soon as the premium page itself opens,
  // well before the user reaches the actual payment step. Gating on `isOpen`
  // meant the external Paystack script and the public-key lookup only
  // started at the exact moment the user tapped "Pay", making that tap feel
  // slow. Both are safe to run once eagerly: loadPaystackScript() no-ops if
  // the script/global is already present, and the public key never depended
  // on isOneTime in the first place.
  useEffect(() => {
    loadPaystackScript()
      .then(() => undefined)
      .catch(err => console.error('[PaystackModal] Failed to load Paystack script:', err));

    // Fetch the appropriate public key based on database mode
    getPaystackPublicKey().then(setPaystackPublicKey);
  }, []);

  const handlePay = async () => {
    // Double-tap guard: a second tap while a payment is starting must not open a second checkout.
    if (isLoading) return;
    setIsLoading(true);
    // ...existing code for Paystack/MoMo...
    // Validate Paystack configuration
    if (!paystackPublicKey) {
      toast({ title: 'Payments are paused', description: 'Please try again in a little while, or contact support.', variant: 'destructive' });
      setIsLoading(false);
      return;
    }
    if (!paystackPublicKey.startsWith('pk_')) {
      toast({ title: 'Payments are paused', description: 'Please try again in a little while, or contact support.', variant: 'destructive' });
      setIsLoading(false);
      return;
    }
    // Prefer the authenticated Supabase email (matches server-side verify anti-abuse check)
    const { data: sessionData } = await supabase.auth.getSession();
    const authUser = sessionData?.session?.user || null;
    const emailToUse = (authUser?.email || email || '').trim();

    // Validate email (Paystack requires an email)
    if (!emailToUse || !emailToUse.includes('@')) {
      toast({ title: 'Add your email', description: 'You need a valid email on your account to pay.', variant: 'destructive' });
      setIsLoading(false);
      return;
    }
    await loadPaystackScript();
    if (!(window as any).PaystackPop) {
      toast({ title: 'Payment not ready yet', description: 'Check your connection and try again.', variant: 'destructive' });
      setIsLoading(false);
      return;
    }
    // ...existing code for Paystack/MoMo...
    // Prefer server-side initialization via Supabase Edge Function
    try {
      const metadata = {
        custom_fields: [
          { display_name: 'DripLove User', variable_name: 'driplove_user', value: emailToUse },
          { display_name: 'DripLove User ID', variable_name: 'user_id', value: authUser?.id || '' },
          { display_name: 'Payment Method', variable_name: 'payment_method', value: selectedPaymentMethod },
          { display_name: 'Payment Type', variable_name: 'payment_type', value: isOneTime ? 'one-time' : 'subscription' },
        ],
      };

      // IMPORTANT:
      // - Web production (driplove.love): Use direct callback to origin - Paystack can reach it
      // - Localhost/dev: Use Edge Function redirect (Paystack can't reach localhost)
      // - Capacitor/native: Use Edge Function redirect with deep link back to app
      const isNative = Capacitor.isNativePlatform();
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      const isLocalhost = origin.includes('localhost') || origin.includes('127.0.0.1');
      const originLooksLocal =
        !origin ||
        isLocalhost ||
        origin.startsWith('capacitor://') ||
        origin.startsWith('ionic://') ||
        origin.startsWith('file://');

      const shouldUseEdgeRedirect = isNative || originLooksLocal;

      // Persist payment type locally as a fallback.
      // Some Paystack callback implementations can mangle existing query strings on callback_url.
      // Avoid relying on query params for payment_type on the web callback.
      try {
        if (typeof window !== 'undefined' && window?.localStorage) {
          window.localStorage.setItem('driplove_last_payment_type', isOneTime ? 'one-time' : 'subscription');
          window.localStorage.setItem('driplove_last_payment_ts', String(Date.now()));
        }
      } catch {
        // ignore
      }

      const callbackUrl = shouldUseEdgeRedirect
        ? `${SUPABASE_URL}/functions/v1/paystack-redirect?payment_type=${encodeURIComponent(
            isOneTime ? 'one-time' : 'subscription'
          )}&origin=${encodeURIComponent(origin)}${isNative ? '&native=1' : ''}`
        : `${origin}/payment-success`;

      const payload: any = {
        email: emailToUse,
        metadata,
        callback_url: callbackUrl,
        tier,
      };
      // IMPORTANT: For recurring subscriptions we intentionally initialize an amount-based transaction
      // (not a Paystack plan subscription). We store the authorization_code from the first payment
      // and renew via charge_authorization on our own schedule.
      payload.amount = Number(amount);
      payload.currency = (currency || 'GHS').toUpperCase();
      payload.channels = [selectedPaymentMethod === 'momo' ? 'mobile_money' : 'card'];

      const { data, error } = await supabase.functions.invoke('paystack-init', {
        body: payload,
      });
      if (error || !data?.ok || !data?.authorization_url) {
        const errorMessage = error?.message || data?.error || 'Server init failed';
        const errorDetails = data?.details || error?.details || '';
        throw new Error(`${errorMessage}${errorDetails ? ` - Details: ${JSON.stringify(errorDetails)}` : ''}`);
      }

      // Persist reference as a fallback for web callbacks.
      // Some hosting/CDN setups or Paystack callback behaviors can result in missing query params
      // on the return URL. We can still verify payment by using the init reference.
      try {
        if (typeof window !== 'undefined' && window?.localStorage) {
          if (typeof data?.reference === 'string' && data.reference) {
            window.localStorage.setItem('driplove_last_paystack_reference', data.reference);
          }
          window.localStorage.setItem('driplove_last_payment_ts', String(Date.now()));
        }
      } catch {
        // ignore
      }

      window.location.href = data.authorization_url as string;
      return;
    } catch (serverErr) {
      // If server init fails, attempt inline as fallback using public key.
      // This still works for subscriptions because renewal is handled via saved authorization_code.
      try {
        const ref = 'DRIPLOVE-' + Date.now() + '-' + Math.random().toString(36).substring(2, 8);
        const trimmedKey = paystackPublicKey.trim();
        const paymentConfig: any = {
          key: trimmedKey,
          publicKey: trimmedKey,
          email: emailToUse,
          ref,
          callback: (response: any) => {
            try {
              const tx_ref = response?.reference;
              const transaction_id = (response as any)?.transaction || (response as any)?.trxref || '';
              window.location.href = `/payment-success?status=successful&tx_ref=${encodeURIComponent(tx_ref)}&transaction_id=${encodeURIComponent(transaction_id)}&payment_type=${isOneTime ? 'one-time' : 'subscription'}`;
            } finally {
              setIsLoading(false);
            }
          },
          onClose: () => setIsLoading(false),
          metadata: {
            custom_fields: [
              { display_name: 'DripLove User', variable_name: 'driplove_user', value: emailToUse },
              { display_name: 'DripLove User ID', variable_name: 'user_id', value: authUser?.id || '' },
              { display_name: 'Payment Method', variable_name: 'payment_method', value: selectedPaymentMethod },
              { display_name: 'Payment Type', variable_name: 'payment_type', value: isOneTime ? 'one-time' : 'subscription' },
            ],
            tier, // checked against the paid amount on the server
          },
        };

        const paystackAmount = Math.round(Number(amount) * 100);
        if (!Number.isFinite(paystackAmount) || paystackAmount < 100) {
          toast({ title: "Couldn't load the price", description: 'Close this screen, open it again and retry.', variant: 'destructive' });
          setIsLoading(false);
          return;
        }
        paymentConfig.amount = paystackAmount;
        paymentConfig.currency = (currency || 'GHS').toUpperCase();
        paymentConfig.channels = [selectedPaymentMethod === 'momo' ? 'mobile_money' : 'card'];

        const handler = (window as any).PaystackPop.setup(paymentConfig);
        handler.openIframe();
      } catch (fallbackErr) {
        toast({ title: "We couldn't start your payment", description: 'Nothing was charged. Please try again.', variant: 'destructive' });
        setIsLoading(false);
      }
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
      <div className="bg-neutral-900 border border-pink-500/30 rounded-lg shadow-lg p-6 w-full max-w-md relative">
        <button onClick={onClose} aria-label="Close" className="absolute top-2 right-2 text-gray-400 hover:text-white">✕</button>
        {!isIOS() && (
          <h2 className="text-xl font-bold mb-4 text-white">
            {isOneTime ? 'Get Premium for a month' : 'Subscribe to Premium'}
          </h2>
        )}

        <div className="mb-4">
          <label className="block font-medium mb-2 text-gray-200">How would you like to pay?</label>
          <div className="flex gap-2 mb-3">
            <button
              onClick={() => setSelectedPaymentMethod('card')}
              className={`flex-1 px-4 py-2 rounded border text-sm font-medium ${
                selectedPaymentMethod === 'card'
                  ? 'bg-green-600 text-white border-green-600'
                  : 'bg-white/5 text-gray-300 border-white/15 hover:bg-white/10'
              }`}
            >
              Card
            </button>
            <button
              onClick={() => setSelectedPaymentMethod('momo')}
              className={`flex-1 px-4 py-2 rounded border text-sm font-medium ${
                selectedPaymentMethod === 'momo'
                  ? 'bg-green-600 text-white border-green-600'
                  : 'bg-white/5 text-gray-300 border-white/15 hover:bg-white/10'
              }`}
            >
              Mobile Money
            </button>
            {/* Apple In-App Purchase button removed as per request */}
          </div>
        </div>

        <div className="mb-4">
          <label className="block font-medium mb-1 text-gray-200">Amount</label>
          <input
            value={`${displayCurrency || 'USD'} ${displayAmount || amount}`}
            readOnly
            className="w-full border border-pink-500/40 bg-black/40 text-white rounded px-2 py-1 font-bold text-lg placeholder:text-gray-500"
            style={{ fontSize: '16px' }}
          />
          {displayCurrency && displayCurrency !== currency && (
            <p className="text-xs text-gray-400 mt-1">
              You'll be charged GHS {amount.toFixed(2)}, the same amount in cedis.
            </p>
          )}
        </div>

        <div className="mb-4 text-sm text-gray-300">
          {isOneTime ? (
            <div>
              <p>✓ 1 month of Premium</p>
              <p>✓ Doesn't renew automatically</p>
              <p>✓ Every Premium feature included</p>
            </div>
          ) : (
            <div>
              <p>✓ Billed monthly</p>
              <p>✓ Renews automatically</p>
              <p>✓ Cancel any time</p>
              <p>✓ Every Premium feature included</p>
            </div>
          )}
        </div>

        <button
          onClick={handlePay}
          disabled={isLoading}
          className={`w-full mt-2 py-3 rounded font-bold text-lg ${
            isLoading ? 'bg-gray-600 text-white cursor-not-allowed' : 'bg-green-600 text-white hover:bg-green-700'
          }`}
        >
          {isLoading
            ? 'Processing...'
            : `Pay ${displayCurrency || currency} ${(displayAmount || amount).toFixed(2)}`}
        </button>
      </div>
    </div>
  );
};

export default PaystackPaymentModal;
