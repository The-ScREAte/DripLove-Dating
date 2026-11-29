import { supabase } from '@/integrations/supabase/client';
import { blockRowsFromIds, type BlockRow } from '@/utils/blockRows';

/**
 * Everyone the viewer must not see (and who must not see the viewer): people they blocked AND people who
 * blocked them. RLS on `blocks` only lets a user read rows they created, so a plain table select silently
 * misses "they blocked me"; the get_block_counterparts RPC (SECURITY DEFINER) covers both directions.
 * Until that migration is applied we fall back to the old table select (one direction only).
 */
// DripCheck, Circle and Liked all ask for this within the same second at launch: one request answers all of
// them for 3 seconds. Blocking someone clears it at once (invalidateBlockRows), so a block is never missed.
const SHARE_MS = 3000;
let shared: { userId: string; at: number; promise: Promise<{ data: BlockRow[]; error: unknown }> } | null = null;

export function invalidateBlockRows(): void {
  shared = null;
}

export function fetchBlockRows(userId: string): Promise<{ data: BlockRow[]; error: unknown }> {
  if (shared && shared.userId === userId && Date.now() - shared.at < SHARE_MS) return shared.promise;
  const promise = fetchBlockRowsFresh(userId);
  shared = { userId, at: Date.now(), promise };
  // A failed answer is never reused.
  void promise.then((r) => { if (r.error && shared?.promise === promise) shared = null; });
  return promise;
}

async function fetchBlockRowsFresh(userId: string): Promise<{ data: BlockRow[]; error: unknown }> {
  try {
    const { data, error } = await (supabase as unknown as {
      rpc: (fn: string) => Promise<{ data: unknown; error: unknown }>;
    }).rpc('get_block_counterparts');
    if (!error && Array.isArray(data)) return { data: blockRowsFromIds(data), error: null };
  } catch {
    // fall through to the table select
  }
  const res = await supabase
    .from('blocks')
    .select('blocked_id,blocker_id')
    .or(`blocker_id.eq.${userId},blocked_id.eq.${userId}`);
  return { data: (res.data || []) as BlockRow[], error: res.error };
}
