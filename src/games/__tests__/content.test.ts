import { describe, expect, it } from 'vitest';
import { ALL_PACKS } from '../../data/games/scenarios';
import { CHALLENGES, MOODS } from '../shootYourShot';
import { SCENARIOS } from '../redFlagGreenFlag';
import { AXES, PAIRS } from '../thisOrThat';
import { ASK_A_MATCH, LANGUAGES, STATEMENTS } from '../loveLanguages';
import { SETS, TIPS } from '../twoTruths';
import { IDEAS, VIBES } from '../dateSpinner';

/** Lowercase, letters and digits only: "Don't!" and "dont" are the same text. */
const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const unique = (list: string[]) => new Set(list).size === list.length;
const dupes = (list: string[]) => list.filter((x, i) => list.indexOf(x) !== i);
const EMOJI_ONLY = /^\p{Extended_Pictographic}(?:‍\p{Extended_Pictographic}|️)*$/u;

describe('Test Your Toast content', () => {
  const all = ALL_PACKS.flatMap((p) => p.scenarios);
  it('is large and every id is unique', () => {
    expect(all.length).toBeGreaterThanOrEqual(135);
    expect(unique(all.map((s) => String(s.id)))).toBe(true);
  });
  it('has the fields and lengths the screen is built for', () => {
    for (const s of all) {
      expect(s.options, `${s.id}`).toHaveLength(4);
      expect(unique(s.options.map(norm)), `${s.id} options`).toBe(true);
      expect(s.correctIndex).toBeGreaterThanOrEqual(0);
      expect(s.correctIndex).toBeLessThan(4);
      expect(s.personality.length).toBeLessThanOrEqual(26);
      expect(s.situation.length).toBeLessThanOrEqual(90);
      for (const o of s.options) { expect(o.length).toBeGreaterThan(0); expect(o.length).toBeLessThanOrEqual(100); }
      expect(s.feedback.correct.length).toBeGreaterThan(0);
      expect(s.feedback.correct.length).toBeLessThanOrEqual(120);
      expect(s.feedback.incorrect.length).toBeGreaterThan(0);
      expect(s.feedback.incorrect.length).toBeLessThanOrEqual(120);
      expect([undefined, 1, 2, 3]).toContain(s.tier);
    }
  });
  it('has no repeated situation, and enough of each tier for the levels', () => {
    expect(dupes(all.map((s) => norm(s.situation)))).toEqual([]);
    for (const tier of [1, 2, 3]) expect(all.filter((s) => (s.tier ?? 1) === tier).length).toBeGreaterThanOrEqual(20);
  });
  it('does not always make the best reply a question', () => {
    const newer = all.filter((s) => s.tier !== undefined);
    const noQuestion = newer.filter((s) => !s.options[s.correctIndex].trim().endsWith('?'));
    expect(noQuestion.length / newer.length).toBeGreaterThanOrEqual(0.3);
  });
});

describe('Shoot Your Shot content', () => {
  it('is large with unique ids and names, and every mood well stocked', () => {
    expect(CHALLENGES.length).toBeGreaterThanOrEqual(110);
    expect(unique(CHALLENGES.map((c) => String(c.id)))).toBe(true);
    for (const mood of MOODS) expect(CHALLENGES.filter((c) => c.mood === mood).length).toBeGreaterThanOrEqual(20);
  });
  it('has the fields and lengths the card is built for', () => {
    const named = CHALLENGES.filter((c) => c.id > 70);
    expect(unique(named.map((c) => norm(c.name)))).toBe(true);
    for (const c of CHALLENGES) {
      expect(c.name.length).toBeGreaterThan(0);
      expect(c.name.length).toBeLessThanOrEqual(10);
      expect(c.bio.length).toBeLessThanOrEqual(70);
      expect(c.bio.split(' | ')).toHaveLength(3);
      expect(c.prompt.length).toBeGreaterThan(0);
      expect(c.prompt.length).toBeLessThanOrEqual(66);
      expect(c.image).toMatch(EMOJI_ONLY);
    }
  });
  it('has no repeated prompt among the newer profiles or against the originals', () => {
    expect(dupes(CHALLENGES.filter((c) => c.id > 70).map((c) => norm(c.prompt)))).toEqual([]);
    const originals = new Set(CHALLENGES.filter((c) => c.id <= 70).map((c) => norm(c.prompt)));
    for (const c of CHALLENGES.filter((x) => x.id > 70)) expect(originals.has(norm(c.prompt))).toBe(false);
  });
});

describe('Red Flag or Green Flag content', () => {
  it('is large with unique ids and a clean explanation prefix', () => {
    expect(SCENARIOS.length).toBeGreaterThanOrEqual(150);
    expect(unique(SCENARIOS.map((s) => String(s.id)))).toBe(true);
    for (const s of SCENARIOS) {
      expect(s.content.length).toBeGreaterThan(0);
      expect(s.content.length).toBeLessThanOrEqual(110);
      expect(s.explanation.startsWith(s.isRedFlag ? '🚩 ' : '💚 '), `${s.id}`).toBe(true);
      expect(s.explanation.length).toBeLessThanOrEqual(145);
      expect(['profile', 'behavior', 'text']).toContain(s.type);
    }
  });
  it('has no repeated scenario text', () => {
    expect(dupes(SCENARIOS.map((s) => norm(s.content)))).toEqual([]);
  });
});

describe('This or That content', () => {
  it('is large, balanced across the axes and within the tile limits', () => {
    expect(PAIRS.length).toBeGreaterThanOrEqual(66);
    expect(unique(PAIRS.map((p) => p.id))).toBe(true);
    for (const axis of AXES) expect(PAIRS.filter((p) => p.axis === axis).length).toBeGreaterThanOrEqual(22);
    for (const p of PAIRS) {
      expect(p.prompt.length).toBeLessThanOrEqual(24);
      for (const side of [p.plus, p.minus]) {
        expect(side.label.length).toBeLessThanOrEqual(26);
        expect(side.emoji).toMatch(EMOJI_ONLY);
      }
      expect(norm(p.plus.label)).not.toBe(norm(p.minus.label));
    }
  });
  it('has no repeated label or pair', () => {
    expect(dupes(PAIRS.flatMap((p) => [norm(p.plus.label), norm(p.minus.label)]))).toEqual([]);
  });
});

describe('Love Languages content', () => {
  it('has plenty of statements per language, within the card limits and never repeated', () => {
    for (const lang of LANGUAGES) expect(STATEMENTS.filter((s) => s.lang === lang).length).toBeGreaterThanOrEqual(14);
    expect(unique(STATEMENTS.map((s) => s.id))).toBe(true);
    expect(dupes(STATEMENTS.map((s) => norm(s.text)))).toEqual([]);
    for (const s of STATEMENTS) {
      expect(s.text.length).toBeLessThanOrEqual(68);
      expect(s.text.endsWith('.')).toBe(true);
    }
  });
  it('has plenty of questions to ask a match', () => {
    expect(ASK_A_MATCH.length).toBeGreaterThanOrEqual(10);
    expect(dupes(ASK_A_MATCH.map(norm))).toEqual([]);
    for (const a of ASK_A_MATCH) { expect(a.length).toBeLessThanOrEqual(72); expect(a.endsWith('?')).toBe(true); }
  });
});

describe('Two Truths content', () => {
  it('is large with unique ids and the lie always contradicting the bio', () => {
    expect(SETS.length).toBeGreaterThanOrEqual(52);
    expect(unique(SETS.map((s) => s.id))).toBe(true);
    for (const s of SETS) {
      expect(unique([s.truths[0], s.truths[1], s.lie].map(norm)), s.id).toBe(true);
      expect(s.name.length).toBeLessThanOrEqual(10);
      expect(s.age).toBeGreaterThanOrEqual(21);
      expect(s.bio.length).toBeLessThanOrEqual(80);
      for (const t of [...s.truths, s.lie]) expect(t.length).toBeLessThanOrEqual(60);
      expect(s.clue.length).toBeLessThanOrEqual(56);
      expect(s.followUp.length).toBeLessThanOrEqual(72);
      expect(norm(s.bio)).not.toContain(norm(s.lie));
    }
  });
  it('has no repeated statement and enough tips', () => {
    expect(dupes(SETS.flatMap((s) => [...s.truths, s.lie]).map(norm))).toEqual([]);
    expect(TIPS.length).toBeGreaterThanOrEqual(14);
    expect(dupes(TIPS.map(norm))).toEqual([]);
    for (const t of TIPS) expect(t.length).toBeLessThanOrEqual(92);
  });
});

describe('First Date Spinner content', () => {
  it('is large, spread over every vibe and budget, and reads naturally in the invite', () => {
    expect(IDEAS.length).toBeGreaterThanOrEqual(74);
    expect(unique(IDEAS.map((i) => i.id))).toBe(true);
    for (const v of VIBES) expect(IDEAS.filter((i) => i.vibe === v.id).length).toBeGreaterThanOrEqual(15);
    for (const budget of [0, 1, 2]) expect(IDEAS.filter((i) => i.budget === budget).length).toBeGreaterThanOrEqual(10);
    for (const i of IDEAS) {
      expect(i.invite).toMatch(/^[a-z]/);
      expect(i.invite.length).toBeLessThanOrEqual(56);
      expect(i.title.length).toBeLessThanOrEqual(26);
      expect(i.why.length).toBeLessThanOrEqual(80);
      expect(i.tip.length).toBeLessThanOrEqual(88);
      expect(i.starter.length).toBeLessThanOrEqual(70);
      expect(i.emoji).toMatch(EMOJI_ONLY);
    }
  });
  it('has no repeated title or invite', () => {
    expect(dupes(IDEAS.map((i) => norm(i.title)))).toEqual([]);
    expect(dupes(IDEAS.map((i) => norm(i.invite)))).toEqual([]);
  });
});
