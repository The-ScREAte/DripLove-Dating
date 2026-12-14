import { supabase } from '@/integrations/supabase/client';

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
const rpc: Rpc = (fn, args) => (supabase as unknown as { rpc: Rpc }).rpc(fn, args);

export interface ServerSwipe {
  /** false when the server functions aren't deployed yet - the caller then uses the older two-call path */
  available: boolean;
  data?: Record<string, unknown> | null;
  error?: unknown;
  /** the server's own answer: today's swipe count, when it gave one */
  usage: number | null;
  /** the server refused because the daily limit is used up */
  limitReached: boolean;
}

let missing = false;
// The server's swipe function takes the card's slot / position / chance / deck only once the matching migration is
// applied; until then (or when it refuses them) the plain two-argument call is used - same function, same answer.
let metaMissing = false;
// The extended call answered with a server-side error (not "missing") this many times in a row: stop sending the extras.
let metaServerErrors = 0;
const META_SERVER_ERRORS_BEFORE_OFF = 3;
// An error that carries a database / API code means the SERVER answered and rolled the swipe back - safe to ask again
// without the extras. A network failure (no code) may have committed with the answer lost: never asked twice.
const isServerRefusal = (e: { code?: string; message?: string } | null) => !!e && typeof e.code === 'string' && e.code.length > 0;
const isMissing = (e: { code?: string; message?: string } | null) =>
  !!e && (e.code === 'PGRST202' || e.code === '42883' || /could not find the function|does not exist/i.test(e.message || ''));

/** Where the card came from (server deck): reported with the swipe so the system can learn from it. Optional. */
export interface SwipeMeta {
  slot?: string | null;
  position?: number | null;
  chance?: number | null;
  deckId?: string | null;
}

/** Only the facts that are present: an absent field is left out, so the server's defaults apply. */
export const swipeMetaArgs = (meta: SwipeMeta | null | undefined): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  if (!meta) return out;
  if (meta.slot) out.p_slot = meta.slot;
  if (typeof meta.position === 'number' && Number.isFinite(meta.position)) out.p_position = Math.round(meta.position);
  if (typeof meta.chance === 'number' && Number.isFinite(meta.chance)) out.p_chance = meta.chance;
  if (meta.deckId) out.p_deck_id = meta.deckId;
  return out;
};

const shape = (data: unknown, error: { code?: string; message?: string } | null): ServerSwipe => {
  const d = (data && typeof data === 'object' ? (data as Record<string, unknown>) : null) as Record<string, unknown> | null;
  return {
    available: true,
    data: d,
    error: error ?? undefined,
    usage: typeof d?.current_usage === 'number' ? (d.current_usage as number) : null,
    limitReached: d?.limit_reached === true,
  };
};

/** For tests. */
export const resetDiscoverSwipeState = (): void => {
  missing = false;
  metaMissing = false;
  metaServerErrors = 0;
};

/**
 * Like/pass + daily-limit check + usage count in ONE database call (the plan is read on the server).
 * Falls back (available:false) until the migration is applied.
 */
export async function discoverSwipeRpc(kind: 'like' | 'pass', targetId: string, meta?: SwipeMeta | null): Promise<ServerSwipe> {
  if (missing) return { available: false, usage: null, limitReached: false };
  const extra = metaMissing ? {} : swipeMetaArgs(meta);
  const withMeta = Object.keys(extra).length > 0;
  let { data, error } = await rpc('discover_swipe', { kind_param: kind, target_param: targetId, ...extra });
  if (withMeta && isMissing(error)) {
    // The extended function is not there (yet): remember, and ask the plain way - this swipe must not be lost.
    metaMissing = true;
    ({ data, error } = await rpc('discover_swipe', { kind_param: kind, target_param: targetId }));
  }
  if (withMeta && error && !isMissing(error) && isServerRefusal(error) && (data as { limit_reached?: boolean } | null)?.limit_reached !== true) {
    // The server refused the swipe WITH the extras (rolled back): send it plain, so a like is never left to the slower
    // fallback path just because the extras failed. The swipe itself is still sent exactly once.
    metaServerErrors += 1;
    if (metaServerErrors >= META_SERVER_ERRORS_BEFORE_OFF) metaMissing = true;
    ({ data, error } = await rpc('discover_swipe', { kind_param: kind, target_param: targetId }));
  } else if (withMeta && !error) {
    metaServerErrors = 0;
  }
  if (isMissing(error)) {
    missing = true;
    return { available: false, usage: null, limitReached: false };
  }
  return shape(data, error);
}

/** Undo the last pass: the server enforces the daily undo limit and gives the swipe back. */
export async function undoPassRpc(targetId: string): Promise<ServerSwipe & { undosUsed: number | null; notFound: boolean }> {
  if (missing) return { available: false, usage: null, limitReached: false, undosUsed: null, notFound: false };
  const { data, error } = await rpc('undo_pass', { target_param: targetId });
  if (isMissing(error)) {
    missing = true;
    return { available: false, usage: null, limitReached: false, undosUsed: null, notFound: false };
  }
  const base = shape(data, error);
  return {
    ...base,
    undosUsed: typeof base.data?.undos_used === 'number' ? (base.data.undos_used as number) : null,
    notFound: base.data?.error === 'not_found',
  };
}
