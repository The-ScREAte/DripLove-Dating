// Google Play can carry the app's own account id on a purchase (obfuscatedExternalAccountId / obfuscatedAccountId). The purchase
// plugin stores the signed-in member's id there, as is, as its MD5 hash, or as that hash written like a UUID, depending on
// its `obfuscator` setting. When Google's answer has one, a member who is not the one it names must sign in before a
// purchase is activated for them.

/** MD5 (RFC 1321) of a string, as 32 lowercase hex characters. (Not for security: only to recognise the plugin's own id format.) */
export function md5Hex(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0)
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, (bytes.length << 3) >>> 0, true)
  view.setUint32(padded.length - 4, Math.floor(bytes.length / 2 ** 29), true)
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476
  for (let off = 0; off < padded.length; off += 64) {
    const M = Array.from({ length: 16 }, (_, i) => view.getUint32(off + i * 4, true))
    let A = a0, B = b0, C = c0, D = d0
    for (let i = 0; i < 64; i++) {
      let F: number, g: number
      if (i < 16) { F = (B & C) | (~B & D); g = i }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16 }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16 }
      else { F = C ^ (B | ~D); g = (7 * i) % 16 }
      F = (F + A + K[i] + M[g]) >>> 0
      A = D; D = C; C = B
      const s = S[(i >> 4) * 4 + (i % 4)]
      B = (B + ((F << s) | (F >>> (32 - s)))) >>> 0
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0
  }
  const out = new DataView(new ArrayBuffer(16))
  out.setUint32(0, a0, true); out.setUint32(4, b0, true); out.setUint32(8, c0, true); out.setUint32(12, d0, true)
  return Array.from(new Uint8Array(out.buffer), (b) => b.toString(16).padStart(2, '0')).join('')
}

const asUuid = (hex: string): string => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`

/** The account id Google has on the purchase (v2: externalAccountIdentifiers, v3: a top-level field), or null when there is none. */
export function googleAccountIdOf(answer: unknown): string | null {
  const a = answer as { externalAccountIdentifiers?: Record<string, unknown>; obfuscatedExternalAccountId?: unknown; obfuscatedAccountId?: unknown } | null
  const ids = a?.externalAccountIdentifiers
  for (const v of [ids?.obfuscatedExternalAccountId, ids?.obfuscatedAccountId, a?.obfuscatedExternalAccountId, a?.obfuscatedAccountId]) {
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return null
}

/**
 * false only when Google names an account on the purchase and it is not this member. A purchase with no account on it has
 * nothing to compare, so it passes (the purchase plugin only records one when the app sets it).
 */
export function purchaseBelongsToMember(googleAccountId: string | null, userId: string): boolean {
  if (!googleAccountId) return true
  const wanted = userId.toLowerCase()
  const got = googleAccountId.toLowerCase()
  const hash = md5Hex(wanted)
  return got === wanted || got === hash || got === asUuid(hash)
}
