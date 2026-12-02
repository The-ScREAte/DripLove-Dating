import { describe, expect, it } from 'vitest';
import { poolTiers, rankByCategoryPool } from '../categoryPoolRank';

const p = (id: string) => ({ id });
const ids = (list: { id: string }[]) => list.map((x) => x.id);

describe('match tab order (rankByCategoryPool)', () => {
  it('closest first, deck order on ties - unchanged when the server sends no tiers', () => {
    const score = new Map([['a', 50], ['b', 90], ['c', 50], ['d', 70]]);
    expect(ids(rankByCategoryPool([p('a'), p('b'), p('c'), p('d')], { score }))).toEqual(['b', 'd', 'a', 'c']);
  });

  it('active members keep exactly their order', () => {
    const score = new Map([['a1', 80], ['a2', 80], ['a3', 60], ['a4', 95]]);
    const tier = new Map([['a1', 0], ['a2', 0], ['a3', 0], ['a4', 0]]);
    const deck = [p('a1'), p('a2'), p('a3'), p('a4')];
    expect(ids(rankByCategoryPool(deck, { score, tier }))).toEqual(ids(rankByCategoryPool(deck, { score })));
  });

  it('archived without a photo always last, even with the best score', () => {
    const score = new Map([['active', 40], ['photo', 60], ['nophotoRecent', 100], ['nophotoOld', 99]]);
    const tier = new Map([['active', 0], ['photo', 2], ['nophotoRecent', 3], ['nophotoOld', 4]]);
    const deck = [p('nophotoRecent'), p('nophotoOld'), p('photo'), p('active')];
    expect(ids(rankByCategoryPool(deck, { score, tier }))).toEqual(['photo', 'active', 'nophotoRecent', 'nophotoOld']);
  });

  it('on an equal score: active, then recent archived, then really old archived', () => {
    const score = new Map([['old', 70], ['recent', 70], ['active', 70], ['other', 70]]);
    const tier = new Map([['old', 2], ['recent', 1], ['active', 0], ['other', 0]]);
    const deck = [p('old'), p('recent'), p('active'), p('other')];
    expect(ids(rankByCategoryPool(deck, { score, tier }))).toEqual(['active', 'other', 'recent', 'old']);
  });

  it('a closer archived person with a photo still comes before a less close active one (closeness first)', () => {
    const score = new Map([['active', 50], ['archived', 90]]);
    const tier = new Map([['active', 0], ['archived', 1]]);
    expect(ids(rankByCategoryPool([p('active'), p('archived')], { score, tier }))).toEqual(['archived', 'active']);
  });

  it('people missing from the pool sort last among their group, keeping deck order', () => {
    const score = new Map([['a', 10]]);
    expect(ids(rankByCategoryPool([p('x'), p('a'), p('y')], { score, tier: new Map() }))).toEqual(['a', 'x', 'y']);
  });

  it('does not change the input array', () => {
    const deck = [p('a'), p('b')];
    rankByCategoryPool(deck, { score: new Map([['b', 1]]) });
    expect(ids(deck)).toEqual(['a', 'b']);
  });
});

describe('poolTiers', () => {
  it('reads tiers from the pool rows', () => {
    expect(poolTiers([{ id: 'a', tier: 0 }, { id: 'b', tier: 3 }, { id: 'c', tier: '2' }])).toEqual(
      new Map([['a', 0], ['b', 3], ['c', 2]])
    );
  });

  it('is empty for an older server that sends no tier', () => {
    expect(poolTiers([{ id: 'a' }, { id: 'b', tier: null }, { id: 'c', tier: 'x' }]).size).toBe(0);
  });
});
