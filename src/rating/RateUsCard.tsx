/**
 * "Love DripLove?" card for Profile -> Settings. User-initiated, so it opens
 * the store's write-review page (never the in-app-review API - Google says to
 * redirect to the store for button-triggered rating, Apple says link to the
 * write-review page). No reward is offered or implied.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart, MessageCircleHeart, Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { canOpenStoreReview } from './storeLinks';
import { rateOnStore } from './rateActions';
import { trackRating } from './ratingAnalytics';
import FeedbackSheet from './FeedbackSheet';
import { useHasRated } from './useHasRated';
import { ACCOUNT_CARD } from '@/components/profile/accountCard';
import './rating.css';

/** The small inline buttons of the compact card: 32px tall with an invisible hit area, so the tap target is still 44px. */
const COMPACT_BUTTON = "relative h-8 min-h-0 shadow-none text-xs after:absolute after:-inset-1.5 after:content-['']";

/**
 * `compact`: the one-line version used in Profile > Account (an Account-style card: five small static stars, the question
 * and two small buttons - Rate, only where the store can be opened, and a quiet Feedback; once rated, a thin thank-you row
 * with a quiet Send feedback). Without it the card is the full one it always was. Same actions, same analytics either way.
 */
const RateUsCard = ({ className = '', compact = false }: { className?: string; compact?: boolean }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [opening, setOpening] = useState(false);
  const canRate = canOpenStoreReview();
  const { rated, ready, markRated } = useHasRated();

  useEffect(() => {
    if (ready && !rated) trackRating('rate_card_viewed');
  }, [ready, rated]);

  const rate = async () => {
    if (opening) return;
    setOpening(true);
    const ok = await rateOnStore();
    setOpening(false);
    if (!ok) {
      toast({ title: t('rating.rateFailed'), variant: 'destructive' });
      return;
    }
    // The user is going to rate on their own: stop asking, on every device.
    markRated();
  };

  // Not known yet (the account check is still answering): show nothing rather than flash the card at someone who rated.
  if (!ready) return null;

  if (compact) {
    const openFeedback = () => {
      trackRating('feedback_opened');
      setFeedbackOpen(true);
    };
    // Already rated: ONE thin row - the thank-you (it wraps inside the row on a narrow screen rather than pushing the
    // button down) and a quiet Send feedback. The feedback line stays available.
    if (rated) {
      return (
        <div className={`${ACCOUNT_CARD} flex min-h-[44px] items-center justify-between gap-x-2 px-3 py-1 ${className}`}>
          <span className="min-w-0 flex-1 text-[13px] font-semibold leading-snug">{t('rating.thanksTitle', 'Thanks for rating DripLove')}</span>
          <Button variant="quiet" size="sm" className={`${COMPACT_BUTTON} -mr-1 shrink-0 px-2.5 text-white/80`} onClick={openFeedback}>
            {t('rating.compactSendFeedback', 'Send feedback')}
          </Button>
          <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
        </div>
      );
    }
    return (
      <div className={`${ACCOUNT_CARD} flex min-h-[44px] flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1 ${className}`}>
        <div className="flex shrink-0 items-center gap-2">
          <span className="flex gap-0.5" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <Star key={i} className="h-3.5 w-3.5 fill-yellow-400 text-yellow-400" />
            ))}
          </span>
          <span className="flex flex-col">
            <span className="whitespace-nowrap text-[13px] font-semibold leading-[15px]">{t('rating.compactTitle', 'Enjoying DripLove?')}</span>
            {/* the one short line (rating.body) - nothing longer anywhere in this card */}
            <span className="whitespace-nowrap text-[11px] leading-[14px] text-white/55">{t('rating.body', 'Help people find love.')}</span>
          </span>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {canRate && (
            <Button variant="primary" size="sm" className={`${COMPACT_BUTTON} px-3.5`} loading={opening} onClick={rate}>
              {t('rating.compactRate', 'Rate')}
            </Button>
          )}
          <Button variant="quiet" size="sm" className={`${COMPACT_BUTTON} -mr-1 px-2.5 text-white/80`} onClick={openFeedback}>
            {t('rating.compactFeedback', 'Feedback')}
          </Button>
        </div>
        <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      </div>
    );
  }

  // Already rated: no star card, just a small thank-you - the feedback line stays available.
  if (rated) {
    return (
      <div className={`rounded-card border border-pink-500/20 bg-black p-4 text-white ${className}`}>
        <div className="flex flex-col items-center gap-2 text-center">
          <Heart className="h-6 w-6 fill-pink-500 text-pink-500" aria-hidden="true" />
          <p className="dl-heading">{t('rating.thanksTitle', 'Thanks for rating DripLove')}</p>
          <p className="text-sm text-white/65">{t('rating.thanksBody', 'You help people find love.')}</p>
          <Button
            variant="quiet"
            size="md"
            className="mt-1 w-full text-white/80"
            onClick={() => {
              trackRating('feedback_opened');
              setFeedbackOpen(true);
            }}
          >
            <MessageCircleHeart />
            {t('rating.feedbackCta')}
          </Button>
        </div>
        <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
      </div>
    );
  }

  return (
    <div className={`dl-rate-glow rounded-card border border-pink-500/25 bg-black p-4 text-white ${className}`}>
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="flex gap-1" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className="dl-rate-star" style={{ ['--i' as string]: i }}>
              <Star className="h-6 w-6 fill-yellow-400 text-yellow-400" />
            </span>
          ))}
        </div>
        <div>
          <p className="dl-heading">{t('rating.title')}</p>
          <p className="mt-1 text-sm text-white/65">{t('rating.body')}</p>
        </div>
        <div className="flex w-full flex-col gap-2">
          {canRate && (
            <Button variant="primary" size="md" className="w-full" loading={opening} onClick={rate}>
              <Star className="fill-current" />
              {t('rating.rateCta')}
            </Button>
          )}
          <Button
            variant="quiet"
            size="md"
            className="w-full text-white/80"
            onClick={() => {
              trackRating('feedback_opened');
              setFeedbackOpen(true);
            }}
          >
            <MessageCircleHeart />
            {t('rating.feedbackCta')}
          </Button>
        </div>
      </div>
      <FeedbackSheet open={feedbackOpen} onOpenChange={setFeedbackOpen} />
    </div>
  );
};

export default RateUsCard;
