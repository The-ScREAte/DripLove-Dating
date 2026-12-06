// Decision logic for "is this connection hiding where it is?" (pure, no I/O, unit tested).
//
// The IP-intelligence response shape follows https://api.ipapi.is/ (is_vpn, is_proxy, is_tor, is_datacenter,
// location.country_code). Anything we can't read is treated as "not flagged": the check must never lock a real
// person out because a lookup failed.

export interface IpIntel {
  is_vpn?: boolean
  is_proxy?: boolean
  is_tor?: boolean
  is_datacenter?: boolean
  is_mobile?: boolean
  company?: { name?: string; type?: string }
  asn?: { org?: string; type?: string }
  location?: { country_code?: string }
}

export type BlockReason = 'vpn' | 'tor' | 'datacenter'

export interface LocationVerdict {
  blocked: boolean
  reason?: BlockReason
  ipCountry?: string
  // A plain proxy flag alone is logged but does not block: Apple's iCloud Private Relay and some mobile carriers
  // show up this way, and those are ordinary members.
  proxyOnly?: boolean
}

const APPLE_RELAY = /apple|icloud/i

export function decideLocationCheck(intel: IpIntel | null | undefined): LocationVerdict {
  if (!intel || typeof intel !== 'object') return { blocked: false }
  const ipCountry = intel.location?.country_code ? String(intel.location.country_code).toUpperCase() : undefined
  const owner = `${intel.company?.name ?? ''} ${intel.asn?.org ?? ''}`
  // iCloud Private Relay is privacy for ordinary iPhone users, not a way of faking a place (it keeps your region).
  if (APPLE_RELAY.test(owner)) return { blocked: false, ipCountry }
  if (intel.is_tor) return { blocked: true, reason: 'tor', ipCountry }
  if (intel.is_vpn) return { blocked: true, reason: 'vpn', ipCountry }
  // Cloud / hosting networks: real members do not browse from those. A mobile carrier is never a datacenter.
  if (intel.is_datacenter && !intel.is_mobile) return { blocked: true, reason: 'datacenter', ipCountry }
  return { blocked: false, ipCountry, proxyOnly: intel.is_proxy === true ? true : undefined }
}

/** The caller's IP as the edge network saw it (first hop of x-forwarded-for), or null. */
export function clientIpFrom(headers: { get(name: string): string | null }): string | null {
  const raw = headers.get('cf-connecting-ip') || headers.get('x-real-ip') || headers.get('x-forwarded-for') || ''
  const first = raw.split(',')[0]?.trim() ?? ''
  if (!first) return null
  // Plain IPv4 / IPv6 characters only: this value goes into a URL.
  return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : null
}
