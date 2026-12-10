import React from 'react';
import type { TFunction } from 'i18next';
import { FREE_UNDOS, SILVER_UNDOS } from '@/constants/premiumPlans';
import { openPremiumUpgrade } from '@/popups';
import { UpgradeToastAction } from './UpgradeToastAction';

/** The toast shown when the daily undo cap is reached: what the plan gives, and a button to the next plan up. */
export function undoLimitToast(t: TFunction, silverCapped: boolean) {
  const label = silverCapped ? t('discover.outOfSwipes.goGold', { defaultValue: 'Go Gold' }) : t('discover.outOfSwipes.seePlans', { defaultValue: 'See plans' });
  return {
    title: t('discover.undoLimit.title', { defaultValue: 'Daily limit reached' }),
    description: silverCapped
      ? t('discover.undoLimit.silver', { count: SILVER_UNDOS, defaultValue: "You've used today's {{count}} undos. Gold has no limit." })
      : t('discover.undoLimit.free', { count: FREE_UNDOS, silver: SILVER_UNDOS, defaultValue: "You've used your {{count}} undos today. Silver has {{silver}} a day, Gold has no limit." }),
    // an upgrade nudge, not an error: the calm dark surface with a gold edge instead of the red error look
    className: 'rounded-2xl border border-yellow-400/30 bg-[#100b17] text-white shadow-xl',
    action: (
      <UpgradeToastAction altText={label} onClick={() => (silverCapped ? openPremiumUpgrade({ plan: 'gold' }) : openPremiumUpgrade())}>
        {label}
      </UpgradeToastAction>
    ),
  };
}
