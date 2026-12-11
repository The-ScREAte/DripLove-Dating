import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openPremiumUnlocked = vi.fn();
const closePopup = vi.fn();
vi.mock('@/popups', () => ({ openPremiumUnlocked: (tier: string) => openPremiumUnlocked(tier), closePopup: (id: string, outcome: string) => closePopup(id, outcome) }));

import { clearPurchaseCompletedFlags, endPurchaseProgress, showPurchaseProgress, showPurchaseUnlocked } from '@/utils/purchaseFlow';

const memoryStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => (m.has(k) ? (m.get(k) as string) : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  };
};

describe('purchase flow', () => {
  const hrefSet = vi.fn();
  let win: Record<string, unknown>;

  beforeEach(() => {
    openPremiumUnlocked.mockReset();
    closePopup.mockReset();
    hrefSet.mockReset();
    win = {
      location: {
        set href(v: string) { hrefSet(v); },
        get href() { return ''; },
        pathname: '/',
      },
    };
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the unlocked page over the running app (no reload) when the app can draw it', () => {
    openPremiumUnlocked.mockReturnValue(true);
    showPurchaseUnlocked('gold');
    expect(openPremiumUnlocked).toHaveBeenCalledWith('gold');
    expect(hrefSet).not.toHaveBeenCalled();
  });

  it('assumes Silver when the product is unknown', () => {
    openPremiumUnlocked.mockReturnValue(true);
    showPurchaseUnlocked(null);
    expect(openPremiumUnlocked).toHaveBeenCalledWith('silver');
  });

  it('falls back to the full success page when the app is not up to draw it', () => {
    openPremiumUnlocked.mockReturnValue(false);
    showPurchaseUnlocked('silver');
    expect(hrefSet).toHaveBeenCalledWith('/payment-success?status=successful&payment_type=iap');
  });

  it('falls back to the success page if opening the popup throws', () => {
    openPremiumUnlocked.mockImplementation(() => { throw new Error('boom'); });
    showPurchaseUnlocked('gold');
    expect(hrefSet).toHaveBeenCalledWith('/payment-success?status=successful&payment_type=iap');
  });

  it('shows progress the moment the store says paid, and never reloads the page for it', () => {
    openPremiumUnlocked.mockReturnValue(true);
    showPurchaseProgress('gold');
    expect(openPremiumUnlocked).toHaveBeenCalledWith('gold');
    expect(hrefSet).not.toHaveBeenCalled();
    openPremiumUnlocked.mockReturnValue(false);
    showPurchaseProgress(null); // app cannot draw it: silently nothing (the success flow still runs)
    expect(hrefSet).not.toHaveBeenCalled();
  });

  it('takes the progress page down when the purchase cannot be confirmed', () => {
    endPurchaseProgress();
    expect(closePopup).toHaveBeenCalledWith('premium-unlocked', 'dismissed');
  });

  it('forgets the finished purchase so the next one is never mistaken for a repeat', () => {
    localStorage.setItem('driplove_iap_completed', '1');
    localStorage.setItem('driplove_iap_completed_ts', String(Date.now()));
    localStorage.setItem('driplove_google_iap_completed', '1');
    localStorage.setItem('driplove_iap_expected_plan', '{}');
    win.googleIapRedirecting = true;
    clearPurchaseCompletedFlags();
    expect(localStorage.getItem('driplove_iap_completed')).toBeNull();
    expect(localStorage.getItem('driplove_google_iap_completed')).toBeNull();
    expect(localStorage.getItem('driplove_iap_expected_plan')).toBeNull();
    expect(win.googleIapRedirecting).toBe(false);
  });
});
