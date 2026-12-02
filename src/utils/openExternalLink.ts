import { Capacitor } from '@capacitor/core';

/**
 * Opens an outside link the way people expect on each platform. In the iOS/Android app it goes through the system
 * (so an Instagram/TikTok/X/Facebook link opens that app when it's installed, the browser otherwise); on the web it
 * opens a new tab. Never throws.
 */
export async function openExternalLink(url: string): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    try {
      const { AppLauncher } = await import('@capacitor/app-launcher');
      const res = await AppLauncher.openUrl({ url });
      if (res?.completed !== false) return;
    } catch {
      /* fall through */
    }
    try {
      const { Browser } = await import('@capacitor/browser');
      await Browser.open({ url });
      return;
    } catch {
      /* fall through */
    }
  }
  try {
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {
    /* nothing else to try */
  }
}
