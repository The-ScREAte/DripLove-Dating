/**
 * Asks the App Store / Google Play for the product list again.
 *
 * The purchase plugin only reloads on `store.update()`, and it refuses to do that more than once every 10 minutes
 * (`minTimeBetweenUpdates`). That is right for refreshing prices in the background, but wrong for a member who is looking
 * at "the store can't be reached": their one retry would be silently skipped. So the throttle is lifted for this one call
 * and put back afterwards.
 *
 * Never throws; resolves when the store has answered (or could not be asked).
 */
type UpdatableStore = { update?: () => Promise<unknown> | void; minTimeBetweenUpdates?: number };

export async function reloadStoreProducts(): Promise<void> {
  try {
    const store = (window as unknown as { CdvPurchase?: { store?: UpdatableStore } }).CdvPurchase?.store;
    if (!store || typeof store.update !== 'function') return;
    const previous = store.minTimeBetweenUpdates;
    try {
      if (typeof previous === 'number') store.minTimeBetweenUpdates = 0;
      await store.update();
    } finally {
      if (typeof previous === 'number') store.minTimeBetweenUpdates = previous;
    }
  } catch {
    // the store could not be asked: the caller simply reads what it has
  }
}
