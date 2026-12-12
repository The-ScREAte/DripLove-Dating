// Google Play's own word on a subscription: purchases.subscriptionsv2.get -> subscriptionState. Google says to always use
// this rather than assume values from the notification type, so the webhook re-reads it on EVERY notification and the
// validator never grants a purchase that is still pending.

export type GoogleSubscriptionState =
  | 'ACTIVE'
  | 'CANCELED'
  | 'IN_GRACE_PERIOD'
  | 'ON_HOLD'
  | 'PAUSED'
  | 'EXPIRED'
  | 'PENDING'
  | 'PENDING_PURCHASE_CANCELED'
  | 'UNKNOWN'

const KNOWN: GoogleSubscriptionState[] = ['ACTIVE', 'CANCELED', 'IN_GRACE_PERIOD', 'ON_HOLD', 'PAUSED', 'EXPIRED', 'PENDING', 'PENDING_PURCHASE_CANCELED']

/** "SUBSCRIPTION_STATE_ACTIVE" -> 'ACTIVE'; anything unrecognised (or absent: the older v3 answer has none) -> 'UNKNOWN'. */
export const normalizeGoogleState = (raw: unknown): GoogleSubscriptionState => {
  if (typeof raw !== 'string') return 'UNKNOWN'
  const name = raw.replace(/^SUBSCRIPTION_STATE_/, '') as GoogleSubscriptionState
  return KNOWN.includes(name) ? name : 'UNKNOWN'
}

/**
 * The purchase has not been paid yet (Google is still waiting for the payment, e.g. a cash or bank method). Never grant it.
 * v2 says so with the PENDING state; the older v3 answer says paymentState 0.
 */
export const isPendingGooglePurchase = (state: GoogleSubscriptionState, paymentState?: number | null): boolean =>
  state === 'PENDING' || (state === 'UNKNOWN' && paymentState === 0)

export interface GoogleEntitlement {
  /** user_subscriptions.status to write. */
  status: 'active' | 'cancelled' | 'payment_pending' | 'payment_failed' | 'expired'
  /** Does this state give the member Premium right now? */
  entitled: boolean
}

/**
 * What a subscription state means for the member:
 *  ACTIVE -> active; IN_GRACE_PERIOD -> still entitled while Google retries the card (payment_pending);
 *  CANCELED -> entitled until the expiry time, then expired; ON_HOLD -> not entitled (payment_failed);
 *  PAUSED, EXPIRED -> not entitled. PENDING (and an unknown state) -> null: no change, nothing is granted from it.
 */
export const entitlementFromGoogleState = (state: GoogleSubscriptionState, expiryMs: number, now: number): GoogleEntitlement | null => {
  switch (state) {
    case 'ACTIVE':
      return { status: 'active', entitled: true }
    case 'IN_GRACE_PERIOD':
      return { status: 'payment_pending', entitled: true }
    case 'CANCELED':
      return expiryMs > now ? { status: 'cancelled', entitled: true } : { status: 'expired', entitled: false }
    case 'ON_HOLD':
      return { status: 'payment_failed', entitled: false }
    case 'PAUSED':
    case 'EXPIRED':
      return { status: 'expired', entitled: false }
    default:
      return null
  }
}
