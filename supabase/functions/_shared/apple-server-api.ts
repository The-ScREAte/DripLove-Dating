// App Store Server API client: "what does Apple say about THIS transaction id?" (GET /inApps/v1/transactions/{id}).
//
// Used when a purchase is not (yet) in the receipt the app sent - the app version already in the store reads a receipt it
// cached at launch, which cannot contain a purchase made a moment ago. Asking Apple for the transaction by id does not
// depend on the receipt at all.
//
// Web Crypto only (no dependencies), and fetch / the JWS verifier are injected, so this file is testable without Deno.

import { mapAppleServerApiStatus } from './iap-purchase-check.ts'

export interface AppStoreCredentials {
  keyId: string
  issuerId: string
  /** The .p8 key (PKCS#8 PEM). Newlines may arrive as literal "\n" from an env var. */
  privateKeyPem: string
  bundleId: string
}

export const PRODUCTION_BASE = 'https://api.storekit.itunes.apple.com'
export const SANDBOX_BASE = 'https://api.storekit-sandbox.itunes.apple.com'

const b64url = (bytes: Uint8Array): string => {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const b64urlJson = (o: unknown): string => b64url(new TextEncoder().encode(JSON.stringify(o)))

/** PEM (BEGIN/END PRIVATE KEY) -> DER bytes. Accepts "\n" written as two characters. */
export function pemToDer(pem: string): Uint8Array {
  const body = pem
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN [A-Z ]+-----/, '')
    .replace(/-----END [A-Z ]+-----/, '')
    .replace(/\s+/g, '')
  const bin = atob(body)
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

/** Reads the four settings; null when any is missing (the feature is then simply off). */
export function readAppStoreCredentials(env: { get(key: string): string | undefined }): AppStoreCredentials | null {
  const keyId = env.get('APPLE_IAP_KEY_ID')
  const issuerId = env.get('APPLE_IAP_ISSUER_ID')
  const privateKeyPem = env.get('APPLE_IAP_PRIVATE_KEY')
  const bundleId = env.get('APPLE_BUNDLE_ID')
  if (!keyId || !issuerId || !privateKeyPem || !bundleId) return null
  return { keyId, issuerId, privateKeyPem, bundleId }
}

/** An ES256 JWT for the App Store Server API (valid 10 minutes, the maximum Apple allows is 60). */
export async function createAppStoreJwt(c: AppStoreCredentials, nowSec: number = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(c.privateKeyPem),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  const header = { alg: 'ES256', kid: c.keyId, typ: 'JWT' }
  const payload = { iss: c.issuerId, iat: nowSec, exp: nowSec + 600, aud: 'appstoreconnect-v1', bid: c.bundleId }
  const signingInput = `${b64urlJson(header)}.${b64urlJson(payload)}`
  // Web Crypto's ECDSA signature is already the raw r||s form JWTs use.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(signingInput)))
  return `${signingInput}.${b64url(sig)}`
}

export type TransactionLookup =
  | { kind: 'found'; signedTransactionInfo: string; environment: 'production' | 'sandbox' }
  | { kind: 'not_found' }
  | { kind: 'transient'; status: number }
  | { kind: 'unauthorized' }
  | { kind: 'failed'; status: number }

export interface LookupDeps {
  fetchImpl?: typeof fetch
  nowSec?: number
}

/**
 * Looks the transaction up: production first, sandbox when production says "not found" (a sandbox purchase is unknown to
 * production). Any 5xx / 429 / network failure is 'transient' - the caller answers 503 so the app tries again.
 */
export async function lookupTransaction(
  transactionId: string,
  creds: AppStoreCredentials,
  deps: LookupDeps = {},
): Promise<TransactionLookup> {
  const doFetch = deps.fetchImpl ?? fetch
  let jwt: string
  try {
    jwt = await createAppStoreJwt(creds, deps.nowSec)
  } catch (err) {
    // A key we cannot use is a configuration problem, never evidence about the purchase.
    console.error('[APPLE-SERVER-API] Could not sign the request (check APPLE_IAP_PRIVATE_KEY):', (err as Error)?.name)
    return { kind: 'unauthorized' }
  }

  for (const [base, environment] of [[PRODUCTION_BASE, 'production'], [SANDBOX_BASE, 'sandbox']] as const) {
    let res: Response
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15000)
      res = await doFetch(`${base}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${jwt}` },
        signal: controller.signal,
      })
      clearTimeout(timer)
    } catch {
      return { kind: 'transient', status: 0 }
    }

    const outcome = mapAppleServerApiStatus(res.status)
    if (outcome === 'ok') {
      try {
        const data = await res.json() as { signedTransactionInfo?: string }
        if (typeof data?.signedTransactionInfo === 'string') return { kind: 'found', signedTransactionInfo: data.signedTransactionInfo, environment }
      } catch { /* fall through */ }
      return { kind: 'failed', status: res.status }
    }
    if (outcome === 'not_found') continue // try the other environment
    if (outcome === 'transient') return { kind: 'transient', status: res.status }
    if (outcome === 'unauthorized') return { kind: 'unauthorized' }
    return { kind: 'failed', status: res.status }
  }
  return { kind: 'not_found' }
}
