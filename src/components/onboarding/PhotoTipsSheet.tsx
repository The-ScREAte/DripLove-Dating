import React from 'react';
import { Check, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { AVOID_EXAMPLES, GOOD_EXAMPLES, NEVER_ALLOWED, exampleSrc, type PhotoExample } from './photoGuide';

interface PhotoTipsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Okay": marks the tips as seen and opens the file picker. */
  onContinue: () => void;
  maxPhotos: number;
}

const ExampleCard = ({ example, good }: { example: PhotoExample; good: boolean }) => {
  const { t } = useTranslation();
  const src = exampleSrc(example);
  return (
    <li className="ob-guide-card" data-good={good}>
      <div className="ob-guide-photo">
        {src && <img src={src} alt={example.alt} width={320} height={400} decoding="async" draggable={false} />}
        <span className="ob-guide-badge" aria-hidden="true">
          {good ? <Check strokeWidth={3.5} /> : <X strokeWidth={3.5} />}
        </span>
      </div>
      <p className="ob-guide-caption">{t(example.captionKey, example.caption)}</p>
    </li>
  );
};

/**
 * "What makes a good photo" - shown once before the first upload and reachable any time from the photo
 * step. Three good examples, three to skip (example people made for this guide, nobody real), two-word
 * captions, one line of what's never allowed. Everything fits on one phone screen, no scrolling.
 * Never blocks: close it from the X, the backdrop, Back, or just pick photos.
 */
const PhotoTipsSheet = ({ open, onOpenChange, onContinue }: PhotoTipsSheetProps) => {
  const { t } = useTranslation();
  const never = NEVER_ALLOWED.map((rule) => t(rule.key, rule.text)).join(' · ');

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="ob-root ob-guide border-white/10 p-0 sm:mx-auto sm:max-w-lg [&>button:last-child]:hidden"
        style={{ background: '#14141a', color: 'var(--ob-text)' }}
      >
        <div className="ob-guide-top">
          <SheetTitle className="ob-guide-title">{t('onboarding.guide.title', 'Good photos')}</SheetTitle>
          <SheetDescription className="sr-only">
            {t('onboarding.guide.subtitle', 'Clear, recent photos of just you.')}
          </SheetDescription>
          <SheetClose asChild>
            <button type="button" className="ob-guide-close" aria-label={t('common.close', 'Close')}>
              <X aria-hidden="true" />
            </button>
          </SheetClose>
        </div>

        <div className="ob-guide-scroll">
          <section aria-labelledby="ob-guide-good">
            <h3 id="ob-guide-good" className="ob-guide-head" data-good="true">
              <span className="ob-guide-head-dot" aria-hidden="true">
                <Check strokeWidth={3.5} />
              </span>
              {t('onboarding.guide.goodHeading', 'Do')}
            </h3>
            <ul className="ob-guide-row">
              {GOOD_EXAMPLES.map((example) => (
                <ExampleCard key={example.id} example={example} good />
              ))}
            </ul>
          </section>

          <section aria-labelledby="ob-guide-avoid">
            <h3 id="ob-guide-avoid" className="ob-guide-head" data-good="false">
              <span className="ob-guide-head-dot" aria-hidden="true">
                <X strokeWidth={3.5} />
              </span>
              {t('onboarding.guide.avoidHeading', 'Skip')}
            </h3>
            <ul className="ob-guide-row">
              {AVOID_EXAMPLES.map((example) => (
                <ExampleCard key={example.id} example={example} good={false} />
              ))}
            </ul>
          </section>

          <p className="ob-guide-never">
            <ShieldCheck aria-hidden="true" />
            <span>
              <strong>{t('onboarding.guide.neverHeading', 'Never')}:</strong> {never}
            </span>
          </p>
          <p className="ob-guide-note">{t('onboarding.guide.examplesNote', 'Sample photos, not real members.')}</p>
        </div>

        <div className="ob-guide-footer">
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            onClick={() => {
              onOpenChange(false);
              onContinue();
            }}
          >
            {t('onboarding.guide.cta', 'Okay')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default PhotoTipsSheet;
