import { useEffect, useSyncExternalStore } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import type { LatestSubscriptionRow } from '@/utils/launchPrefetch';
import type { PremiumPeriod } from '@/constants/premiumPlans';

export interface MemberTier {
  /** The subscription row has been read (until then nothing is limited client-side; the server is the authority). */
  loaded: boolean;
  /** Has an active paid plan (Silver or Gold). */
  premium: boolean;
  /** An active Gold subscription. */
  gold: boolean;
  /** An active Silver subscription: paid, not Gold, not grandfathered. These are the capped members. */
  silver: boolean;
  /** Unlimited swipes and undos: Gold, or a Premium member from before the tiers (grandfathered on the server). */
  unlimited: boolean;
  /** A Premium member from before the tiers (shown as plain "Premium", unlimited). */
  legacy: boolean;
  /** Billing period of the plan (user_subscriptions.billing_period; a row without one is monthly). */
  period: PremiumPeriod;
  /** When the current period ends / renews (ISO), and the subscription status. */
  expiresAt: string | null;
  status: string | null;
}

const UNKNOWN: MemberTier = { loaded: false, premium: false, gold: false, silver: false, unlimited: true, legacy: false, period: 'month', expiresAt: null, status: null };

// One shared copy for the whole app (Discover, Liked Me, Boost, hellos, countries, Profile...), so a purchase or a renewal
// is seen everywhere at once instead of each screen keeping the tier it read when it opened.
let current: MemberTier = UNKNOWN;
let currentUserId: string | null = null;
let revision = 0;
let channelUserId: string | null = null;
let channel: ReturnType<typeof supabase.channel> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const periodOf = (value: string | null | undefined): PremiumPeriod => (value === 'week' ? 'week' : 'month');
const set = (next: MemberTier) => {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  emit();
};

/** Apply the already-verified purchase row without another network trip. */
export function applyConfirmedMemberTier(userId: string, row: LatestSubscriptionRow): void {
  if (currentUserId && currentUserId !== userId) return;
  currentUserId = userId;
  revision++;
  const premium = isEntitledToPremium(row);
  const gold = premium && row.tier === 'gold';
  const legacy = premium && !gold && row.legacy_unlimited === true;
  set({ loaded: true, premium, gold, silver: premium && !gold && !legacy,
    unlimited: gold || legacy, legacy, period: periodOf(row.billing_period), expiresAt: row.expires_at, status: row.status });
  // The confirmed row may not carry the billing period (the shared plan read does not select it): read it, so a weekly member
  // is never taken for a monthly one.
  if (premium && row.billing_period === undefined) void read(userId);
}

/** Called whenever the shared member tier changes (a purchase, a renewal, a downgrade seen live). Returns the unsubscribe. */
export function onMemberTierChange(cb: (tier: MemberTier) => void): () => void {
  const l = () => cb(current);
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

async function read(userId: string): Promise<void> {
  const readRevision = revision;
  try {
    const query = (columns: string) =>
      supabase.from('user_subscriptions').select(columns).eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
    let { data, error } = await query('plan_name, status, expires_at, tier, legacy_unlimited, billing_period');
    // a database without the billing_period column yet: read the rest (everything is then monthly)
    if (error) ({ data, error } = await query('plan_name, status, expires_at, tier, legacy_unlimited'));
    if (userId !== currentUserId || readRevision !== revision) return; // a confirmed purchase superseded this read
    if (error) return; // keep what we had (unlimited while unknown: the server decides)
    const row = data as unknown as { plan_name?: string; status?: string; expires_at?: string; tier?: string; legacy_unlimited?: boolean; billing_period?: string | null } | null;
    const premium = !!row && isEntitledToPremium(row);
    const gold = premium && row?.tier === 'gold';
    const unlimited = premium && (gold || row?.legacy_unlimited === true);
    set({
      loaded: true,
      premium,
      gold,
      silver: premium && !unlimited,
      unlimited,
      legacy: premium && !gold && row?.legacy_unlimited === true,
      period: periodOf(row?.billing_period),
      expiresAt: row?.expires_at ?? null,
      status: row?.status ?? null,
    });
  } catch {
    /* unchanged */
  }
}

/** Read the member's plan again now (after a purchase, a restore, a renewal...). Safe to call from anywhere. */
export function refreshMemberTier(): Promise<void> {
  return currentUserId ? read(currentUserId) : Promise.resolve();
}

function watch(userId: string) {
  if (channelUserId === userId) return;
  if (channel) void supabase.removeChannel(channel);
  channelUserId = userId;
  channel = supabase
    .channel(`member-tier-${userId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'user_subscriptions', filter: `user_id=eq.${userId}` }, () => {
      void read(userId);
    })
    .subscribe();
}

/**
 * The member's tier. While loading, or before the tier columns exist, a member is shown as unlimited so nobody is ever
 * blocked by a guess; the server enforces the real caps either way. Pass `isPremium` (the app's own premium flag) so the
 * plan is read again the moment premium turns on or off.
 */
export function useMemberTier(userId: string | null | undefined, isPremium?: boolean): MemberTier {
  const tier = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
    () => UNKNOWN,
  );

  useEffect(() => {
    if (!userId) return;
    if (currentUserId !== userId) {
      currentUserId = userId;
      current = UNKNOWN;
      emit();
    }
    watch(userId);
    void read(userId);
  }, [userId, isPremium]);

  return userId ? tier : UNKNOWN;
}

/** Is this member on an active Gold subscription? */
export function useGoldMember(userId: string | null | undefined): boolean {
  return useMemberTier(userId).gold;
}
