import type { LatestSubscriptionRow } from '@/utils/launchPrefetch';

export interface ConfirmedSubscriptionUpdate {
  userId: string;
  subscription: LatestSubscriptionRow;
}

const listeners = new Set<(update: ConfirmedSubscriptionUpdate) => void>();

/** Only publish after server reads confirm the purchased entitlement and tier. */
export function publishSubscriptionUpdate(update: ConfirmedSubscriptionUpdate): void {
  listeners.forEach((listener) => listener(update));
}

export function onSubscriptionUpdate(listener: (update: ConfirmedSubscriptionUpdate) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}