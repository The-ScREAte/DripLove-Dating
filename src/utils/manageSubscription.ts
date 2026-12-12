import { Browser } from '@capacitor/browser';
import { Capacitor } from '@capacitor/core';

/** Where each store lets a member see and change their subscriptions. */
export const IOS_MANAGE_URL = 'itms-apps://apps.apple.com/account/subscriptions';
export const ANDROID_MANAGE_URL = 'https://play.google.com/store/account/subscriptions';

/** Opens the App Store / Google Play subscription page (a web page in a browser tab as the fallback). Same URLs as Account. */
export async function openStoreSubscriptionManagement(): Promise<void> {
  const platform = Capacitor.getPlatform();
  try {
    if (platform === 'ios') {
      await Browser.open({ url: IOS_MANAGE_URL, windowName: '_system' });
      return;
    }
    if (platform === 'android') {
      await Browser.open({ url: ANDROID_MANAGE_URL, windowName: '_system' });
      return;
    }
  } catch {
    // fall through to the web page
  }
  window.open(platform === 'ios' ? 'https://apps.apple.com/account/subscriptions' : ANDROID_MANAGE_URL, '_blank');
}
