/**
 * Deep links to the store's "write a review" page, for the user-initiated Rate
 * card (Google: don't put a button on the in-app-review API - redirect to the
 * Play Store; Apple: link to the App Store write-review page).
 *
 * Store URLs come from the admin-managed app_update_config row (the same row
 * AppUpdatePopup uses). SPEED: the row is fetched once at app start (preloadStoreConfig) and remembered; until it arrives,
 * and whenever it cannot be read, built-in fallbacks (the live App Store id and the Android package) are used - so the
 * Yes button never waits for the network: openStoreReviewPage() decides the URL and starts opening it in the same tick
 * as the tap. The two plugins are imported up front (not lazily) for the same reason: a first-time chunk load would be
 * the slowest part of the tap.
 */
import { Capacitor } from '@capacitor/core';
import { AppLauncher } from '@capacitor/app-launcher';
import { Browser } from '@capacitor/browser';

const ANDROID_PACKAGE = 'com.driplove.dating';
/** The live App Store listing id (used until / unless app_update_config says otherwise). */
const FALLBACK_APP_STORE_ID = '6751401155';

interface StoreConfig {
  app_store_url: string | null;
  play_store_url: string | null;
}

let cached: StoreConfig | null | undefined;

const loadStoreConfig = async (): Promise<StoreConfig | null> => {
  if (cached !== undefined) return cached;
  try {
    // Lazy so the pure URL helpers below stay importable without a browser (tests).
    const { supabase } = await import('@/integrations/supabase/client');
    const { data } = await supabase
      .from('app_update_config')
      .select('app_store_url, play_store_url')
      .limit(1)
      .maybeSingle();
    cached = (data as StoreConfig | null) ?? null;
  } catch {
    cached = null;
  }
  return cached;
};

/** What we know right now, without waiting: the remembered row, or nothing (the fallbacks then apply). */
const peekStoreConfig = (): StoreConfig | null => (cached === undefined ? null : cached);

/** Start reading the store row in the background (app start), so it is ready - and the tap never waits - later. */
export const preloadStoreConfig = (): void => {
  void loadStoreConfig();
};

const withParam = (url: string, key: string, value: string): string =>
  `${url}${url.includes('?') ? '&' : '?'}${key}=${value}`;

/** Ordered list of URLs to try, best first. */
export const buildReviewUrls = (
  platform: 'ios' | 'android',
  cfg: StoreConfig | null
): string[] => {
  if (platform === 'ios') {
    const id = cfg?.app_store_url?.match(/id(\d{6,})/)?.[1];
    const urls: string[] = [];
    if (id) urls.push(`itms-apps://apps.apple.com/app/id${id}?action=write-review`);
    if (cfg?.app_store_url) urls.push(withParam(cfg.app_store_url, 'action', 'write-review'));
    return urls;
  }
  const pkg = cfg?.play_store_url?.match(/[?&]id=([\w.]+)/)?.[1] ?? ANDROID_PACKAGE;
  return [
    `market://details?id=${pkg}`,
    cfg?.play_store_url ?? `https://play.google.com/store/apps/details?id=${pkg}`,
  ];
};

const FALLBACK_CONFIG: StoreConfig = {
  app_store_url: `https://apps.apple.com/app/id${FALLBACK_APP_STORE_ID}`,
  play_store_url: `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`,
};

/** The review URLs to try, best first, computed right now from what is remembered (never waits, never empty). */
export const reviewUrlsNow = (platform: 'ios' | 'android', cfg: StoreConfig | null = peekStoreConfig()): string[] => {
  const urls = buildReviewUrls(platform, cfg);
  // iOS needs the App Store id for the write-review deep link: a row without one falls back to the live id first.
  if (platform === 'ios' && !urls.some((u) => u.startsWith('itms-apps://'))) return [...buildReviewUrls('ios', FALLBACK_CONFIG), ...urls];
  return urls.length ? urls : buildReviewUrls(platform, FALLBACK_CONFIG);
};

/** How a URL is opened. Injected in tests; the real one starts the OS call immediately. */
export interface StoreOpener {
  platform: () => string;
  open: (url: string) => Promise<boolean>;
}

const realOpener: StoreOpener = {
  platform: () => Capacitor.getPlatform(),
  open: async (url) => {
    try {
      if (url.startsWith('http')) {
        await Browser.open({ url, windowName: '_system' });
        return true;
      }
      const res = await AppLauncher.openUrl({ url });
      return res.completed !== false;
    } catch {
      return false;
    }
  },
};

/**
 * Opens the store's review page. The first URL's open call is made SYNCHRONOUSLY (before this function returns its promise),
 * so calling it from a tap handler starts the OS hand-over in the same tick. Resolves false if nothing could be opened.
 */
export const openStoreReviewPage = (opener: StoreOpener = realOpener): Promise<boolean> => {
  const platform = opener.platform();
  if (platform !== 'ios' && platform !== 'android') return Promise.resolve(false);
  const urls = reviewUrlsNow(platform);
  const run = async (): Promise<boolean> => {
    for (const url of urls) {
      if (await opener.open(url)) return true; // (the first call happens before the first await completes)
    }
    return false;
  };
  return run();
};

/** The store this phone rates in, for the words on the button: Google Play on Android, the App Store elsewhere. */
export const storeName = (): 'Google Play' | 'the App Store' => (Capacitor.getPlatform() === 'android' ? 'Google Play' : 'the App Store');

/** Whether the Rate card can do anything on this platform. */
export const canOpenStoreReview = (): boolean => {
  const p = Capacitor.getPlatform();
  return p === 'ios' || p === 'android';
};

/** Store listing pages used when nothing is configured (the live App Store id and Android package). */
export const FALLBACK_APP_STORE_URL = 'https://apps.apple.com/app/id6751401155';
export const FALLBACK_PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${ANDROID_PACKAGE}`;

const httpsOr = (url: string | null | undefined, fallback: string): string => (url && /^https:\/\//i.test(url) ? url : fallback);

/**
 * The store LISTING pages (to install the app, not to review it) for links on the web, e.g. the invite landing page:
 * from app_update_config when it can be read, otherwise the fallbacks above.
 */
export const getStoreListingUrls = async (): Promise<{ ios: string; android: string }> => {
  const cfg = await loadStoreConfig();
  return { ios: httpsOr(cfg?.app_store_url, FALLBACK_APP_STORE_URL), android: httpsOr(cfg?.play_store_url, FALLBACK_PLAY_STORE_URL) };
};
