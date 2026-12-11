import { supabase } from '@/integrations/supabase/client';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import { refreshMemberTier } from '@/hooks/useGoldMember';
import { fetchLatestSubscriptionRow, fetchSubscriptionStatus } from '@/utils/launchPrefetch';
import type { BoughtTier } from '@/components/premium/unlockedFeatures';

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
 * expected tier never shows within the timeout but an entitled row does, that tier is reported rather than failing.
 * Tolerates the `tier` column not existing yet (older database): then any entitled row counts, shown as Silver.
 * The server has normally written the plan before this runs, so the first read is immediate and the next ones come quickly.
 */
export async function waitForPremiumActivation(
  userId: string,
  expectedTier: BoughtTier | null = null,
  timeoutMs = 15000,
): Promise<{ activated: boolean; tier: BoughtTier }> {
  const start = Date.now();
  let entitledTier: BoughtTier | null = null;
  let withTier = true;
  const delays = [300, 500, 700];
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
      entitledTier = tier;
      if (!expectedTier || tier === expectedTier) return { activated: true, tier };
    }
    await new Promise((r) => setTimeout(r, delays[attempt++] ?? 1000));
  }
  return entitledTier ? { activated: true, tier: entitledTier } : { activated: false, tier: 'silver' };
}

/**
 * Brings every part of the running app to the new plan BEFORE the "what's unlocked" page shows: the shared member tier
 * (limits, Boost, Liked, the Premium page) and the shared subscription answers the rest of the app reads. One round of
 * parallel reads, so the page opens with everything already unlocked and nothing loads after it.
 */
export async function syncAppToNewPlan(userId: string): Promise<void> {
  await Promise.allSettled([
    refreshMemberTier(),
    fetchSubscriptionStatus(userId, { fresh: true }),
    fetchLatestSubscriptionRow(userId, { fresh: true }),
  ]);
}
