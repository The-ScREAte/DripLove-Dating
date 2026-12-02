import { describe, expect, it } from 'vitest';
import { seeded, rememberRecent } from '../random';
import { ASK_A_MATCH, INFO, LANGUAGES, STATEMENTS, buildRound, scoreLanguages, type LoveLanguage } from '../loveLanguages';

describe('Love Languages content', () => {
  it('has at least 8 unique statements per language and info for each', () => {
    expect(new Set(STATEMENTS.map((s) => s.id)).size).toBe(STATEMENTS.length);
    expect(new Set(STATEMENTS.map((s) => s.text)).size).toBe(STATEMENTS.length);
    for (const lang of LANGUAGES) {
      expect(STATEMENTS.filter((s) => s.lang === lang).length).toBeGreaterThanOrEqual(8);
      expect(INFO[lang].name).toBeTruthy();
    }
    expect(ASK_A_MATCH.length).toBeGreaterThan(0);
  });
});

describe('buildRound', () => {
  it('asks every pair of languages exactly once, with no statement twice', () => {
    for (let seed = 0; seed < 20; seed++) {
      const round = buildRound([], seeded(seed));
      expect(round).toHaveLength(10);
      const pairs = round.map((q) => [q.a.lang, q.b.lang].sort().join('+'));
      expect(new Set(pairs).size).toBe(10);
      for (const q of round) expect(q.a.lang).not.toBe(q.b.lang);
      const ids = round.flatMap((q) => [q.a.id, q.b.id]);
      expect(new Set(ids).size).toBe(20);
      for (const lang of LANGUAGES) expect(ids.filter((id) => id.startsWith(lang))).toHaveLength(4);
    }
  });
  it('a replay uses statements not seen in the round before', () => {
    let recent: string[] = [];
    let prev = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const ids = buildRound(recent, seeded(100 + i)).flatMap((q) => [q.a.id, q.b.id]);
      expect(ids.some((id) => prev.has(id))).toBe(false);
      recent = rememberRecent(recent, ids);
      prev = new Set(ids);
    }
  });
});

describe('scoreLanguages', () => {
  it('ranks counts high to low with shares', () => {
    const picks: LoveLanguage[] = ['time', 'time', 'time', 'words', 'words', 'acts', 'time', 'gifts', 'words', 'touch'];
    const r = scoreLanguages(picks);
    expect(r.total).toBe(10);
    expect(r.primary).toEqual(['time']);
    expect(r.ranked[0]).toEqual({ lang: 'time', count: 4, share: 0.4 });
    expect(r.ranked[1].lang).toBe('words');
    expect(r.ranked.reduce((sum, x) => sum + x.count, 0)).toBe(10);
  });
  it('reports every language tied for first', () => {
    const r = scoreLanguages(['acts', 'touch', 'acts', 'touch', 'words']);
    expect(r.primary).toEqual(['acts', 'touch']);
  });
  it('handles no answers', () => {
    const r = scoreLanguages([]);
    expect(r.primary).toEqual([]);
    expect(r.ranked.every((x) => x.share === 0)).toBe(true);
  });
});
