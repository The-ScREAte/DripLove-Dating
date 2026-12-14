import { describe, expect, it } from 'vitest';
import { withoutDripPick, composeCircleRowV2, composeRecommended, composeSimilar, dripPickIsOpen } from '../circleV2';

const c = (id: string, slot: string, rank: number) => ({ id, slot, rank });

describe('Circle v2: Recommended', () => {
  it('takes the 4 best by Rank, best first', () => {
    const list = [c('a', 'best_fit', 0.9), c('b', 'best_fit', 0.8), c('c', 'fair_share', 0.7), c('d', 'best_fit', 0.6), c('e', 'best_fit', 0.5)];
    expect(composeRecommended(list).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('holds at most one Boost', () => {
    const list = [c('b1', 'boost', 0.95), c('b2', 'boost', 0.9), c('a', 'best_fit', 0.8), c('f', 'fair_share', 0.7), c('b3', 'boost', 0.65), c('d', 'best_fit', 0.6), c('e', 'best_fit', 0.5)];
    const out = composeRecommended(list);
    expect(out.filter((x) => x.slot === 'boost')).toHaveLength(1);
    expect(out.map((x) => x.id)).toEqual(['b1', 'a', 'f', 'd']);
  });

  it('holds at least one Fair share when the list has one, replacing the lowest-ranked non-Boost pick', () => {
    const list = [c('a', 'best_fit', 0.9), c('b', 'boost', 0.85), c('c', 'best_fit', 0.8), c('d', 'best_fit', 0.7), c('e', 'best_fit', 0.6), c('f', 'fair_share', 0.2)];
    const out = composeRecommended(list);
    expect(out).toHaveLength(4);
    expect(out.some((x) => x.slot === 'fair_share')).toBe(true);
    expect(out.map((x) => x.id)).toEqual(['a', 'b', 'c', 'f']); // d (lowest non-boost pick) made room
    expect(out.filter((x) => x.slot === 'boost')).toHaveLength(1);
  });

  it('is fine without any Fair share in the list (never invents one)', () => {
    const list = [c('a', 'best_fit', 0.9), c('b', 'best_fit', 0.8), c('c', 'best_fit', 0.7), c('d', 'best_fit', 0.6), c('e', 'explore', 0.5)];
    expect(composeRecommended(list).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a thin list gives fewer than 4 (never filler), and still adds the Fair share', () => {
    expect(composeRecommended([c('a', 'best_fit', 0.9), c('b', 'best_fit', 0.8)]).map((x) => x.id)).toEqual(['a', 'b']);
    expect(composeRecommended([])).toEqual([]);
  });

  it('never picks anyone excluded (Drip Pick, decided, in the other row)', () => {
    const list = [c('dp', 'best_fit', 0.99), c('a', 'best_fit', 0.9), c('b', 'best_fit', 0.8), c('c', 'best_fit', 0.7), c('d', 'best_fit', 0.6), c('e', 'best_fit', 0.5)];
    expect(composeRecommended(list, new Set(['dp'])).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('trusts the ranks, not the list order, and keeps equal ranks in the server order', () => {
    const list = [c('a', 'best_fit', 0.5), c('b', 'best_fit', 0.9), c('c', 'best_fit', 0.5), c('d', 'best_fit', 0.7)];
    expect(composeRecommended(list).map((x) => x.id)).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('Circle v2: Similar', () => {
  const list = [c('a', 'best_fit', 0.9), c('b', 'best_fit', 0.8), c('c', 'fair_share', 0.7), c('d', 'best_fit', 0.6), c('e', 'best_fit', 0.5), c('f', 'best_fit', 0.4), c('g', 'explore', 0.3), c('h', 'best_fit', 0.2)];

  it('excludes everyone in Recommended and takes the next 4 from the same Rank order', () => {
    const rec = composeRecommended(list);
    const sim = composeSimilar(list, new Set(rec.map((x) => x.id)));
    expect(sim.map((x) => x.id)).toEqual(['e', 'f', 'g', 'h']);
    expect(sim.some((x) => rec.some((r) => r.id === x.id))).toBe(false);
  });

  it('has no Boost cap and no Fair share minimum (those belong to Recommended only)', () => {
    const l = [c('b1', 'boost', 0.9), c('b2', 'boost', 0.8), c('a', 'best_fit', 0.7), c('b', 'best_fit', 0.6), c('f', 'fair_share', 0.1)];
    expect(composeSimilar(l).map((x) => x.id)).toEqual(['b1', 'b2', 'a', 'b']);
  });

  it('a thin list gives fewer than 4', () => {
    expect(composeSimilar([c('a', 'best_fit', 0.9)], new Set(['a']))).toEqual([]);
  });
});

describe('Circle v2: empty answers fall back to the old composition', () => {
  it('an empty list, or nobody left after the exclusions, is null (never an empty row)', () => {
    expect(composeCircleRowV2('recommended', [])).toBeNull();
    expect(composeCircleRowV2('similar', [])).toBeNull();
    expect(composeCircleRowV2('recommended', [c('a', 'best_fit', 0.9)], new Set(['a']))).toBeNull();
    expect(composeCircleRowV2('similar', [c('a', 'best_fit', 0.9)], new Set(['a']))).toBeNull();
  });
  it('a real answer is returned as composed', () => {
    expect(composeCircleRowV2('recommended', [c('a', 'best_fit', 0.9)])?.map((x) => x.id)).toEqual(['a']);
  });
});

describe('Drip Pick is never also in a row', () => {
  it('is left out of a stored or built row when shown', () => {
    const rows = [{ id: 'a' }, { id: 'flora' }, { id: 'b' }];
    expect(withoutDripPick(rows, 'flora').map((x) => x.id)).toEqual(['a', 'b']);
    expect(withoutDripPick(rows, null)).toEqual(rows);
    expect(withoutDripPick(null, 'x')).toEqual([]);
  });
  it('composition with the pick excluded never contains it', () => {
    const list = [c('flora', 'best_fit', 0.99), c('a', 'best_fit', 0.9), c('b', 'best_fit', 0.8), c('c', 'best_fit', 0.7), c('d', 'best_fit', 0.6), c('e', 'best_fit', 0.5)];
    const ex = new Set(['flora']);
    expect(composeCircleRowV2('recommended', list, ex)?.some((x) => x.id === 'flora')).toBe(false);
    expect(composeCircleRowV2('similar', list, ex)?.some((x) => x.id === 'flora')).toBe(false);
  });
});

describe('Drip Pick card', () => {
  it('is open until it expires', () => {
    const now = Date.parse('2026-12-13T20:00:00Z');
    expect(dripPickIsOpen({ expires_at: '2026-12-14T19:00:00Z' }, now)).toBe(true);
    expect(dripPickIsOpen({ expires_at: '2026-12-13T19:00:00Z' }, now)).toBe(false);
    expect(dripPickIsOpen({}, now)).toBe(true);
    expect(dripPickIsOpen(null, now)).toBe(false);
  });
});
