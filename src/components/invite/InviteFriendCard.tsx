import { useEffect, useState } from 'react';
import { Gift } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ACCOUNT_CARD } from '@/components/profile/accountCard';
import { INVITE_MAX_REWARDS_PER_MONTH, fetchMyInvite, isInQuietPeriod, type MyInvite } from '@/services/invite';
import { useInviteShare } from './useInviteShare';

/**
 * The Account entry, drawn: one flush row in the Account card style - gift, "Invite a friend, get a Boost", how many of the
 * month's rewards are used, and Share. When the month's five are used the row says so and stops offering to share.
 */
export const InviteFriendRow = ({ invite, onShare, busy = false }: { invite: MyInvite; onShare?: () => void; busy?: boolean }) => {
  const { t } = useTranslation();
  const used = Math.min(invite.rewardsThisMonth, INVITE_MAX_REWARDS_PER_MONTH);
  const done = invite.rewardsLeft <= 0;
  return (
    <button
      type="button"
      disabled={done || busy}
      onClick={onShare}
      aria-label={t('invite.title', 'Invite a friend, get a Boost')}
      className={`${ACCOUNT_CARD} flex min-h-[44px] w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60 disabled:cursor-default disabled:hover:bg-white/[0.03]`}
    >
      <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-pink-500/15 text-pink-300">
        <Gift className="h-3.5 w-3.5" strokeWidth={2.1} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold leading-tight text-white/90">{t('invite.title', 'Invite a friend, get a Boost')}</span>
        <span className="block text-[11px] leading-snug text-white/55">
          {done
            ? t('invite.allUsed', 'You earned all {{max}} free Boosts this month.', { max: INVITE_MAX_REWARDS_PER_MONTH })
            : t('invite.rewardsUsed', 'You both get a free Boost. {{used}} of {{max}} used this month.', { used, max: INVITE_MAX_REWARDS_PER_MONTH })}
        </span>
      </span>
      {!done && <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-pink-300">{t('invite.share', 'Share')}</span>}
    </button>
  );
};

/**
 * Profile > Account > Invite a friend. Shows nothing until the server has this member's invite, nothing in the member's first
 * 7 days, and nothing when the server cannot say (it is not set up yet): the entry only appears when it can work.
 */
const InviteFriendCard = ({ createdAt }: { createdAt?: string | null }) => {
  const [invite, setInvite] = useState<MyInvite | null>(null);
  const { share, sharing } = useInviteShare();
  const quiet = isInQuietPeriod(createdAt);

  useEffect(() => {
    if (quiet) return undefined;
    let alive = true;
    void fetchMyInvite().then((next) => {
      if (alive) setInvite(next);
    });
    return () => {
      alive = false;
    };
  }, [quiet]);

  if (quiet || !invite) return null; // (a member at the monthly limit still sees the row, so they can see why there is nothing to share)
  return <InviteFriendRow invite={invite} busy={sharing} onShare={() => void share(invite.link, invite.code)} />;
};

export default InviteFriendCard;
