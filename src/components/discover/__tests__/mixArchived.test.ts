import { describe, expect, it } from 'vitest';
import { mixArchived } from '../mixArchived';

const real = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
const old = (n: number) => Array.from({ length: n }, (_, i) => `a${i}`);

describe('mixArchived', () => {
  it('puts about 15% archived through a 50-card deck, none in the first three', () => {
    const out = mixArchived(real(43), old(20));
    const first50 = out.slice(0, 50);
    const share = first50.filter((x) => x.startsWith('a')).length / 50;
    expect(share).toBeGreaterThanOrEqual(0.12);
    expect(share).toBeLessThanOrEqual(0.18);
    expect(first50.slice(0, 3).some((x) => x.startsWith('a'))).toBe(false);
  });
  it('keeps real order and shows every archived member exactly once', () => {
    const out = mixArchived(real(30), old(12));
    expect(out.filter((x) => x.startsWith('r'))).toEqual(real(30));
    expect(out.filter((x) => x.startsWith('a')).sort()).toEqual(old(12).sort());
    expect(out).toHaveLength(42);
  });
  it('appends archived members when there are few real ones', () => {
    expect(mixArchived(real(2), old(3))).toEqual(['r0', 'r1', 'a0', 'a1', 'a2']);
  });
  it('is a no-op without archived members', () => {
    expect(mixArchived(real(5), [])).toEqual(real(5));
  });
});
