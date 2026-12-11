import { describe, expect, it } from 'vitest';
import type { PeriodOffers, PlanOffer } from '@/hooks/usePlanOffers';
import { silverStartingOffer } from '@/utils/upgradeReminder';

const NO_TRIAL = { hasFreeTrial: false, trialDays: null, trialPeriodLabel: '', priceAfterTrial: null };
const offer = (period: 'week' | 'month', price: string, micros: number, currency = 'USD'): PlanOffer => ({
  plan: 'silver', period, productId: `silver_${period}`, price, priceMicros: micros, currency, trial: NO_TRIAL,
});
const empty = { offers: {}, canChoose: false, only: null };
const offers = (week?: PlanOffer, month?: PlanOffer): PeriodOffers => ({
  byPeriod: { week: week ? { ...empty, offers: { silver: week } } : empty, month: month ? { ...empty, offers: { silver: month } } : empty },
  periods: ['month'], saving: {}, ready: true,
});

describe('silverStartingOffer', () => {
  it('picks the cheaper payment when both periods are on offer', () => {
    expect(silverStartingOffer(offers(offer('week', '$7.99', 7_990_000), offer('month', '$19.99', 19_990_000)))?.period).toBe('week');
  });
  it('uses whichever period exists when there is only one', () => {
    expect(silverStartingOffer(offers(undefined, offer('month', '$19.99', 19_990_000)))?.period).toBe('month');
    expect(silverStartingOffer(offers(offer('week', '$7.99', 7_990_000)))?.period).toBe('week');
  });
  it('falls back to monthly when the currencies differ (never compares unlike prices)', () => {
    expect(silverStartingOffer(offers(offer('week', 'GH₵ 99', 99_000_000, 'GHS'), offer('month', '$19.99', 19_990_000)))?.period).toBe('month');
  });
  it('is null when nothing is on offer', () => {
    expect(silverStartingOffer(offers())).toBeNull();
  });
});
