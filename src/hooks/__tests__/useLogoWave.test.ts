import { describe, expect, it } from 'vitest';
import {
  FIRST_WAVE_MS,
  REPEAT_WAVE_MS,
  SOMETIMES_WAVE_MS,
  WAVE_DURATION_MS,
  WAVE_KEYFRAMES,
  waveSchedule,
} from '../useLogoWave';

describe('header logo wave', () => {
  it('first waves 7s after start, then every 20 minutes', () => {
    expect(FIRST_WAVE_MS).toBe(7_000);
    expect(REPEAT_WAVE_MS).toBe(20 * 60_000);
  });

  it('sometimes adds a wave at 30s', () => {
    expect(waveSchedule(() => 0.1)).toEqual([FIRST_WAVE_MS, SOMETIMES_WAVE_MS]);
    expect(waveSchedule(() => 0.9)).toEqual([FIRST_WAVE_MS]);
    expect(SOMETIMES_WAVE_MS).toBe(30_000);
  });

  it('swings left and right four times and ends straight', () => {
    const angles = WAVE_KEYFRAMES.map((k) => Number(String(k.transform).match(/-?\d+/)?.[0]));
    expect(angles[0]).toBe(0);
    expect(angles[angles.length - 1]).toBe(0);
    const swings = angles.slice(1, -1);
    expect(swings.filter((a) => a < 0)).toHaveLength(4);
    expect(swings.filter((a) => a > 0)).toHaveLength(4);
    for (let i = 1; i < swings.length; i++) expect(Math.sign(swings[i])).toBe(-Math.sign(swings[i - 1]));
    expect(Math.max(...swings.map(Math.abs))).toBeLessThanOrEqual(10);
    expect(WAVE_DURATION_MS).toBeLessThanOrEqual(4_000);
  });
});
