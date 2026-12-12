import { readProductOwnership } from '@/utils/storeOwnership';
import { PERIODS, PREMIUM_PLANS, planProductIds, type StorePlatform } from '@/constants/premiumPlans';

type StoreProductLike = { canPurchase?: boolean; owned?: boolean; pricing?: { price?: string }; offers?: Array<{ pricingPhases?: Array<{ price?: string }> }> };
type StoreLike = { get?: (id: string) => StoreProductLike | undefined };

/**
 * One line per plan (Silver / Gold, weekly / monthly) saying what the App Store or Google Play gave the app for it: buyable with
 * its price, already owned by this account, loaded but not buyable right now, or not returned at all. Shown only in the hidden
 * status panel on the Premium page (tap the title five times), so "I don't see my plans" can be answered from the phone itself.
 */
export function describeStorePlans(platform: StorePlatform | null): string[] {
  const store = typeof window === 'undefined' ? undefined : (window as unknown as { CdvPurchase?: { store?: StoreLike } }).CdvPurchase?.store;
  if (!platform || !store?.get) return ['No store on this device (web).'];
  const lines: string[] = [];
  for (const plan of PREMIUM_PLANS) {
    for (const period of PERIODS) {
      const label = `${plan.id === 'gold' ? 'Gold' : 'Silver'} ${period === 'week' ? 'weekly' : 'monthly'}`;
      const ids = planProductIds(plan.id, platform, period);
      let state = 'not returned by the store (is it approved and in the same group?)';
      for (const id of ids) {
        let product: StoreProductLike | undefined;
        try {
          product = store.get(id);
        } catch {
          product = undefined;
        }
        if (!product) continue;
        const price = product.pricing?.price ?? product.offers?.[0]?.pricingPhases?.[0]?.price ?? '';
        const tag = price ? ` (${price})` : '';
        const receipts = readProductOwnership(id);
        if (receipts?.owned) state = `held by this account until ${new Date(receipts.latestEndMs as number).toLocaleString()}${tag}`;
        else if (receipts?.pending) state = `a purchase of it is still being processed${tag}`;
        else if (product.canPurchase) state = `buyable${price ? ` ${price}` : ''}`;
        else if (receipts && receipts.transactions > 0) state = `buyable${tag}; the store's own flag says ${product.owned ? 'owned' : 'not buyable'} but the receipts show${receipts.latestEndMs ? ` it ended ${new Date(receipts.latestEndMs).toLocaleDateString()}` : ' no active plan'} (ignored)`;
        else state = `loaded${tag}, but not buyable right now`;
        break;
      }
      lines.push(`${label}: ${state}`);
    }
  }
  return lines;
}
