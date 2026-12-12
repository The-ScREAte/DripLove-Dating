import { describe, expect, it } from 'vitest';
import { googleAccountIdOf, md5Hex, purchaseBelongsToMember } from '../google-account-match';

const USER = '11111111-1111-4111-8111-111111111111';

describe('md5Hex', () => {
  it('matches the RFC 1321 test vectors', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex('a')).toBe('0cc175b9c0f1b6a831c399e269772661');
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0');
    expect(md5Hex('12345678901234567890123456789012345678901234567890123456789012345678901234567890')).toBe('57edf4a22be3c955ac49da2e2107b67a');
  });
});

describe('googleAccountIdOf', () => {
  it('reads the v2 and v3 places, and returns null when there is none', () => {
    expect(googleAccountIdOf({ externalAccountIdentifiers: { obfuscatedExternalAccountId: 'abc' } })).toBe('abc');
    expect(googleAccountIdOf({ externalAccountIdentifiers: { obfuscatedAccountId: 'def' } })).toBe('def');
    expect(googleAccountIdOf({ obfuscatedExternalAccountId: 'ghi' })).toBe('ghi');
    expect(googleAccountIdOf({ externalAccountIdentifiers: {} })).toBeNull();
    expect(googleAccountIdOf(null)).toBeNull();
    expect(googleAccountIdOf({ obfuscatedExternalAccountId: '  ' })).toBeNull();
  });
});

describe('purchaseBelongsToMember', () => {
  it('no account on the purchase: nothing to compare', () => {
    expect(purchaseBelongsToMember(null, USER)).toBe(true);
  });
  it('the member\'s id as is, its MD5, or its MD5 written as a UUID', () => {
    const hash = md5Hex(USER);
    expect(purchaseBelongsToMember(USER, USER)).toBe(true);
    expect(purchaseBelongsToMember(USER.toUpperCase(), USER)).toBe(true);
    expect(purchaseBelongsToMember(hash, USER)).toBe(true);
    expect(purchaseBelongsToMember(`${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`, USER)).toBe(true);
  });
  it('another account is not the member', () => {
    expect(purchaseBelongsToMember('99999999-9999-4999-8999-999999999999', USER)).toBe(false);
    expect(purchaseBelongsToMember(md5Hex('someone-else'), USER)).toBe(false);
  });
});
