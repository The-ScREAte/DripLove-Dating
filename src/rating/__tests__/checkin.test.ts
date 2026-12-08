import { describe, expect, it } from 'vitest';
import { advanceCheckin, emptyCheckin, loadCheckin, markCheckinDone, saveCheckin, CHECKIN_STORAGE_KEY, type KV } from '../checkin';

const mem = (): KV & { data: Record<string, string> } => {
  const data: Record<string, string> = {};
  return { data, getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
};
const run = (n: number, ctx = { native: true, rated: false }) => {
  let state = emptyCheckin();
  const requestedAt: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const r = advanceCheckin(state, ctx);
    state = r.state;
    if (r.request) requestedAt.push(state.swipes);
  }
  return { state, requestedAt };
};

describe('advanceCheckin', () => {
  it('first asks on the 5th swipe, then retries every 3 swipes (if it could not be shown)', () => {
    expect(run(4).requestedAt).toEqual([]);
    expect(run(20).requestedAt).toEqual([5, 8, 11, 14, 17, 20]);
  });
  it('gives up after about 26 swipes', () => {
    expect(Math.max(...run(80).requestedAt)).toBeLessThanOrEqual(26);
  });
  it('never asks on the web or after someone has rated', () => {
    expect(run(30, { native: false, rated: false }).requestedAt).toEqual([]);
    expect(run(30, { native: true, rated: true }).requestedAt).toEqual([]);
  });
  it('stops once it was shown', () => {
    let state = { swipes: 4, done: false };
    state = advanceCheckin(state, { native: true, rated: false }).state;
    state = { ...state, done: true };
    expect(advanceCheckin(state, { native: true, rated: false }).request).toBe(false);
  });
});

describe('persistence', () => {
  it('round-trips and survives garbage', () => {
    const kv = mem();
    saveCheckin({ swipes: 7, done: true }, kv);
    expect(loadCheckin(kv)).toEqual({ swipes: 7, done: true });
    kv.data[CHECKIN_STORAGE_KEY] = '{oops';
    expect(loadCheckin(kv)).toEqual(emptyCheckin());
    markCheckinDone(kv);
    expect(loadCheckin(kv).done).toBe(true);
  });
});
