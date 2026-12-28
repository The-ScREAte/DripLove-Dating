/**
 * The check-in (popup id 'enjoying-checkin'): one question, "Enjoying DripLove?" - see checkin.ts for when it appears and
 * checkinAnswer.ts for what each answer does:
 *   Yes        -> the card closes and the store's review page opens at once (App Store "Write a Review" / Google Play).
 *   No         -> straight to the short "What should we fix?" form (optional: closing it is fine). It keeps a quiet "review it
 *                 publicly" link - the store is never hidden from anyone. Asked again at the next happy moment (a day later at the earliest), until they say Yes.
 *   Closing the card (X / outside tap) -> counts as skipped (asked again after 2 days at the earliest; see checkin.ts).
 * The 'care' variant is the same card right after a member said their date went great (the match follow-up).
 * No reward is offered and it is never the system review sheet (that is the separate happy-moment engine).
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import FeedbackSheet from './FeedbackSheet';
import { RATING_PERK_LINE_ENABLED } from './checkin';
import { markCheckinOutcome, markCheckinShown } from './checkinGate';
import { rateOnStore } from './rateActions';
import { trackRating } from './ratingAnalytics';
import { recordRatingNegative } from './ratingMoments';
import { openPublicReview } from './starChoice';
import { answerEnjoying, handleYes } from './checkinAnswer';

/** 'care': shown right after a member said their date went great (the match follow-up) - same card, warmer question. */
export type CheckinVariant = 'default' | 'care';

type Step = 'ask' | 'why';

const EnjoyingCheckin = ({ onDone: report, variant = 'default' }: { onDone: (outcome: 'dismissed' | 'converted') => void; variant?: CheckinVariant }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [step, setStep] = useState<Step>('ask');
  const contentRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef(false);
  const doneRef = useRef(false);
  const onDone = (outcome: 'dismissed' | 'converted') => {
    if (doneRef.current) return;
    doneRef.current = true;
    report(outcome);
  };

  useEffect(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    markCheckinShown(); // counts as a dismissal until the person chooses something
    trackRating('checkin_shown', { variant });
  }, [variant]); // once: shownRef guards repeats

  const storeFailed = () => toast({ title: t('rating.rateFailed'), variant: 'destructive' });

  // Yes: the store's rating screen starts opening in this very tick, then the card closes (handleYes keeps that order).
  const yes = () => {
    if (step !== 'ask') return;
    void handleYes(
      { track: trackRating, markOutcome: markCheckinOutcome, recordNegative: recordRatingNegative, openStore: rateOnStore, storeFailed, close: () => onDone('converted') },
      variant
    );
  };

  const no = () => {
    if (step !== 'ask') return;
    setStep(answerEnjoying('no', { track: trackRating, markOutcome: markCheckinOutcome, recordNegative: recordRatingNegative }, variant) === 'why' ? 'why' : 'ask');
  };

  const rateAnyway = async () => {
    const opened = await openPublicReview({ where: 'checkin', track: trackRating, markOutcome: markCheckinOutcome, openStore: rateOnStore, storeFailed });
    if (opened) onDone('converted');
  };

  if (step === 'why') {
    return (
      <FeedbackSheet
        open
        onOpenChange={(open) => {
          if (!open) onDone('converted');
        }}
        source={`${variant === 'care' ? 'care' : 'checkin'}_not_enjoying`}
        title={t('rating.fixTitle', 'What should we fix?')}
        subtitle={t('rating.fixSubtitle', 'One line is plenty. It goes straight to our team.')}
        onSent={() => onDone('converted')}
        onPublicReview={() => void rateAnyway()}
      />
    );
  }

  const care = variant === 'care';
  const title = care ? t('rating.careAskShort', 'Is DripLove looking after you?') : t('rating.enjoyingShort', 'Enjoying DripLove?');
  const body = care
    ? t('rating.careAskBody', 'So glad your date went well.')
    : RATING_PERK_LINE_ENABLED
      ? t('rating.enjoyingSub', 'Rate us to get prioritized.')
      : t('rating.enjoyingSubFallback', 'Your rating helps more people find love.');

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDone('dismissed');
      }}
    >
      <DialogContent
        ref={contentRef}
        // Focus the dialog itself, not the first button - no button should look pre-chosen.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          contentRef.current?.focus({ preventScroll: true });
        }}
        className="w-[calc(100%-2rem)] rounded-2xl border border-pink-500/30 bg-black p-6 text-center text-white outline-none sm:max-w-sm"
      >
        <DialogHeader>
          <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-pink-500/10">
            <Heart className="h-7 w-7 fill-pink-500 text-pink-500" aria-hidden="true" />
          </div>
          <DialogTitle className="text-center text-white">{title}</DialogTitle>
          <DialogDescription className="text-center text-gray-300">{body}</DialogDescription>
        </DialogHeader>

        {step === 'ask' && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button variant="line" size="md" className="w-full text-white/85" onClick={no}>
              {t('rating.no', 'No')}
            </Button>
            <Button variant="primary" size="md" className="w-full" onClick={yes}>
              {t('rating.yes', 'Yes')}
            </Button>
          </div>
        )}

      </DialogContent>
    </Dialog>
  );
};

export default EnjoyingCheckin;
