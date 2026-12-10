import React from 'react';
import type { TFunction } from 'i18next';
import { SILVER_LIKERS } from '@/constants/premiumPlans';
import { openPremiumUpgrade } from '@/popups';

/** Liked Me, Silver member with 25+ likes: they see the latest 25 and one tap leads to Gold. */
const SilverLikesBanner: React.FC<{ t: TFunction }> = ({ t }) => (
  <button
    type="button"
    onClick={() => openPremiumUpgrade({ plan: 'gold' })}
    className="mx-2 mb-3 flex w-[calc(100%-1rem)] items-center justify-between gap-3 rounded-xl border border-yellow-400/30 bg-yellow-400/[0.07] px-3 py-2.5 text-left md:mx-auto md:max-w-xl"
  >
    <span className="text-[13px] text-white/85">{t('matches.silverCap', { count: SILVER_LIKERS, defaultValue: 'Your latest {{count}} likes' })}</span>
    <span className="shrink-0 text-[13px] font-semibold text-yellow-300">{t('matches.seeAllGold', 'See all with Gold')}</span>
  </button>
);

export default SilverLikesBanner;
