// check-location-integrity
//
// Tells the app whether the connection it is calling from is hiding where it is (VPN, Tor, hosting network), so
// sign-up and location changes can be stopped with a clear message. It answers only about the CALLER's own
// connection and returns nothing sensitive, so it runs without a login (sign-up happens before one exists).
//
// Safety rules:
//   * Fails OPEN: if the lookup is slow, down, rate limited or odd, the answer is "not blocked". A real member is never
//     locked out by our provider having a bad minute.
//   * The raw IP is never stored: only a salted hash, the country the IP is in and what was flagged.
//   * At most 30 checks a minute per IP, and a short in-memory cache so repeated taps do not spend lookups.

import { serve } from 'https://deno.land/std@0.208.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { clientIpFrom, decideLocationCheck, type IpIntel } from '../_shared/location-check.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
// Optional: an ipapi.is key lifts the free daily limit. Without it the free tier is used.
const IPAPI_KEY = Deno.env.get('IPAPI_IS_KEY') || ''
const HASH_SALT = Deno.env.get('LOCATION_CHECK_SALT') || 'driplove-location-check'

const admin = SUPABASE_URL && SERVICE_KEY ? createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } }) : null

const cache = new Map<string, { at: number; verdict: ReturnType<typeof decideLocationCheck> }>()
const hits = new Map<string, number[]>()
const CACHE_MS = 30 * 60 * 1000

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function lookup(ip: string): Promise<IpIntel | null> {
  try {
    const url = `https://api.ipapi.is/?q=${encodeURIComponent(ip)}${IPAPI_KEY ? `&key=${encodeURIComponent(IPAPI_KEY)}` : ''}`
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) return null
    return (await res.json()) as IpIntel
  } catch {
    return null
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const ip = clientIpFrom(req.headers)
  // No usable IP (local testing, odd proxy): nothing to judge.
  if (!ip) return json({ blocked: false })

  const now = Date.now()
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000)
  recent.push(now)
  hits.set(ip, recent)
  if (recent.length > 30) return json({ blocked: false, throttled: true })

  const cached = cache.get(ip)
  let verdict = cached && now - cached.at < CACHE_MS ? cached.verdict : null
  let looked = false
  if (!verdict) {
    const intel = await lookup(ip)
    looked = intel !== null
    verdict = decideLocationCheck(intel)
    if (looked) cache.set(ip, { at: now, verdict })
    if (cache.size > 2000) cache.clear()
  }

  // Keep a small audit trail for admins (hash only). Best effort, never blocks the answer.
  if (admin && looked && (verdict.blocked || verdict.proxyOnly)) {
    try {
      const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
      let userId: string | null = null
      if (token) {
        const { data } = await admin.auth.getUser(token)
        userId = data?.user?.id ?? null
      }
      await admin.from('location_checks').insert({
        user_id: userId,
        ip_hash: await sha256(`${HASH_SALT}:${ip}`),
        ip_country: verdict.ipCountry ?? null,
        blocked: verdict.blocked,
        reason: verdict.reason ?? (verdict.proxyOnly ? 'proxy' : null),
      })
    } catch {
      /* the audit row is optional */
    }
  }

  return json({ blocked: verdict.blocked, reason: verdict.reason ?? null, ipCountry: verdict.ipCountry ?? null })
})
