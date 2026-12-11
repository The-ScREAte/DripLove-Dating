import type { PeriodOffers, PlanOffer } from '@/hooks/usePlanOffers';

/**
 * The cheapest single payment Silver is sold at right now (the store's own price on the phone, the price list on the
 * web), with its billing period, for the "From $7.99 a week" line of the upgrade reminder. Null when nothing is on offer yet.
 * Only prices in the same currency are compared; if they differ the monthly one is used (the page's default plan).
 */
export function silverStartingOffer(offers: PeriodOffers): PlanOffer | null {
  const week = offers.byPeriod.week.offers.silver;
  const month = offers.byPeriod.month.offers.silver;
  if (week && month) {
    if (week.currency === month.currency && week.priceMicros > 0 && month.priceMicros > 0) return week.priceMicros <= month.priceMicros ? week : month;
    return month;
  }
  return week ?? month ?? null;
}
