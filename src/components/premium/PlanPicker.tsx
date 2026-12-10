import { Check, Crown, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { GOLD_PERKS, PREMIUM_PLANS, type PremiumPlanId } from '@/constants/premiumPlans';
import type { PlanOffer, PlanOffers } from '@/hooks/usePlanOffers';

interface PlanPickerProps {
  offers: PlanOffers;
  selected: PremiumPlanId;
  onSelect: (plan: PremiumPlanId) => void;
  disabled?: boolean;
}

const TIER_STYLE: Record<PremiumPlanId, { ring: string; fill: string; crown: string; dot: string }> = {
  gold: { ring: 'border-yellow-400', fill: 'bg-yellow-400/10', crown: 'text-yellow-400', dot: 'border-yellow-400 bg-yellow-400 text-black' },
  silver: { ring: 'border-slate-300', fill: 'bg-slate-300/10', crown: 'text-slate-300', dot: 'border-slate-300 bg-slate-300 text-black' },
};

/**
 * Two tiers, one choice: Silver (everything in Premium) or Gold (everything in Silver, plus extras). Prices come from
 * the store in the member's own currency; nothing about price is hard-coded here.
 */
const PlanPicker = ({ offers, selected, onSelect, disabled }: PlanPickerProps) => {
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
        className={`relative w-full rounded-xl border px-3 py-3 text-left transition-colors ${
          isSelected ? `${style.ring} ${style.fill}` : 'border-white/15 bg-white/[0.04] hover:border-white/30'
        } disabled:opacity-60`}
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
            <span className="mt-0.5 block text-[11px] text-white/65 md:text-xs">
              {trialLine ?? t(`premium.plans.${offer.plan}.tagline`, isGold ? 'Everything in Silver, plus more' : 'All Premium features')}
            </span>
          </span>
          <span className="shrink-0 text-right">
            <span className="block text-sm font-bold text-white md:text-lg">{offer.price}</span>
            <span className="block text-[10px] text-white/55 md:text-xs">{t('premium.plans.perMonth', 'per month')}</span>
          </span>
        </span>
        {isGold && (
          <ul className="mt-2 space-y-1 pl-8">
            {GOLD_PERKS.map((perk) => (
              <li key={perk} className="flex items-start gap-1.5 text-[11px] text-yellow-100/90 md:text-xs">
                <Sparkles className="mt-0.5 h-3 w-3 shrink-0 text-yellow-400" aria-hidden="true" />
                <span>{t(`premium.plans.perks.${perk}`, 'Priority placement in Discover and Circle')}</span>
              </li>
            ))}
          </ul>
        )}
      </button>
    );
  };

  return (
    <div role="radiogroup" aria-label={t('premium.plans.choose', 'Choose your plan')} className="space-y-2 text-left">
      {offers.offers.gold && card(offers.offers.gold)}
      {offers.offers.silver && card(offers.offers.silver)}
    </div>
  );
};

export default PlanPicker;
