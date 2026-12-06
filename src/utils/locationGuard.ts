import { supabase } from '@/integrations/supabase/client';

/**
 * "Is this connection hiding where it is?" (VPN, Tor, hosting network).
 *
 * Asks the check-location-integrity edge function, which looks at the caller's own IP. It FAILS OPEN on purpose: any
 * error, timeout or missing function answers "not blocked", so a real member is never locked out by a lookup problem
 * (and nothing changes at all until the function is deployed). The answer is remembered for a few minutes so
 * flipping between location fields does not re-ask.
 */
export type LocationGuardResult = { blocked: boolean; reason?: 'vpn' | 'tor' | 'datacenter' | null; ipCountry?: string | null };

const TTL_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 6000;
let cached: { at: number; result: LocationGuardResult } | null = null;
let inFlight: Promise<LocationGuardResult> | null = null;

export function resetLocationGuard(): void {
  cached = null;
  inFlight = null;
}

export async function checkLocationGuard(force = false): Promise<LocationGuardResult> {
  if (!force && cached && Date.now() - cached.at < TTL_MS) return cached.result;
  if (inFlight) return inFlight;
  inFlight = (async (): Promise<LocationGuardResult> => {
    try {
      const call = supabase.functions.invoke('check-location-integrity', { body: {} });
      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS));
      const res = await Promise.race([call, timeout]);
      const data = res && 'data' in res ? (res.data as Partial<LocationGuardResult> | null) : null;
      const result: LocationGuardResult = {
        blocked: data?.blocked === true,
        reason: data?.reason ?? null,
        ipCountry: data?.ipCountry ?? null,
      };
      cached = { at: Date.now(), result };
      return result;
    } catch {
      return { blocked: false };
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export function locationGuardMessage(reason?: string | null): string {
  if (reason === 'tor') return 'DripLove can\'t be used over Tor. Please turn it off, then try again.';
  return 'Please turn off your VPN or proxy. DripLove needs your real location so people nearby are real matches.';
}
