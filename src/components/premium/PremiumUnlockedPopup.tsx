import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { PremiumUnlockedView, type UnlockedState } from '@/components/premium/PremiumUnlockedView';
import type { BoughtTier } from '@/components/premium/unlockedFeatures';
import { clearExpectedPlan, readExpectedPlanDetails, syncAppToNewPlan, waitForPremiumActivation } from '@/utils/premiumActivation';
import { PREMIUM_CONFIRMED_EVENT, getPurchaseConfirmedAt, requestPurchaseRecheck } from '@/utils/purchaseFlow';
import { requestCountriesPicker } from '@/utils/countriesPickerRequest';

/** Apple's own check can take 45 s, so the page waits at least that long before it offers "Check access again". */
const WAIT_MS = 45_000;
/** A server confirmation this recent belongs to the purchase this page is about. */
const CONFIRMED_FRESH_MS = 60_000;

interface Props {
  /** The tier that was just bought (the page waits for the plan to show it). */
  expectedTier: BoughtTier;
  userId?: string | null;
  onDone: () => void;
  onExplore?: () => void;
}

/**
 * The page right after a store purchase, drawn over the running app (no reload before or after it): confirm, bring the whole
 * app to the new plan, THEN show what is unlocked. Leaving it is instant: the app behind it is already on the new plan.
 */
export function PremiumUnlockedPopup({ expectedTier, userId, onDone, onExplore }: Props) {
  const [state, setState] = useState<UnlockedState>('confirming');
  const [tier, setTier] = useState<BoughtTier>(expectedTier);
  const [attempt, setAttempt] = useState(0);
  // bumped when the server confirms the purchase while this page is already open: the wait starts over, on what is real
  const [confirmedTick, setConfirmedTick] = useState(0);
  const readyRef = useRef(false);

  useEffect(() => {
    const onConfirmed = () => {
      if (!readyRef.current) setConfirmedTick((value) => value + 1); // already showing what is unlocked: no flicker
    };
    window.addEventListener(PREMIUM_CONFIRMED_EVENT, onConfirmed);
    return () => window.removeEventListener(PREMIUM_CONFIRMED_EVENT, onConfirmed);
  }, []);

  useEffect(() => {
    // One poll at a time: a new run (retry, or the server confirming) aborts the one before it.
    const controller = new AbortController();
    let cancelled = false;
    readyRef.current = false;
    setState('confirming');
    (async () => {
      try {
        let uid = userId ?? null;
        if (!uid) uid = (await supabase.auth.getSession()).data.session?.user?.id ?? null;
        if (!uid) {
          if (!cancelled) setState('slow');
          return;
        }
        // The server saying "confirmed" is the truth about what was bought; until then, wait for the plan we expect.
        const confirmedAt = getPurchaseConfirmedAt();
        const confirmed = confirmedAt > 0 && Date.now() - confirmedAt < CONFIRMED_FRESH_MS;
        const details = readExpectedPlanDetails();
        const wanted = confirmed ? null : expectedTier;
        const result = await waitForPremiumActivation(uid, wanted, WAIT_MS, {
          period: wanted && details?.plan === wanted ? details.period : null,
          signal: controller.signal,
        });
        if (cancelled) return;
        if (!result.activated) {
          setState('slow');
          return;
        }
        await syncAppToNewPlan(uid, wanted); // everything behind this page is on the new plan before it shows
        if (cancelled) return;
        clearExpectedPlan();
        setTier(result.tier);
        readyRef.current = true;
        setState('ready');
      } catch (error) {
        console.error('[Premium] Could not finish updating access:', error);
        if (!cancelled) setState('slow');
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [expectedTier, userId, attempt, confirmedTick]);

  return (
    <PremiumUnlockedView
      tier={tier}
      state={state}
      onContinue={onDone}
      onRetry={() => { requestPurchaseRecheck(); setAttempt((value) => value + 1); }}
      onExplore={onExplore ? () => { requestCountriesPicker(); onExplore(); } : undefined}
    />
  );
}

export default PremiumUnlockedPopup;
