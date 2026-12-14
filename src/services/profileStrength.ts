// Profile strength - get_profile_strength() (matching upgrade). A 0-100 score for how active, complete and responsive my
// profile is, the one next step that helps most, and (only with 200+ views and under 2% liked) a few gentle tips.
// Looks, popularity and payments are never part of it. The RPC comes from a migration applied later: while it is missing
// (or fails) there is simply no meter - no errors, no toasts.
import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

interface RpcError {
  code?: string;
  message?: string;
}
interface LooseClient {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: RpcError | null }>;
}
const sb = supabase as unknown as LooseClient;

export interface StrengthStep {
  key: string;
  title: string;
  hint: string;
}
export interface StrengthPart {
  key: string;
  points: number;
  max: number;
}
export interface ProfileStrengthData {
  /** 0-100 */
  score: number;
  /** How much the profile's effort counts in who sees it (0.7 - 1.5); null when not sent. */
  effortMultiplier: number | null;
  parts: StrengthPart[];
  /** The one thing that would help most; null when there is nothing left to suggest. */
  nextStep: StrengthStep | null;
  /** Only returned for members with many views and few likes. */
  tips: StrengthStep[];
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const step = (raw: unknown): StrengthStep | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const title = typeof r.title === 'string' ? r.title.trim() : '';
  if (!title) return null;
  return { key: String(r.key ?? title), title, hint: typeof r.hint === 'string' ? r.hint.trim() : '' };
};

export function mapProfileStrength(raw: unknown): ProfileStrengthData | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  if (r.score == null || !Number.isFinite(Number(r.score))) return null;
  const partsRaw = r.parts && typeof r.parts === 'object' ? (r.parts as Record<string, { points?: unknown; max?: unknown }>) : {};
  const parts = Object.entries(partsRaw).map(([key, p]) => ({ key, points: num(p?.points), max: num(p?.max) }));
  const mult = Number(r.effort_multiplier);
  return {
    score: Math.max(0, Math.min(100, Math.round(num(r.score)))),
    effortMultiplier: r.effort_multiplier != null && Number.isFinite(mult) ? mult : null,
    parts,
    nextStep: step(r.next_step),
    tips: (Array.isArray(r.tips) ? r.tips : []).map(step).filter((x): x is StrengthStep => !!x),
  };
}

const TTL_MS = 2 * 60_000;
// Everything is kept per member: a different member (logout / account switch) never sees or reuses another's answer.
let cache: { userId: string; at: number; data: ProfileStrengthData | null } | null = null;
let inFlight: { userId: string; promise: Promise<ProfileStrengthData | null> } | null = null;
let absent = false;

/** My profile strength; null when the server does not have it (yet), the call failed or there is no member. Cached for 2 minutes. */
export function loadProfileStrength(userId: string | null | undefined, force = false): Promise<ProfileStrengthData | null> {
  if (!userId || absent) return Promise.resolve(null);
  if (!force && cache && cache.userId === userId && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.data);
  if (inFlight && inFlight.userId === userId) return inFlight.promise;
  const promise = (async () => {
    try {
      const { data, error } = await sb.rpc('get_profile_strength');
      if (error) {
        // "function not found" = not applied yet: stop asking for this session
        if (/could not find the function|does not exist|schema cache/i.test(error.message || '') || ['PGRST202', '42883', '404'].includes(String(error.code))) absent = true;
        return null;
      }
      const mapped = mapProfileStrength(data);
      cache = { userId, at: Date.now(), data: mapped };
      return mapped;
    } catch {
      return null;
    } finally {
      if (inFlight && inFlight.userId === userId) inFlight = null;
    }
  })();
  inFlight = { userId, promise };
  return promise;
}

/** Tests / sign-out. */
export function resetProfileStrength() {
  cache = null;
  inFlight = null;
  absent = false;
}

/** The strength for the Profile page; null until it is known, for another member's answer, and for good when the server has none. */
export function useProfileStrength(userId: string | null | undefined, enabled = true): ProfileStrengthData | null {
  const [state, setState] = useState<{ userId: string | null; data: ProfileStrengthData | null }>({
    userId: userId ?? null,
    data: cache && cache.userId === userId ? cache.data : null,
  });
  useEffect(() => {
    if (!enabled || !userId) return undefined;
    let alive = true;
    void loadProfileStrength(userId).then((d) => {
      if (alive) setState({ userId, data: d });
    });
    return () => {
      alive = false;
    };
  }, [enabled, userId]);
  if (!enabled || !userId || state.userId !== userId) return null;
  return state.data;
}
