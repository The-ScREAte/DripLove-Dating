import { supabase } from '@/integrations/supabase/client';
import { isEntitledToPremium } from '@/utils/subscriptionEntitlement';
import { applyConfirmedMemberTier } from '@/hooks/useGoldMember';
import { fetchLatestSubscriptionRow, fetchSubscriptionStatus } from '@/utils/launchPrefetch';
import type { BoughtTier } from '@/components/premium/unlockedFeatures';
import { publishSubscriptionUpdate } from '@/utils/subscriptionUpdates';
import { writeCachedPremiumStatus } from '@/utils/premiumStatusCache';

export const IAP_EXPECTED_PLAN_STORAGE_KEY = 'driplove_iap_expected_plan';

/** How long an expected plan stays valid: long enough for a slow Apple check plus the retries that follow it. */
const EXPECTED_PLAN_TTL_MS = 10 * 60 * 1000;

export type BillingPeriod = 'week' | 'month';

export interface ExpectedPlanDetails {
  plan: BoughtTier;
  /** null when the writer did not know it (an older app version): then only the tier is matched. */
  period: BillingPeriod | null;
}

/** Remember what was just bought, so the progress page can wait for exactly that plan (tier and billing period). */
export function writeExpectedPlan(plan: BoughtTier, period: BillingPeriod | null = null): void {
  try {
    localStorage.setItem(IAP_EXPECTED_PLAN_STORAGE_KEY, JSON.stringify({ plan, period, at: Date.now() }));
  } catch {
    // ignore
  }
}

/** The plan src/iap.ts / src/iap-google.ts just bought or validated (kept for 10 minutes), or null. */
export function readExpectedPlanDetails(): ExpectedPlanDetails | null {
  try {
    const raw = localStorage.getItem(IAP_EXPECTED_PLAN_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as { plan?: string; period?: string; at?: number }) : null;
    if (parsed && typeof parsed.at === 'number' && Date.now() - parsed.at < EXPECTED_PLAN_TTL_MS && (parsed.plan === 'gold' || parsed.plan === 'silver')) {
      return { plan: parsed.plan, period: parsed.period === 'week' || parsed.period === 'month' ? parsed.period : null };
    }
  } catch {
    // ignore
  }
  return null;
}

/** The tier of the plan just bought (PaymentSuccess.tsx only needs this), or null. */
export function readExpectedPlan(): BoughtTier | null {
  return readExpectedPlanDetails()?.plan ?? null;
}

export function clearExpectedPlan(): void {
  try { localStorage.removeItem(IAP_EXPECTED_PLAN_STORAGE_KEY); } catch { /* ignore */ }
}

/** Poll delays: the plan is caught within a moment of the server writing it, then it settles to one read a second. */
export const ACTIVATION_POLL_DELAYS_MS = [120, 200, 300, 400, 600, 800];
const ACTIVATION_POLL_STEADY_MS = 1000;

/** Columns to read, newest schema first; an older database simply lacks the last ones. */
const SELECT_VARIANTS = [
  'plan_name, status, expires_at, tier, billing_period',
  'plan_name, status, expires_at, tier',
  'plan_name, status, expires_at',
] as const;

type ActivationRow = { plan_name?: string; status?: string; expires_at?: string | null; tier?: string | null; billing_period?: string | null };

const sleepUnlessAborted = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

/**
 * Waits until the member's newest subscription row is entitled AND (when we know what was bought) shows that tier - and that
 * billing period, when the database has the column (a row without one is monthly). A Silver member buying Gold is already
 * "premium", so entitlement alone is true at once, before the Gold row exists. If the expected plan never shows within the
 * timeout, do not celebrate the old plan as the purchased plan.
 * Tolerates older databases without the `billing_period` / `tier` columns. Stops early when `opts.signal` aborts.
 * The server has normally written the plan before this runs, so the first read is immediate.
 */
export async function waitForPremiumActivation(
  userId: string,
  expectedTier: BoughtTier | null = null,
  timeoutMs = 20000,
  opts: { period?: BillingPeriod | null; signal?: AbortSignal } = {},
): Promise<{ activated: boolean; tier: BoughtTier }> {
  const start = Date.now();
  let variant = 0;
  let attempt = 0;
  while (Date.now() - start < timeoutMs && !opts.signal?.aborted) {
    const { data, error } = await supabase
      .from('user_subscriptions')
      .select(SELECT_VARIANTS[variant])
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error && variant < SELECT_VARIANTS.length - 1) {
      variant += 1; // a column this database does not have yet: read again right away without it
      continue;
    }
    const row = (error ? null : data) as ActivationRow | null;
    if (isEntitledToPremium(row)) {
      const tier: BoughtTier = row?.tier === 'gold' ? 'gold' : 'silver';
      const periodKnown = variant === 0; // the billing_period column was readable
      const periodOk = !opts.period || !periodKnown || (row?.billing_period ?? 'month') === opts.period;
      if ((!expectedTier || tier === expectedTier) && periodOk) return { activated: true, tier };
    }
    await sleepUnlessAborted(ACTIVATION_POLL_DELAYS_MS[attempt++] ?? ACTIVATION_POLL_STEADY_MS, opts.signal);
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
