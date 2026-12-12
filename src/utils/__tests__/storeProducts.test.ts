import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadStoreProducts } from '../storeProducts';

const setStore = (store: unknown) => {
  (globalThis as unknown as { window: unknown }).window = { CdvPurchase: store === undefined ? undefined : { store } };
};

describe('reloadStoreProducts', () => {
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('lifts the plugin\'s 10-minute update throttle for the call, then puts it back', async () => {
    const seen: number[] = [];
    const store = {
      minTimeBetweenUpdates: 600000,
      update: vi.fn(async () => { seen.push(store.minTimeBetweenUpdates); }),
    };
    setStore(store);
    await reloadStoreProducts();
    expect(store.update).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([0]);
    expect(store.minTimeBetweenUpdates).toBe(600000);
  });

  it('puts the throttle back even when the store fails', async () => {
    const store = { minTimeBetweenUpdates: 600000, update: vi.fn(async () => { throw new Error('offline'); }) };
    setStore(store);
    await expect(reloadStoreProducts()).resolves.toBeUndefined();
    expect(store.minTimeBetweenUpdates).toBe(600000);
  });

  it('does nothing, and does not throw, when there is no store', async () => {
    setStore(undefined);
    await expect(reloadStoreProducts()).resolves.toBeUndefined();
    setStore({});
    await expect(reloadStoreProducts()).resolves.toBeUndefined();
  });
});
