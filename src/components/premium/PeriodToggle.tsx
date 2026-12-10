import { useTranslation } from 'react-i18next';
import type { PremiumPeriod } from '@/constants/premiumPlans';

interface PeriodToggleProps {
  periods: PremiumPeriod[];
  selected: PremiumPeriod;
  onSelect: (period: PremiumPeriod) => void;
  /** "Save 42%" for the monthly plan versus paying weekly (null = no badge). */
  saving: number | null;
  disabled?: boolean;
  /** The plan colour the selected side takes (gold or silver), so the switch matches the card and button below it. */
  tone?: 'gold' | 'silver';
}

/** Weekly | Monthly: how long one payment lasts. The monthly side carries the real saving. */
const PeriodToggle = ({ periods, selected, onSelect, saving, disabled, tone = 'gold' }: PeriodToggleProps) => {
  const { t } = useTranslation();
  // weekly on the left, monthly on the right
  const activeFill =
    tone === 'silver'
      ? 'bg-gradient-to-b from-slate-100 to-slate-300 text-slate-900 shadow-[0_2px_10px_-2px_rgba(203,213,225,0.45)]'
      : 'bg-gradient-to-b from-yellow-300 to-amber-400 text-black shadow-[0_2px_10px_-2px_rgba(250,204,21,0.5)]';
  const order: PremiumPeriod[] = (['week', 'month'] as const).filter((p) => periods.includes(p));
  return (
    <div
      role="radiogroup"
      aria-label={t('premium.period.choose', 'Billing')}
      className="prem-toggle grid grid-cols-2 gap-1 rounded-full border border-white/10 bg-black/40 p-1 shadow-inner"
    >
      {order.map((period) => {
        const active = selected === period;
        return (
          <button
            key={period}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onSelect(period)}
            className={`relative flex min-h-0 items-center justify-center gap-1.5 rounded-full text-[13px] font-semibold transition-colors ${
              active ? activeFill : 'text-white/60 hover:text-white'
            } disabled:opacity-60`}
          >
            {period === 'week' ? t('premium.period.week', 'Weekly') : t('premium.period.month', 'Monthly')}
            {period === 'month' && saving ? (
              <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${active ? 'bg-black/80 text-emerald-300' : 'bg-emerald-500/15 text-emerald-300'}`}>
                {t('premium.period.save', { percent: saving, defaultValue: 'Save {{percent}}%' })}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
};

export default PeriodToggle;
