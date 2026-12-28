import { requestPopup } from '@/popups';
import { fetchMyFollowUp, retryStoryMediaCleanup } from '@/services/followUps';

const MIN_GAP_MS = 10 * 60_000;
let lastAsk = 0;
let lastUser: string | null = null;

/**
 * Asks the server for a due follow-up card and, if there is one, queues the popup. Called on launch and on resume;
 * throttled so a quick background/foreground does not ask again. Failures are silent (the card simply waits).
 */
export async function maybeRequestFollowUp(userId: string | null | undefined, now = Date.now()): Promise<boolean> {
  if (!userId) return false;
  if (userId === lastUser && now - lastAsk < MIN_GAP_MS) return false;
  lastUser = userId;
  lastAsk = now;
  void retryStoryMediaCleanup();
  try {
    const card = await fetchMyFollowUp();
    if (!card) return false;
    requestPopup('match-follow-up', card, { ttlMs: 30 * 60_000 });
    return true;
  } catch {
    return false;
  }
}

/** Tests only. */
export const __resetFollowUpRequest = () => {
  lastAsk = 0;
  lastUser = null;
};
