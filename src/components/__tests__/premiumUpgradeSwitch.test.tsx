import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PeriodOffers, PlanOffer, PlanOffers } from '@/hooks/usePlanOffers';
import type { PremiumPeriod, PremiumPlanId } from '@/constants/premiumPlans';

// No DOM here: the real PremiumUpgrade is rendered with React's server renderer; only its data hooks and the native store
// pieces are stood in for. (Interpolates {{x}} in the default text like i18next does.)
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, a?: string | Record<string, unknown>) => {
      if (typeof a === 'string') return a;
      const text = String(a?.defaultValue ?? key);
      return text.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(a?.[name] ?? ''));
    },
    i18n: { language: 'en', resolvedLanguage: 'en' },
  }),
}));
vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => platform.native, getPlatform: () => platform.name } };
});
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn() } }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: vi.fn(), getUser: vi.fn(), onAuthStateChange: vi.fn() }, from: vi.fn(), functions: { invoke: vi.fn() } } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock('@/popups/hooks', () => ({ usePopupBusy: vi.fn() }));
vi.mock('@/utils/iap', () => ({ isIOS: () => platform.name === 'ios', isNativeApp: () => platform.native }));
vi.mock('../../iap', () => ({ buyPlan: vi.fn(), restorePurchases: vi.fn() }));
vi.mock('../../iap-google', () => ({ buyGooglePlan: vi.fn(), canUseGoogleIAP: () => false, restoreGooglePurchases: vi.fn(), isAndroid: () => platform.name === 'android', getGoogleProducts: vi.fn(() => []) }));
vi.mock('../PaystackPaymentModal', () => ({ default: () => null }));
vi.mock('@/hooks/usePricingConfig', () => ({ usePricingConfig: () => ({ loading: false, displayPrice: '$19.99', price: 19.99 }) }));
vi.mock('@/hooks/useFreeTrialOffer', () => ({ useFreeTrialOffer: () => ({ eligibleForTrial: false, offerInfo: { hasFreeTrial: false, trialDays: null, trialPeriodLabel: '', priceAfterTrial: null } }) }));
vi.mock('@/services/exchangeRateService', () => ({ convertCurrency: vi.fn() }));

const platform = vi.hoisted(() => ({ native: false, name: 'web' as 'web' | 'ios' | 'android' }));
const state = vi.hoisted(() => ({
  tier: { loaded: true, premium: false, gold: false, silver: false, unlimited: false, legacy: false, period: 'month', expiresAt: null, status: null } as Record<string, unknown>,
  offers: null as unknown,
  subscriptionLoading: false,
}));
vi.mock('@/hooks/useGoldMember', () => ({ useMemberTier: () => state.tier }));
vi.mock('@/hooks/usePlanOffers', () => ({ usePlanOffers: () => state.offers, requestPlanOffersRefresh: vi.fn() }));
vi.mock('@/hooks/useEnhancedSubscription', () => ({
  useEnhancedSubscription: () => ({ isPremium: !!state.tier.premium, subscriptionStatus: null, loading: state.subscriptionLoading, refetch: vi.fn() }),
}));

import PremiumUpgrade from '../PremiumUpgrade';

const PRICE: Record<PremiumPlanId, Record<PremiumPeriod, string>> = {
  silver: { week: '$7.99', month: '$19.99' },
  gold: { week: '$12.99', month: '$34.99' },
};

const offer = (plan: PremiumPlanId, period: PremiumPeriod): PlanOffer => ({
  plan, period, productId: `${plan}_${period}`, price: PRICE[plan][period], priceMicros: 1, currency: 'USD',
  trial: { hasFreeTrial: false, trialDays: null, trialPeriodLabel: '', priceAfterTrial: null },
});
const summarise = (period: PremiumPeriod): PlanOffers => ({ offers: { silver: offer('silver', period), gold: offer('gold', period) }, canChoose: true, only: null });
const allPrices = (ready = true): PeriodOffers => ({ byPeriod: { week: summarise('week'), month: summarise('month') }, periods: ['month', 'week'], saving: {}, ready });

const member = (plan: 'silver' | 'gold', period: PremiumPeriod, status = 'active') => ({
  loaded: true, premium: true, gold: plan === 'gold', silver: plan === 'silver', unlimited: plan === 'gold', legacy: false, period, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), status,
});

const render = (onClose: () => void = vi.fn()) => renderToStaticMarkup(<PremiumUpgrade currentUser={{ id: 'user-1' }} onClose={onClose} />);
const has = (html: string, ...texts: string[]) => texts.forEach((x) => expect(html).toContain(x));
const lacks = (html: string, ...texts: string[]) => texts.forEach((x) => expect(html).not.toContain(x));

beforeEach(() => {
  platform.native = false;
  platform.name = 'web';
  state.offers = allPrices();
  state.subscriptionLoading = false;
  state.tier = { loaded: true, premium: false, gold: false, silver: false, unlimited: false, legacy: false, period: 'month', expiresAt: null, status: null };
});

describe('PremiumUpgrade: which plans a member is offered', () => {
  it('a Free member is offered everything: both tiers, both periods, no "You\'re on"', () => {
    const html = render();
    has(html, '$19.99', '$34.99', 'Weekly', 'Monthly');
    lacks(html, "You&#x27;re on", 'Switch to');
  });

  it('Gold weekly: sees Silver monthly and Gold monthly only (no weekly prices, no toggle)', () => {
    state.tier = member('gold', 'week');
    const html = render();
    has(html, 'You&#x27;re on Gold · Weekly', 'Renews on', '$19.99', '$34.99', 'Switch to Gold · Monthly');
    lacks(html, '$12.99', '$7.99', 'Weekly</button>');
  });

  it('Silver monthly: sees Gold monthly only', () => {
    state.tier = member('silver', 'month');
    const html = render();
    has(html, 'You&#x27;re on Silver · Monthly', '$34.99', 'Switch to Gold · Monthly');
    lacks(html, '$19.99', '$12.99', '$7.99');
  });

  it('Silver weekly: sees Gold weekly, Silver monthly and Gold monthly, with the period toggle', () => {
    state.tier = member('silver', 'week');
    const html = render();
    has(html, 'You&#x27;re on Silver · Weekly', '$19.99', '$34.99', 'Weekly', 'Monthly');
    lacks(html, '$7.99');
  });

  it('Gold monthly running: a calm "highest plan" screen (never an empty page)', () => {
    state.tier = member('gold', 'month');
    const html = render();
    expect(html).not.toBe('');
    has(html, 'Your plan', 'You&#x27;re on Gold · Monthly', 'Renews on', 'You&#x27;re on our highest plan.', 'Close');
    lacks(html, 'Try again', 'Switch to');
  });

  it('Gold weekly running but the store offers nothing to switch to: "can\'t be loaded" with Try again, Manage subscription and Close', () => {
    platform.native = true;
    platform.name = 'ios';
    state.tier = member('gold', 'week');
    state.offers = { ...allPrices(), byPeriod: { week: { offers: {}, canChoose: false, only: null }, month: { offers: {}, canChoose: false, only: null } } };
    const html = render();
    has(html, 'You&#x27;re on Gold · Weekly', 'Renews on', 'Other plans can&#x27;t be loaded from the App Store right now.', 'Try again', 'Change or resume plan', 'Close');
    lacks(html, 'highest plan', 'Switch to');
  });

  it('on Android the message names Google Play', () => {
    platform.native = true;
    platform.name = 'android';
    state.tier = member('silver', 'month');
    state.offers = { ...allPrices(), byPeriod: { week: { offers: {}, canChoose: false, only: null }, month: { offers: {}, canChoose: false, only: null } } };
    has(render(), 'Google Play right now.', 'Change or resume plan');
  });

  it('on the web there is no store to manage: Try again and Close only', () => {
    state.tier = member('gold', 'week');
    state.offers = { ...allPrices(), byPeriod: { week: { offers: {}, canChoose: false, only: null }, month: { offers: {}, canChoose: false, only: null } } };
    const html = render();
    has(html, 'Try again', 'Close');
    lacks(html, 'Change or resume plan');
  });

  it('Gold monthly does NOT decide before the prices have loaded, nor before the plan is known', () => {
    state.tier = member('gold', 'month');
    state.offers = allPrices(false);
    let html = render();
    lacks(html, 'highest plan');
    has(html, 'Loading plans');
    state.offers = allPrices(true);
    state.tier = { ...member('gold', 'month'), loaded: false };
    html = render();
    lacks(html, 'highest plan');
  });

  it('a plan whose end date just passed but is still entitled (server grace) keeps the rules of the plan they hold: their own plan is not offered', () => {
    state.tier = { ...member('gold', 'week', 'cancelled'), expiresAt: new Date(Date.now() - 14 * 60_000).toISOString() };
    const html = render();
    expect(html).not.toBe('');
    has(html, 'You&#x27;re on Gold · Weekly', '$34.99', '$19.99'); // Gold monthly and Silver monthly: the real switches
    lacks(html, '$12.99', '$7.99', 'Weekly</button>'); // not Gold weekly (their own plan), nor Silver weekly
  });

  it('a plan with no end date is not treated as ended', () => {
    state.tier = { ...member('gold', 'month'), expiresAt: null };
    has(render(), 'highest plan');
  });

  it('a cancelled plan that still runs gets the same options as a renewing one (Silver monthly: Gold monthly only), and still says when it ends', () => {
    state.tier = member('silver', 'month', 'cancelled');
    const html = render();
    has(html, 'Ends on', '$34.99');
    lacks(html, 'Renews on', '$19.99', 'Weekly</button>'); // no cheaper or same plan; the weekly tab has nothing to offer
  });

  it('a legacy "Premium" member (no Silver / Gold plan) gets the calm "You\'re on Premium" screen, not a close', () => {
    state.tier = { ...member('silver', 'month'), silver: false, gold: false, legacy: true, unlimited: true };
    const html = render();
    has(html, 'You&#x27;re on Premium', 'Everything in Premium is unlocked.', 'Close');
    lacks(html, 'Try again');
  });

  it('the page never renders an empty string for a member who opened it', () => {
    const everyone: Array<Record<string, unknown>> = [
      member('silver', 'week'), member('silver', 'month'), member('gold', 'week'), member('gold', 'month'),
      member('gold', 'month', 'cancelled'), { ...member('gold', 'month'), silver: false, gold: false, legacy: true },
      { ...member('gold', 'week'), expiresAt: new Date(Date.now() - 60_000).toISOString() },
    ];
    for (const tier of everyone) {
      for (const offers of [allPrices(), { ...allPrices(), byPeriod: { week: { offers: {}, canChoose: false, only: null }, month: { offers: {}, canChoose: false, only: null } } }]) {
        state.tier = tier;
        state.offers = offers;
        expect(render()).not.toBe('');
      }
    }
  });

  it('the comparison shows the plan they hold on the left instead of Free', () => {
    state.tier = member('silver', 'month');
    const html = render();
    expect(html).not.toMatch(/>Free</);
  });
});

describe('PremiumUpgrade: a member is never thrown off the page', () => {
  it('Gold monthly, running or cancelled: "Your plan" is drawn (never nothing) and nothing closes the page', () => {
    for (const status of ['active', 'cancelled']) {
      platform.native = true;
      platform.name = 'ios';
      state.tier = member('gold', 'month', status);
      const onClose = vi.fn();
      const html = render(onClose);
      expect(html).not.toBe('');
      has(html, 'Your plan', 'You&#x27;re on Gold · Monthly', 'highest plan', 'Change or resume plan', 'Close');
      expect(onClose).not.toHaveBeenCalled();
      if (status === 'cancelled') has(html, 'Ends on', 'To keep it or pick a different plan, open your App Store subscriptions.');
      else has(html, 'Renews on');
    }
  });

  it('a cancelled member who still has upgrades keeps them, with a small "Change or resume" link', () => {
    platform.native = true;
    platform.name = 'ios';
    state.tier = member('silver', 'month', 'cancelled');
    has(render(), '$34.99', 'Ends on', 'Change or resume in the App Store');
  });

  it('a legacy Premium member and a Gold weekly member whose store has nothing are not closed either', () => {
    const onClose = vi.fn();
    state.tier = { ...member('silver', 'month'), silver: false, gold: false, legacy: true, unlimited: true };
    expect(render(onClose)).not.toBe('');
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('PremiumUpgrade: what the store says the account owns', () => {
  const ownStore = (...ids: string[]) => {
    // the receipts on the phone: a transaction of each owned plan that ends in the future
    const transactions = ids.map((id) => ({ products: [{ id }], expirationDate: new Date(Date.now() + 86_400_000) }));
    (globalThis as unknown as { window: unknown }).window = { CdvPurchase: { store: { get: (id: string) => ({ owned: ids.includes(id) }), localReceipts: [{ transactions }] } } };
  };
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('the database says free but the store says Gold monthly is owned: Gold monthly is not offered, and a Restore card is', () => {
    platform.native = true;
    platform.name = 'ios';
    ownStore('com.driplove.dating.premium.monthlysub3');
    const html = render();
    has(html, 'We found your Gold subscription', 'Restore', '$19.99'); // Silver monthly is still on offer
    lacks(html, '$34.99');
  });

  it('the store plugin says Gold monthly is owned but the receipts show it ended: no Restore card, every plan on offer (the false alarm)', () => {
    platform.native = true;
    platform.name = 'ios';
    const id = 'com.driplove.dating.premium.monthlysub3';
    (globalThis as unknown as { window: unknown }).window = { CdvPurchase: { store: { get: () => ({ owned: true }), localReceipts: [{ transactions: [{ products: [{ id }], expirationDate: new Date(Date.now() - 40 * 86_400_000) }, { products: [{ id }] }] }] } } };
    const html = render();
    lacks(html, 'We found your');
    has(html, '$19.99', '$34.99');
  });

  it('nothing owned: no Restore card, every plan on offer', () => {
    platform.native = true;
    platform.name = 'ios';
    ownStore();
    const html = render();
    has(html, '$19.99', '$34.99');
    lacks(html, 'We found your');
  });

  it('a paid member is not shown the Restore card (their records already know the plan)', () => {
    platform.native = true;
    platform.name = 'ios';
    state.tier = member('silver', 'week');
    ownStore('com.driplove.dating.premium.silverweekly');
    lacks(render(), 'We found your');
  });
});

describe('PremiumUpgrade: it shows what the store really has, by name and colour', () => {
  const emptyPeriod = { offers: {}, canChoose: false, only: null } as PlanOffers;
  const lone = (plan: PremiumPlanId): PeriodOffers => ({
    byPeriod: { week: emptyPeriod, month: { offers: { [plan]: offer(plan, 'month') }, canChoose: false, only: plan } },
    periods: ['month'], saving: {}, ready: true,
  });

  it('only Silver on offer: it is Silver (name, price, silver colours, "Continue with Silver"), never gold', () => {
    platform.native = true;
    platform.name = 'ios';
    state.offers = lone('silver');
    const html = render();
    has(html, 'Silver', '$19.99', 'Continue with Silver', 'slate-');
    lacks(html, 'Continue with Gold', 'Gold</', '$34.99', 'be reached');
  });

  it('only Gold on offer: it is Gold (name, price, gold colours, "Continue with Gold")', () => {
    platform.native = true;
    platform.name = 'ios';
    state.offers = lone('gold');
    const html = render();
    has(html, 'Gold', '$34.99', 'Continue with Gold');
    lacks(html, 'Continue with Silver', '$19.99', 'be reached');
  });

  it('both on offer: both, Gold selected first', () => {
    platform.native = true;
    platform.name = 'ios';
    const html = render();
    has(html, '$19.99', '$34.99', 'Continue with Gold');
  });

  it('on the apps with NO plan from the store: an honest message and Try again - never a leftover price, and no gold card', () => {
    platform.native = true;
    platform.name = 'ios';
    state.offers = { byPeriod: { week: emptyPeriod, month: emptyPeriod }, periods: ['month'], saving: {}, ready: true };
    const html = render();
    has(html, 'Prices come from the App Store and can&#x27;t be reached right now.', 'Try again');
    lacks(html, '$19.99', 'Monthly subscription', 'border-yellow-400/60');
  });

  it('the same on Android names Google Play', () => {
    platform.native = true;
    platform.name = 'android';
    state.offers = { byPeriod: { week: emptyPeriod, month: emptyPeriod }, periods: ['month'], saving: {}, ready: true };
    has(render(), 'Prices come from Google Play and can&#x27;t be reached right now.');
  });
});
