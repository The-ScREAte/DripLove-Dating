import { describe, expect, it } from 'vitest';
import { NAV_BOTTOM_MARGIN, navBottomMarginPx } from '../navInset';

describe('floating bottom navigation: distance above the screen bottom', () => {
  it('a phone without a system bar keeps the small web gap', () => {
    expect(navBottomMarginPx(0, 1280)).toBe(12);
    expect(navBottomMarginPx(0, 360)).toBeCloseTo(7.2);
  });
  it('a slim gesture / home-indicator bar is exactly as before (inset - 14px, never below the gap)', () => {
    expect(navBottomMarginPx(16)).toBe(8); // inset-14 = 2px, so the gap (2vw of a 400px screen = 8px) wins
    expect(navBottomMarginPx(24, 1280)).toBe(12); // inset-14 = 10px, the 12px gap wins
    expect(navBottomMarginPx(34)).toBe(20); // iPhone home indicator
  });
  it('a solid 3-button bar or a tablet taskbar: the pill sits fully ABOVE it with a small gap, not 14px under it', () => {
    for (const bar of [48, 56]) {
      const margin = navBottomMarginPx(bar);
      expect(margin - bar).toBe(6); // 6px clear of the bar
      expect(margin).toBeGreaterThanOrEqual(bar); // never underneath it
    }
    expect(navBottomMarginPx(56)).toBe(62); // measured on the tablet: 62px
  });
  it('the CSS uses the same numbers', () => {
    expect(NAV_BOTTOM_MARGIN).toContain('- 14px');
    expect(NAV_BOTTOM_MARGIN).toContain('- 34px) * 100, 20px');
  });
});
