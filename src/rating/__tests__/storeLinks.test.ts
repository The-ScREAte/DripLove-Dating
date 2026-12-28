import { describe, expect, it, vi } from 'vitest';

vi.mock('@capacitor/app-launcher', () => ({ AppLauncher: { openUrl: vi.fn(async () => ({ completed: true })) } }));
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn(async () => undefined) } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {} }));

import { openStoreReviewPage, reviewUrlsNow, type StoreOpener } from '../storeLinks';
import { handleYes } from '../checkinAnswer';

const opener = (platform: string, results: boolean[] = [true]) => {
  const calls: string[] = [];
  const o: StoreOpener = {
    platform: () => platform,
    open: (url) => {
      calls.push(url);
      return Promise.resolve(results[calls.length - 1] ?? false);
    },
  };
  return { o, calls };
};

describe('the review URL is known with no waiting', () => {
  it('iOS: the write-review link for the live App Store id, with no network', () => {
    expect(reviewUrlsNow('ios')[0]).toBe('itms-apps://apps.apple.com/app/id6751401155?action=write-review');
    expect(reviewUrlsNow('ios')[1]).toBe('https://apps.apple.com/app/id6751401155?action=write-review');
  });
  it('Android: the Play app first, then the web listing', () => {
    expect(reviewUrlsNow('android')).toEqual(['market://details?id=com.driplove.dating', 'https://play.google.com/store/apps/details?id=com.driplove.dating']);
  });
  it('a configured row with no usable id still falls back instead of returning nothing', () => {
    expect(reviewUrlsNow('ios', { app_store_url: 'https://example.com/app', play_store_url: null })[0]).toContain('id6751401155');
  });
});

describe('opening the store starts in the same tick', () => {
  it('the first open call is made synchronously, before the returned promise settles', async () => {
    const { o, calls } = opener('ios');
    const p = openStoreReviewPage(o);
    expect(calls).toHaveLength(1); // already called - no await has happened yet
    expect(calls[0]).toContain('action=write-review');
    await expect(p).resolves.toBe(true);
  });

  it('tries the next URL only when the first one fails', async () => {
    const { o, calls } = opener('android', [false, true]);
    await expect(openStoreReviewPage(o)).resolves.toBe(true);
    expect(calls).toEqual(['market://details?id=com.driplove.dating', 'https://play.google.com/store/apps/details?id=com.driplove.dating']);
  });

  it('resolves false when nothing opens, and on the web never tries', async () => {
    const { o, calls } = opener('ios', [false, false]);
    await expect(openStoreReviewPage(o)).resolves.toBe(false);
    const web = opener('web');
    await expect(openStoreReviewPage(web.o)).resolves.toBe(false);
    expect(web.calls).toEqual([]);
  });
});

describe('the Yes tap: the store first, the bookkeeping after', () => {
  it('opens the store before anything else happens, all in the tap\'s own tick', async () => {
    const order: string[] = [];
    const { o } = opener('ios');
    const p = handleYes({
      openStore: () => openStoreReviewPage({ platform: o.platform, open: (u) => (order.push('store-open'), o.open(u)) }),
      markOutcome: (x) => order.push(`outcome:${x}`),
      storeFailed: () => order.push('failed'),
      track: (n) => order.push(`track:${n}`),
      recordNegative: () => order.push('negative'),
      close: () => order.push('close'),
    });
    // synchronously, with no await yet: the store call is first, the card closes after it
    expect(order).toEqual(['store-open', 'track:checkin_yes', 'close']);
    await expect(p).resolves.toBe('store');
    expect(order[order.length - 1]).toBe('outcome:store');
  });

  it('a failed open tells the person and records nothing as rated', async () => {
    const order: string[] = [];
    const p = handleYes({
      openStore: async () => false,
      markOutcome: (x) => order.push(`outcome:${x}`),
      storeFailed: () => order.push('failed'),
      track: () => undefined,
      recordNegative: () => undefined,
      close: () => order.push('close'),
    });
    await expect(p).resolves.toBe('store_failed');
    expect(order).toEqual(['close', 'failed']);
  });
});
