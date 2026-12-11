import { useEffect } from 'react';
import { Crown, Globe, ChevronRight } from 'lucide-react';
import { fireConfetti } from '@/utils/confetti';
import { countriesFor, unlockedFeaturesFor, type BoughtTier } from '@/components/premium/unlockedFeatures';

export type UnlockedState = 'confirming' | 'ready' | 'slow';

interface Props {
  tier: BoughtTier;
  state: UnlockedState;
  onContinue: () => void;
  /** Present only when the app can take the member to the countries picker. */
  onExplore?: () => void;
}

/**
 * The one page after paying: a short "confirming" moment, then what the plan unlocks. It only shows "ready" once the
 * whole app is already on the new plan, so everything listed here is live the moment the page is up. Confetti plays once, then.
 */
export function PremiumUnlockedView({ tier, state, onContinue, onExplore }: Props) {
  useEffect(() => {
    if (state === 'ready') fireConfetti();
  }, [state]);

  const gold = tier === 'gold';
  const badge = gold ? 'linear-gradient(135deg, #fcd34d 0%, #f59e0b 100%)' : 'linear-gradient(135deg, #f1f5f9 0%, #94a3b8 100%)';

  return (
    <div
      className="flex min-h-full flex-col items-center justify-center px-4 py-8 text-white"
      style={{ background: 'radial-gradient(120% 70% at 50% 0%, rgba(236,72,153,0.28) 0%, rgba(168,85,247,0.14) 38%, #07030a 72%)' }}
    >
      <div className="w-full max-w-md">
        <div className="flex flex-col items-center text-center">
          <span
            className={`grid h-16 w-16 place-items-center rounded-full shadow-[0_10px_40px_-8px_rgba(236,72,153,0.7)] ${state === 'confirming' ? 'animate-pulse' : ''}`}
            style={{ background: badge }}
            aria-hidden="true"
          >
            <Crown className={`h-8 w-8 ${gold ? 'text-amber-900' : 'text-slate-700'}`} />
          </span>
          {state === 'confirming' && (
            <>
              <h1 className="mt-4 text-[22px] font-extrabold leading-tight tracking-tight" role="status">Confirming your payment…</h1>
              <p className="mt-1.5 text-[15px] text-white/60">Just a moment.</p>
            </>
          )}
          {state === 'slow' && (
            <>
              <h1 className="mt-4 text-[22px] font-extrabold leading-tight tracking-tight">Payment received</h1>
              <p className="mt-1.5 max-w-[300px] text-[15px] text-white/65">Premium is switching on and will appear in a few moments. Nothing else to do.</p>
              <button type="button" onClick={onContinue} className="dl-press dl-focus mt-6 rounded-full bg-white/10 px-6 py-3 text-[15px] font-semibold text-white">Continue</button>
            </>
          )}
          {state === 'ready' && (
            <>
              <h1 className="mt-4 text-[26px] font-extrabold leading-tight tracking-tight">{gold ? "You're on Gold" : "You're on Silver"}</h1>
              <p className="mt-1.5 text-[15px] text-white/65">Everything below is on now.</p>
            </>
          )}
        </div>

        {state === 'ready' && (
          <div className="animate-fade-in">
            <ul className="mt-6 grid grid-cols-2 gap-2.5">
              {unlockedFeaturesFor(tier).map((feature) => (
                <li key={feature.name} className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.05] px-3 py-2.5">
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-pink-500/15 text-pink-300" aria-hidden="true">
                    <feature.icon className="h-4 w-4" />
                  </span>
                  <span className="text-[13px] font-semibold leading-tight text-white/90">{feature.name}</span>
                </li>
              ))}
            </ul>

            {onExplore && (
              <button
                type="button"
                onClick={onExplore}
                className="dl-press dl-focus mt-6 flex w-full items-center gap-3 rounded-2xl bg-brand-gradient px-4 py-3.5 text-left shadow-dl-brand"
              >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-white/20" aria-hidden="true">
                  <Globe className="h-5 w-5 text-white" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[16px] font-bold leading-tight">Explore overseas</span>
                  <span className="mt-0.5 block text-[13px] leading-tight text-white/80">{`Pick up to ${countriesFor(tier)} countries to meet people in`}</span>
                </span>
                <ChevronRight className="h-5 w-5 shrink-0 text-white/85" aria-hidden="true" />
              </button>
            )}
            <button type="button" onClick={onContinue} className="dl-focus mt-2 w-full rounded-2xl py-3 text-[14px] font-semibold text-white/70 transition-colors hover:text-white">
              Start swiping
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
