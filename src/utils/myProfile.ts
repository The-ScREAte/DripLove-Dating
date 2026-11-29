import { supabase } from '@/integrations/supabase/client';
import { isMissingRpcError } from '@/utils/profileColumns';

/**
 * The signed-in user's own FULL profiles row (incl. email, zip_code, face_descriptor).
 *
 * Today table-wide SELECT on profiles is granted, so the direct select('*') returns the whole row - it is tried first.
 * The SECURITY DEFINER RPC get_my_profile() only exists once the staged column-privacy migration is applied
 * (supabase/migrations_staged/20261201000000_profiles_column_privacy.sql); after that the direct read is refused
 * with "permission denied" (42501) and this switches to the RPC, and remembers it on this device so later launches
 * go straight to the RPC. Before this order, every launch on a fresh device spent a failing request (404) on the RPC
 * before the profile could load.
 *
 * `userId` is only used for the direct query (the RPC always returns the caller's row).
 */
const VIA_RPC_KEY = 'dl_my_profile_via_rpc';
const viaRpcRemembered = (): boolean => {
  try {
    return localStorage.getItem(VIA_RPC_KEY) === '1';
  } catch {
    return false;
  }
};
const rememberViaRpc = (on: boolean): void => {
  try {
    if (on) localStorage.setItem(VIA_RPC_KEY, '1');
    else localStorage.removeItem(VIA_RPC_KEY);
  } catch {
    /* storage unavailable */
  }
};
const isPermissionDenied = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: string; message?: string };
  return e.code === '42501' || /permission denied/i.test(e.message || '');
};

type MyProfileResult = { data: Record<string, any> | null; error: any };

const viaRpc = async (): Promise<MyProfileResult & { missing?: boolean }> => {
  const rpc = await supabase.rpc('get_my_profile' as any).maybeSingle();
  if (!rpc.error) return { data: (rpc.data as Record<string, any> | null) ?? null, error: null };
  return { data: null, error: rpc.error, missing: isMissingRpcError(rpc.error) };
};

const direct = async (userId: string): Promise<MyProfileResult> => {
  const res = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  return { data: (res.data as Record<string, any> | null) ?? null, error: res.error };
};

export async function fetchMyProfile(userId: string): Promise<MyProfileResult> {
  if (viaRpcRemembered()) {
    const rpc = await viaRpc();
    if (!rpc.missing) return { data: rpc.data, error: rpc.error };
    rememberViaRpc(false); // the RPC is gone again (rolled back): back to the direct read
    return direct(userId);
  }
  const res = await direct(userId);
  if (!res.error || !isPermissionDenied(res.error)) return res;
  const rpc = await viaRpc();
  if (rpc.missing) return res;
  if (!rpc.error) rememberViaRpc(true);
  return { data: rpc.data, error: rpc.error };
}

/**
 * Save the signed-in user's own profile row without `INSERT ... ON CONFLICT DO UPDATE`.
 * PostgREST upserts read `EXCLUDED.<col>` for every payload column, which needs SELECT
 * on those columns - and email / zip_code are not SELECT-able after the column lockdown.
 * UPDATE (returning only `id`) first, INSERT when the row does not exist yet.
 */
export async function upsertOwnProfile(
  userId: string,
  payload: Record<string, any>,
): Promise<{ error: any }> {
  const { id: _ignored, ...rest } = payload;
  const upd = await supabase.from('profiles').update(rest as any).eq('id', userId).select('id');
  if (upd.error) return { error: upd.error };
  if (upd.data && upd.data.length > 0) return { error: null };
  const ins = await supabase.from('profiles').insert({ ...rest, id: userId } as any);
  return { error: ins.error };
}
