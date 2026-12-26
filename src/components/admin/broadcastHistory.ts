/**
 * How a push broadcast's progress is shown in the admin history.
 *
 * The daily rotation is planned in 30-minute local-time slots, and every person in a slot is held until their own local
 * time. Until then their broadcast_recipients row is just 'pending', and the campaign's waiting_sends counter (which only
 * counts people moved or retrying) can be 0. Shown raw, that read as "Live · ✓ 0" and looked like a broken send.
 * Here everyone not yet finished (sent, failed or skipped) counts as scheduled while the campaign is active.
 * emailed_sends is NOT added: the email copy only goes to people already counted as skipped or failed
 * (process-broadcast-queue), so adding it would count them twice.
 */

export interface PushProgressInput {
  status: string;
  totalRecipients: number;
  successful: number;
  failed: number;
  skipped?: number;
  waiting?: number;
  emailed?: number;
}

/**
 * Only scheduled / rotation pushes (broadcast_campaigns.scheduled_broadcast_id set) hold people for their local time.
 * A one-off admin push goes out straight away, and emails are not held either, so neither uses the counts below.
 */
export function isLocalTimeSend(item: { type: 'push' | 'email'; push?: { scheduled_broadcast_id?: string | null } | null }): boolean {
  return item.type === 'push' && !!item.push?.scheduled_broadcast_id;
}

export const isActiveBroadcastStatus =(status: string): boolean => status === 'queued' || status === 'processing';

/** People still due to get it: never negative, never fewer than the server's own waiting count. */
export function scheduledCount(item: PushProgressInput): number {
  const serverWaiting = Math.max(0, Number(item.waiting) || 0);
  if (!isActiveBroadcastStatus(item.status)) return serverWaiting;
  const finished = (Number(item.successful) || 0) + (Number(item.failed) || 0) + (Number(item.skipped) || 0);
  const remaining = Math.max(0, (Number(item.totalRecipients) || 0) - finished);
  return Math.max(serverWaiting, remaining);
}

/**
 * The badge for an active broadcast: 'scheduled' while nobody has been reached yet (everyone is waiting for their local
 * time), 'sending' once some have. null when the broadcast is not active.
 */
export function activeBadge(item: PushProgressInput): 'scheduled' | 'sending' | null {
  if (!isActiveBroadcastStatus(item.status)) return null;
  const reached = (Number(item.successful) || 0) + (Number(item.failed) || 0) + (Number(item.skipped) || 0);
  return reached === 0 ? 'scheduled' : 'sending';
}
