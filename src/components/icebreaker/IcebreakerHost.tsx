import React, { Suspense, lazy, useEffect, useRef } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { loadPendingTargets, loadQuota } from '@/services/icebreaker';
import { useMemberTier } from '@/hooks/useGoldMember';
import { setIcebreakerHandlers, useIcebreakerUi } from './store';

const IcebreakerSheet = lazy(() => import('./IcebreakerSheet'));

interface Props {
  userId?: string | null;
  openChat: (matchId?: string | null) => void;
  openPremium: () => void;
  isPremium?: boolean;
}

/**
 * Mounted ONCE in MainApp. Draws the "Break the ice" composer sheet and keeps the quota + the people kept out of the
 * queue fresh. A sent hello is a normal chat (Chat list, normal chat screen, normal message notification), so there is
 * no inbox and no extra popup here.
 */
const IcebreakerHost: React.FC<Props> = ({ userId, openChat, openPremium, isPremium }) => {
  const ui = useIcebreakerUi();

  useEffect(() => {
    setIcebreakerHandlers({ openChat, openPremium, isPremium, userId });
  }, [openChat, openPremium, isPremium, userId]);

  // The weekly number depends on the plan (Free 5, Silver 15, Gold 25) and the quota is cached for a minute, so when the
  // plan changes (a purchase, a restore, a renewal) read it again at once instead of showing the old limit.
  const tier = useMemberTier(userId, isPremium);
  const planKey = `${isPremium ? 1 : 0}|${tier.loaded ? (tier.gold ? 'gold' : tier.premium ? 'silver' : 'free') : '?'}`;
  const lastPlanKey = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastPlanKey.current;
    lastPlanKey.current = planKey;
    if (!userId || prev === null || prev === planKey) return;
    // The plan simply finishing its first read (same premium flag) changes nothing.
    const [prevFlag, prevPlan] = prev.split('|');
    const [flag] = planKey.split('|');
    if (prevPlan === '?' && prevFlag === flag) return;
    void loadQuota(true);
  }, [planKey, userId]);

  useEffect(() => {
    if (!userId) return undefined;
    void loadQuota();
    void loadPendingTargets();
    // Coming back to the app: the week may have renewed, a hello may have run out (the person is back in the queue).
    let last = 0;
    const onResume = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const now = Date.now();
      if (now - last < 20_000) return;
      last = now;
      void loadQuota(true);
      void loadPendingTargets();
    };
    document.addEventListener('visibilitychange', onResume);
    const resumeHandle = CapacitorApp.addListener('resume', onResume);
    return () => {
      document.removeEventListener('visibilitychange', onResume);
      resumeHandle.then((l) => l.remove()).catch(() => {});
    };
  }, [userId]);

  return ui.target ? (
    <Suspense fallback={null}>
      <IcebreakerSheet key={ui.target.id} target={ui.target} />
    </Suspense>
  ) : null;
};

export default IcebreakerHost;
