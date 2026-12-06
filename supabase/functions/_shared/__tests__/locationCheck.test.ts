import { describe, expect, it } from 'vitest';
import { clientIpFrom, decideLocationCheck } from '../location-check';

describe('decideLocationCheck', () => {
  it('lets ordinary connections through and reports their country', () => {
    expect(decideLocationCheck({ location: { country_code: 'gh' } })).toEqual({ blocked: false, ipCountry: 'GH', proxyOnly: undefined });
  });
  it('blocks VPNs, Tor and hosting networks', () => {
    expect(decideLocationCheck({ is_vpn: true, location: { country_code: 'NL' } })).toMatchObject({ blocked: true, reason: 'vpn', ipCountry: 'NL' });
    expect(decideLocationCheck({ is_tor: true })).toMatchObject({ blocked: true, reason: 'tor' });
    expect(decideLocationCheck({ is_datacenter: true })).toMatchObject({ blocked: true, reason: 'datacenter' });
  });
  it('never calls a mobile carrier a datacenter', () => {
    expect(decideLocationCheck({ is_datacenter: true, is_mobile: true }).blocked).toBe(false);
  });
  it('does not block a plain proxy flag, or iCloud Private Relay', () => {
    expect(decideLocationCheck({ is_proxy: true })).toMatchObject({ blocked: false, proxyOnly: true });
    expect(decideLocationCheck({ is_vpn: true, company: { name: 'Apple Inc. (iCloud Private Relay)' } }).blocked).toBe(false);
  });
  it('fails open on missing or odd data', () => {
    expect(decideLocationCheck(null).blocked).toBe(false);
    expect(decideLocationCheck(undefined).blocked).toBe(false);
    expect(decideLocationCheck('nope' as never).blocked).toBe(false);
  });
});

describe('clientIpFrom', () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });
  it('takes the first hop and ignores junk', () => {
    expect(clientIpFrom(h({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }))).toBe('203.0.113.9');
    expect(clientIpFrom(h({ 'cf-connecting-ip': '2001:db8::1' }))).toBe('2001:db8::1');
    expect(clientIpFrom(h({ 'x-forwarded-for': 'evil/../path?x=1' }))).toBeNull();
    expect(clientIpFrom(h({}))).toBeNull();
  });
});
