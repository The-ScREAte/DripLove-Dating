/**
 * Pure rules for the chat's "felt" moments: which bubbles get the entrance animation, and which arrivals earn a tick
 * and a sound. No React, no DOM, no feel library, so every rule is unit tested (ChatPage only wires them up).
 *
 * The feedback map (the same one the rest of the app uses):
 *   a message I send ....... haptic 'light' + 'send' sound, the moment the send is accepted (the optimistic bubble)
 *   a message that arrives . haptic 'select' + 'receive' sound, only while THAT conversation is open and in front of
 *                            the person (Chat tab on screen, app visible), once per message, never for my own
 *                            messages, never for the history that loads when a conversation opens
 *
 * "New" is decided by where a message came from, not by a clock: only a message that arrived live (I just sent it, or
 * realtime pushed it while the chat is on screen) is ever flagged. History, cached threads and fetched catch-ups never
 * are, so nothing replays on a re-render, a thread switch, or when old messages scroll back into view.
 */

/** Sender id of the app's own system messages (e.g. "Is this connection heading somewhere?"). */
export const SYSTEM_SENDER_ID = '00000000-0000-0000-0000-000000000000';

/**
 * A live bubble can only animate in if it mounts this soon after it arrived. One that mounts later (it arrived while
 * the list was scrolled away, and is only now scrolling into view) just appears.
 */
export const ENTRANCE_WINDOW_MS = 2000;

/** How many live messages are remembered (older ones can no longer animate anyway). */
const LIVE_KEEP = 24;
/** How many ids the "once" sets remember before the oldest are forgotten. */
const ONCE_KEEP = 400;

/** A monotonic clock (immune to the phone's wall clock being corrected mid-session). */
export const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export interface IncomingContext {
  currentUserId: string;
  /** The Chat tab is the one on screen AND the app / browser tab is visible. */
  onScreen: boolean;
  /** The message is already in the open conversation (a duplicate delivery, or a fetch that got there first). */
  alreadyShown: boolean;
}

/**
 * True for a message the other person just sent into the conversation that is open and in front of the person:
 * the one case that is felt and heard. Never for my own messages, the app's system messages, a duplicate delivery, or
 * anything that arrives while the screen is not being looked at.
 */
export function isLiveIncoming(senderId: string, ctx: IncomingContext): boolean {
  if (!ctx.onScreen || ctx.alreadyShown) return false;
  if (!senderId || senderId === ctx.currentUserId || senderId === SYSTEM_SENDER_ID) return false;
  return true;
}

/** Records `id` and returns true the first time it is seen; false afterwards. Bounded: the oldest ids are forgotten. */
export function claimOnce(seen: Set<string>, id: string, max = ONCE_KEEP): boolean {
  if (seen.has(id)) return false;
  if (seen.size >= max) {
    const oldest = seen.values().next();
    if (!oldest.done) seen.delete(oldest.value);
  }
  seen.add(id);
  return true;
}

/** message id -> when (nowMs) it arrived live */
export type LiveMap = ReadonlyMap<string, number>;
export const NO_LIVE_MESSAGES: LiveMap = new Map();

/** A new map with `id` flagged live at `now`. Entries too old to animate any more (and overflow) are dropped. */
export function markLive(live: LiveMap, id: string, now: number): LiveMap {
  const next = new Map<string, number>();
  for (const [key, at] of live) {
    if (key !== id && now - at <= ENTRANCE_WINDOW_MS) next.set(key, at);
  }
  next.set(id, now);
  while (next.size > LIVE_KEEP) {
    const oldest = next.keys().next();
    if (oldest.done) break;
    next.delete(oldest.value);
  }
  return next;
}

/**
 * Whether a bubble that is mounting right now plays the entrance. `liveAt` is when it arrived live (undefined for
 * history). `alreadyPlayed` stops a remount (the virtualized list unmounts rows that scroll away) from replaying it.
 */
export function shouldPlayEntrance(liveAt: number | undefined, now: number, alreadyPlayed: boolean): boolean {
  if (liveAt === undefined || alreadyPlayed) return false;
  const age = now - liveAt;
  return age >= 0 && age <= ENTRANCE_WINDOW_MS;
}

/** What a conversation was at the moment the person pressed send: was it a "say hi first" hello? */
export interface HelloSnapshot {
  matchId: string;
  /** a hello in this conversation still waits for its first reply */
  pending: boolean;
  /** I sent the hello (false = it was sent to me) */
  mine: boolean;
}

/**
 * The first reply to a hello that someone sent ME is the moment it becomes a match, so it is celebrated like every other
 * match (once). Not for a hello I sent myself, not for an ordinary match, not for a conversation that was never a hello.
 */
export function isFirstReplyToHello(snapshot: HelloSnapshot | null | undefined, matchId: string): boolean {
  return !!snapshot && snapshot.matchId === matchId && snapshot.pending && !snapshot.mine;
}
