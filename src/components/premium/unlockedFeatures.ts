import { Heart, RotateCcw, Users, Globe, SlidersHorizontal, Zap, Sparkles, Crown } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  GOLD_BOOST_MIN, GOLD_COUNTRIES, GOLD_HELLOS, SILVER_BOOST_MIN, SILVER_COUNTRIES, SILVER_HELLOS, SILVER_LIKERS, SILVER_SWIPES, SILVER_UNDOS,
} from '@/constants/premiumPlans';

/** The tier a member just bought. */
export type BoughtTier = 'silver' | 'gold';

/** What a tier unlocks, from the same numbers as the Premium page (src/constants/premiumPlans.ts). */
export const unlockedFeaturesFor = (tier: BoughtTier): Array<{ name: string; icon: LucideIcon }> =>
  tier === 'gold'
    ? [
        { name: 'Unlimited swipes', icon: Heart },
        { name: 'Unlimited undos', icon: RotateCcw },
        { name: 'See everyone who liked you', icon: Users },
        { name: `${GOLD_BOOST_MIN}-min Boost, any time`, icon: Zap },
        { name: `${GOLD_HELLOS} hellos a week`, icon: Sparkles },
        { name: `${GOLD_COUNTRIES} extra countries`, icon: Globe },
        { name: 'High priority placement', icon: Crown },
        { name: 'Circle Up and filters', icon: SlidersHorizontal },
      ]
    : [
        { name: `${SILVER_SWIPES} swipes a day`, icon: Heart },
        { name: `${SILVER_UNDOS} undos a day`, icon: RotateCcw },
        { name: `Your latest ${SILVER_LIKERS} likes`, icon: Users },
        { name: `${SILVER_BOOST_MIN}-min Boost, any time`, icon: Zap },
        { name: `${SILVER_HELLOS} hellos a week`, icon: Sparkles },
        { name: `${SILVER_COUNTRIES} extra countries`, icon: Globe },
        { name: 'Mid priority placement', icon: Crown },
        { name: 'Circle Up and filters', icon: SlidersHorizontal },
      ];

/** Countries the tier can pick (for the "Explore overseas" line). */
export const countriesFor = (tier: BoughtTier): number => (tier === 'gold' ? GOLD_COUNTRIES : SILVER_COUNTRIES);
