import { supabase } from '@/integrations/supabase/client';

// Tells the server that the signed-in member opened someone's profile info (DripCheck "more info", a Circle
// profile, a liker on Liked Me, a match's profile in Chat). The server records it and decides whether the other
// person gets an anonymous "someone viewed your profile" push - with its own pacing, quiet hours, block and match
// rules (record_profile_view). Fire-and-forget: never blocks or breaks the screen it's called from.

export type ProfileViewSource = 'dripcheck' | 'circle' | 'liked' | 'chat';

// The server ignores repeats within 6 hours anyway; this just saves the round trip when someone opens and closes
// the same profile a few times in a row.
const LOCAL_REPEAT_MS = 10 * 60 * 1000;
const lastSent = new Map<string, number>();

type RpcClient = { rpc: (fn: string, params: Record<string, unknown>) => PromiseLike<{ error: unknown }> };

export function recordProfileView(viewedId: string | null | undefined, source: ProfileViewSource): void {
  if (!viewedId || typeof viewedId !== 'string') return;
  const now = Date.now();
  const last = lastSent.get(viewedId);
  if (last && now - last < LOCAL_REPEAT_MS) return;
  lastSent.set(viewedId, now);
  try {
    Promise.resolve(
      (supabase as unknown as RpcClient).rpc('record_profile_view', { p_viewed_id: viewedId, p_source: source })
    )
      .then(({ error }) => {
        if (error) lastSent.delete(viewedId);
      })
      .catch(() => lastSent.delete(viewedId));
  } catch {
    lastSent.delete(viewedId);
  }
}
