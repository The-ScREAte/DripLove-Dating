import type { TFunction } from 'i18next';
import type { BoostResult } from '@/services/boost';
import { formatBoostMultiple } from '@/utils/boostResult';

/** The words of a finished Boost's result card (the sheet and the light toast share them). */
export interface BoostResultLines {
  /** "Seen by 142 people · 9 likes · 6x your usual views" */
  main: string;
  /** Only when the Boost did not reach 3x and was given back. */
  returned: string | null;
  /** Only when the Boost was extended to reach 3x. */
  extended: string | null;
}

export function boostResultLines(r: BoostResult, t: TFunction): BoostResultLines {
  const parts = [
    t('boost.result.seen', { count: r.seen, defaultValue_one: 'Seen by {{count}} person', defaultValue_other: 'Seen by {{count}} people' }),
    t('boost.sheet.likes', { count: r.likes, defaultValue_one: '{{count}} like', defaultValue_other: '{{count}} likes' }),
  ];
  if (r.multiple !== null && r.multiple > 0) {
    parts.push(t('boost.result.multiple', '{{multiple}} your usual views', { multiple: formatBoostMultiple(r.multiple) }));
  }
  return {
    main: parts.join(' · '),
    returned: r.returned ? t('boost.result.returned', 'Your Boost was returned - it did not reach 3x your usual views. You can use it again.') : null,
    extended:
      r.extendedMinutes === null
        ? null
        : r.extendedMinutes > 0
          ? t('boost.result.extended', 'We extended your Boost by {{minutes}} minutes', { minutes: r.extendedMinutes })
          : t('boost.result.extendedPlain', 'We extended your Boost to give it more reach'),
  };
}
