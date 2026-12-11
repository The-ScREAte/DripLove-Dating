import { beforeEach, describe, expect, it, vi } from 'vitest';

const requestPopup = vi.hoisted(() => vi.fn());
vi.mock('@/popups/instance', () => ({ requestPopup }));
const gate = vi.hoisted(() => ({ eligible: true, calls: 0 }));
vi.mock('../checkinGate', () => ({ isCheckinEligibleNow: () => { gate.calls += 1; return gate.eligible; } }));

const session = new Map<string, string>();
const stubSession = (blocked = false) =>
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => { if (blocked) throw new Error('blocked'); return session.has(k) ? (session.get(k) as string) : null; },
    setItem: (k: string, v: string) => { if (blocked) throw new Error('blocked'); session.set(k, v); },
  });

const fresh = async () => {
  vi.resetModules();
  return (await import('../checkinSwipe')).noteCheckinSwipe;
};

describe('the swipe counter', () => {
  beforeEach(() => {
    requestPopup.mockClear();
    gate.eligible = true;
    gate.calls = 0;
    session.clear();
    stubSession();
  });

  it('requests the star check-in on the 5th swipe of a session, then every 3rd, through the popup coordinator', async () => {
    const note = await fresh();
    for (let i = 0; i < 12; i += 1) note();
    expect(requestPopup).toHaveBeenCalledTimes(3); // swipes 5, 8, 11
    expect(requestPopup).toHaveBeenCalledWith('enjoying-checkin', 'swipes', { delayMs: 700, ttlMs: 180_000 });
  });

  it('never requests when the cadence says no, and only looks at the cadence on the swipes that could ask', async () => {
    gate.eligible = false;
    const note = await fresh();
    for (let i = 0; i < 12; i += 1) note();
    expect(requestPopup).not.toHaveBeenCalled();
    expect(gate.calls).toBe(3);
  });

  it('counts per session: a new launch (empty session storage) starts again from 1', async () => {
    let note = await fresh();
    for (let i = 0; i < 4; i += 1) note();
    expect(requestPopup).not.toHaveBeenCalled();
    session.clear();
    note = await fresh();
    for (let i = 0; i < 4; i += 1) note();
    expect(requestPopup).not.toHaveBeenCalled(); // 4 + 4 does not make a 5th
  });

  it('still counts this launch when session storage is blocked', async () => {
    stubSession(true);
    const note = await fresh();
    for (let i = 0; i < 5; i += 1) note();
    expect(requestPopup).toHaveBeenCalledTimes(1);
  });

  it('never throws into a swipe, whatever fails', async () => {
    requestPopup.mockImplementationOnce(() => { throw new Error('boom'); });
    const note = await fresh();
    expect(() => { for (let i = 0; i < 5; i += 1) note(); }).not.toThrow();
  });
});
