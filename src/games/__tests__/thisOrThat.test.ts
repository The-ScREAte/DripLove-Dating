import { describe, expect, it } from 'vitest';
import { seeded, rememberRecent } from '../random';
import { AXES, PAIRS, PER_AXIS, ROUND_SIZE, buildRound, datingStyle, scoreAxes, type Answer } from '../thisOrThat';

const answersFor = (sides: Record<string, 1 | -1>): Answer[] =>
  PAIRS.filter((p) => sides[p.axis] !== undefined).slice(0, 99).map((p) => ({ pairId: p.id, side: sides[p.axis] }));

describe('This or That content', () => {
  it('has plenty of unique pairs, balanced across axes', () => {
    expect(PAIRS.length).toBeGreaterThanOrEqual(36);
    expect(new Set(PAIRS.map((p) => p.id)).size).toBe(PAIRS.length);
    for (const axis of AXES) expect(PAIRS.filter((p) => p.axis === axis).length).toBeGreaterThanOrEqual(PER_AXIS * 3);
    for (const p of PAIRS) {
      expect(p.plus.label).not.toBe(p.minus.label);
      expect(p.plus.label.length).toBeLessThanOrEqual(26);
      expect(p.minus.label.length).toBeLessThanOrEqual(26);
    }
  });
});

describe('buildRound', () => {
  it('asks PER_AXIS distinct pairs per axis', () => {
    const round = buildRound([], seeded(5));
    expect(round).toHaveLength(ROUND_SIZE);
    expect(new Set(round.map((r) => r.pair.id)).size).toBe(ROUND_SIZE);
    for (const axis of AXES) expect(round.filter((r) => r.pair.axis === axis)).toHaveLength(PER_AXIS);
  });
  it('a replay shares no pair with the round before it', () => {
    let recent: string[] = [];
    let prev = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const ids = buildRound(recent, seeded(i)).map((r) => r.pair.id);
      expect(ids.some((id) => prev.has(id))).toBe(false);
      recent = rememberRecent(recent, ids);
      prev = new Set(ids);
    }
  });
  it('shows the plus side first sometimes and second other times', () => {
    const firsts = buildRound([], seeded(11)).map((r) => r.plusFirst);
    expect(firsts).toContain(true);
    expect(firsts).toContain(false);
  });
});

describe('scoring', () => {
  it('scores each axis independently', () => {
    const axes = scoreAxes(answersFor({ energy: 1, talk: -1 }));
    expect(axes.energy).toMatchObject({ plusShare: 1, lean: 'plus' });
    expect(axes.talk).toMatchObject({ plusShare: 0, lean: 'minus' });
    expect(axes.pace).toMatchObject({ plusShare: 0.5, lean: 'balanced' });
  });
  it('calls a lean only at 60% or more', () => {
    const energy = PAIRS.filter((p) => p.axis === 'energy');
    const two2 = [1, 1, -1, -1].map((side, i) => ({ pairId: energy[i].id, side: side as 1 | -1 }));
    expect(scoreAxes(two2).energy.lean).toBe('balanced');
    const three1 = [1, 1, 1, -1].map((side, i) => ({ pairId: energy[i].id, side: side as 1 | -1 }));
    expect(scoreAxes(three1).energy).toMatchObject({ plusShare: 0.75, lean: 'plus' });
  });
  it('maps energy x talk to the four styles', () => {
    expect(datingStyle(answersFor({ energy: 1, talk: 1 })).style.id).toBe('explorer');
    expect(datingStyle(answersFor({ energy: 1, talk: -1 })).style.id).toBe('spark');
    expect(datingStyle(answersFor({ energy: -1, talk: 1 })).style.id).toBe('romantic');
    expect(datingStyle(answersFor({ energy: -1, talk: -1 })).style.id).toBe('cozy');
  });
  it('gives the pace note from the pace axis', () => {
    expect(datingStyle(answersFor({ pace: 1 })).pace.title).toBe('Planner');
    expect(datingStyle(answersFor({ pace: -1 })).pace.title).toBe('Go with the flow');
    expect(datingStyle([]).pace.title).toBe('Flexible');
  });
  it('ignores unknown pair ids', () => {
    expect(scoreAxes([{ pairId: 'nope', side: 1 }]).energy.plusShare).toBe(0.5);
  });
});
