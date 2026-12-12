import { afterEach, describe, expect, it } from 'vitest';
import { describeStorePlans } from '../storeDiagnostics';

const setStore = (products: Record<string, unknown>) => {
  (globalThis as unknown as { window: unknown }).window = { CdvPurchase: { store: { get: (id: string) => products[id] } } };
};
afterEach(() => { delete (globalThis as unknown as { window?: unknown }).window; });

describe('describeStorePlans', () => {
  it('says, for each of the four plans, what the store gave the app', () => {
    setStore({
      'com.driplove.dating.premium.monthlysub2': { canPurchase: true, pricing: { price: '$19.99' } },
      'com.driplove.dating.premium.monthlysub3': { canPurchase: false, owned: true, pricing: { price: '$34.99' } },
      'com.driplove.dating.premium.goldweekly': { canPurchase: false, pricing: { price: '$12.99' } },
    });
    expect(describeStorePlans('ios')).toEqual([
      'Silver monthly: buyable $19.99',
      'Silver weekly: not returned by the store (is it approved and in the same group?)',
      'Gold monthly: already owned by this account ($34.99)',
      'Gold weekly: loaded ($12.99), but not buyable right now',
    ]);
  });
  it('has nothing to say on the web', () => {
    expect(describeStorePlans(null)).toEqual(['No store on this device (web).']);
  });
});
