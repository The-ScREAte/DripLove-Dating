/**
 * Links that send people to the app.
 *
 * APP_DOWNLOAD_LINK: the app's own short link (Admin > Links, table `redirects`). One web address that sends an iPhone to the
 * App Store, an Android phone to Google Play and anything else to the website (see RedirectHandler). The invite page's
 * "Get the app" button opens it, so the page never has to name a store.
 * To change it, replace the address below. An empty value falls back to the visitor's own store button.
 */
export const APP_DOWNLOAD_LINK = 'https://driplove.love/r/o5f15uwE';

/**
 * The download link for one invite: the friend's code is added as the plain `af_sub1` parameter (a short /r/ link ignores it;
 * an AppsFlyer OneLink would keep it for its install report). Returns '' when no link is set.
 */
export function downloadLinkFor(code: string | null | undefined, base: string = APP_DOWNLOAD_LINK): string {
  const root = (base || '').trim();
  if (!root) return '';
  try {
    const url = new URL(root);
    const clean = (code || '').trim().toUpperCase();
    if (clean && /^[A-Z0-9]{4,40}$/.test(clean)) url.searchParams.set('af_sub1', clean);
    return url.toString();
  } catch {
    return '';
  }
}

const CODE_OK = /^[A-Z0-9]{4,40}$/;
const cleanCode = (code: string | null | undefined): string => {
  const c = (code || '').trim().toUpperCase();
  return CODE_OK.test(c) ? c : '';
};

/**
 * Android Chrome: ONE address that opens the app on the invite when it is installed and goes to `fallbackUrl` (the store) when
 * it is not - so an invited friend with the app never sees a download page. iPhones do this with the https invite link itself
 * (Universal Links), so this is Android only.
 */
export function androidOpenOrInstallLink(code: string | null | undefined, fallbackUrl: string, pkg = 'com.driplove.dating'): string {
  const c = cleanCode(code);
  if (!c) return fallbackUrl;
  return `intent://invite/${c}#Intent;scheme=driplove;package=${pkg};S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};end`;
}
