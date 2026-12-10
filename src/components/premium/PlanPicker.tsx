import { Check, Crown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PREMIUM_PLANS, type PremiumPeriod, type PremiumPlanId } from '@/constants/premiumPlans';
import type { PlanOffer, PlanOffers } from '@/hooks/usePlanOffers';

interface PlanPickerProps {
  offers: PlanOffers;
  selected: PremiumPlanId;
  onSelect: (plan: PremiumPlanId) => void;
  disabled?: boolean;
  /** Show just this plan (a Silver member is only offered Gold). */
  only?: PremiumPlanId;
  /** The billing period the prices are for (weekly or monthly). */
  period: PremiumPeriod;
}

const TIER_STYLE: Record<PremiumPlanId, { ring: string; fill: string; crown: string; dot: string }> = {
  gold: { ring: 'border-yellow-400', fill: 'bg-yellow-400/10', crown: 'text-yellow-400', dot: 'border-yellow-400 bg-yellow-400 text-black' },
  silver: { ring: 'border-slate-300', fill: 'bg-slate-300/10', crown: 'text-slate-300', dot: 'border-slate-300 bg-slate-300 text-black' },
};

/**
 * Two tiers, one choice: Silver (everything in Premium) or Gold (everything in Silver, plus extras). Prices come from
 * the store in the member's own currency; nothing about price is hard-coded here.
 */
const PlanPicker = ({ offers, selected, onSelect, disabled, only, period }: PlanPickerProps) => {
  const { t } = useTranslation();

  const card = (offer: PlanOffer) => {
    const plan = PREMIUM_PLANS.find((p) => p.id === offer.plan)!;
    const isSelected = selected === offer.plan;
    const style = TIER_STYLE[offer.plan];
    const isGold = offer.plan === 'gold';
    const trialLine = offer.trial.hasFreeTrial
      ? t('premium.plans.freeThen', {
          defaultValue: '{{days}} free, then {{price}}',
          days: offer.trial.trialPeriodLabel || t('premium.plans.trial', 'Free trial'),
          price: offer.trial.priceAfterTrial || offer.price,
        })
      : null;

    return (
      <button
        key={offer.plan}
        type="button"
        role="radio"
        aria-checked={isSelected}
        disabled={disabled}
        onClick={() => onSelect(offer.plan)}
        className={`relative w-full prem-card rounded-2xl border px-3.5 text-left transition-[border-color,background-color,box-shadow] ${
          isSelected ? `${style.ring} ${style.fill}` : 'border-white/15 bg-white/[0.04] hover:border-white/30'
        } ${isGold && isSelected ? 'shadow-[0_10px_32px_-14px_rgba(250,204,21,0.45)]' : ''} disabled:opacity-60`}
      >
        <span className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${isSelected ? style.dot : 'border-white/40'}`}
          >
            {isSelected && <Check className="h-3 w-3" strokeWidth={3} />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <Crown className={`h-4 w-4 ${style.crown}`} aria-hidden="true" />
              <span className="text-sm font-bold text-white md:text-base">{t(`premium.plans.${offer.plan}.name`, plan.name)}</span>
              {isGold && (
                <span className="rounded-full bg-gradient-to-r from-yellow-400 to-orange-400 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-black">
                  {t('premium.plans.bestValue', 'Most popular')}
                </span>
              )}
            </span>
            <span className="prem-card-sub mt-0.5 block text-[11px] text-white/65 md:text-xs">
              {trialLine ?? t(`premium.plans.${offer.plan}.tagline`, isGold ? 'Unlimited swipes, plus exclusive perks' : 'More swipes, undos and hellos')}
            </span>
          </span>
          <span className="shrink-0 text-right">
            <span className="block text-sm font-bold text-white md:text-lg">{offer.price}</span>
            <span className="block text-[10px] text-white/55 md:text-xs">
              {period === 'week' ? t('premium.plans.perWeek', 'per week') : t('premium.plans.perMonth', 'per month')}
            </span>
          </span>
        </span>
      </button>
    );
  };

  return (
    <div role="radiogroup" aria-label={t('premium.plans.choose', 'Choose your plan')} className="space-y-2 text-left">
      {offers.offers.gold && only !== 'silver' && card(offers.offers.gold)}
      {offers.offers.silver && only !== 'gold' && card(offers.offers.silver)}
    </div>
  );
};

export default PlanPicker;
