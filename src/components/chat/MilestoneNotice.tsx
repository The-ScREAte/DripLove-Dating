import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HeartHandshake, X } from 'lucide-react';
import { saveMilestoneSettings } from '@/services/followUps';
import { loadNoticeSeen, markNoticeSeen, forgetNoticeSeen } from './milestoneNoticeCache';

/**
 * One-time notice (per account) that chats are checked for milestones - swapping numbers, planning a date - so the app
 * can follow up later. Shown above an open conversation until the member taps "Got it". The answer is fetched once per
 * session per member (module cache), so opening other chats costs nothing.
 */
const MilestoneNotice: React.FC<{ userId?: string | null }> = ({ userId }) => {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!userId) return;
    void loadNoticeSeen(userId).then((seen) => {
      if (alive) setShow(!seen);
    });
    return () => {
      alive = false;
    };
  }, [userId]);

  if (!show || !userId) return null;

  const gotIt = () => {
    setShow(false);
    markNoticeSeen(userId);
    saveMilestoneSettings({ noticeSeen: true }).catch(() => forgetNoticeSeen(userId)); // retried next session
  };

  return (
    <div role="note" className="dl-rise flex shrink-0 items-start gap-2.5 border-b border-white/10 bg-brand/[0.07] px-4 py-2 [@media(min-height:760px)]:py-2.5">
      <HeartHandshake className="mt-0.5 h-4 w-4 shrink-0 text-brand-ink" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-xs leading-snug text-white/75">
        <span className="font-semibold text-white">{t('followUps.chatNoticeTitle', 'Date follow-ups.')}</span>{' '}
        {t(
          'followUps.chatNoticeBody',
          'We notice moments like swapping numbers or planning a date to check in later. Messages are never stored. Turn it off in Profile > Account.'
        )}
      </p>
      <button
        type="button"
        onClick={gotIt}
        aria-label={t('followUps.gotIt', 'Got it')}
        className="-my-2 -mr-3 grid h-11 w-11 shrink-0 place-items-center rounded-full text-white/55 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};

export default MilestoneNotice;
