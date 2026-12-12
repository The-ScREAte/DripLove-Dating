import { beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ name: 'ios' }));
const open = vi.hoisted(() => vi.fn());
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => platform.name } }));
vi.mock('@capacitor/browser', () => ({ Browser: { open } }));

import { ANDROID_MANAGE_URL, IOS_MANAGE_URL, openStoreSubscriptionManagement } from '../manageSubscription';

beforeEach(() => { open.mockReset(); open.mockResolvedValue(undefined); });

describe('openStoreSubscriptionManagement', () => {
  it('opens the App Store subscriptions page on iPhone, the Play Store page on Android (the same URLs as Account)', async () => {
    platform.name = 'ios';
    await openStoreSubscriptionManagement();
    expect(open).toHaveBeenCalledWith({ url: 'itms-apps://apps.apple.com/account/subscriptions', windowName: '_system' });
    platform.name = 'android';
    await openStoreSubscriptionManagement();
    expect(open).toHaveBeenLastCalledWith({ url: 'https://play.google.com/store/account/subscriptions', windowName: '_system' });
    expect(IOS_MANAGE_URL).toContain('apps.apple.com/account/subscriptions');
    expect(ANDROID_MANAGE_URL).toContain('play.google.com/store/account/subscriptions');
  });

  it('falls back to the web page when the browser plugin fails', async () => {
    platform.name = 'ios';
    open.mockRejectedValue(new Error('no browser'));
    const winOpen = vi.fn();
    vi.stubGlobal('window', { open: winOpen });
    await openStoreSubscriptionManagement();
    expect(winOpen).toHaveBeenCalledWith('https://apps.apple.com/account/subscriptions', '_blank');
    vi.unstubAllGlobals();
  });
});
