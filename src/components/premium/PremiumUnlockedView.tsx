import { useEffect } from 'react';
import { AlertCircle, Crown, Globe, ChevronRight, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fireConfetti } from '@/utils/confetti';
import { countriesFor, unlockedFeaturesFor, type BoughtTier } from '@/components/premium/unlockedFeatures';

export type UnlockedState = 'confirming' | 'ready' | 'slow' | 'problem';
interface Props {
  tier: BoughtTier;
  state: UnlockedState;
  onContinue: () => void;
  onExplore?: () => void;
  onRetry?: () => void;
  /** For state 'problem': what went wrong (the same clean screen is used for every non-success step on every platform). */
  title?: string;
  message?: string;
  helpEmail?: string;
}

/** Celebrate only after server confirmation and all mounted entitlement consumers update. */
export function PremiumUnlockedView({ tier, state, onContinue, onExplore, onRetry, title, message, helpEmail }: Props) {
  useEffect(() => {
    if (state === 'ready') fireConfetti();
  }, [state]);
  const gold = tier === 'gold';
  return (
    <div className="flex min-h-full flex-col items-center justify-center bg-background px-4 py-8 text-foreground" aria-busy={state === 'confirming'}>
      <div className="w-full max-w-md">
        <div className="flex flex-col items-center text-center" aria-live="polite">
          <span className="grid h-16 w-16 place-items-center rounded-full bg-primary/15 text-primary" aria-hidden="true">
            {state === 'confirming' ? <LoaderCircle className="h-8 w-8 animate-spin" /> : state === 'problem' ? <AlertCircle className="h-8 w-8" /> : <Crown className="h-8 w-8" />}
          </span>
          {state === 'confirming' && <>
            <h1 className="mt-4 text-2xl font-bold" role="status">Updating your access…</h1>
            <p className="mt-2 text-sm text-muted-foreground">Confirming your plan and unlocking Premium.</p>
          </>}
          {state === 'slow' && <>
            <h1 className="mt-4 text-2xl font-bold">Access is still updating</h1>
            <p className="mt-2 max-w-xs text-sm text-muted-foreground">We haven’t finished confirming your access. Check your connection and try checking again. Do not make another payment.</p>
            {onRetry && <Button className="mt-6 w-full" onClick={onRetry}><LoaderCircle className="mr-2 h-4 w-4" />Check access again</Button>}
            <Button variant="ghost" className="mt-2" onClick={onContinue}>Back to DripLove</Button>
          </>}
          {state === 'problem' && <>
            <span className="sr-only">{title}</span>
            <h1 className="mt-4 text-2xl font-bold">{title ?? 'Something went wrong'}</h1>
            {message && <p className="mt-2 max-w-xs text-sm text-muted-foreground">{message}</p>}
            <Button className="mt-6 w-full" onClick={onContinue}>Back to DripLove</Button>
            {helpEmail && <p className="mt-4 text-xs text-muted-foreground">Need help? Email {helpEmail}</p>}
          </>}
          {state === 'ready' && <>
            <h1 className="mt-4 text-2xl font-bold">{gold ? "You're on Gold" : "You're on Silver"}</h1>
            <p className="mt-2 text-sm text-muted-foreground">Your Premium access is ready.</p>
          </>}
        </div>
        {state === 'ready' && <div className="animate-fade-in">
          <ul className="mt-6 grid grid-cols-2 gap-2.5">
            {unlockedFeaturesFor(tier).map((feature) => <li key={feature.name} className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-3">
              <span className="grid h-8 w-8 shrink-0 place-items-center text-primary" aria-hidden="true"><feature.icon className="h-4 w-4" /></span>
              <span className="text-sm font-medium leading-tight">{feature.name}</span>
            </li>)}
          </ul>
          {onExplore && <Button onClick={onExplore} variant="premium" className="mt-6 flex h-auto w-full items-center gap-3 whitespace-normal px-4 py-3 text-left">
            <Globe className="h-5 w-5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1"><span className="block text-base font-bold">Explore overseas</span><span className="mt-1 block text-sm font-normal">Pick up to {countriesFor(tier)} countries to meet people in</span></span>
            <ChevronRight className="h-5 w-5 shrink-0" aria-hidden="true" />
          </Button>}
          <Button variant="ghost" onClick={onContinue} className="mt-2 w-full">Start swiping</Button>
        </div>}
      </div>
    </div>
  );
}
