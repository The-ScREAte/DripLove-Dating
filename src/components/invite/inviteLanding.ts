/**
 * Who opened an invite link in a browser, so the landing shows the right store first.
 * 'ios' / 'android': a phone browser (gets the landing page); 'desktop': anything else, and the app itself (keeps the old
 * behaviour: remember the code, continue to sign-up).
 */
export type InvitePlatform = 'ios' | 'android' | 'desktop';

export function invitePlatform(userAgent: string, isNativeApp: boolean, maxTouchPoints = 0): InvitePlatform {
  if (isNativeApp) return 'desktop';
  const ua = userAgent || '';
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  // iPadOS reports itself as a Mac; a touch screen gives it away
  if (/macintosh/i.test(ua) && maxTouchPoints > 1) return 'ios';
  return 'desktop';
}

/** The invite code as shown to people: upper case, as the server stores it. */
export const displayInviteCode = (code: string | undefined): string => (code ?? '').trim().toUpperCase();
