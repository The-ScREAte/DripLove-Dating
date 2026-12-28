import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Flag, Loader2, ShieldBan } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useKeyboardInset } from '@/hooks/useKeyboardInset';
import ReportDialog from '@/components/ReportDialog';
import BlockDialog from '@/components/BlockDialog';
import EnjoyingCheckin from '@/rating/EnjoyingCheckin';
import { rateAfterGreatDate } from './rateAfterGreat';
import {
  MAX_STORY_MEDIA,
  answerFollowUp,
  removeStoryMedia,
  submitStory,
  uploadStoryMedia,
  type FollowUpCard,
  type FollowUpStep,
  type Rating,
  type StoryMedia,
} from '@/services/followUps';
import { AnonymousStoryForm, type StoryTile } from './AnonymousStoryForm';
import { questionCopy, viewAfter, viewForStep, type SheetView } from './followUpModel';
import './followUp.css';

interface Props {
  card: FollowUpCard;
  currentUserId: string;
  /** converted = the member answered; dismissed = closed without answering. */
  onClose: (outcome: 'converted' | 'dismissed') => void;
}

const Avatar = ({ name, photo }: { name: string; photo: string | null }) => {
  const [failed, setFailed] = useState(false);
  return (
    <span className="fu-avatar" aria-hidden="true">
      {photo && !failed ? <img src={photo} alt="" onError={() => setFailed(true)} /> : <span>{(name || '?').charAt(0).toUpperCase()}</span>}
    </span>
  );
};

/**
 * The follow-up card, one tap at a time, every question answered with two buttons side by side:
 *   Did it happen?  Not yet -> still planning? (No / Yes, remind me)   Yes -> how did it go? (one tap: Great / Okay / Not good)
 *   Great -> ONE sheet: "Inspire someone with your story?" with a text box, optional photos, "Share anonymously" and "No thanks".
 *   Not good -> Report / Block, never a story.
 * Closing it any other way counts as "remind me later" (the server allows two reminders, then lets it go).
 * After a Great answer the flow ends with the store-safe rating ask (rateAfterGreat.ts).
 */
const FollowUpSheet: React.FC<Props> = ({ card, currentUserId, onClose }) => {
  const { t } = useTranslation();
  const tr = useCallback(
    (key: string, fallback: string, vars?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...(vars || {}) }) as string,
    [t]
  );
  const copy = useMemo(() => questionCopy(tr, card), [tr, card]);

  const [view, setView] = useState<SheetView>(viewForStep(card.step));
  const [busy, setBusy] = useState<string | null>(null); // which button is working
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'report' | 'block' | 'rate' | null>(null);
  const [story, setStory] = useState('');
  // optional photos / videos for the story (uploaded to the private bucket as soon as they are picked)
  const [tiles, setTiles] = useState<(StoryTile & Partial<StoryMedia>)[]>([]);
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  const sharedRef = useRef(false);
  const answeredRef = useRef(false);
  const closedRef = useRef(false);
  const lastActionRef = useRef<(() => Promise<void>) | null>(null);
  // the member said it went Great (now, or before: a card that resumes at the story step)
  const happyRef = useRef(card.step === 'story');
  const ratingAskedRef = useRef(false);
  // the sheet rides on top of the keyboard (Capacitor Keyboard resize is 'none'), and the field being typed in stays in view
  const keyboard = useKeyboardInset(true);
  const keepInView = (e: React.FocusEvent<HTMLElement>) => {
    const el = e.currentTarget;
    window.setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 320);
  };

  const finish = useCallback(
    (outcome: 'converted' | 'dismissed') => {
      if (closedRef.current) return;
      closedRef.current = true;
      onClose(outcome);
    },
    [onClose]
  );

  // Files uploaded for a story that was never shared are deleted (the member closed the sheet or said No thanks).
  const dropUnsentFiles = useCallback(() => {
    if (sharedRef.current) return;
    const paths = tilesRef.current.filter((t) => t.path).map((t) => t.path as string);
    tilesRef.current.forEach((t) => URL.revokeObjectURL(t.preview));
    if (paths.length) void removeStoryMedia(paths).catch(() => {});
  }, []);

  // The happy flow is over: record the moment and, when allowed, ask for a rating (system sheet, or "Enjoying DripLove?" here).
  const wrapUp = useCallback(() => {
    if (closedRef.current) return;
    if (happyRef.current && !ratingAskedRef.current) {
      ratingAskedRef.current = true;
      if (rateAfterGreatDate(true) === 'care_checkin') {
        setDialog('rate');
        return;
      }
    }
    finish('converted');
  }, [finish]);

  // Closing early = "later". A finished card just closes.
  const dismiss = useCallback(() => {
    if (closedRef.current) return;
    // closed after a Great answer: still a happy moment, but only the system sheet may follow (no question of ours)
    if (happyRef.current && !ratingAskedRef.current) {
      ratingAskedRef.current = true;
      rateAfterGreatDate(false);
    }
    const finished = view === 'done' || view === 'thanks' || view === 'reminding' || view === 'safety';
    if (!finished) void answerFollowUp(card.id, 'dismiss').catch(() => {});
    dropUnsentFiles();
    finish(answeredRef.current ? 'converted' : 'dismissed');
  }, [view, card.id, finish, dropUnsentFiles]);

  const run = useCallback(
    async (key: string, action: () => Promise<void>) => {
      lastActionRef.current = action;
      setBusy(key);
      setError(null);
      try {
        await action();
      } catch {
        setError(tr('followUp.error', "Couldn't save that. Check your connection and try again."));
      } finally {
        setBusy(null);
      }
    },
    [tr]
  );

  const answer = (step: FollowUpStep, value: string) =>
    run(`${step}:${value}`, async () => {
      const next = await answerFollowUp(card.id, step, value);
      answeredRef.current = true;
      if (step === 'rating' && value === 'great') happyRef.current = true;
      setView(viewAfter(next));
    });

  // "done" closes itself after a moment
  useEffect(() => {
    if (view !== 'done' && view !== 'thanks' && view !== 'reminding') return;
    const id = window.setTimeout(() => (view === 'reminding' ? finish('converted') : wrapUp()), view === 'thanks' ? 2200 : 1600);
    return () => window.clearTimeout(id);
  }, [view, finish, wrapUp]);

  // One submission, anonymous: the button itself is the consent. (submit_success_story also records the "yes" answer.)
  const share = () =>
    run('share', async () => {
      const media = tilesRef.current.filter((t) => t.path && !t.failed).map((t) => ({ path: t.path as string, type: t.type as StoryMedia['type'] }));
      await submitStory({ followUpId: card.id, note: story, feeling: '', displayName: 'anonymous', consent: true, media });
      sharedRef.current = true;
      answeredRef.current = true;
      tilesRef.current.forEach((t) => URL.revokeObjectURL(t.preview));
      setView('thanks');
    });

  const skipStory = () => {
    dropUnsentFiles();
    setTiles([]);
    return answer('story', 'no');
  };

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const room = MAX_STORY_MEDIA - tilesRef.current.length;
    const picked = Array.from(files)
      .filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/'))
      .slice(0, Math.max(0, room));
    for (const file of picked) {
      const key = `${file.name}-${file.size}-${Math.random()}`;
      setTiles((prev) => [...prev, { key, preview: URL.createObjectURL(file), kind: file.type.startsWith('video/') ? 'video' : 'image', uploading: true }]);
      try {
        const up = await uploadStoryMedia(currentUserId, file);
        setTiles((prev) => prev.map((t) => (t.key === key ? { ...t, ...up, uploading: false } : t)));
      } catch (e) {
        setTiles((prev) => prev.map((t) => (t.key === key ? { ...t, uploading: false, failed: true } : t)));
        setError(e instanceof Error && e.message.includes('50 MB') ? e.message : tr('followUp.story.uploadFailed', 'That file did not upload. Try another one.'));
      }
    }
  };

  const removeTile = (key: string) => {
    const item = tilesRef.current.find((t) => t.key === key);
    setTiles((prev) => prev.filter((t) => t.key !== key));
    if (item) URL.revokeObjectURL(item.preview);
    if (item?.path) void removeStoryMedia([item.path]).catch(() => {});
  };

  const head = (title: string, sub?: string) => (
    <div className="fu-head">
      <Avatar name={card.partner_name} photo={card.partner_photo} />
      <div className="min-w-0 flex-1">
        <p className="fu-kicker" dir="auto">{copy.kicker}</p>
        <h2 className="fu-title" dir="auto">{title}</h2>
        {sub ? <p className="fu-sub mt-1" dir="auto">{sub}</p> : null}
      </div>
    </div>
  );

  const errorBox = error ? (
    <div className="fu-error" role="alert">
      {error}{' '}
      {lastActionRef.current ? (
        <button type="button" className="font-semibold underline" onClick={() => lastActionRef.current && void run('retry', lastActionRef.current)}>
          {tr('followUp.retry', 'Try again')}
        </button>
      ) : null}
    </div>
  ) : null;

  const spin = (key: string) => (busy === key ? <Loader2 className="animate-spin" aria-hidden="true" /> : null);

  /** Two answers side by side: the quiet one left, the main one right. */
  const pair = (no: { key: string; label: string; onClick: () => void }, yes: { key: string; label: string; onClick: () => void }) => (
    <div className="grid grid-cols-2 gap-2">
      <Button variant="line" size="md" className="w-full text-white/85" disabled={!!busy} onClick={no.onClick}>
        {spin(no.key)}
        {no.label}
      </Button>
      <Button variant="primary" size="md" className="w-full" disabled={!!busy} onClick={yes.onClick}>
        {spin(yes.key)}
        {yes.label}
      </Button>
    </div>
  );

  let content: React.ReactNode = null;
  switch (view) {
    case 'did_it':
      content = (
        <div className="fu-body">
          {head(copy.did, tr('followUp.private', 'Only you see your answer.'))}
          {errorBox}
          {pair(
            { key: 'did_it:no', label: tr('followUp.notYet', 'Not yet'), onClick: () => void answer('did_it', 'no') },
            { key: 'did_it:yes', label: tr('followUp.yes', 'Yes'), onClick: () => void answer('did_it', 'yes') }
          )}
        </div>
      );
      break;
    case 'plan':
      content = (
        <div className="fu-body">
          {head(copy.plan)}
          {errorBox}
          {pair(
            { key: 'plan:no', label: tr('followUp.planNo', 'No'), onClick: () => void answer('plan', 'no') },
            {
              key: 'plan:yes',
              label: card.reminders_used >= card.max_reminders ? tr('followUp.yes', 'Yes') : tr('followUp.planYesShort', 'Yes, remind me'),
              onClick: () => void answer('plan', 'yes'),
            }
          )}
        </div>
      );
      break;
    case 'rating':
      content = (
        <div className="fu-body">
          {head(copy.rating)}
          {errorBox}
          <div className="fu-row" role="group" aria-label={copy.rating}>
            {(
              [
                ['great', '😍', tr('followUp.great', 'Great')],
                ['okay', '🙂', tr('followUp.okay', 'Okay')],
                ['not_good', '😕', tr('followUp.notGood', 'Not good')],
              ] as const
            ).map(([value, emoji, label]) => (
              <button key={value} type="button" className="fu-choice dl-focus" disabled={!!busy} aria-busy={busy === `rating:${value}`} onClick={() => void answer('rating', value as Rating)}>
                <span className="fu-emoji" aria-hidden="true">{busy === `rating:${value}` ? <Loader2 className="h-6 w-6 animate-spin" /> : emoji}</span>
                {label}
              </button>
            ))}
          </div>
        </div>
      );
      break;
    case 'safety':
      content = (
        <div className="fu-body">
          {head(tr('followUp.safety.title', "Sorry it wasn't great"), tr('followUp.safety.sub', 'If something felt wrong, you can report or block. They will not know it was you.'))}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="dangerSoft" size="md" className="w-full" onClick={() => setDialog('report')}>
              <Flag aria-hidden="true" />
              {tr('followUp.safety.report', 'Report')}
            </Button>
            <Button variant="dangerSoft" size="md" className="w-full" onClick={() => setDialog('block')}>
              <ShieldBan aria-hidden="true" />
              {tr('followUp.safety.block', 'Block')}
            </Button>
          </div>
          <Button variant="quiet" size="sm" className="w-full text-white/60" onClick={() => finish('converted')}>
            {tr('followUp.safety.close', "I'm okay")}
          </Button>
        </div>
      );
      break;
    case 'story':
      content = (
        <AnonymousStoryForm
          tr={tr}
          value={story}
          onChange={setStory}
          onFocus={keepInView}
          onShare={() => void share()}
          onSkip={() => void skipStory()}
          busy={busy}
          tiles={tiles}
          onAddFiles={(f) => void addFiles(f)}
          onRemoveTile={removeTile}
          errorBox={errorBox}
        />
      );
      break;
    case 'reminding':
      content = (
        <div className="fu-body fu-center">
          <span className="fu-big" aria-hidden="true">⏰</span>
          <h2 className="fu-title">{tr('followUp.reminding', "We'll check in again in a few days")}</h2>
        </div>
      );
      break;
    case 'thanks':
      content = (
        <div className="fu-body fu-center">
          <span className="fu-big" aria-hidden="true">💖</span>
          <h2 className="fu-title">{tr('followUp.thanksShort', 'Thank you for sharing')}</h2>
        </div>
      );
      break;
    default:
      content = (
        <div className="fu-body fu-center">
          <span className="fu-big" aria-hidden="true">✨</span>
          <h2 className="fu-title">{tr('followUp.done', 'Thanks for letting us know')}</h2>
        </div>
      );
  }

  return (
    <>
      <Sheet open={!dialog} onOpenChange={(o) => !o && !dialog && dismiss()}>
        <SheetContent
          side="bottom"
          className="fu-sheet"
          aria-describedby="fu-desc"
          data-keyboard={keyboard > 0 ? 'open' : undefined}
          style={{ '--fu-kb': `${keyboard}px` } as React.CSSProperties}
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="fu-grab" aria-hidden="true" />
          <SheetTitle className="sr-only">{copy.kicker}</SheetTitle>
          <SheetDescription id="fu-desc" className="sr-only">{tr('followUp.private', 'Only you see your answer.')}</SheetDescription>
          {content}
        </SheetContent>
      </Sheet>
      {dialog === 'report' ? (
        <ReportDialog isOpen onClose={() => finish('converted')} reporterId={currentUserId} reportedUserId={card.partner_id} onReportSuccess={() => finish('converted')} />
      ) : null}
      {dialog === 'rate' ? <EnjoyingCheckin variant="care" onDone={() => finish('converted')} /> : null}
      {dialog === 'block' ? (
        <BlockDialog
          isOpen
          onClose={() => finish('converted')}
          userToBlock={{ id: card.partner_id, first_name: card.partner_name, last_name: '' }}
          currentUserId={currentUserId}
          onBlockSuccess={() => finish('converted')}
        />
      ) : null}
    </>
  );
};

export default FollowUpSheet;
