import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawFresh, loadRecent, pickFresh, rememberRecent, saveRecent, seeded, shuffle } from '../random';

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}` }));

describe('shuffle', () => {
  it('keeps every item exactly once and never mutates the input', () => {
    const input = [1, 2, 3, 4, 5, 6, 7, 8];
    const out = shuffle(input, seeded(7));
    expect(out.slice().sort()).toEqual(input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('is deterministic for a seeded rng', () => {
    expect(shuffle([1, 2, 3, 4, 5], seeded(42))).toEqual(shuffle([1, 2, 3, 4, 5], seeded(42)));
  });
});

describe('pickFresh', () => {
  it('returns distinct items, capped at the pool size', () => {
    const pool = items(5);
    const out = pickFresh(pool, 10, [], seeded(1));
    expect(out).toHaveLength(5);
    expect(new Set(out.map((x) => x.id)).size).toBe(5);
  });
  it('avoids recently seen items when enough unseen ones exist', () => {
    const pool = items(10);
    const recent = ['i0', 'i1', 'i2', 'i3', 'i4'];
    for (let seed = 0; seed < 25; seed++) {
      const out = pickFresh(pool, 5, recent, seeded(seed));
      expect(out.every((x) => !recent.includes(x.id))).toBe(true);
    }
  });
  it('tops up with the least recently seen items first', () => {
    const pool = items(4);
    // i0 newest ... i3 oldest. Only i? none unseen -> the 2 oldest (i3, i2) are used.
    const out = pickFresh(pool, 2, ['i0', 'i1', 'i2', 'i3'], seeded(3));
    expect(out.map((x) => x.id).sort()).toEqual(['i2', 'i3']);
  });
  it('back-to-back rounds never repeat while the pool is at least twice the round', () => {
    const pool = items(14);
    let recent: string[] = [];
    let previous: string[] = [];
    for (let round = 0; round < 30; round++) {
      const ids = pickFresh(pool, 4, recent, seeded(round)).map((x) => x.id);
      expect(ids.some((id) => previous.includes(id))).toBe(false);
      recent = rememberRecent(recent, ids);
      previous = ids;
    }
  });
});

describe('drawFresh', () => {
  it('never returns the item just shown', () => {
    const pool = items(6);
    let recent: string[] = [];
    let last = '';
    for (let i = 0; i < 200; i++) {
      const next = drawFresh(pool, recent, seeded(i))!;
      expect(next.id).not.toBe(last);
      last = next.id;
      recent = rememberRecent(recent, [next.id], 20);
    }
  });
  it('handles tiny pools', () => {
    expect(drawFresh([], [])).toBeNull();
    expect(drawFresh([{ id: 'a' }], ['a'])!.id).toBe('a');
    expect(drawFresh([{ id: 'a' }, { id: 'b' }], ['a'], seeded(9))!.id).toBe('b');
  });
});

describe('rememberRecent', () => {
  it('puts the newest first, removes duplicates and caps the list', () => {
    expect(rememberRecent(['a', 'b'], ['c', 'a'])).toEqual(['a', 'c', 'b']);
    expect(rememberRecent(['x', 'y', 'z'], ['a', 'b'], 3)).toEqual(['b', 'a', 'x']);
  });
});

describe('loadRecent / saveRecent', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('round-trips through localStorage', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } } });
    saveRecent('game', ['a', 'b']);
    expect(loadRecent('game')).toEqual(['a', 'b']);
  });
  it('never throws when storage is missing, blocked or corrupt', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } } });
    expect(loadRecent('game')).toEqual([]);
    expect(() => saveRecent('game', ['a'])).not.toThrow();
    vi.stubGlobal('window', { localStorage: { getItem: () => '{not json', setItem: () => {} } });
    expect(loadRecent('game')).toEqual([]);
  });
});
