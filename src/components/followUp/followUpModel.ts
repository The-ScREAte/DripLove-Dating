import type { AnswerNext, FollowUpCard, FollowUpStep, Milestone } from '@/services/followUps';

/** Every screen the follow-up sheet can show. */
export type SheetView = 'did_it' | 'plan' | 'rating' | 'safety' | 'story' | 'reminding' | 'thanks' | 'done';

export const viewForStep = (step: FollowUpStep): SheetView => step;

/** Where the sheet goes after the server answered (keeps the flow in one place, and testable). */
export function viewAfter(next: AnswerNext): SheetView {
  switch (next) {
    case 'rating':
      return 'rating';
    case 'plan':
      return 'plan';
    case 'story':
    case 'story_form': // the server's old "yes" answer: the same single sheet
      return 'story';
    case 'safety':
      return 'safety';
    case 'reminding':
      return 'reminding';
    default:
      return 'done';
  }
}

type T = (key: string, fallback: string, vars?: Record<string, unknown>) => string;

/** "Did you {call/text/go on a date} with {name}?" and its siblings, per milestone. */
export function questionCopy(t: T, card: Pick<FollowUpCard, 'milestone' | 'partner_name'>) {
  const name = card.partner_name || 'your match';
  const did: Record<Milestone, string> = {
    date: t('followUp.did.date', 'Did you go on a date with {{name}}?', { name }),
    call: t('followUp.did.call', 'Did you call {{name}}?', { name }),
    phone: t('followUp.did.phone', 'Did you text or call {{name}}?', { name }),
    handle: t('followUp.did.handle', 'Did you chat with {{name}} on socials?', { name }),
  };
  const plan: Record<Milestone, string> = {
    date: t('followUp.plan.date', 'Do you still plan to go on a date?'),
    call: t('followUp.plan.call', 'Do you still plan to call?'),
    phone: t('followUp.plan.phone', 'Do you still plan to text or call?'),
    handle: t('followUp.plan.handle', 'Do you still plan to chat?'),
  };
  return {
    kicker: t('followUp.kicker', 'You & {{name}}', { name }),
    did: did[card.milestone],
    plan: plan[card.milestone],
    rating: t('followUp.rating', 'How did it go?'),
  };
}

export const STORY_NOTE_MAX = 2000;
