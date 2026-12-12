import { allProductIds, periodForProductId, planForProductId, type HeldPlan, type StorePlatform } from '@/constants/premiumPlans';

type StoreLike = { get?: (id: string) => { owned?: boolean } | undefined };

/**
 * The plans the STORE says this account already owns (our product ids whose product is `owned`), whatever our own database says.
 * Used so a plan the account already has is never sold again (the store would refuse it with "already owned"), and so the
 * member is offered a Restore instead. Empty on the web.
 */
export function readStoreOwnedPlans(platform: StorePlatform | null): HeldPlan[] {
  if (!platform || typeof window === 'undefined') return [];
  const store = (window as unknown as { CdvPurchase?: { store?: StoreLike } }).CdvPurchase?.store;
  if (!store?.get) return [];
  const owned: HeldPlan[] = [];
  for (const id of allProductIds(platform)) {
    let product: { owned?: boolean } | undefined;
    try {
      product = store.get(id);
    } catch {
      continue;
    }
    if (product?.owned !== true) continue;
    const plan = planForProductId(id);
    if (!plan) continue;
    const period = periodForProductId(id);
    if (!owned.some((o) => o.plan === plan && o.period === period)) owned.push({ plan, period });
  }
  return owned;
}
