import { describe, expect, it } from 'vitest';
import { APP_DOWNLOAD_LINK, androidOpenOrInstallLink, downloadLinkFor } from '../appLinks';

describe('the app download link (the app\'s own /r/ short link)', () => {
  it('is the short link that sends iPhone to the App Store and Android to Google Play', () => {
    expect(APP_DOWNLOAD_LINK).toBe('https://driplove.love/r/o5f15uwE');
    expect(downloadLinkFor('UPYZA4HZ')).toBe('https://driplove.love/r/o5f15uwE?af_sub1=UPYZA4HZ');
  });

  it('is empty-safe: no link means no download link (the page then uses the visitor\'s own store)', () => {
    expect(downloadLinkFor('UPYZA4HZ', '')).toBe('');
  });

  it('adds the friend\'s code as the plain af_sub1 parameter', () => {
    expect(downloadLinkFor('upyza4hz', 'https://driplove.onelink.me/AbCd/xyz123')).toBe('https://driplove.onelink.me/AbCd/xyz123?af_sub1=UPYZA4HZ');
  });

  it('keeps parameters the OneLink already has', () => {
    const out = new URL(downloadLinkFor('UPYZA4HZ', 'https://driplove.onelink.me/AbCd/xyz?pid=invite&c=friends'));
    expect(out.searchParams.get('pid')).toBe('invite');
    expect(out.searchParams.get('c')).toBe('friends');
    expect(out.searchParams.get('af_sub1')).toBe('UPYZA4HZ');
  });

  it('leaves the link as it is when there is no usable code, and ignores a broken link', () => {
    expect(downloadLinkFor('', 'https://driplove.onelink.me/AbCd/xyz')).toBe('https://driplove.onelink.me/AbCd/xyz');
    expect(downloadLinkFor('bad code!', 'https://driplove.onelink.me/AbCd/xyz')).toBe('https://driplove.onelink.me/AbCd/xyz');
    expect(downloadLinkFor('UPYZA4HZ', 'not a url')).toBe('');
  });
});

describe('Android: open the app or the store from one button', () => {
  it('Android: open the app, or go to the store when it is not installed', () => {
    const l = androidOpenOrInstallLink('UPYZA4HZ', 'https://driplove.love/r/o5f15uwE');
    expect(l).toBe('intent://invite/UPYZA4HZ#Intent;scheme=driplove;package=com.driplove.dating;S.browser_fallback_url=https%3A%2F%2Fdriplove.love%2Fr%2Fo5f15uwE;end');
    expect(androidOpenOrInstallLink('', 'https://store')).toBe('https://store');
  });
});
