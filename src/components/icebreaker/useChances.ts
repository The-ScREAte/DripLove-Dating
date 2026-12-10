import { useIcebreakerAvailable, useIcebreakerQuota } from '@/services/icebreaker';
import { useMemberTier } from '@/hooks/useGoldMember';
import { defaultQuota, type HelloTier, type IcebreakerQuota } from '@/utils/icebreaker';
import { getIcebreakerHandlers } from './store';

/** The member's plan for hellos: Free, Silver or Gold. Before the plan is read, the app's own premium flag decides (paid = Silver). */
export function useHelloTier(): { tier: HelloTier; loaded: boolean } {
  const { userId, isPremium } = getIcebreakerHandlers();
  const m = useMemberTier(userId, isPremium);
  const tier: HelloTier = m.loaded ? (m.gold ? 'gold' : m.premium ? 'silver' : 'free') : isPremium ? 'silver' : 'free';
  return { tier, loaded: m.loaded };
}

/**
 * The quota to SHOW: the server's value when we have it; while the backend is unreachable (migration not
 * applied yet) a default for the member's plan, so the number is always visible (Free 5, Silver 15, Gold 25 a week).
 * While the backend is still loading we show nothing, so the number never flickers.
 */
export function useChances(): IcebreakerQuota | null {
  const quota = useIcebreakerQuota();
  const available = useIcebreakerAvailable();
  const { tier } = useHelloTier();
  if (quota) return quota;
  if (available === false) return defaultQuota(tier);
  return null;
}
