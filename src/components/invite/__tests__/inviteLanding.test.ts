import { describe, expect, it } from 'vitest';
import { displayInviteCode, invitePlatform } from '../inviteLanding';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

describe('which store the invite landing shows first', () => {
  it('iPhone gets the App Store, Android gets Google Play', () => {
    expect(invitePlatform(IPHONE, false)).toBe('ios');
    expect(invitePlatform(ANDROID, false)).toBe('android');
  });
  it('an iPad that says it is a Mac is still iOS', () => {
    expect(invitePlatform(MAC, false, 5)).toBe('ios');
  });
  it('computers and the app itself keep the old behaviour', () => {
    expect(invitePlatform(MAC, false, 0)).toBe('desktop');
    expect(invitePlatform(WINDOWS, false)).toBe('desktop');
    expect(invitePlatform(IPHONE, true)).toBe('desktop');
    expect(invitePlatform('', false)).toBe('desktop');
  });
  it('shows the code the way the server stores it', () => {
    expect(displayInviteCode(' upyza4hz ')).toBe('UPYZA4HZ');
    expect(displayInviteCode(undefined)).toBe('');
  });
});
