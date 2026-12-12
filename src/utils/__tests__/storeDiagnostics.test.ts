import { afterEach, describe, expect, it } from 'vitest';
import { describeStorePlans } from '../storeDiagnostics';

const DAY = 86_400_000;
const setStore = (products: Record<string, unknown>, receipts: Array<{ transactions: unknown[] }> = []) => {
  (globalThis as unknown as { window: unknown }).window = { iapInitialized: true, CdvPurchase: { store: { get: (id: string) => products[id], localReceipts: receipts } } };
};
const tx = (id: string, endsInMs: number | null) => ({ products: [{ id }], expirationDate: endsInMs === null ? undefined : new Date(Date.now() + endsInMs) });
afterEach(() => { delete (globalThis as unknown as { window?: unknown }).window; });

describe('describeStorePlans', () => {
  it('says, for each of the four plans, what the store gave the app', () => {
    setStore({
      'com.driplove.dating.premium.monthlysub2': { canPurchase: true, pricing: { price: '$19.99' } },
      'com.driplove.dating.premium.monthlysub3': { canPurchase: false, owned: true, pricing: { price: '$34.99' } },
      'com.driplove.dating.premium.goldweekly': { canPurchase: false, pricing: { price: '$12.99' } },
    }, [{ transactions: [tx('com.driplove.dating.premium.monthlysub3', 2 * DAY)] }]);
    const lines = describeStorePlans('ios');
    expect(lines[0]).toBe('Silver monthly: buyable $19.99');
    expect(lines[1]).toBe('Silver weekly: not returned by the store (is it approved and in the same group?)');
    expect(lines[2]).toMatch(/^Gold monthly: held by this account until .+ \(\$34\.99\)$/);
    expect(lines[3]).toBe('Gold weekly: loaded ($12.99), but not buyable right now');
  });
  it('says when the store\'s flag is a false alarm that the receipts overrule', () => {
    setStore({ 'com.driplove.dating.premium.monthlysub3': { canPurchase: false, owned: true, pricing: { price: '$34.99' } } },
      [{ transactions: [tx('com.driplove.dating.premium.monthlysub3', -50 * DAY)] }]);
    expect(describeStorePlans('ios')[2]).toMatch(/^Gold monthly: buyable \(\$34\.99\); the store's own flag says owned but the receipts show it ended .+ \(ignored\)$/);
  });
  it('has nothing to say on the web', () => {
    expect(describeStorePlans(null)).toEqual(['No store on this device (web).']);
  });
});
