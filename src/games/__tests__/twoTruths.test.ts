import { describe, expect, it } from 'vitest';
import { seeded, rememberRecent } from '../random';
import { ROUND_SIZE, SETS, TIPS, buildRound, checkLine, formatPrompt, rateScore } from '../twoTruths';

describe('Two Truths content', () => {
  it('has 30+ unique profiles with three distinct statements each', () => {
    expect(SETS.length).toBeGreaterThanOrEqual(30);
    expect(new Set(SETS.map((s) => s.id)).size).toBe(SETS.length);
    for (const s of SETS) {
      expect(new Set([...s.truths, s.lie]).size).toBe(3);
      expect(s.bio && s.clue && s.followUp).toBeTruthy();
    }
    expect(TIPS.length).toBeGreaterThanOrEqual(ROUND_SIZE);
  });
});

describe('buildRound', () => {
  it('points lieIndex at the lie for every profile', () => {
    for (let seed = 0; seed < 20; seed++) {
      const round = buildRound([], seeded(seed));
      expect(round).toHaveLength(ROUND_SIZE);
      expect(new Set(round.map((r) => r.set.id)).size).toBe(ROUND_SIZE);
      for (const r of round) {
        expect(r.statements).toHaveLength(3);
        expect(r.statements[r.lieIndex]).toBe(r.set.lie);
      }
    }
  });
  it('moves the lie around between positions', () => {
    const positions = new Set(buildRound([], seeded(3)).concat(buildRound([], seeded(4))).map((r) => r.lieIndex));
    expect(positions.size).toBeGreaterThan(1);
  });
  it('replays bring new profiles', () => {
    let recent: string[] = [];
    let prev = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const ids = buildRound(recent, seeded(i)).map((r) => r.set.id);
      expect(ids.some((id) => prev.has(id))).toBe(false);
      recent = rememberRecent(recent, ids);
      prev = new Set(ids);
    }
  });
});

describe('rateScore', () => {
  it('rates by share of lies spotted', () => {
    expect(rateScore(6, 6).title).toBe('Profile detective');
    expect(rateScore(4, 6).title).toBe('Sharp reader');
    expect(rateScore(2, 6).title).toBe('Getting there');
    expect(rateScore(0, 6).title).toBe('Read the bio first');
    expect(rateScore(0, 0).title).toBe('Read the bio first');
  });
});

describe('checkLine', () => {
  it('asks for more on very short lines', () => {
    expect(checkLine('  hi  ')).toMatchObject({ score: 0, label: 'Add more' });
  });
  it('rewards specific, original lines', () => {
    expect(checkLine('I once got lost in Accra and ended up at a wedding').score).toBe(3);
    expect(checkLine("I've read 30 books this year").score).toBe(3);
  });
  it('flags cliches and vague lines', () => {
    const c = checkLine('I really love to travel a lot');
    expect(c.score).toBeLessThan(3);
    expect(c.tips.join(' ')).toMatch(/love to travel/);
    expect(checkLine('i like going out with friends').tips.join(' ')).toMatch(/detail/);
  });
  it('nudges long lines', () => {
    const c = checkLine(`I once ${'walked a very long way '.repeat(6)}to Kumasi`);
    expect(c.tips.join(' ')).toMatch(/120/);
  });
});

describe('formatPrompt', () => {
  it('includes all three lines, trimmed, in a seeded order', () => {
    const text = formatPrompt(['  Truth one ', 'Truth two'], 'The lie', seeded(2));
    const lines = text.split('\n');
    expect(lines[0]).toBe('Two truths and a lie:');
    const body = lines.slice(1, 4).map((l) => l.replace(/^\d\. /, '')).sort();
    expect(body).toEqual(['The lie', 'Truth one', 'Truth two']);
    expect(formatPrompt(['a', 'b'], 'c', seeded(2))).toBe(formatPrompt(['a', 'b'], 'c', seeded(2)));
  });
  it('puts the lie in different places for different seeds', () => {
    const spots = new Set(Array.from({ length: 12 }, (_, i) => formatPrompt(['t1', 't2'], 'lie', seeded(i)).split('\n').findIndex((l) => l.endsWith('lie'))));
    expect(spots.size).toBeGreaterThan(1);
  });
});
