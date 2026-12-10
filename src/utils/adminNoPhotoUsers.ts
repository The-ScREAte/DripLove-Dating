import { supabase } from '@/integrations/supabase/client';
import { adminGetProfiles } from '@/utils/adminProfiles';
import { isMissingRpcError } from '@/utils/profileColumns';

/**
 * Members without a live profile photo, for the admin Content tab.
 * "Live" is the same rule the Discover/Circle ranking uses: an approved photo that is not the hidden reference slot
 * (user_images.is_approved = true and image_order <> -1).
 */
export type NoPhotoReason = 'never_uploaded' | 'removed' | 'pending' | 'unknown';

export interface NoPhotoUser {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  country: string;
  accountStatus: string;
  archived: boolean;
  joinedAt: string | null;
  lastSeenAt: string | null;
  reason: NoPhotoReason;
  removedCount: number;
}

export interface NoPhotoPage {
  users: NoPhotoUser[];
  total: number;
  error: string | null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const REASONS: ReadonlySet<string> = new Set(['never_uploaded', 'removed', 'pending']);

/** One database row (from the RPC or the fallback query) as a clean, fully-defined record. */
export function normalizeNoPhotoRow(row: Record<string, unknown>): NoPhotoUser {
  const reason = text(row.reason);
  return {
    id: text(row.id),
    firstName: text(row.first_name),
    lastName: text(row.last_name),
    email: text(row.email),
    country: text(row.country),
    accountStatus: text(row.account_status) || 'active',
    archived: row.is_archived === true,
    joinedAt: text(row.created_at) || null,
    lastSeenAt: text(row.last_seen) || text(row.last_login_at) || text(row.created_at) || null,
    reason: REASONS.has(reason) ? (reason as NoPhotoReason) : 'unknown',
    removedCount: typeof row.removed_count === 'number' ? row.removed_count : 0,
  };
}

/** Keeps a search term safe inside a PostgREST `or(...)` filter. */
export function cleanSearch(raw: string): string {
  return raw.replace(/[,()*%\\"'`:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export async function fetchUsersWithoutPhotos(opts: { limit?: number; offset?: number; search?: string } = {}): Promise<NoPhotoPage> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  const offset = Math.max(0, opts.offset ?? 0);
  const search = cleanSearch(opts.search ?? '');

  // The function is newer than the generated database types, hence the loose typing on these two calls.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const rpc = await supabase.rpc('admin_users_without_photos' as any, {
    p_limit: limit,
    p_offset: offset,
    p_search: search || null,
  } as any);
  /* eslint-enable @typescript-eslint/no-explicit-any */
  if (!rpc.error) {
    const rows = (rpc.data as Array<Record<string, unknown>> | null) ?? [];
    const total = rows.length > 0 && typeof rows[0].total_count === 'number' ? (rows[0].total_count as number) : offset + rows.length;
    return { users: rows.map(normalizeNoPhotoRow), total, error: null };
  }
  if (!isMissingRpcError(rpc.error)) return { users: [], total: 0, error: rpc.error.message || 'Could not load the list' };

  // The database function is not deployed yet: ask the table directly. A member with no live photo is one whose
  // (filtered) photo embed is empty. The reason is not known on this path.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let q: any = supabase
    .from('profiles')
    .select(
      'id, first_name, last_name, country, account_status, is_archived, created_at, last_login_at, live:user_images!user_images_user_id_fkey!left(id)',
      { count: 'exact' },
    )
    .eq('is_admin', false)
    .eq('live.is_approved', true)
    .neq('live.image_order', -1)
    .is('live', null);
  if (search) q = q.or(`first_name.ilike.%${search}%,last_name.ilike.%${search}%`);
  const direct = await q.order('created_at', { ascending: false }).order('id', { ascending: true }).range(offset, offset + limit - 1);
  if (direct.error) return { users: [], total: 0, error: direct.error.message || 'Could not load the list' };

  const rows = (direct.data as Array<Record<string, unknown>> | null) ?? [];
  // Emails come through the same admin read the Users tab uses (it keeps working after the column lockdown).
  const emails = new Map<string, string>();
  if (rows.length > 0) {
    const profiles = await adminGetProfiles<{ id: string; email?: string }>({
      ids: rows.map((r) => text(r.id)),
      limit: rows.length,
      fallbackColumns: 'id, email',
    });
    for (const p of profiles.data ?? []) emails.set(p.id, text(p.email));
  }
  const total = typeof direct.count === 'number' ? direct.count : offset + rows.length;
  return { users: rows.map((r) => normalizeNoPhotoRow({ ...r, email: emails.get(text(r.id)) ?? '' })), total, error: null };
}
