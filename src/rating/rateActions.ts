/**
 * "Rate DripLove on the store" as a user action (Rate card, check-in "Yes"): opens the store's write-review page right
 * away, then remembers on this device and on the account that they were sent, so nobody is asked again.
 */
import { supabase } from '@/integrations/supabase/client';
import { mutateRatingState } from './ratingMoments';
import { openStoreReviewPage } from './storeLinks';
import { trackRating } from './ratingAnalytics';

export const rateOnStore = async (): Promise<boolean> => {
  const ok = await openStoreReviewPage();
  if (!ok) {
    trackRating('store_page_failed');
    return false;
  }
  trackRating('store_page_opened');
  mutateRatingState((s) => ({ ...s, storeOpenedAt: Date.now(), hasRated: true }));
  // The account flag is best effort and must not hold anything up.
  void (async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        await supabase.from('profiles').update({ has_rated_app: true, rated_app_at: new Date().toISOString() }).eq('id', user.id);
      }
    } catch {
      // offline: the local flag is enough
    }
  })();
  return true;
};
