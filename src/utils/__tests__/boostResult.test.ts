import { afterEach, describe, expect, it, vi } from 'vitest';
import { FREE_BOOST_MIN, GOLD_BOOST_MIN, SILVER_BOOST_MIN } from '@/constants/premiumPlans';
import { FREE_BOOST_MINUTES, GOLD_BOOST_MINUTES, PREMIUM_BOOST_MINUTES } from '../boost';
import { formatBoostHour, formatBoostMultiple, hasShownBoostResult, markBoostResultShown } from '../boostResult';

afterEach(() => vi.unstubAllGlobals());

describe('Boost is 30 minutes for everyone', () => {
  it('plan constants and the fallbacks are all 30', () => {
    expect([FREE_BOOST_MIN, SILVER_BOOST_MIN, GOLD_BOOST_MIN]).toEqual([30, 30, 30]);
    expect([FREE_BOOST_MINUTES, PREMIUM_BOOST_MINUTES, GOLD_BOOST_MINUTES]).toEqual([30, 30, 30]);
  });
});

describe('formatBoostMultiple', () => {
  it('whole numbers without a decimal, one decimal otherwise', () => {
    expect(formatBoostMultiple(6)).toBe('6x');
    expect(formatBoostMultiple(6.04)).toBe('6x');
    expect(formatBoostMultiple(6.46)).toBe('6.5x');
    expect(formatBoostMultiple(0.8)).toBe('0.8x');
  });
});

describe('formatBoostHour', () => {
  it('formats a local hour', () => {
    expect(formatBoostHour(20, 'en-US')).toMatch(/8\s?PM/);
    expect(formatBoostHour(99, 'en-US')).toMatch(/11\s?PM/);
  });
});

describe('shown-once memory', () => {
  it('remembers per member, keeps the latest 20, and survives blocked storage', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) } });
    expect(hasShownBoostResult('u1', 'b1')).toBe(false);
    markBoostResultShown('u1', 'b1');
    expect(hasShownBoostResult('u1', 'b1')).toBe(true);
    expect(hasShownBoostResult('u2', 'b1')).toBe(false);
    for (let i = 0; i < 30; i++) markBoostResultShown('u1', `x${i}`);
    expect(hasShownBoostResult('u1', 'b1')).toBe(false);
    expect(hasShownBoostResult('u1', 'x29')).toBe(true);
    expect(JSON.parse(mem.get('dl_boost_result_shown:u1') as string)).toHaveLength(20);

    mem.set('dl_boost_result_shown:u3', '{not json');
    expect(hasShownBoostResult('u3', 'a')).toBe(false);
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } } });
    expect(() => markBoostResultShown('u1', 'z')).not.toThrow();
    expect(hasShownBoostResult('u1', 'z')).toBe(false);
  });
});
