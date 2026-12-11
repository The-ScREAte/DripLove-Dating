import { Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { usePlanOffers } from '@/hooks/usePlanOffers';
import { silverStartingOffer } from '@/utils/upgradeReminder';
import { SILVER_PERKS } from '@/components/premium/silverPerks';

interface UpgradeReminderCardProps {
  /** Closes the pop-up (the X). */
  onDismiss: () => void;
  /** "See plans": the pop-up closes and the plans page opens. */
  onSeePlans: () => void;
}

/**
 * The upgrade reminder shown when the store is NOT offering a free trial: same look as the trial card, but it only says
 * what Silver includes and what it costs, and opens the plans. It never mentions a trial; the card with the trial pitch
 * (FreeTrialBanner) is what appears when the store really has one. The price line is the store's own price (web: the
 * price list), and is left out until that is known.
 */
const UpgradeReminderCard = ({ onDismiss, onSeePlans }: UpgradeReminderCardProps) => {
  const { t } = useTranslation();
  const offers = usePlanOffers();
  const start = offers.ready ? silverStartingOffer(offers) : null;
  const priceLine = start
    ? t(start.period === 'week' ? 'upgradeReminder.fromWeek' : 'upgradeReminder.fromMonth', {
        price: start.price,
        defaultValue: start.period === 'week' ? 'From {{price}} a week' : 'From {{price}} a month',
      })
    : null;

  return (
    <div className="relative overflow-hidden rounded-2xl border border-pink-500/30 bg-black shadow-[0_8px_30px_rgba(219,39,119,0.25)]">
      <div
        className="pointer-events-none absolute inset-0 opacity-90"
        style={{
          background:
            'radial-gradient(120% 140% at 0% 0%, rgba(219,39,119,0.35) 0%, rgba(0,0,0,0) 55%), radial-gradient(120% 140% at 100% 100%, rgba(147,51,234,0.35) 0%, rgba(0,0,0,0) 55%)',
        }}
      />
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('common.close', 'Close')}
        className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-full bg-white/10 text-white/70 transition-[background-color,color,transform] [transition-duration:var(--dl-dur-fast)] hover:bg-white/20 hover:text-white active:scale-90 active:bg-white/20 active:text-white"
      >
        <X className="h-4 w-4" />
      </button>

      <div className="relative px-5 py-5">
        {priceLine && (
          <div className="mb-2 inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-pink-500/20 to-purple-500/20 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-pink-300">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            {priceLine}
          </div>
        )}
        <h3 className="pr-8 text-lg font-bold text-white">{t('upgradeReminder.title', 'Get more with DripLove Silver')}</h3>

        <div className="mt-3 space-y-2">
          {SILVER_PERKS.map(({ icon: Icon, key, label, values }) => (
            <div key={key} className="flex items-center gap-2.5">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pink-500/25 to-purple-500/25">
                <Icon className="h-3.5 w-3.5 text-pink-300" aria-hidden="true" />
              </div>
              <span className="text-sm text-white/85">{t(`freeTrial.features.${key}`, { ...values, defaultValue: label })}</span>
            </div>
          ))}
        </div>

        <Button variant="primary" size="lg" className="mt-4 w-full" type="button" onClick={onSeePlans}>
          {t('discover.outOfSwipes.seePlans', 'See plans')}
        </Button>
        <p className="mt-2.5 text-center text-[11px] text-white/45">{t('upgradeReminder.cancelAnytime', 'Cancel any time.')}</p>
      </div>
    </div>
  );
};

export default UpgradeReminderCard;
