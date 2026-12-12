import { afterEach, describe, expect, it } from 'vitest';
import { isBuyableProduct, readProductOwnership } from '../storeOwnership';
import { selectPurchasableProduct } from '../iapOfferInfo';

const DAY = 86_400_000;
const GOLD_MONTH = 'com.driplove.dating.premium.monthlysub3';
const SILVER_MONTH = 'com.driplove.dating.premium.monthlysub2';

type Tx = { products: Array<{ id: string }>; expirationDate?: Date | null; isPending?: boolean };
const tx = (id: string, endsInMs: number | null, extra: Partial<Tx> = {}): Tx => ({ products: [{ id }], expirationDate: endsInMs === null ? undefined : new Date(Date.now() + endsInMs), ...extra });
const setWindow = (receipts: Array<{ transactions: Tx[] }> | undefined, flags: { iapInitialized?: boolean } = { iapInitialized: true }) => {
  (globalThis as unknown as { window: unknown }).window = { ...flags, CdvPurchase: { store: { localReceipts: receipts } } };
};
afterEach(() => { delete (globalThis as unknown as { window?: unknown }).window; });

describe('readProductOwnership', () => {
  it('cannot read the receipts on the web or before the store is up: null', () => {
    expect(readProductOwnership(GOLD_MONTH)).toBeNull();
    setWindow(undefined);
    expect(readProductOwnership(GOLD_MONTH)).toBeNull();
  });
  it('a plan whose every transaction has ended is not held', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, -60 * DAY), tx(GOLD_MONTH, -30 * DAY)] }]);
    const o = readProductOwnership(GOLD_MONTH);
    expect(o?.owned).toBe(false);
    expect(o?.latestEndMs).toBeGreaterThan(Date.now() - 31 * DAY);
  });
  it('a plan is held when ANY transaction of it ends in the future, whatever order they are in (the plugin only looks at the oldest)', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, -60 * DAY), tx(GOLD_MONTH, 2 * DAY), tx(GOLD_MONTH, -30 * DAY)] }]);
    expect(readProductOwnership(GOLD_MONTH)?.owned).toBe(true);
  });
  it('a transaction with no end date proves nothing (the plugin counts it as owned for ever)', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, null)] }]);
    expect(readProductOwnership(GOLD_MONTH)?.owned).toBe(false);
  });
  it('an end date years away is a misread, not an active plan', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, 5 * 365 * DAY)] }]);
    expect(readProductOwnership(GOLD_MONTH)?.owned).toBe(false);
  });
  it('only transactions of that product count, across several receipts', () => {
    setWindow([{ transactions: [tx(SILVER_MONTH, 3 * DAY)] }, { transactions: [tx(GOLD_MONTH, -DAY)] }]);
    expect(readProductOwnership(GOLD_MONTH)?.owned).toBe(false);
    expect(readProductOwnership(SILVER_MONTH)?.owned).toBe(true);
  });
  it('a purchase still being processed is reported', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, null, { isPending: true })] }]);
    expect(readProductOwnership(GOLD_MONTH)?.pending).toBe(true);
  });
});

describe('isBuyableProduct', () => {
  it('the plugin\'s yes is a yes', () => {
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: true })).toBe(true);
  });
  it('the plugin says no but the receipts show the plan ended: buyable (the false alarm)', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, -30 * DAY), tx(GOLD_MONTH, null)] }]);
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(true);
  });
  it('the plugin says no and the account really holds the plan: not buyable', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, 2 * DAY)] }]);
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(false);
  });
  it('a purchase in progress is not buyable again', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, null, { isPending: true })] }]);
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(false);
  });
  it('before the store has started, or when the receipts cannot be read, the plugin\'s no stands', () => {
    setWindow([{ transactions: [] }], {});
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(false);
    setWindow(undefined);
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(false);
  });
  it('a "no" with no transaction of the product behind it has another cause and stands', () => {
    setWindow([{ transactions: [] }]);
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(false);
    setWindow([{ transactions: [tx(SILVER_MONTH, -DAY)] }]);
    expect(isBuyableProduct({ id: GOLD_MONTH, canPurchase: false })).toBe(false);
  });
  it('nothing is buyable that does not exist', () => {
    expect(isBuyableProduct(undefined)).toBe(false);
    expect(isBuyableProduct(null)).toBe(false);
  });
});

describe('selectPurchasableProduct with the receipts', () => {
  it('offers both monthly plans again when the plugin wrongly calls them owned but the receipts show they ended', () => {
    setWindow([{ transactions: [tx(GOLD_MONTH, -40 * DAY), tx(SILVER_MONTH, -40 * DAY), tx(SILVER_MONTH, null)] }]);
    const products: Record<string, { id: string; canPurchase: boolean }> = {
      [GOLD_MONTH]: { id: GOLD_MONTH, canPurchase: false },
      [SILVER_MONTH]: { id: SILVER_MONTH, canPurchase: false },
    };
    expect(selectPurchasableProduct((id) => products[id], [GOLD_MONTH])?.id).toBe(GOLD_MONTH);
    expect(selectPurchasableProduct((id) => products[id], [SILVER_MONTH])?.id).toBe(SILVER_MONTH);
  });
});
