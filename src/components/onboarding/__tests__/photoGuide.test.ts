import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import { beforeEach } from 'vitest';
import { AVOID_EXAMPLES, GOOD_EXAMPLES, PEEK_EXAMPLES, exampleSrc, hasSeenPhotoGuide, markPhotoGuideSeen, resetPhotoGuideSessionForTests, shouldOfferGuideFirst } from '../photoGuide';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('photo guide', () => {
  beforeEach(() => resetPhotoGuideSessionForTests());
  it('opens by itself only the first time, and only with no photos yet', () => {
    const store = memory();
    expect(shouldOfferGuideFirst(0, store)).toBe(true);
    expect(shouldOfferGuideFirst(1, store)).toBe(false);
    markPhotoGuideSeen(store);
    expect(hasSeenPhotoGuide(store)).toBe(true);
    expect(shouldOfferGuideFirst(0, store)).toBe(false);
  });

  it('still shows once (per session) when storage is unavailable', () => {
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(shouldOfferGuideFirst(0, broken)).toBe(true);
    expect(() => markPhotoGuideSeen(broken)).not.toThrow();
    expect(hasSeenPhotoGuide(broken)).toBe(true);
    expect(shouldOfferGuideFirst(0, broken)).toBe(false);
    resetPhotoGuideSessionForTests();
    expect(shouldOfferGuideFirst(0, null)).toBe(true);
  });

  it('every example picture ships with the app', () => {
    for (const ex of [...GOOD_EXAMPLES, ...AVOID_EXAMPLES, ...PEEK_EXAMPLES]) {
      const src = exampleSrc(ex);
      if (!src) continue; // the screenshot example is drawn, not a file
      expect(fs.existsSync(path.join(process.cwd(), 'public', src))).toBe(true);
      expect(ex.alt.length).toBeGreaterThan(10);
    }
  });
});
