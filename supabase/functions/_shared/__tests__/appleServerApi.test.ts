import { describe, expect, it } from 'vitest';
import { PRODUCTION_BASE, SANDBOX_BASE, createAppStoreJwt, lookupTransaction, pemToDer, readAppStoreCredentials } from '../apple-server-api';

const b64urlToBytes = (s: string): Uint8Array => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const decodeJson = (s: string) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function makeKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  let bin = '';
  for (const b of pkcs8) bin += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(bin).match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----`;
  return { pem, publicKey: pair.publicKey };
}

const creds = (pem: string) => ({ keyId: 'KEY123', issuerId: 'issuer-uuid', privateKeyPem: pem, bundleId: 'com.driplove.dating' });

describe('createAppStoreJwt', () => {
  it('signs an ES256 JWT with the right header and claims that verifies with the public key', async () => {
    const { pem, publicKey } = await makeKey();
    const jwt = await createAppStoreJwt(creds(pem), 1_800_000_000);
    const [h, p, s] = jwt.split('.');
    expect(decodeJson(h)).toEqual({ alg: 'ES256', kid: 'KEY123', typ: 'JWT' });
    expect(decodeJson(p)).toEqual({ iss: 'issuer-uuid', iat: 1_800_000_000, exp: 1_800_000_600, aud: 'appstoreconnect-v1', bid: 'com.driplove.dating' });
    const sig = b64urlToBytes(s);
    expect(sig.length).toBe(64); // raw r||s, as JWTs require
    const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, sig, new TextEncoder().encode(`${h}.${p}`));
    expect(ok).toBe(true);
  });
  it('expires within the 60 minutes Apple allows (10 minutes)', async () => {
    const { pem } = await makeKey();
    const [, p] = (await createAppStoreJwt(creds(pem), 1000)).split('.');
    const c = decodeJson(p);
    expect(c.exp - c.iat).toBeLessThanOrEqual(3600);
  });
  it('accepts a key whose newlines arrived as literal \\n from an env var', async () => {
    const { pem, publicKey } = await makeKey();
    const jwt = await createAppStoreJwt(creds(pem.replace(/\n/g, '\\n')), 5);
    const [h, p, s] = jwt.split('.');
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, b64urlToBytes(s), new TextEncoder().encode(`${h}.${p}`))).toBe(true);
  });
  it('pemToDer strips the armour', () => {
    expect(pemToDer('-----BEGIN PRIVATE KEY-----\nAAEC\n-----END PRIVATE KEY-----')).toEqual(new Uint8Array([0, 1, 2]));
  });
  it('rejects a key that is not a key', async () => {
    await expect(createAppStoreJwt(creds('not a key'), 1)).rejects.toBeTruthy();
  });
});

describe('readAppStoreCredentials', () => {
  const env = (o: Record<string, string>) => ({ get: (k: string) => o[k] });
  const full = { APPLE_IAP_KEY_ID: 'k', APPLE_IAP_ISSUER_ID: 'i', APPLE_IAP_PRIVATE_KEY: 'p', APPLE_BUNDLE_ID: 'b' };
  it('returns the four settings when all are set', () => {
    expect(readAppStoreCredentials(env(full))).toEqual({ keyId: 'k', issuerId: 'i', privateKeyPem: 'p', bundleId: 'b' });
  });
  it('is null (feature off) when any one is missing', () => {
    for (const k of Object.keys(full)) {
      const o = { ...full } as Record<string, string>;
      delete o[k];
      expect(readAppStoreCredentials(env(o))).toBeNull();
    }
  });
});

describe('lookupTransaction', () => {
  const res = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

  it('finds a production transaction and sends a Bearer JWT to the production endpoint', async () => {
    const { pem } = await makeKey();
    const calls: { url: string; auth: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: String((init.headers as Record<string, string>).Authorization) });
      return res(200, { signedTransactionInfo: 'jws.prod.value' });
    }) as unknown as typeof fetch;
    const r = await lookupTransaction('2000000100000001', creds(pem), { fetchImpl });
    expect(r).toEqual({ kind: 'found', signedTransactionInfo: 'jws.prod.value', environment: 'production' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${PRODUCTION_BASE}/inApps/v1/transactions/2000000100000001`);
    expect(calls[0].auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  });
  it('tries the sandbox when production says 404, and finds a sandbox purchase', async () => {
    const { pem } = await makeKey();
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      return url.startsWith(PRODUCTION_BASE) ? res(404) : res(200, { signedTransactionInfo: 'jws.sandbox' });
    }) as unknown as typeof fetch;
    const r = await lookupTransaction('3000000000000009', creds(pem), { fetchImpl });
    expect(r).toEqual({ kind: 'found', signedTransactionInfo: 'jws.sandbox', environment: 'sandbox' });
    expect(urls[1].startsWith(SANDBOX_BASE)).toBe(true);
  });
  it('is not_found when both environments say so', async () => {
    const { pem } = await makeKey();
    const r = await lookupTransaction('1', creds(pem), { fetchImpl: (async () => res(404)) as unknown as typeof fetch });
    expect(r).toEqual({ kind: 'not_found' });
  });
  it('5xx and 429 are transient and do NOT fall through to the sandbox', async () => {
    const { pem } = await makeKey();
    for (const status of [429, 500, 503]) {
      const urls: string[] = [];
      const r = await lookupTransaction('1', creds(pem), { fetchImpl: (async (u: string) => { urls.push(u); return res(status); }) as unknown as typeof fetch });
      expect(r).toEqual({ kind: 'transient', status });
      expect(urls).toHaveLength(1);
    }
  });
  it('a network failure is transient', async () => {
    const { pem } = await makeKey();
    const r = await lookupTransaction('1', creds(pem), { fetchImpl: (async () => { throw new Error('offline'); }) as unknown as typeof fetch });
    expect(r).toEqual({ kind: 'transient', status: 0 });
  });
  it('refused credentials are "unauthorized" (a setup problem), not a verdict on the purchase', async () => {
    const { pem } = await makeKey();
    const r = await lookupTransaction('1', creds(pem), { fetchImpl: (async () => res(401)) as unknown as typeof fetch });
    expect(r).toEqual({ kind: 'unauthorized' });
  });
  it('an unusable private key is "unauthorized" and makes no request', async () => {
    let called = false;
    const r = await lookupTransaction('1', creds('garbage'), { fetchImpl: (async () => { called = true; return res(200); }) as unknown as typeof fetch });
    expect(r).toEqual({ kind: 'unauthorized' });
    expect(called).toBe(false);
  });
  it('a 200 without signedTransactionInfo is a failure, not a found transaction', async () => {
    const { pem } = await makeKey();
    const r = await lookupTransaction('1', creds(pem), { fetchImpl: (async () => res(200, {})) as unknown as typeof fetch });
    expect(r).toEqual({ kind: 'failed', status: 200 });
  });
  it('url-encodes the transaction id', async () => {
    const { pem } = await makeKey();
    const urls: string[] = [];
    await lookupTransaction('a/b', creds(pem), { fetchImpl: (async (u: string) => { urls.push(u); return res(404); }) as unknown as typeof fetch });
    expect(urls[0]).toContain('/transactions/a%2Fb');
  });
});
