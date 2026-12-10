import React from 'react';
import type { TFunction } from 'i18next';
import { Crown, Gamepad2, Heart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { SILVER_SWIPES } from '@/constants/premiumPlans';
import { openPremiumUpgrade } from '@/popups';

interface OutOfSwipesCardProps {
  t: TFunction;
  /** Has a paid plan (Silver, Gold or grandfathered). */
  premiumActive: boolean;
  /** A Silver member who used their daily swipes: the only one offered Gold. */
  silverCapped: boolean;
  onOk: () => void;
  onGames: () => void;
}

/** "You're out of swipes": what the member's plan gives and the next plan up. Free -> plans, Silver -> Gold, Gold -> nothing to buy. */
const OutOfSwipesCard: React.FC<OutOfSwipesCardProps> = ({ t, premiumActive, silverCapped, onOk, onGames }) => (
  <div className="h-full w-full flex items-center justify-center">
    <Card variant="surface" className="max-w-md w-full mx-4">
      <CardContent className="p-6 text-center flex flex-col items-center">
        <Heart className="w-12 h-12 mb-3 text-pink-500/80" />
        <h2 className="text-lg font-semibold mb-1.5 text-white">
          {silverCapped
            ? t('discover.outOfSwipes.silverTitle', { count: SILVER_SWIPES, defaultValue: "That's your {{count}} swipes for today" })
            : t('discover.outOfSwipes.title')}
        </h2>
        <p className="text-gray-400 text-sm mb-5 max-w-xs">
          {!premiumActive
            ? t('discover.outOfSwipes.freeUserMessage', { silver: SILVER_SWIPES, defaultValue: 'Your swipes refill tomorrow. Silver gives you {{silver}} a day, Gold has no limit.' })
            : silverCapped
              ? t('discover.outOfSwipes.silverMessage', { defaultValue: 'Gold has no daily limit.' })
              : t('discover.outOfSwipes.premiumUserMessage')}
        </p>
        <div className="w-full space-y-2.5">
          {(!premiumActive || silverCapped) && (
            <Button variant="premium" size="md" className="w-full" onClick={() => (silverCapped ? openPremiumUpgrade({ plan: 'gold' }) : openPremiumUpgrade())}>
              <Crown className="w-4 h-4 mr-2" />
              {silverCapped ? t('discover.outOfSwipes.goGold', { defaultValue: 'Go Gold' }) : t('discover.outOfSwipes.seePlans', { defaultValue: 'See plans' })}
            </Button>
          )}
          <Button variant="line" size="md" className="text-white w-full" onClick={onOk}>
            {t('discover.outOfSwipes.okButton')}
          </Button>
          <Button variant="line" size="md" className="text-white w-full" onClick={onGames} aria-label="Play games">
            <Gamepad2 className="w-4 h-4" />
            Play Love Games
          </Button>
        </div>
      </CardContent>
    </Card>
  </div>
);

export default OutOfSwipesCard;
