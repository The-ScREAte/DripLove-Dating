// Liked Me teaser photos for free members.
//
// A free member sees that people liked them, but not who. To make the locked cards feel real, each one
// shows that person's photo heavily blurred. The blur is done HERE, not on the phone: the app receives
// only a 12x16 JPEG per card (a few hundred bytes), so there is nothing to un-blur and no photo URL
// (which contains the liker's user id) ever reaches the device.
//
// POST (user JWT) { offset?: number, limit?: number }
//   -> { previews: [{ likedAt: string, preview: string | null }] }  same rows/order as get_likers_teaser()

import { serve } from 'https://deno.land/std@0.208.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0'
import { Image } from 'https://deno.land/x/imagescript@1.2.17/mod.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

const PREVIEW_W = 12
const PREVIEW_H = 16
const CONCURRENCY = 6
const MAX_SOURCE_BYTES = 2_500_000
const PUBLIC_MARKER = '/storage/v1/object/public/user-photos/'

// Same photo, same preview: kept for the life of this worker.
const previewCache = new Map<string, string>()

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

/** `<user>/<name>` -> `<user>/thumbs/<name>` (the small copy every photo has since 2026-11). */
function thumbnailUrl(url: string): string | null {
  const raw = url.replace('/storage/v1/render/image/public/', '/storage/v1/object/public/').split('?')[0]
  const at = raw.indexOf(PUBLIC_MARKER)
  if (at === -1) return null
  const path = raw.slice(at + PUBLIC_MARKER.length)
  const slash = path.lastIndexOf('/')
  if (slash <= 0 || path.slice(0, slash).endsWith('/thumbs')) return null
  return `${raw.slice(0, at + PUBLIC_MARKER.length)}${path.slice(0, slash)}/thumbs/${path.slice(slash + 1)}`
}

async function fetchBytes(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) })
    if (!res.ok) { await res.body?.cancel(); return null }
    const len = Number(res.headers.get('content-length') ?? 0)
    if (len > MAX_SOURCE_BYTES) { await res.body?.cancel(); return null }
    const buf = new Uint8Array(await res.arrayBuffer())
    return buf.byteLength > MAX_SOURCE_BYTES ? null : buf
  } catch {
    return null
  }
}

async function makePreview(imageUrl: string): Promise<string | null> {
  const cached = previewCache.get(imageUrl)
  if (cached) return cached
  // Only our own storage (never fetch an arbitrary URL from the database).
  if (!imageUrl.startsWith(`${SUPABASE_URL}${PUBLIC_MARKER}`)) return null
  const thumb = thumbnailUrl(imageUrl)
  const bytes = (thumb ? await fetchBytes(thumb) : null) ?? await fetchBytes(imageUrl)
  if (!bytes) return null
  try {
    const img = await Image.decode(bytes)
    // Centre-crop to 3:4 (the card's shape), then shrink to 12x16.
    const targetRatio = PREVIEW_W / PREVIEW_H
    let cw = img.width, ch = img.height
    if (cw / ch > targetRatio) cw = Math.max(1, Math.round(ch * targetRatio))
    else ch = Math.max(1, Math.round(cw / targetRatio))
    const x = Math.floor((img.width - cw) / 2), y = Math.floor((img.height - ch) / 2)
    const small = img.crop(x, y, cw, ch).resize(PREVIEW_W, PREVIEW_H)
    const jpeg = await small.encodeJPEG(70)
    let bin = ''
    for (const b of jpeg) bin += String.fromCharCode(b)
    const dataUrl = `data:image/jpeg;base64,${btoa(bin)}`
    if (previewCache.size > 2000) previewCache.clear()
    previewCache.set(imageUrl, dataUrl)
    return dataUrl
  } catch {
    return null
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const token = (req.headers.get('Authorization') ?? '').replace(/^bearer\s+/i, '').trim()
  if (!token) return json({ error: 'unauthorized' }, 401)
  const { data: auth, error: authError } = await admin.auth.getUser(token)
  const userId = auth?.user?.id
  if (authError || !userId) return json({ error: 'unauthorized' }, 401)

  let body: { offset?: unknown; limit?: unknown } = {}
  try { body = await req.json() } catch { /* empty body is fine */ }
  const limit = Math.min(Math.max(Number(body.limit) || 30, 1), 100)
  const offset = Math.max(Number(body.offset) || 0, 0)

  const { data: rows, error } = await admin.rpc('likers_teaser_photos', {
    p_user_id: userId, p_limit: limit, p_offset: offset,
  })
  if (error) {
    console.error('likers_teaser_photos failed', error.message)
    return json({ error: 'unavailable' }, 503)
  }

  const list = (Array.isArray(rows) ? rows : []) as { liked_at: string; image_url: string | null }[]
  const previews: { likedAt: string; preview: string | null }[] = new Array(list.length)
  let next = 0
  const worker = async () => {
    while (next < list.length) {
      const i = next++
      const row = list[i]
      previews[i] = { likedAt: row.liked_at, preview: row.image_url ? await makePreview(row.image_url) : null }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker))

  return json({ previews }, 200)
})
