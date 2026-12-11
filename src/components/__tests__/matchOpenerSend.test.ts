import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { from: vi.fn() } }));
vi.mock('@/services/pushNotifications', () => ({ sendPushNotification: vi.fn() }));
vi.mock('@/utils/blockCounterparts', () => ({ fetchBlockRows: vi.fn() }));

import { MAX_OPENER_LENGTH, displayNameForPush, sendMatchOpener, type OpenerSendDeps } from '../matchOpenerSend';

const ME = '11111111-1111-4111-8111-111111111111';
const THEM = '22222222-2222-4222-8222-222222222222';
const MATCH = '33333333-3333-4333-8333-333333333333';

interface FakeOptions {
  matchRows?: Array<Array<{ id: string }>>; // one answer per lookup attempt
  insertResult?: () => Promise<{ data?: unknown; error?: unknown }>;
  blocks?: { data: unknown[]; error: unknown } | (() => Promise<never>);
}

function fakeWorld(opts: FakeOptions = {}) {
  const calls = { lookups: 0, inserts: [] as Array<Record<string, unknown>>, notify: [] as unknown[], sleeps: [] as number[], orFilters: [] as string[] };
  const db = {
    from: (table: string) => {
      if (table === 'matches') {
        return {
          select: () => ({
            or: (filter: string) => ({
              limit: async () => {
                calls.orFilters.push(filter);
                const rows = (opts.matchRows ?? [[{ id: MATCH }]])[Math.min(calls.lookups, (opts.matchRows ?? [[{ id: MATCH }]]).length - 1)];
                calls.lookups += 1;
                return { data: rows, error: null };
              },
            }),
          }),
        };
      }
      if (table === 'chats') {
        return {
          insert: (row: Record<string, unknown>) => {
            calls.inserts.push(row);
            return { select: () => ({ single: () => (opts.insertResult ? opts.insertResult() : Promise.resolve({ data: { id: 'msg-1' }, error: null })) }) };
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
  const deps: Partial<OpenerSendDeps> = {
    db: db as unknown as OpenerSendDeps['db'],
    fetchBlocks: (typeof opts.blocks === 'function' ? opts.blocks : async () => opts.blocks ?? { data: [], error: null }) as OpenerSendDeps['fetchBlocks'],
    notify: async (args) => {
      calls.notify.push(args);
    },
    sleep: async (ms) => {
      calls.sleeps.push(ms);
    },
  };
  return { calls, deps };
}

const args = { currentUserId: ME, currentUserName: 'ama serwaa', matchedUserId: THEM, text: 'What song is on repeat for you right now?' };

afterEach(() => {
  vi.useRealTimers();
});

describe('sending a one-tap opener', () => {
  it('sends the line as the first message in the match, through the same chats insert as the chat box, and tells them', async () => {
    const { calls, deps } = fakeWorld();
    const res = await sendMatchOpener(args, deps);
    expect(res).toEqual({ status: 'sent', matchId: MATCH });
    expect(calls.inserts).toEqual([{ match_id: MATCH, sender_id: ME, message: args.text }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(calls.notify).toHaveLength(1);
    expect(calls.notify[0]).toMatchObject({ toUserId: THEM, fromUserId: ME, matchId: MATCH, text: args.text });
    // finds the match in either order of the two people
    expect(calls.orFilters[0]).toContain(`and(user1_id.eq.${ME},user2_id.eq.${THEM})`);
    expect(calls.orFilters[0]).toContain(`and(user1_id.eq.${THEM},user2_id.eq.${ME})`);
  });

  it('trims the line, and refuses (without touching the database) an empty, over-long or self-addressed one', async () => {
    const trimmed = fakeWorld();
    await sendMatchOpener({ ...args, text: '   hello   ' }, trimmed.deps);
    expect(trimmed.calls.inserts[0].message).toBe('hello');
    for (const bad of [{ text: '   ' }, { text: 'x'.repeat(MAX_OPENER_LENGTH + 1) }, { matchedUserId: ME }, { currentUserId: '' }]) {
      const w = fakeWorld();
      const res = await sendMatchOpener({ ...args, ...bad }, w.deps);
      expect(res).toEqual({ status: 'prefill', matchId: null, reason: 'failed' });
      expect(w.calls.inserts).toHaveLength(0);
      expect(w.calls.lookups).toBe(0);
    }
  });

  it('sends nothing when either person has blocked the other (the block check sees both directions)', async () => {
    const asBlocked = fakeWorld({ blocks: { data: [{ blocked_id: THEM, blocker_id: null }], error: null } });
    expect(await sendMatchOpener(args, asBlocked.deps)).toEqual({ status: 'blocked' });
    expect(asBlocked.calls.inserts).toHaveLength(0);
    const blockedMe = fakeWorld({ blocks: { data: [{ blocked_id: ME, blocker_id: THEM }], error: null } });
    expect(await sendMatchOpener(args, blockedMe.deps)).toEqual({ status: 'blocked' });
    expect(blockedMe.calls.inserts).toHaveLength(0);
  });

  it('carries on when the block check itself fails (the database refuses a blocked send anyway)', async () => {
    const down = fakeWorld({ blocks: () => Promise.reject(new Error('offline')) });
    expect((await sendMatchOpener(args, down.deps)).status).toBe('sent');
    const erroring = fakeWorld({ blocks: { data: [], error: { message: 'x' } } });
    expect((await sendMatchOpener(args, erroring.deps)).status).toBe('sent');
  });

  it("reports a block the database itself refuses, instead of offering a chat that cannot send", async () => {
    const { deps } = fakeWorld({ insertResult: async () => ({ error: { message: 'Cannot send messages to this user' } }) });
    expect(await sendMatchOpener(args, deps)).toEqual({ status: 'blocked' });
  });

  it('waits a moment for a match row that is not written yet, then sends', async () => {
    const { calls, deps } = fakeWorld({ matchRows: [[], [], [{ id: MATCH }]] });
    expect(await sendMatchOpener(args, deps)).toEqual({ status: 'sent', matchId: MATCH });
    expect(calls.lookups).toBe(3);
    expect(calls.sleeps).toEqual([350, 350]);
  });

  it('falls back to opening the chat with the line typed when there is no match row after three looks', async () => {
    const { calls, deps } = fakeWorld({ matchRows: [[]] });
    expect(await sendMatchOpener(args, deps)).toEqual({ status: 'prefill', matchId: null, reason: 'no_match' });
    expect(calls.lookups).toBe(3);
    expect(calls.inserts).toHaveLength(0);
    expect(calls.notify).toHaveLength(0);
  });

  it('falls back (and tells nobody) when the database refuses or the network fails', async () => {
    const refused = fakeWorld({ insertResult: async () => ({ error: { message: 'Match not found' } }) });
    expect(await sendMatchOpener(args, refused.deps)).toEqual({ status: 'prefill', matchId: MATCH, reason: 'failed' });
    expect(refused.calls.notify).toHaveLength(0);
    const thrown = fakeWorld({ insertResult: () => Promise.reject(new Error('network down')) });
    expect(await sendMatchOpener(args, thrown.deps)).toEqual({ status: 'prefill', matchId: MATCH, reason: 'failed' });
    expect(thrown.calls.notify).toHaveLength(0);
  });

  it('falls back instead of hanging when the send takes more than twelve seconds', async () => {
    vi.useFakeTimers();
    const { deps } = fakeWorld({ insertResult: () => new Promise(() => undefined) });
    const pending = sendMatchOpener(args, deps);
    await vi.advanceTimersByTimeAsync(12_001);
    expect(await pending).toEqual({ status: 'prefill', matchId: MATCH, reason: 'failed' });
  });

  it('a failing push never undoes a sent message', async () => {
    const { calls, deps } = fakeWorld();
    const res = await sendMatchOpener(args, { ...deps, notify: async () => { throw new Error('push down'); } });
    expect(res).toEqual({ status: 'sent', matchId: MATCH });
    expect(calls.inserts).toHaveLength(1);
  });

  it('inserts exactly once per call', async () => {
    const { calls, deps } = fakeWorld();
    await sendMatchOpener(args, deps);
    expect(calls.inserts).toHaveLength(1);
  });
});

describe('the sender name on the push', () => {
  it('reads "ama serwaa" or "PRINCE" as proper names, and leaves a mixed-case name alone', () => {
    expect(displayNameForPush('ama serwaa')).toBe('Ama Serwaa');
    expect(displayNameForPush('PRINCE')).toBe('Prince');
    expect(displayNameForPush('Kofi McDonald')).toBe('Kofi McDonald');
    expect(displayNameForPush('   ')).toBe('Someone');
  });
});
