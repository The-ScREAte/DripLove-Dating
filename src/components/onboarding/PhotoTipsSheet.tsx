import React from 'react';
import { Check, ShieldCheck, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { AVOID_EXAMPLES, GOOD_EXAMPLES, NEVER_ALLOWED, exampleSrc, type PhotoExample } from './photoGuide';

interface PhotoTipsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called when the user taps the primary button - opens the file picker. */
  onContinue: () => void;
  maxPhotos: number;
}

/** The one "avoid" example that isn't a photo of a person: a phone screenshot of a meme, drawn here. */
const ScreenshotArt = () => (
  <svg viewBox="0 0 160 200" aria-hidden="true" focusable="false">
    <rect width="160" height="200" fill="#1c1c24" />
    {/* status bar */}
    <rect x="10" y="9" width="22" height="5" rx="2.5" fill="#8b8b99" />
    <rect x="118" y="9" width="10" height="5" rx="2.5" fill="#8b8b99" />
    <rect x="132" y="8" width="18" height="7" rx="2" fill="none" stroke="#8b8b99" strokeWidth="1.2" />
    <rect x="134" y="10" width="10" height="3" rx="1" fill="#8b8b99" />
    {/* a post: avatar + name lines */}
    <circle cx="22" cy="34" r="9" fill="#3a3a48" />
    <rect x="38" y="27" width="56" height="6" rx="3" fill="#4a4a5a" />
    <rect x="38" y="37" width="34" height="5" rx="2.5" fill="#34343f" />
    {/* the meme */}
    <rect x="10" y="52" width="140" height="104" rx="8" fill="#f4f1ea" />
    <text x="80" y="72" textAnchor="middle" fontSize="13" fontWeight="900" fontFamily="Impact, 'Arial Black', sans-serif" fill="#15151b">
      ME ON MONDAY
    </text>
    <circle cx="80" cy="108" r="24" fill="#f6c453" />
    <circle cx="71" cy="102" r="3.2" fill="#15151b" />
    <circle cx="89" cy="102" r="3.2" fill="#15151b" />
    <path d="M68 120 Q80 110 92 120" stroke="#15151b" strokeWidth="3" fill="none" strokeLinecap="round" />
    <text x="80" y="149" textAnchor="middle" fontSize="13" fontWeight="900" fontFamily="Impact, 'Arial Black', sans-serif" fill="#15151b">
      LOL
    </text>
    {/* like / comment / share row */}
    <rect x="10" y="166" width="30" height="7" rx="3.5" fill="#34343f" />
    <rect x="48" y="166" width="30" height="7" rx="3.5" fill="#34343f" />
    <rect x="86" y="166" width="30" height="7" rx="3.5" fill="#34343f" />
    <rect x="10" y="182" width="96" height="6" rx="3" fill="#2b2b35" />
  </svg>
);

const ExampleCard = ({ example, good }: { example: PhotoExample; good: boolean }) => {
  const { t } = useTranslation();
  const src = exampleSrc(example);
  return (
    <li className="ob-guide-card" data-good={good}>
      <div className="ob-guide-photo">
        {src ? (
          <img src={src} alt={example.alt} width={320} height={400} loading="lazy" decoding="async" draggable={false} />
        ) : (
          <ScreenshotArt />
        )}
        <span className="ob-guide-badge" aria-hidden="true">
          {good ? <Check strokeWidth={3.5} /> : <X strokeWidth={3.5} />}
        </span>
      </div>
      <p className="ob-guide-caption">{t(example.captionKey, example.caption)}</p>
    </li>
  );
};

/**
 * "What makes a good photo" - shown once before the first upload and reachable
 * any time from the photo step. Real-looking example people (made for this
 * guide, nobody real), one short line each, a swipeable row for "these work"
 * and one for "better to skip", then the three things that are never allowed.
 * Never blocks: close it from the X, the backdrop, Back, or just pick photos.
 */
const PhotoTipsSheet = ({ open, onOpenChange, onContinue, maxPhotos }: PhotoTipsSheetProps) => {
  const { t } = useTranslation();

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="ob-root ob-guide border-white/10 p-0 sm:mx-auto sm:max-w-lg [&>button:last-child]:hidden"
        style={{ background: '#14141a', color: 'var(--ob-text)' }}
      >
        <SheetClose asChild>
          <button type="button" className="ob-guide-close" aria-label={t('common.close', 'Close')}>
            <X aria-hidden="true" />
          </button>
        </SheetClose>

        <div className="ob-guide-scroll">
          <SheetTitle className="ob-guide-title">{t('onboarding.guide.title', 'Photos that show the real you')}</SheetTitle>
          <SheetDescription className="ob-guide-sub">
            {t('onboarding.guide.subtitle', 'Clear, recent photos of just you work best.')}
          </SheetDescription>

          <section aria-labelledby="ob-guide-good">
            <h3 id="ob-guide-good" className="ob-guide-head" data-good="true">
              <span className="ob-guide-head-dot" aria-hidden="true">
                <Check strokeWidth={3.5} />
              </span>
              {t('onboarding.guide.goodHeading', 'These work well')}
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
              {t('onboarding.guide.avoidHeading', 'Better to skip')}
            </h3>
            <ul className="ob-guide-row">
              {AVOID_EXAMPLES.map((example) => (
                <ExampleCard key={example.id} example={example} good={false} />
              ))}
            </ul>
          </section>

          <section className="ob-guide-never" aria-labelledby="ob-guide-never">
            <h3 id="ob-guide-never" className="ob-guide-never-title">
              <ShieldCheck aria-hidden="true" />
              {t('onboarding.guide.neverHeading', 'Never allowed')}
            </h3>
            <ul>
              {NEVER_ALLOWED.map((rule) => (
                <li key={rule.id}>{t(rule.key, rule.text)}</li>
              ))}
            </ul>
            <p>{t('onboarding.guide.neverNote', 'We check every photo and remove these to keep everyone safe.')}</p>
          </section>

          <p className="ob-guide-note">{t('onboarding.guide.examplesNote', 'Example photos made for this guide. Not real members.')}</p>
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
            {t('onboarding.guide.cta', 'Choose photos')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default PhotoTipsSheet;
