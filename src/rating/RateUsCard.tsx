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
import StarRating from './StarRating';
import { openPublicReview, runStarChoice } from './starChoice';
import { useHasRated } from './useHasRated';
import { ACCOUNT_CARD } from '@/components/profile/accountCard';
import './rating.css';

/** The small inline buttons of the compact card: 32px tall with an invisible hit area, so the tap target is still 44px. */
const COMPACT_BUTTON = "relative h-8 min-h-0 shadow-none text-xs after:absolute after:-inset-1.5 after:content-['']";

const noop = () => {};
const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/**
 * `compact`: the version used in Profile > Account - the question, one short line, a quiet Feedback link and five tappable
 * stars. 4-5 stars opens the store's review page (the card then turns into its thin thank-you row); 1-3 stars opens the
 * private feedback form, which also offers the public store page. Where the store cannot be opened (web) the stars go
 * straight to feedback. Without `compact` the card is the full one it always was (not used anywhere right now).
 */
const RateUsCard = ({ className = '', compact = false }: { className?: string; compact?: boolean }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  /** The stars behind an open feedback form (1-3), so it is tagged and offers the public link; null for the plain Feedback link. */
  const [feedbackStars, setFeedbackStars] = useState<number | null>(null);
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
    const storeFailed = () => toast({ title: t('rating.rateFailed'), variant: 'destructive' });
    const openStore = async () => {
      const ok = await rateOnStore();
      if (ok) markRated(); // the card turns into its thank-you row
      return ok;
    };
    const choose = async (stars: number) => {
      if (opening) return;
      if (!canRate) {
        // No store page to send anyone to (web): every rating goes to the private form.
        trackRating('stars_selected', { stars, where: 'account' });
        setFeedbackStars(stars);
        setFeedbackOpen(true);
        return;
      }
      setOpening(true);
      await runStarChoice(stars, {
        where: 'account',
        thanksMs: 0, // the card itself flips to its thank-you row
        track: trackRating,
        markOutcome: noop,
        openStore,
        wait,
        showThanks: noop,
        showFeedback: (n) => {
          setFeedbackStars(n);
          setFeedbackOpen(true);
        },
        storeFailed,
      });
      setOpening(false);
    };
    return (
      <div className={`${ACCOUNT_CARD} px-3 py-2 ${className}`}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col">
            <span className="text-[13px] font-semibold leading-[17px]">{t('rating.compactTitle', 'Enjoying DripLove?')}</span>
            {/* the one short line (rating.body) - nothing longer anywhere in this card */}
            <span className="text-[11px] leading-[14px] text-white/55">{t('rating.body', 'Help people find love.')}</span>
          </div>
          <Button variant="quiet" size="sm" className={`${COMPACT_BUTTON} -mr-1 shrink-0 px-2.5 text-white/80`} onClick={openFeedback}>
            {t('rating.compactFeedback', 'Feedback')}
          </Button>
        </div>
        <StarRating size="md" className="-ml-2.5 mt-0.5" disabled={opening} onSelect={(n) => void choose(n)} aria-label={t('rating.starsGroup', 'Rate DripLove')} />
        <FeedbackSheet
          open={feedbackOpen}
          onOpenChange={(o) => {
            setFeedbackOpen(o);
            if (!o) setFeedbackStars(null);
          }}
          source={feedbackStars ? `account_stars_${feedbackStars}` : undefined}
          title={feedbackStars ? t('rating.starsWhyTitle', 'What could be better?') : undefined}
          onPublicReview={
            feedbackStars
              ? async () => {
                  const opened = await openPublicReview({ where: 'account', track: trackRating, markOutcome: noop, openStore, storeFailed });
                  if (opened) setFeedbackOpen(false);
                }
              : undefined
          }
        />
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
