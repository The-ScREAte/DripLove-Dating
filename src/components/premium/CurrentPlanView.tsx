import { ChevronLeft, Crown, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export type CurrentPlanKind = 'highest' | 'unavailable' | 'legacy';

interface CurrentPlanViewProps {
  kind: CurrentPlanKind;
  /** "Gold" / "Silver" (omitted for a legacy Premium member). */
  tierName?: string;
  /** "Weekly" / "Monthly" (omitted for a legacy Premium member). */
  periodName?: string;
  tier?: 'gold' | 'silver';
  /** "Renews on ..." / "Ends on ..." */
  dateLine?: string | null;
  /** "the App Store", "Google Play" or "the store". */
  storeName: string;
  /** The plan will not renew: say how to keep it or pick another. */
  cancelled?: boolean;
  retrying?: boolean;
  onRetry: () => void;
  onManage?: (() => void) | null;
  onClose: () => void;
}

/**
 * What a paid member sees when they open the Premium page and there is nothing they can switch to right now: where they are,
 * and why there is nothing to buy. Never a page that closes by itself.
 */
const CurrentPlanView = ({ kind, tierName, periodName, tier, dateLine, storeName, cancelled, retrying, onRetry, onManage, onClose }: CurrentPlanViewProps) => {
  const { t } = useTranslation();
  const gold = tier !== 'silver';
  const headline = kind === 'legacy'
    ? t('premium.current.onPremium', "You're on Premium")
    : t('premium.switch.subtitle', { defaultValue: "You're on {{plan}} · {{period}}", plan: tierName, period: periodName });
  const message = kind === 'highest'
    ? t('premium.current.highest', "You're on our highest plan.")
    : kind === 'legacy'
      ? t('premium.current.legacy', 'Everything in Premium is unlocked.')
      : t('premium.current.unavailable', { defaultValue: "Other plans can't be loaded from {{store}} right now.", store: storeName });

  return (
    <div
      className="h-full w-full overflow-y-auto"
      style={{
        paddingBottom: '12px',
        background: 'linear-gradient(to bottom, rgba(0,0,0,0.95), rgba(20,10,20,0.92))',
        paddingTop: '8px',
        paddingLeft: 'env(safe-area-inset-left, 0px)',
        paddingRight: 'env(safe-area-inset-right, 0px)',
        minHeight: '100%',
        position: 'relative',
      }}
    >
      <div className="mx-auto flex max-w-md flex-col px-4 sm:px-5" style={{ minHeight: '100%' }}>
        <div className="relative flex items-center justify-center py-2">
          <button
            type="button"
            onClick={onClose}
            aria-label={t('premium.back', 'Back')}
            className="absolute left-0 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center text-white transition-opacity active:opacity-60"
            style={{ background: 'none', border: 'none', padding: 0 }}
          >
            <ChevronLeft className="h-7 w-7" strokeWidth={2.5} />
          </button>
          <div className="flex items-center justify-center gap-2">
            <Crown className={`h-5 w-5 ${gold ? 'text-yellow-400' : 'text-slate-300'}`} aria-hidden="true" />
            <h1 className="text-lg font-bold tracking-tight text-white">{t('premium.current.title', 'Your plan')}</h1>
          </div>
        </div>

        <section
          aria-label={t('premium.current.title', 'Your plan')}
          className={`mt-6 rounded-2xl border px-4 py-5 text-center ${gold ? 'border-yellow-400/60 bg-yellow-400/[0.06]' : 'border-slate-300/50 bg-slate-300/[0.06]'}`}
        >
          <p className="text-lg font-bold text-white">{headline}</p>
          {dateLine && <p className="mt-1 text-[12px] text-white/50">{dateLine}</p>}
          <p role="status" className={`mt-3 text-[14px] leading-snug ${kind === 'unavailable' ? 'text-sky-300' : 'text-white/80'}`}>{message}</p>
          {cancelled && (
            <p className="mt-2 text-[12px] leading-snug text-white/60">
              {t('premium.current.cancelledHint', { defaultValue: 'To keep it or pick a different plan, open your {{store}} subscriptions.', store: storeName.replace(/^the /i, '') })}
            </p>
          )}
        </section>

        <div className="mt-5 space-y-2.5">
          {kind === 'unavailable' && (
            <button
              type="button"
              onClick={onRetry}
              disabled={retrying}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-yellow-400 to-yellow-600 text-[15px] font-bold text-black transition-[filter,transform] active:scale-[0.98] disabled:opacity-60"
            >
              {retrying && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t('premium.current.tryAgain', 'Try again')}
            </button>
          )}
          {onManage && (
            <button
              type="button"
              onClick={onManage}
              className="flex h-12 w-full items-center justify-center rounded-full border border-white/20 bg-white/[0.05] text-[15px] font-semibold text-white transition-[background-color,transform] active:scale-[0.98]"
            >
              {t('premium.current.manage', 'Change or resume plan')}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 w-full items-center justify-center rounded-full text-[14px] font-medium text-white/70 transition-opacity active:opacity-60"
          >
            {t('premium.current.close', 'Close')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default CurrentPlanView;
