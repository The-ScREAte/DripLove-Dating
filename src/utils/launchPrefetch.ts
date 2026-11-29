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

export const fetchSubscriptionStatus = (userId: string): Promise<SubscriptionResult> =>
  Promise.resolve(supabase.rpc('get_current_subscription_status', { p_user_id: userId })).then(
    (r) => ({ data: r.data as unknown, error: r.error as unknown }),
    (error) => ({ data: null, error }),
  );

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
