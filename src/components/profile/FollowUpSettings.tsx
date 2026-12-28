import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { HeartHandshake } from 'lucide-react';
import { ACCOUNT_CARD } from '@/components/profile/accountCard';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { fetchMilestoneSettings, fetchMyStoryParts, saveMilestoneSettings, withdrawStoryPart, type MyStoryPart } from '@/services/followUps';
type Translate = (key: string, fallback: string) => string;

/**
 * Profile > Account > Date follow-ups: one row. The switch is the opt-out the privacy policy promises (chats are checked for
 * moments like swapping numbers; if either member turns it off, it is off for that match). A second line appears only while
 * the member has shared a story: "Remove" (consent can always be taken back). No status is shown: once shared, we do not report back.
 */
const FollowUpSettings = () => {
  const { t } = useTranslation();
  const tr: Translate = (k, f) => t(k, f) as string;
  const { toast } = useToast();
  const [on, setOn] = useState<boolean | null>(null);
  const [live, setLive] = useState(false);
  const [story, setStory] = useState<MyStoryPart | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchMilestoneSettings()
      .then((s) => {
        if (!alive) return;
        setLive(s.live);
        setOn(s.detection_enabled);
      })
      .catch(() => undefined); // can't tell: show nothing
    fetchMyStoryParts()
      .then((parts) => alive && setStory(parts.find((p) => p.status !== 'withdrawn') ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const toggle = async (next: boolean) => {
    const before = on;
    setOn(next);
    try {
      await saveMilestoneSettings({ detectionEnabled: next });
    } catch {
      setOn(before);
      toast({ title: tr('followUps.saveFailed', "Couldn't save that"), description: tr('followUps.tryAgain', 'Check your connection and try again.'), variant: 'destructive' });
    }
  };

  const remove = async () => {
    if (!story || busy) return;
    setBusy(true);
    try {
      await withdrawStoryPart(story);
      setStory(null);
      toast({ title: tr('followUps.removed', 'Story removed') });
    } catch {
      toast({ title: tr('followUps.removeFailed', "Couldn't remove your story"), description: tr('followUps.tryAgain', 'Check your connection and try again.'), variant: 'destructive' });
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  // Nothing here until the server says follow-ups are on for this member (mode off / test accounts / everyone).
  if (!live) return null;

  return (
    <div className={`${ACCOUNT_CARD} px-3 py-2`}>
      <div className="flex min-h-[40px] items-center gap-2.5">
        <HeartHandshake className="h-4 w-4 shrink-0 text-pink-400" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span id="fu-switch-label" className="block text-[15px] font-semibold leading-tight text-white/90">
            {t('followUps.rowTitle', 'Date follow-ups')}
          </span>
          <span className="block text-[11px] leading-snug text-white/50">{t('followUps.rowHint', 'Only the moment is saved, never your messages.')}</span>
        </span>
        <Switch checked={on ?? true} disabled={on === null} onCheckedChange={(v) => void toggle(v)} aria-labelledby="fu-switch-label" />
      </div>

      {story && (
        <div className="mt-1.5 flex min-h-[36px] items-center gap-2 border-t border-white/10 pt-1.5 text-[13px]">
          {confirming ? (
            <>
              <span className="min-w-0 flex-1 text-white/70">{t('followUps.removeAsk', 'Remove your story?')}</span>
              <div className="grid shrink-0 grid-cols-2 gap-2">
                <button type="button" onClick={() => setConfirming(false)} className="rounded-full border border-white/15 px-3 py-1 text-xs font-semibold text-white/80">
                  {t('followUps.keep', 'Keep')}
                </button>
                <button type="button" disabled={busy} onClick={() => void remove()} className="rounded-full bg-red-500/90 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50">
                  {t('followUps.remove', 'Remove')}
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate text-white/70">{t('followUps.yourStoryShared', 'You shared your story')}</span>
              <button type="button" onClick={() => setConfirming(true)} className="shrink-0 text-xs font-semibold text-pink-300">
                {t('followUps.remove', 'Remove')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default FollowUpSettings;
