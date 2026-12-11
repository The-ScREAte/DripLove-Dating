import { Compass, Globe, Heart, MapPin, MessageCircle } from 'lucide-react';
import { SILVER_COUNTRIES, SILVER_LIKERS, SILVER_SWIPES } from '@/constants/premiumPlans';

/**
 * What Silver includes, as short lines for the two upgrade pop-ups (the free-trial pitch and the plain upgrade reminder).
 * `key` is the translation key under `freeTrial.features.<key>`.
 */
export const SILVER_PERKS: { icon: typeof Globe; key: string; label: string; values?: Record<string, number> }[] = [
  { icon: Heart, key: 'swipes', label: '{{count}} swipes a day', values: { count: SILVER_SWIPES } },
  { icon: Globe, key: 'countries', label: '{{count}} extra countries', values: { count: SILVER_COUNTRIES } },
  { icon: Compass, key: 'boost', label: 'Boost any time' },
  { icon: MessageCircle, key: 'likers', label: 'See your latest {{count}} likes', values: { count: SILVER_LIKERS } },
  { icon: MapPin, key: 'filters', label: 'Filters to find your type' },
];
