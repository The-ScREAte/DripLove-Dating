import { supabase } from '@/integrations/supabase/client';
import { fetchMyProfile } from '@/utils/myProfile';

/**
 * Launch head start for a signed-in person.
 *
 * On a cold start the app used to wait for three things one after the other before the first DripCheck card could
 * even be asked for: the routing check in Index.tsx, then the MainApp code, then MainApp's own profile ->
 * photos -> subscription requests (each waiting for the previous one). The same three reads are started here the
 * moment the stored session is found (src/main.tsx), so they travel while the routing check and the code are still
 * loading; MainApp picks the answers up instead of asking again.
 *
 * Read-only, the caller's own rows only, used once: MainApp takes the entry on mount and every later refresh asks
 * the server as before. An entry older than MAX_AGE_MS (or for another account) is ignored.
 */
type MyProfileResult = Awaited<ReturnType<typeof fetchMyProfile>>;
type OwnImageRow = { image_url: string; is_approved: boolean | null; moderation_status: string | null };
type OwnImagesResult = { data: OwnImageRow[] | null; error: unknown };
type SubscriptionResult = { data: unknown; error: unknown };

export interface LaunchPrefetch {
  profile: Promise<MyProfileResult>;
  images: Promise<OwnImagesResult>;
  subscription: Promise<SubscriptionResult>;
}

const MAX_AGE_MS = 20_000;
let entry: { userId: string; at: number; data: LaunchPrefetch } | null = null;

/** The member's own photos, as MainApp reads them (rejected/superseded rows with image_order -1 left out). */
export const fetchOwnImages = (userId: string): Promise<OwnImagesResult> =>
  Promise.resolve(
    supabase
      .from('user_images')
      .select('image_url, is_approved, moderation_status')
      .eq('user_id', userId)
      .neq('image_order', -1)
      .order('image_order', { ascending: true }),
  ).then(
    (r) => ({ data: (r.data as OwnImageRow[] | null) ?? null, error: r.error }),
    (error) => ({ data: null, error }),
  );

/**
 * Shared reads of the member's own plan. At launch MainApp, DripCheck, Circle, Liked Me and every free-trial / upgrade
 * hook asked the server the same three questions on their own (plan status x5, subscription row x6, auth user x3 on a
 * cold start). Now callers that ask within SHARED_MAX_AGE_MS of each other get the same answer (one request in flight,
 * reused for a few seconds; a failed answer is never reused). `fresh: true` always asks the server again - used after a
 * purchase, a realtime change to the subscription row, coming back to the app, or an explicit refetch().
 */
const SHARED_MAX_AGE_MS = 5000;
const sharedReads = new Map<string, { settledAt: number; promise: Promise<{ data: unknown; error: unknown }> }>();
function sharedRead<T extends { data: unknown; error: unknown }>(key: string, run: () => Promise<T>, fresh = false): Promise<T> {
  const hit = sharedReads.get(key);
  if (!fresh && hit && (hit.settledAt === 0 || Date.now() - hit.settledAt < SHARED_MAX_AGE_MS)) return hit.promise as Promise<T>;
  const entry = { settledAt: 0, promise: null as unknown as Promise<T> };
  entry.promise = run().then((result) => {
    // A purchase refresh supersedes any older free-plan request still travelling.
    const latest = sharedReads.get(key);
    if (latest && latest !== entry) return latest.promise as Promise<T>;
    if (result.error) {
      if (sharedReads.get(key) === entry) sharedReads.delete(key);
    } else {
      entry.settledAt = Date.now();
    }
    return result;
  });
  sharedReads.set(key, entry);
  return entry.promise;
}

/** For tests and sign-out: forget every shared answer. */
export const clearSharedReads = (): void => sharedReads.clear();

export const fetchSubscriptionStatus = (userId: string, opts: { fresh?: boolean } = {}): Promise<SubscriptionResult> =>
  sharedRead(`plan-status:${userId}`, () =>
    Promise.resolve(supabase.rpc('get_current_subscription_status', { p_user_id: userId })).then(
      (r) => ({ data: r.data as unknown, error: r.error as unknown }),
      (error) => ({ data: null, error }),
    ), opts.fresh);

export type LatestSubscriptionRow = { plan_name: string; status: string; expires_at: string | null; payment_method: string | null; tier?: string | null; legacy_unlimited?: boolean | null; billing_period?: string | null };
/** The member's newest user_subscriptions row (null when there is none). */
export const fetchLatestSubscriptionRow = (userId: string, opts: { fresh?: boolean } = {}): Promise<{ data: LatestSubscriptionRow | null; error: unknown }> =>
  sharedRead(`plan-row:${userId}`, () =>
    Promise.resolve(
      supabase
        .from('user_subscriptions')
        .select('plan_name, status, expires_at, payment_method, tier, legacy_unlimited')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ).then(
      (r) => ({ data: (r.data as LatestSubscriptionRow | null) ?? null, error: r.error as unknown }),
      (error) => ({ data: null, error }),
    ), opts.fresh);

/** Has this account ever had an Apple/Google subscription row (any status)? */
export const fetchHadStoreSubscription = (userId: string): Promise<{ data: boolean; error: unknown }> =>
  sharedRead(`plan-store-history:${userId}`, () =>
    Promise.resolve(
      supabase
        .from('user_subscriptions')
        .select('id')
        .eq('user_id', userId)
        .in('payment_method', ['apple', 'google'])
        .limit(1)
        .maybeSingle(),
    ).then(
      (r) => ({ data: !r.error && !!r.data, error: r.error as unknown }),
      (error) => ({ data: false, error }),
    ));

export const startLaunchPrefetch = (userId: string | null | undefined): void => {
  if (!userId) return;
  if (entry && entry.userId === userId && Date.now() - entry.at < MAX_AGE_MS) return;
  const profile: Promise<MyProfileResult> = fetchMyProfile(userId).catch((error) => ({ data: null, error }));
  entry = {
    userId,
    at: Date.now(),
    data: { profile, images: fetchOwnImages(userId), subscription: fetchSubscriptionStatus(userId) },
  };
};

/** Hands the head start to its one consumer (MainApp's first profile load). Null when there is none to use. */
export const takeLaunchPrefetch = (userId: string | null | undefined): LaunchPrefetch | null => {
  const current = entry;
  entry = null;
  if (!current || !userId || current.userId !== userId) return null;
  if (Date.now() - current.at > MAX_AGE_MS) return null;
  return current.data;
};
