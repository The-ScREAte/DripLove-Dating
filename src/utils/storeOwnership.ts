/**
 * Whether the member's App Store / Google Play account really HOLDS a subscription right now, read from the receipts on the
 * phone - not from the purchase plugin's own `owned` / `canPurchase` flags.
 *
 * Why: the plugin looks at ONE transaction per product, and it picks the OLDEST (its "find the latest transaction" compares
 * the dates the wrong way round); a transaction with no end date counts as owned for ever. In a test account that has bought
 * the same plan many times, an old leftover transaction therefore made an ended plan look owned (and "not buyable") a few
 * seconds after the page opened, once the receipts had loaded. A subscription is held only if SOME transaction of it has an
 * end date that is still in the future.
 */

type TransactionLike = {
  products?: Array<{ id?: string }>;
  expirationDate?: Date | string | number | null;
  isPending?: boolean;
  isConsumed?: boolean;
};
type ReceiptLike = { transactions?: TransactionLike[] };
type StoreLike = { localReceipts?: ReceiptLike[] };

export interface ProductOwnership {
  /** Some transaction of this product ends in the future. */
  owned: boolean;
  /** A purchase of this product is still being processed. */
  pending: boolean;
  /** The latest end date of any transaction of this product (ms), or null when none has one. */
  latestEndMs: number | null;
  /** How many transactions of this product the phone holds (the plugin's "not buyable" is only a misreading when there is one). */
  transactions: number;
}

/** None of our plans runs longer than a month: an end date further away than this is a misread, never an active plan. */
const LONGEST_PLAN_MS = 45 * 24 * 60 * 60 * 1000;

const endMs = (value: TransactionLike['expirationDate']): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
};

/** null = the receipts cannot be read here (no store, web): callers then fall back to what the plugin says. */
export function readProductOwnership(productId: string, now: number = Date.now()): ProductOwnership | null {
  if (typeof window === 'undefined') return null;
  const store = (window as unknown as { CdvPurchase?: { store?: StoreLike } }).CdvPurchase?.store;
  if (!store || !Array.isArray(store.localReceipts)) return null;
  const result: ProductOwnership = { owned: false, pending: false, latestEndMs: null, transactions: 0 };
  for (const receipt of store.localReceipts) {
    for (const transaction of receipt?.transactions ?? []) {
      if (!transaction?.products?.some((p) => p?.id === productId)) continue;
      result.transactions += 1;
      if (transaction.isPending) result.pending = true;
      const end = endMs(transaction.expirationDate);
      if (end === null) continue;
      if (result.latestEndMs === null || end > result.latestEndMs) result.latestEndMs = end;
      if (end > now && end <= now + LONGEST_PLAN_MS) result.owned = true;
    }
  }
  return result;
}

type BuyableProduct = { id?: string; canPurchase?: boolean };

/**
 * Can this product be offered and ordered? The plugin's yes is taken as it is. Its no is overruled only when the store is up,
 * the phone holds a transaction of this product that the plugin may have misread, AND the receipts prove the account does not
 * hold the plan and has no purchase of it in progress (the false alarm above). A "no" with no transaction behind it has another
 * cause (store not ready, not supported) and stands;
 * StoreKit / Google Play still has the last word when the order is placed ("already subscribed" is handled as such).
 */
export function isBuyableProduct(product: BuyableProduct | null | undefined): boolean {
  if (!product) return false;
  if (product.canPurchase) return true;
  if (!product.id) return false;
  const w = typeof window === 'undefined' ? undefined : (window as unknown as { iapInitialized?: boolean; googleIapInitialized?: boolean });
  if (!w || (w.iapInitialized !== true && w.googleIapInitialized !== true)) return false;
  const ownership = readProductOwnership(product.id);
  return !!ownership && ownership.transactions > 0 && !ownership.owned && !ownership.pending;
}
