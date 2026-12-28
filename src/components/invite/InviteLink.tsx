import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import { Check, Copy, Gift } from 'lucide-react';
import { storePendingInviteCode } from '@/services/invite';
import { androidOpenOrInstallLink, downloadLinkFor } from '@/config/appLinks';
import { FALLBACK_APP_STORE_URL, FALLBACK_PLAY_STORE_URL, getStoreListingUrls } from '@/rating/storeLinks';
import { displayInviteCode, invitePlatform, type InvitePlatform } from './inviteLanding';

const isNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

/**
 * A friend's invite link opened in a browser (https://www.driplove.love/invite/CODE). The code is always kept on this
 * device (handed to the server once the new account exists - MainApp -> redeemPendingInvite).
 *  - On a phone browser: a landing page with the code to copy and ONE "Get the app" button, because an app installed from
 *    the store cannot see this browser's storage - the friend enters the code on the sign-up page (the optional invite field).
 *  - On a computer (and inside the app): straight on to sign-up, as before.
 */
const InviteLink = () => {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const platform: InvitePlatform = useMemo(
    () => invitePlatform(typeof navigator !== 'undefined' ? navigator.userAgent : '', isNative(), typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0),
    []
  );
  const [stores, setStores] = useState({ ios: FALLBACK_APP_STORE_URL, android: FALLBACK_PLAY_STORE_URL });
  const [copied, setCopied] = useState(false);
  const shown = displayInviteCode(code);

  useEffect(() => {
    if (code) storePendingInviteCode(code);
    if (platform === 'desktop') {
      navigate('/', { replace: true });
      return undefined;
    }
    let alive = true;
    void getStoreListingUrls().then((urls) => {
      if (alive) setStores(urls);
    });
    return () => {
      alive = false;
    };
  }, [code, navigate, platform]);

  if (platform === 'desktop') return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(shown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  // ONE button: opens the app when it is installed, otherwise the store. Android: one address that does both. iPhone: the https
  // invite link itself already opens an installed app (Universal Links) before this page shows, so here it goes to the store
  // (the app's short link in src/config/appLinks.ts picks the right store by itself).
  const storeHref = downloadLinkFor(shown) || (platform === 'android' ? stores.android : stores.ios);
  const href = platform === 'android' ? androidOpenOrInstallLink(shown, storeHref) : storeHref;
  // tapping it also copies the code, so it can be pasted at sign-up after the install
  const copyQuietly = () => {
    try {
      void navigator.clipboard?.writeText(shown);
    } catch {
      // the Copy button is still there
    }
  };

  return (
    <main
      className="flex min-h-[100dvh] flex-col items-center justify-center bg-gradient-to-b from-[#2a0624] via-[#14030f] to-black px-5 text-center text-white"
      style={{ paddingTop: 'max(16px, env(safe-area-inset-top))', paddingBottom: 'max(16px, env(safe-area-inset-bottom))' }}
    >
      {/* gaps and the heart shrink on short screens (320x568 and landscape phones) so the whole page fits without scrolling */}
      <div className="flex w-full max-w-sm flex-col items-center gap-3 [@media(min-height:700px)]:gap-5">
        <img
          src="/driplove-heart.webp"
          alt="DripLove"
          width={88}
          height={88}
          className="h-14 w-14 drop-shadow-[0_8px_24px_rgba(236,72,153,0.35)] [@media(min-height:700px)]:h-[88px] [@media(min-height:700px)]:w-[88px]"
        />
        <div className="space-y-1.5">
          <h1 className="text-[22px] font-bold leading-tight tracking-tight [@media(min-height:700px)]:text-[26px]" style={{ textWrap: 'balance' }}>You're invited to DripLove</h1>
          <p className="text-sm text-white/75 [@media(min-height:700px)]:text-[15px]" style={{ textWrap: 'balance' }}>
            <Gift className="mr-1.5 inline h-4 w-4 align-[-3px] text-pink-400" aria-hidden="true" />
            Sliding into deeper love. You both get a Boost.
          </p>
        </div>

        {shown && (
          <div className="w-full rounded-2xl border border-pink-500/30 bg-white/[0.04] p-3 [@media(min-height:700px)]:p-4">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-white/55">Your invite code</p>
            <div className="mt-1.5 flex items-center justify-center gap-2.5">
              <span className="min-w-0 truncate font-mono text-[24px] font-bold tracking-[0.14em] [@media(min-height:700px)]:text-[28px] [@media(min-height:700px)]:tracking-[0.18em]" aria-label={`Invite code ${shown.split('').join(' ')}`}>{shown}</span>
              <button
                type="button"
                onClick={() => void copy()}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
                aria-label={copied ? 'Copied' : 'Copy code'}
              >
                {copied ? <Check className="h-5 w-5 text-emerald-300" /> : <Copy className="h-5 w-5" />}
              </button>
            </div>
            <p className="mt-2 text-[12px] leading-snug text-white/65">Enter it when you sign up.</p>
          </div>
        )}

        <div className="flex w-full flex-col gap-1.5">
          <a
            href={href}
            onClick={copyQuietly}
            rel="noopener"
            className="flex h-12 w-full items-center justify-center rounded-full bg-gradient-to-r from-pink-500 to-purple-600 text-[15px] font-semibold text-white shadow-[0_8px_24px_rgba(236,72,153,0.3)] transition-transform active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-300"
          >
            Get the app
          </a>
        </div>
      </div>
    </main>
  );
};

export default InviteLink;
