import { fetchMilestoneSettings } from '@/services/followUps';

/**
 * Whether the chat milestone notice should show: only when follow-ups are live for this member AND they have not seen it.
 * Fetched once per session per member. Anything unclear (offline, older server without the `live` answer) stays quiet.
 */
const seenCache = new Map<string, boolean>();
const inflight = new Map<string, Promise<boolean>>();

export function resetMilestoneNoticeCache(): void {
  seenCache.clear();
  inflight.clear();
}

export function loadNoticeSeen(userId: string): Promise<boolean> {
  const cached = seenCache.get(userId);
  if (cached !== undefined) return Promise.resolve(cached);
  let p = inflight.get(userId);
  if (!p) {
    p = fetchMilestoneSettings()
      .then((s) => {
        const seen = s.notice_seen || !s.live; // not live for this member: treat as "nothing to show"
        seenCache.set(userId, seen);
        return seen;
      })
      .catch(() => true) // can't tell: stay quiet rather than nag (it is asked again next session)
      .finally(() => inflight.delete(userId));
    inflight.set(userId, p);
  }
  return p;
}

export function markNoticeSeen(userId: string): void {
  seenCache.set(userId, true);
}

export function forgetNoticeSeen(userId: string): void {
  seenCache.delete(userId);
}
