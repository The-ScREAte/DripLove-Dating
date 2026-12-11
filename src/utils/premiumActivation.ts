import { supabase } from '@/integrations/supabase/client';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import { applyConfirmedMemberTier } from '@/hooks/useGoldMember';
import { fetchLatestSubscriptionRow, fetchSubscriptionStatus } from '@/utils/launchPrefetch';
import type { BoughtTier } from '@/components/premium/unlockedFeatures';
import { publishSubscriptionUpdate } from '@/utils/subscriptionUpdates';
import { writeCachedPremiumStatus } from '@/utils/premiumStatusCache';

export const IAP_EXPECTED_PLAN_STORAGE_KEY = 'driplove_iap_expected_plan';

/** The tier src/iap.ts / src/iap-google.ts just validated (kept for 3 minutes), or null. */
export function readExpectedPlan(): BoughtTier | null {
  try {
    const raw = localStorage.getItem(IAP_EXPECTED_PLAN_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as { plan?: string; at?: number }) : null;
    if (parsed && typeof parsed.at === 'number' && Date.now() - parsed.at < 3 * 60 * 1000 && (parsed.plan === 'gold' || parsed.plan === 'silver')) return parsed.plan;
  } catch {
    // ignore
  }
  return null;
}

export function clearExpectedPlan(): void {
  try { localStorage.removeItem(IAP_EXPECTED_PLAN_STORAGE_KEY); } catch { /* ignore */ }
}

/**
 * Waits until the member's newest subscription row is entitled AND (when we know which tier was bought) shows that tier.
 * A Silver member buying Gold is already "premium", so entitlement alone is true at once, before the Gold row exists. If the
 * expected tier never shows within the timeout, do not celebrate the old plan as the purchased plan.
 * Tolerates the `tier` column not existing yet (older database): then any entitled row counts, shown as Silver.
 * The server has normally written the plan before this runs, so the first read is immediate and the next ones come quickly.
 */
export async function waitForPremiumActivation(
  userId: string,
  expectedTier: BoughtTier | null = null,
  timeoutMs = 20000,
): Promise<{ activated: boolean; tier: BoughtTier }> {
  const start = Date.now();
  let withTier = true;
  const delays = [120, 200, 300, 400]; // then every 0.4 s: the plan is caught within a moment of the server writing it
  let attempt = 0;
  while (Date.now() - start < timeoutMs) {
    const { data, error } = await supabase
      .from('user_subscriptions')
      .select(withTier ? 'plan_name, status, expires_at, tier' : 'plan_name, status, expires_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error && withTier) {
      withTier = false; // no tier column here: read again without it right away
      continue;
    }
    if (!error && isEntitledToPremium(data as { plan_name?: string; status?: string; expires_at?: string | null } | null)) {
      const tier: BoughtTier = (data as { tier?: string } | null)?.tier === 'gold' ? 'gold' : 'silver';
      if (!expectedTier || tier === expectedTier) return { activated: true, tier };
    }
    await new Promise((r) => setTimeout(r, delays[attempt++] ?? 400));
  }
  return { activated: false, tier: expectedTier ?? 'silver' };
}

/**
 * Brings every part of the running app to the new plan BEFORE the "what's unlocked" page shows: the shared member tier
 * (limits, Boost, Liked, the Premium page) and the shared subscription answers the rest of the app reads. One round of
 * parallel reads, so the page opens with everything already unlocked and nothing loads after it.
 */
export async function syncAppToNewPlan(userId: string, expectedTier: BoughtTier | null = null): Promise<void> {
  const [statusResult, rowResult] = await Promise.all([
    fetchSubscriptionStatus(userId, { fresh: true }),
    fetchLatestSubscriptionRow(userId, { fresh: true }),
  ]);
  const status = Array.isArray(statusResult.data) ? statusResult.data[0] : statusResult.data;
  const row = rowResult.data;
  const inactiveStatus = typeof status === 'object' && status !== null && 'is_active' in status && status.is_active !== true;
  if (statusResult.error || rowResult.error || !row || !isEntitledToPremium(row) ||
      inactiveStatus || !isEntitledToPremium(status as { plan_name?: string; status?: string; expires_at?: string | null } | null) || (expectedTier && (row.tier === 'gold' ? 'gold' : 'silver') !== expectedTier)) {
    throw new Error('Premium access has not finished updating. Please check again.');
  }
  const { data: { session } } = await supabase.auth.getSession();
  if (session?.user.id !== userId) throw new Error('Sign in to the account that made this purchase.');
  writeCachedPremiumStatus(userId, true);
  publishSubscriptionUpdate({ userId, subscription: row });
  applyConfirmedMemberTier(userId, row);
}
