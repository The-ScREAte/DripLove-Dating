/**
 * The "Are you enjoying DripLove?" check-in (popup id 'enjoying-checkin').
 *   Yes        -> the store's review page opens at once.
 *   Not really -> "Share with us why" (private message to the team), then it closes. No stars are shown.
 * Either way it never comes back.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import FeedbackSheet from './FeedbackSheet';
import { markCheckinDone } from './checkin';
import { rateOnStore } from './rateActions';
import { trackRating } from './ratingAnalytics';

type Step = 'ask' | 'why';

const EnjoyingCheckin = ({ onDone: report }: { onDone: (outcome: 'dismissed' | 'converted') => void }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [step, setStep] = useState<Step>('ask');
  const [busy, setBusy] = useState(false);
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
    markCheckinDone();
    trackRating('checkin_shown');
  }, []);

  const yes = async () => {
    if (busy) return;
    setBusy(true);
    trackRating('checkin_yes');
    // Open the store first, with no animation or extra screen in between.
    const ok = await rateOnStore();
    if (!ok) toast({ title: t('rating.rateFailed'), variant: 'destructive' });
    onDone('converted');
  };

  const no = () => {
    trackRating('checkin_no');
    setStep('why');
  };

  if (step === 'why') {
    return (
      <FeedbackSheet
        open
        onOpenChange={(open) => { if (!open) onDone('dismissed'); }}
        source="checkin_not_really"
        title={t('rating.checkinWhyTitle', 'Share with us why')}
        subtitle={t('rating.checkinWhySubtitle', 'Tell us what is not working. Your message goes straight to our team.')}
        onSent={() => onDone('converted')}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onDone('dismissed'); }}>
      <DialogContent className="w-[calc(100%-2rem)] rounded-2xl border border-pink-500/30 bg-black p-6 text-center text-white sm:max-w-sm">
        <DialogHeader>
          <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-pink-500/10">
            <Heart className="h-7 w-7 fill-pink-500 text-pink-500" aria-hidden="true" />
          </div>
          <DialogTitle className="text-center text-white">{t('rating.checkinTitle', 'Enjoying DripLove?')}</DialogTitle>
          <DialogDescription className="text-center text-gray-300">
            {t('rating.checkinBody', 'Tell us how it is going so far.')}
          </DialogDescription>
        </DialogHeader>
        <div className="mt-2 flex flex-col gap-2">
          <Button variant="primary" size="md" className="w-full" loading={busy} onClick={yes}>
            {t('rating.checkinYes', 'Yes, I love it')}
          </Button>
          <Button variant="quiet" size="md" className="w-full text-white/80" disabled={busy} onClick={no}>
            {t('rating.checkinNo', 'Not really')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default EnjoyingCheckin;
