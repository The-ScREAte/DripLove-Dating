import type { TFunction } from 'i18next';
import { requestPopup } from '@/popups/instance';
import { canOfferInvite, fetchMyInvite, isInQuietPeriod, wasInvitePrompted } from '@/services/invite';

export type InviteMoment = 'match' | 'boost';

export interface InvitePromptPayload {
  moment: InviteMoment;
  /** "match:<id>" / "boost:<id>": the one event this card is about; it is shown for an event at most once. */
  eventKey: string;
  link: string;
  /** The member's invite code, added to the message for friends who install from the store. */
  code?: string;
}

export const inviteEventKey = (moment: InviteMoment, eventId: string): string => `${moment}:${eventId}`;

/**
 * After a match or a good Boost result: ask the popup coordinator for the quiet invite card. It is only asked for when the
 * member is past their first 7 days, still has rewards left this month, and has not already seen the card for this very
 * event; the coordinator then decides the moment (and its own limits - a low-priority popup, a 14 day gap between showings).
 * Never throws.
 */
export async function maybeRequestInvitePrompt(moment: InviteMoment, eventId: string, createdAt: string | number | Date | null | undefined): Promise<boolean> {
  try {
    const eventKey = inviteEventKey(moment, eventId);
    if (!eventId || wasInvitePrompted(eventKey) || isInQuietPeriod(createdAt)) return false;
    const invite = await fetchMyInvite();
    if (!invite || !canOfferInvite({ createdAt, invite })) return false;
    return requestPopup<InvitePromptPayload>('invite-friend', { moment, eventKey, link: invite.link, code: invite.code }, { delayMs: 3000 });
  } catch {
    return false;
  }
}

/** What the card says for each moment: one line each. */
export const invitePromptCopy = (t: TFunction, moment: InvitePromptPayload['moment']): { title: string; body: string } =>
  moment === 'boost'
    ? { title: t('invite.afterBoostTitle', 'Loved your Boost?'), body: t('invite.afterBoostBody', 'Invite a friend and you both get another free.') }
    : { title: t('invite.afterMatchTitle', 'Know someone single?'), body: t('invite.afterMatchBody', 'Invite them. You both get a free Boost.') };
