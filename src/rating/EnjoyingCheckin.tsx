/**
 * The star check-in (popup id 'enjoying-checkin'): "How would you rate DripLove?" with five stars. See checkin.ts for how often
 * it appears and starChoice.ts for what a choice does:
 *   4-5 stars  -> a brief "Thank you!", then the store's write-review page opens (user-initiated, so it always works).
 *   1-3 stars  -> the private "What could be better?" form, with a quiet link to review publicly on the store instead.
 *   Not now / X -> closes; it counts as a dismissal (quiet for 30 days).
 * No reward is offered and it is never the system review sheet (that is the separate happy-moment engine).
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import FeedbackSheet from './FeedbackSheet';
import StarRating from './StarRating';
import { markCheckinOutcome, markCheckinShown } from './checkinGate';
import { rateOnStore } from './rateActions';
import { trackRating } from './ratingAnalytics';
import { openPublicReview, runStarChoice } from './starChoice';

type Step = 'ask' | 'thanks' | 'why';

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

const EnjoyingCheckin = ({ onDone: report }: { onDone: (outcome: 'dismissed' | 'converted') => void }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [step, setStep] = useState<Step>('ask');
  const [stars, setStars] = useState(0);
  const choseRef = useRef(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef(false);
  const doneRef = useRef(false);
  // Sending feedback reports 'converted' and then closes the sheet, which would report 'dismissed': only the first counts.
  const onDone = (outcome: 'dismissed' | 'converted') => {
    if (doneRef.current) return;
    doneRef.current = true;
    report(outcome);
  };

  useEffect(() => {
    if (shownRef.current) return;
    shownRef.current = true;
    markCheckinShown(); // counts as a dismissal until the person chooses something
    trackRating('checkin_shown');
  }, []);

  const storeFailed = () => toast({ title: t('rating.rateFailed'), variant: 'destructive' });

  const choose = (n: number) => {
    if (choseRef.current) return;
    choseRef.current = true;
    setStars(n);
    void runStarChoice(n, {
      where: 'checkin',
      track: trackRating,
      markOutcome: markCheckinOutcome,
      openStore: rateOnStore,
      wait,
      showThanks: () => setStep('thanks'),
      showFeedback: () => setStep('why'),
      storeFailed,
    }).then((result) => {
      if (result === 'store') onDone('converted');
      else if (result === 'store_failed') onDone('dismissed');
    });
  };

  if (step === 'why') {
    return (
      <FeedbackSheet
        open
        onOpenChange={(open) => { if (!open) onDone('dismissed'); }}
        source={`checkin_stars_${stars}`}
        title={t('rating.starsWhyTitle', 'What could be better?')}
        subtitle={t('rating.checkinWhySubtitle', 'Tell us what is not working. Your message goes straight to our team.')}
        onSent={() => onDone('converted')}
        onPublicReview={async () => {
          const opened = await openPublicReview({ where: 'checkin', track: trackRating, markOutcome: markCheckinOutcome, openStore: rateOnStore, storeFailed });
          if (opened) onDone('converted');
        }}
      />
    );
  }

  const thanks = step === 'thanks';
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !choseRef.current) onDone('dismissed'); }}>
      <DialogContent
        ref={contentRef}
        // Focus the dialog itself, not the first star - otherwise star 1 shows a focus ring that looks like a preselected rating.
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
          <DialogTitle className="text-center text-white">
            {thanks ? t('rating.thankYou', 'Thank you!') : t('rating.starsTitle', 'How would you rate DripLove?')}
          </DialogTitle>
          <DialogDescription className="text-center text-gray-300">
            {thanks ? t('rating.starsThanksBody', 'Taking you to the store…') : t('rating.starsBody', 'Tap a star.')}
          </DialogDescription>
        </DialogHeader>
        <StarRating size="lg" value={stars} onSelect={choose} disabled={thanks} className="mx-auto mt-1" />
        <div className="mt-1 flex flex-col">
          <Button variant="quiet" size="md" className="w-full text-white/70" disabled={thanks} onClick={() => onDone('dismissed')}>
            {t('rating.notNow', 'Not now')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default EnjoyingCheckin;
