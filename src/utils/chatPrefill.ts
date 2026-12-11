// A line waiting to be put in a conversation's message box when that conversation next opens - used when a one-tap opener
// on the match screen could not be sent (see components/matchOpenerSend.ts): the chat opens with the line already typed, so
// nothing is lost and nothing is sent without a tap. In memory only, one line per key (a conversation id, or the other
// person's id when the conversation is not known yet), taken exactly once, and forgotten after a few minutes.

export const CHAT_PREFILL_TTL_MS = 10 * 60_000;

const pending = new Map<string, { text: string; at: number }>();

export const setChatPrefill = (key: string, text: string, now: number = Date.now()): void => {
  const clean = text.trim();
  if (key && clean) pending.set(key, { text: clean, at: now });
};

/** The waiting line for this key, once; null when there is none or it has gone stale. */
export const takeChatPrefill = (key: string, now: number = Date.now()): string | null => {
  const entry = pending.get(key);
  pending.delete(key);
  if (!entry || now - entry.at > CHAT_PREFILL_TTL_MS) return null;
  return entry.text;
};
