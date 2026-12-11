// Sending a one-tap opener from the match screen.
//
// It goes through exactly what the chat box uses: the same block check, then an insert into `chats` - and that insert is
// validated by the same database rules (not empty, at most 2000 characters, the match exists, neither person blocked the
// other, no more than 30 messages a minute; see chats_enforce_rules), then the same push notification to the other person.
// Nothing here can send anything the chat box could not.
//
// It only ever runs from an explicit tap on one opener (MatchAnimation guards against a second tap). If ANYTHING stops it -
// no match row yet, a slow or failing network, a refusal from the database - the caller opens the chat with the line already
// typed instead (status 'prefill'), so a failure never loses the moment and never sends twice.

import { supabase } from '@/integrations/supabase/client';
import { fetchBlockRows } from '@/utils/blockCounterparts';
import { blockCounterpartIdSet } from '@/utils/blockRows';
import { withTimeout } from '@/utils/withTimeout';
import { sendPushNotification } from '@/services/pushNotifications';

export type OpenerSendResult =
  | { status: 'sent'; matchId: string }
  /** Not sent: open the chat with the text ready to send (matchId when we know the conversation). */
  | { status: 'prefill'; matchId: string | null; reason: 'no_match' | 'failed' }
  /** One of the two has blocked the other: nothing is sent and the chat is not offered. */
  | { status: 'blocked' };

export const MAX_OPENER_LENGTH = 280;
/** The match row is written when the like completes; give a slow write a moment before giving up on it. */
const MATCH_LOOKUP_TRIES = 3;
const MATCH_LOOKUP_GAP_MS = 350;
const INSERT_TIMEOUT_MS = 12_000;

type BlockLookup = (userId: string) => Promise<{ data: unknown[]; error: unknown }>;

export interface OpenerSendDeps {
  /** The database client (only `from` is used). */
  db: Pick<typeof supabase, 'from'>;
  fetchBlocks: BlockLookup;
  /** Tells the other person. Best-effort: a failure here never undoes a sent message. */
  notify: (args: { toUserId: string; fromName: string; text: string; matchId: string; fromUserId: string }) => Promise<unknown>;
  sleep: (ms: number) => Promise<void>;
}

/** The sender's name the way the chat push shows it: a name typed all in lower or upper case reads as "Prince", not "PRINCE". */
export function displayNameForPush(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((w) => (w === w.toLowerCase() || w === w.toUpperCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w))
      .join(' ') || 'Someone'
  );
}

const defaultDeps = (): OpenerSendDeps => ({
  db: supabase,
  fetchBlocks: fetchBlockRows as unknown as BlockLookup,
  notify: ({ toUserId, fromName, text, matchId, fromUserId }) =>
    sendPushNotification({
      title: displayNameForPush(fromName),
      body: text.length > 80 ? `${text.substring(0, 80)}...` : text,
      userId: toUserId,
      type: 'message',
      // senderId lets the edge function put this person's photo on the other person's notification.
      data: { senderName: fromName, chatId: matchId, senderId: fromUserId },
    }),
  sleep: (ms) => new Promise((resolve) => window.setTimeout(resolve, ms)),
});

/** The match row between two people (either order), or null. */
async function findMatchId(db: OpenerSendDeps['db'], a: string, b: string): Promise<string | null> {
  const { data, error } = await db
    .from('matches')
    .select('id')
    .or(`and(user1_id.eq.${a},user2_id.eq.${b}),and(user1_id.eq.${b},user2_id.eq.${a})`)
    .limit(1);
  if (error || !Array.isArray(data) || data.length === 0) return null;
  const id = (data[0] as { id?: unknown }).id;
  return typeof id === 'string' && id ? id : null;
}

export async function sendMatchOpener(
  args: { currentUserId: string; currentUserName: string; matchedUserId: string; text: string },
  deps: Partial<OpenerSendDeps> = {},
): Promise<OpenerSendResult> {
  const d: OpenerSendDeps = { ...defaultDeps(), ...deps };
  const text = args.text.trim();
  if (!text || text.length > MAX_OPENER_LENGTH || !args.currentUserId || !args.matchedUserId || args.currentUserId === args.matchedUserId) {
    return { status: 'prefill', matchId: null, reason: 'failed' };
  }

  // Blocks first, both directions (the plain table select only sees one). A block means nothing is sent. If the check itself
  // fails we carry on, exactly like the chat box: the database refuses the insert anyway.
  try {
    const { data, error } = await d.fetchBlocks(args.currentUserId);
    if (!error && blockCounterpartIdSet(data as never, args.currentUserId).has(args.matchedUserId)) return { status: 'blocked' };
  } catch {
    // carry on
  }

  let matchId: string | null = null;
  try {
    for (let attempt = 0; attempt < MATCH_LOOKUP_TRIES && !matchId; attempt += 1) {
      if (attempt > 0) await d.sleep(MATCH_LOOKUP_GAP_MS);
      matchId = await findMatchId(d.db, args.currentUserId, args.matchedUserId);
    }
  } catch {
    matchId = null;
  }
  if (!matchId) return { status: 'prefill', matchId: null, reason: 'no_match' };

  try {
    const insert = new Promise<{ error: unknown }>((resolve) => {
      void Promise.resolve(
        d.db
          .from('chats')
          .insert({ match_id: matchId, sender_id: args.currentUserId, message: text })
          .select('id')
          .single(),
      ).then((res) => resolve({ error: (res as { error?: unknown }).error ?? null }), (error) => resolve({ error }));
    });
    const { error } = await withTimeout(insert, INSERT_TIMEOUT_MS, 'sendMatchOpener');
    if (error) {
      // The database's own block rule: say so instead of offering a chat that cannot send.
      if (/Cannot send messages to this user/i.test(String((error as { message?: string }).message || ''))) return { status: 'blocked' };
      return { status: 'prefill', matchId, reason: 'failed' };
    }
  } catch {
    // A timeout is not proof the message was NOT saved, but offering the text again in the open chat is safe: the chat
    // shows what actually went through, and a second send there is the person's own deliberate tap.
    return { status: 'prefill', matchId, reason: 'failed' };
  }

  // Told the other person (the OS push). Never blocks or undoes the send.
  void Promise.resolve()
    .then(() => d.notify({ toUserId: args.matchedUserId, fromName: args.currentUserName, text, matchId: matchId as string, fromUserId: args.currentUserId }))
    .catch(() => undefined);

  return { status: 'sent', matchId };
}
