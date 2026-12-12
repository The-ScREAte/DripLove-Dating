import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  return { ...actual, Capacitor: { ...actual.Capacitor, isNativePlatform: () => false, getPlatform: () => 'web' } };
});
vi.mock('@/integrations/supabase/client', () => ({ supabase: { auth: { getSession: vi.fn(), getUser: vi.fn(), onAuthStateChange: vi.fn() }, from: vi.fn(), functions: { invoke: vi.fn() } } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }), toast: vi.fn() }));
vi.mock('@/popups/hooks', () => ({ usePopupBusy: vi.fn() }));
vi.mock('@/utils/iap', () => ({ isIOS: () => false, isNativeApp: () => false }));
vi.mock('../../iap', () => ({ buyPlan: vi.fn(), restorePurchases: vi.fn() }));
vi.mock('../../iap-google', () => ({ buyGooglePlan: vi.fn(), canUseGoogleIAP: () => false, restoreGooglePurchases: vi.fn(), isAndroid: () => false, getGoogleProducts: vi.fn(() => []) }));
vi.mock('../PaystackPaymentModal', () => ({ default: () => null }));
vi.mock('@/hooks/usePricingConfig', () => ({ usePricingConfig: () => ({ loading: false, displayPrice: '$19.99', price: 19.99 }) }));
vi.mock('@/hooks/useFreeTrialOffer', () => ({ useFreeTrialOffer: () => ({ eligibleForTrial: false, offerInfo: { hasFreeTrial: false, trialDays: null, trialPeriodLabel: '', priceAfterTrial: null } }) }));
vi.mock('@/services/exchangeRateService', () => ({ convertCurrency: vi.fn() }));

const state = vi.hoisted(() => ({
  tier: { loaded: true, premium: false, gold: false, silver: false, unlimited: false, legacy: false, period: 'month', expiresAt: null, status: null } as Record<string, unknown>,
  offers: null as unknown,
  subscriptionLoading: false,
}));
vi.mock('@/hooks/useGoldMember', () => ({ useMemberTier: () => state.tier }));
vi.mock('@/hooks/usePlanOffers', () => ({ usePlanOffers: () => state.offers }));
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
  loaded: true, premium: true, gold: plan === 'gold', silver: plan === 'silver', unlimited: plan === 'gold', legacy: false, period, expiresAt: '2027-01-10T10:00:00.000Z', status,
});

const render = () => renderToStaticMarkup(<PremiumUpgrade currentUser={{ id: 'user-1' }} onClose={vi.fn()} />);
const has = (html: string, ...texts: string[]) => texts.forEach((x) => expect(html).toContain(x));
const lacks = (html: string, ...texts: string[]) => texts.forEach((x) => expect(html).not.toContain(x));

beforeEach(() => {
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

  it('Gold monthly: nothing to buy, the page renders nothing (it closes itself)', () => {
    state.tier = member('gold', 'month');
    expect(render()).toBe('');
  });

  it('Gold monthly does NOT close before the prices have loaded, nor before the plan is known', () => {
    state.tier = member('gold', 'month');
    state.offers = allPrices(false);
    expect(render()).not.toBe('');
    state.offers = allPrices(true);
    state.tier = { ...member('gold', 'month'), loaded: false };
    expect(render()).not.toBe('');
  });

  it('a cancelled plan that still runs gets the same options as a renewing one (Silver monthly: Gold monthly only), and still says when it ends', () => {
    state.tier = member('silver', 'month', 'cancelled');
    const html = render();
    has(html, 'Ends on', '$34.99');
    lacks(html, 'Renews on', '$19.99', 'Weekly</button>'); // no cheaper or same plan; the weekly tab has nothing to offer
  });

  it('a legacy "Premium" member (no Silver / Gold plan) has nothing to buy: the page renders nothing', () => {
    state.tier = { ...member('silver', 'month'), silver: false, gold: false, legacy: true, unlimited: true };
    expect(render()).toBe('');
  });

  it('the comparison shows the plan they hold on the left instead of Free', () => {
    state.tier = member('silver', 'month');
    const html = render();
    expect(html).not.toMatch(/>Free</);
  });
});
