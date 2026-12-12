import { readProductOwnership } from '@/utils/storeOwnership';
import { allProductIds, periodForProductId, planForProductId, type HeldPlan, type StorePlatform } from '@/constants/premiumPlans';

/**
 * The plans the STORE says this account already holds (a transaction of the plan that has not ended yet, read from the receipts on
 * the phone: see storeOwnership.ts), whatever our own database says.
 * Used so a plan the account already has is never sold again (the store would refuse it with "already owned"), and so the
 * member is offered a Restore instead. Empty on the web.
 */
export function readStoreOwnedPlans(platform: StorePlatform | null): HeldPlan[] {
  if (!platform || typeof window === 'undefined') return [];
  const owned: HeldPlan[] = [];
  for (const id of allProductIds(platform)) {
    // from the receipts (some transaction of it ends in the future), not from the plugin's own `owned` flag
    if (readProductOwnership(id)?.owned !== true) continue;
    const plan = planForProductId(id);
    if (!plan) continue;
    const period = periodForProductId(id);
    if (!owned.some((o) => o.plan === plan && o.period === period)) owned.push({ plan, period });
  }
  return owned;
}
