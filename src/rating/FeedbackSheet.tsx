/**
 * Private feedback sheet. Always available from Profile - it is NOT a gate in
 * front of rating (store rules), just a clean way to tell the team what to fix.
 * Posts to the existing app_feedback table (no schema change).
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { supabase } from '@/integrations/supabase/client';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { trackRating } from './ratingAnalytics';
import { canOpenStoreReview } from './storeLinks';

const CATEGORIES = ['matches', 'chat', 'photos', 'payments', 'bug', 'other'] as const;
type Category = (typeof CATEGORIES)[number];

interface FeedbackSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** app_feedback.source - where the message came from. */
  source?: string;
  title?: string;
  subtitle?: string;
  /** Called after the message was saved (before the sheet closes). */
  onSent?: () => void;
  /**
   * Shows a quiet "Prefer to review it publicly? Open the store" link under Send, so someone who gave a low rating is never
   * kept away from the store. Only where the store can be opened (the iOS / Android apps).
   */
  onPublicReview?: () => void | Promise<void>;
}

const FeedbackSheet = ({ open, onOpenChange, source = 'profile_feedback', title, subtitle, onSent, onPublicReview }: FeedbackSheetProps) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [category, setCategory] = useState<Category | null>(null); // nothing preselected: the person picks, or just writes
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  const send = async () => {
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('not signed in');
      const { error } = await supabase.from('app_feedback').insert({
        user_id: user.id,
        message: `[${category ?? 'general'}] ${message}`.slice(0, 2000),
        source,
      });
      if (error) throw error;
      trackRating('feedback_sent', { category: category ?? 'general' });
      toast({ title: t('rating.feedbackThanks') });
      setText('');
      onSent?.();
      onOpenChange(false);
    } catch {
      toast({ title: t('rating.feedbackError'), variant: 'destructive' });
    } finally {
      setSending(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="max-h-[90dvh] overflow-y-auto border-white/10 bg-neutral-950 text-white pb-[max(1.5rem,env(safe-area-inset-bottom))]"
      >
        <SheetHeader className="text-left">
          <SheetTitle className="text-white">{title ?? t('rating.feedbackTitle')}</SheetTitle>
          <SheetDescription className="text-white/60">{subtitle ?? t('rating.feedbackSubtitle')}</SheetDescription>
        </SheetHeader>
        <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label={t('rating.feedbackTitle')}>
          {CATEGORIES.map((c) => (
            <Chip key={c} selected={category === c} onClick={() => setCategory((cur) => (cur === c ? null : c))}>
              {t(`rating.cat_${c}`)}
            </Chip>
          ))}
        </div>
        <Textarea
          tone="dark"
          className="mt-4 min-h-[120px]"
          value={text}
          maxLength={1800}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('rating.feedbackPlaceholder')}
        />
        <Button
          variant="primary"
          size="lg"
          className="mt-4 w-full"
          loading={sending}
          disabled={!text.trim()}
          onClick={send}
        >
          {t('rating.feedbackSend')}
        </Button>
        {onPublicReview && canOpenStoreReview() && (
          <Button variant="quiet" size="md" className="mt-1 w-full text-white/70" onClick={() => void onPublicReview()}>
            {t('rating.publicReviewLink', 'Prefer to review it publicly? Open the store')}
          </Button>
        )}
      </SheetContent>
    </Sheet>
  );
};

export default FeedbackSheet;
