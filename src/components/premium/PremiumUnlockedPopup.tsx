import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { PremiumUnlockedView, type UnlockedState } from '@/components/premium/PremiumUnlockedView';
import type { BoughtTier } from '@/components/premium/unlockedFeatures';
import { clearExpectedPlan, syncAppToNewPlan, waitForPremiumActivation } from '@/utils/premiumActivation';
import { requestCountriesPicker } from '@/utils/countriesPickerRequest';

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

  useEffect(() => {
    let cancelled = false;
    setState('confirming');
    (async () => {
      try {
      let uid = userId ?? null;
      if (!uid) uid = (await supabase.auth.getSession()).data.session?.user?.id ?? null;
      if (!uid) {
        if (!cancelled) setState('slow');
        return;
      }
      const result = await waitForPremiumActivation(uid, expectedTier);
      if (cancelled) return;
      if (!result.activated) {
        setState('slow');
        return;
      }
      await syncAppToNewPlan(uid, expectedTier); // everything behind this page is on the new plan before it shows
      if (cancelled) return;
      clearExpectedPlan();
      setTier(result.tier);
      setState('ready');
      } catch (error) {
        console.error('[Premium] Could not finish updating access:', error);
        if (!cancelled) setState('slow');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [expectedTier, userId, attempt]);

  return (
    <PremiumUnlockedView
      tier={tier}
      state={state}
      onContinue={onDone}
      onRetry={() => setAttempt((value) => value + 1)}
      onExplore={onExplore ? () => { requestCountriesPicker(); onExplore(); } : undefined}
    />
  );
}

export default PremiumUnlockedPopup;
