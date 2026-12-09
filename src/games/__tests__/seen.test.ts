import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawGroups, drawUnseen, loadSeen, parseSeen, saveSeen, seeded, serializeSeen } from '../random';

const items = (n: number, prefix = 'i') => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }));
const ids = (list: { id: string | number }[]) => list.map((x) => String(x.id));

describe('drawUnseen', () => {
  it('returns distinct items, capped at the pool size, and never mutates its input', () => {
    const pool = items(5);
    const seen = ['i0'];
    const out = drawUnseen(pool, 10, seen, seeded(1));
    expect(out.picked).toHaveLength(5);
    expect(new Set(ids(out.picked)).size).toBe(5);
    expect(seen).toEqual(['i0']);
    expect(pool).toHaveLength(5);
  });

  it('handles an empty pool and a zero count', () => {
    expect(drawUnseen([], 3, [], seeded(1))).toEqual({ picked: [], seen: [], fresh: false });
    expect(drawUnseen(items(4), 0, ['i1'], seeded(1))).toEqual({ picked: [], seen: ['i1'], fresh: false });
  });

  it('never shows an item twice until the whole pool has been shown', () => {
    const pool = items(24);
    let seen: string[] = [];
    const shown = new Set<string>();
    for (let round = 0; round < 6; round++) {
      const out = drawUnseen(pool, 4, seen, seeded(round));
      expect(out.fresh).toBe(false);
      for (const id of ids(out.picked)) {
        expect(shown.has(id)).toBe(false);
        shown.add(id);
      }
      seen = out.seen;
    }
    expect(shown.size).toBe(24);
  });

  it('reshuffles when the pool is used up and says so', () => {
    const pool = items(10);
    let seen: string[] = [];
    let fresh = false;
    for (let round = 0; round < 3; round++) {
      const out = drawUnseen(pool, 4, seen, seeded(round + 10));
      fresh = out.fresh;
      seen = out.seen;
    }
    // Rounds 1 and 2 use 8 of 10; round 3 needs 4 with only 2 left, so it shows those 2 and starts a new cycle.
    expect(fresh).toBe(true);
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  it('shows every remaining unseen item before it reshuffles', () => {
    const pool = items(10);
    const seen = pool.slice(0, 8).map((x) => x.id);
    const out = drawUnseen(pool, 4, seen, seeded(3));
    expect(out.fresh).toBe(true);
    expect(ids(out.picked)).toEqual(expect.arrayContaining(['i8', 'i9']));
    expect(new Set(ids(out.picked)).size).toBe(4);
  });

  it('keeps the items shown just before the reset out of the new cycle while the pool allows it', () => {
    const pool = items(12);
    for (let seed = 0; seed < 40; seed++) {
      // i0..i7 were shown (oldest first); round of 6 needs 6, only i8..i11 are unseen -> 2 come from the new cycle.
      const seen = pool.slice(0, 8).map((x) => x.id);
      const out = drawUnseen(pool, 6, seen, seeded(seed));
      expect(out.fresh).toBe(true);
      const fromNewCycle = ids(out.picked).filter((id) => !['i8', 'i9', 'i10', 'i11'].includes(id));
      expect(fromNewCycle).toHaveLength(2);
      // The last-shown items (i6, i7) are not brought straight back.
      expect(fromNewCycle).not.toContain('i7');
      expect(fromNewCycle).not.toContain('i6');
    }
  });

  it('consecutive rounds never share an item, even across a reshuffle, when the pool is at least twice the round', () => {
    const pool = items(14);
    let seen: string[] = [];
    let previous: string[] = [];
    let sawFresh = false;
    for (let round = 0; round < 40; round++) {
      const out = drawUnseen(pool, 5, seen, seeded(round));
      const now = ids(out.picked);
      expect(now.some((id) => previous.includes(id))).toBe(false);
      sawFresh = sawFresh || out.fresh;
      previous = now;
      seen = out.seen;
    }
    expect(sawFresh).toBe(true);
  });

  it('a pool no bigger than the round simply repeats and reports a fresh cycle each time after the first', () => {
    const pool = items(4);
    const first = drawUnseen(pool, 4, [], seeded(1));
    expect(first.fresh).toBe(false);
    const second = drawUnseen(pool, 4, first.seen, seeded(2));
    expect(second.fresh).toBe(true);
    expect(ids(second.picked).sort()).toEqual(['i0', 'i1', 'i2', 'i3']);
  });

  it('keeps entries that belong to other pools untouched', () => {
    const pool = items(4);
    const out = drawUnseen(pool, 4, ['other1', 'i0', 'i1', 'i2', 'i3'], seeded(5));
    expect(out.fresh).toBe(true);
    expect(out.seen).toContain('other1');
  });

  it('works with numeric ids by storing them as strings', () => {
    const pool = [{ id: 101 }, { id: 102 }, { id: 103 }];
    const out = drawUnseen(pool, 2, [], seeded(2));
    expect(out.seen.every((id) => typeof id === 'string')).toBe(true);
    const next = drawUnseen(pool, 2, out.seen, seeded(3));
    expect(next.fresh).toBe(true);
  });
});

describe('drawGroups', () => {
  it('draws the asked count from each pool and shares one seen list', () => {
    const groups = [
      { pool: items(8, 'a'), count: 3 },
      { pool: items(8, 'b'), count: 2 },
      { pool: items(8, 'c'), count: 0 },
    ];
    const out = drawGroups(groups, [], seeded(4));
    expect(out.picked.map((g) => g.length)).toEqual([3, 2, 0]);
    expect(out.fresh).toBe(false);
    expect(out.seen).toHaveLength(5);
    const next = drawGroups(groups, out.seen, seeded(5));
    const first = new Set(ids(out.picked.flat()));
    expect(ids(next.picked.flat()).some((id) => first.has(id))).toBe(false);
  });

  it('reports a fresh cycle when any one pool ran out', () => {
    const groups = [
      { pool: items(2, 'a'), count: 2 },
      { pool: items(10, 'b'), count: 2 },
    ];
    const first = drawGroups(groups, [], seeded(1));
    const second = drawGroups(groups, first.seen, seeded(2));
    expect(second.fresh).toBe(true);
    // The big pool kept rotating without repeats.
    expect(ids(second.picked[1]).some((id) => ids(first.picked[1]).includes(id))).toBe(false);
  });
});

describe('seen persistence', () => {
  afterEach(() => vi.unstubAllGlobals());

  const fakeStorage = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    return {
      data,
      api: {
        getItem: (k: string) => (data.has(k) ? (data.get(k) as string) : null),
        setItem: (k: string, v: string) => { data.set(k, v); },
      },
    };
  };

  it('saves a versioned shape: { v: 1, ids: [...] }', () => {
    expect(JSON.parse(serializeSeen(['a', 'b']))).toEqual({ v: 1, ids: ['a', 'b'] });
  });

  it('reads that shape back and tolerates junk', () => {
    expect(parseSeen(serializeSeen(['a', 'b', 'a']))).toEqual(['a', 'b']);
    expect(parseSeen('["x","y"]')).toEqual(['x', 'y']);
    expect(parseSeen('{"v":1,"ids":["x",7,null,"y"]}')).toEqual(['x', 'y']);
    expect(parseSeen('{"v":1}')).toEqual([]);
    expect(parseSeen('not json')).toEqual([]);
    expect(parseSeen('42')).toEqual([]);
    expect(parseSeen(null)).toEqual([]);
    expect(parseSeen('')).toEqual([]);
  });

  it('round-trips through localStorage and drops ids that no longer exist', () => {
    const store = fakeStorage();
    vi.stubGlobal('window', { localStorage: store.api });
    saveSeen('demo', ['a', 'b', 'gone']);
    expect(store.data.get('driplove:games:seen:demo')).toBe('{"v":1,"ids":["a","b","gone"]}');
    expect(loadSeen('demo')).toEqual(['a', 'b', 'gone']);
    expect(loadSeen('demo', ['a', 'b', 'c'])).toEqual(['a', 'b']);
  });

  it('never throws when storage is missing, blocked or full', () => {
    expect(loadSeen('demo')).toEqual([]);
    expect(() => saveSeen('demo', ['a'])).not.toThrow();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => { throw new Error('blocked'); },
        setItem: () => { throw new Error('quota'); },
      },
    });
    expect(loadSeen('demo')).toEqual([]);
    expect(() => saveSeen('demo', ['a'])).not.toThrow();
  });
});
