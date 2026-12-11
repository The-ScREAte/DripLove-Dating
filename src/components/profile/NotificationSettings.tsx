import React, { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Flame, Gamepad2, HeartHandshake, Megaphone, MessageCircle, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import {
  DEFAULT_MIN_ENABLED,
  getNotificationPrefsSnapshot,
  loadNotificationPrefs,
  lockedKeys,
  setNotificationPref,
  subscribeNotificationPrefs,
  type NotificationKey,
} from '@/services/notificationPrefs';

const iconClass = 'h-4 w-4 shrink-0 text-pink-400';

interface RowProps {
  icon: React.ReactNode;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  /** The switch cannot be turned off right now (only the minimum is left on). `lockNoteId` is the line that says why. */
  locked?: boolean;
  lockNoteId?: string;
  divider?: boolean;
}

/** One switch row, the same look as the Sound & touch rows: the whole row is the tap target, not just the small switch. */
const Row = ({ icon, title, hint, checked, onChange, locked, lockNoteId, divider }: RowProps) => {
  const id = useId();
  return (
    <label
      htmlFor={`${id}-switch`}
      className={`flex min-h-[44px] select-none items-center justify-between gap-3 px-3.5 py-2.5 ${locked ? 'cursor-not-allowed' : 'cursor-pointer'} ${divider ? 'border-t border-white/10' : ''}`}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        {icon}
        <span className="min-w-0">
          <span id={`${id}-title`} className="block text-sm font-semibold leading-tight">
            {title}
          </span>
          <span id={`${id}-hint`} className="block text-[11px] leading-snug text-white/55">
            {hint}
          </span>
        </span>
      </span>
      <Switch
        id={`${id}-switch`}
        checked={checked}
        disabled={locked}
        aria-disabled={locked ? true : undefined}
        onCheckedChange={onChange}
        aria-labelledby={`${id}-title`}
        aria-describedby={locked && lockNoteId ? `${id}-hint ${lockNoteId}` : `${id}-hint`}
        className="shrink-0 data-[state=checked]:bg-pink-500 data-[state=unchecked]:bg-white/20"
      />
    </label>
  );
};

/**
 * Until the server can answer (the new notification settings are not set up there yet, or the phone is offline) the one
 * choice members already had - Smart suggestions - keeps working exactly as before, so nothing is lost on the way.
 * It reads and writes the same profiles column the new "Suggestions" switch is stored in, so there is never a second truth.
 */
const LegacySuggestionsRow = ({ userId, className }: { userId?: string; className: string }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    supabase
      .from('profiles')
      .select('smart_suggestions_enabled' as never)
      .eq('id', userId)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setOn((data as { smart_suggestions_enabled?: boolean } | null)?.smart_suggestions_enabled ?? true);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);
  const toggle = async (next: boolean) => {
    if (!userId) return;
    const before = on;
    setOn(next);
    const { error } = await supabase.from('profiles').update({ smart_suggestions_enabled: next } as never).eq('id', userId);
    if (error) {
      setOn(before);
      toast({ title: t('settings.smartSuggestions.error', "Couldn't save that"), description: t('common.tryAgain', 'Please try again.'), variant: 'destructive' });
    }
  };
  return (
    <div className={`overflow-hidden rounded-lg border border-pink-500/20 bg-black text-white ${className}`}>
      <Row
        icon={<Sparkles className={iconClass} aria-hidden="true" />}
        title={t('settings.smartSuggestions.title', 'Smart suggestions')}
        hint={t('settings.smartSuggestions.body', 'Notifications about people you might like, a few times a day.')}
        checked={on ?? true}
        onChange={(next) => void toggle(next)}
        locked={on === null}
      />
    </div>
  );
};

/**
 * Profile > Account > Notifications: one switch for each kind of notification the app sends, so a member decides what
 * reaches them. At least two always stay on (when only two are left, those two are locked, and the card says why). The
 * server enforces the same rule and the same choices when it decides a push; this card only shows and changes them.
 * Account notices (welcome, a photo that needs another look, payments) are not switchable.
 */
const NotificationSettings = ({ userId, className = '' }: { userId?: string; className?: string }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const lockNoteId = useId();
  const snap = useSyncExternalStore(subscribeNotificationPrefs, getNotificationPrefsSnapshot, getNotificationPrefsSnapshot);

  // Ask the server for the member's current choices every time the card opens (another phone may have changed them).
  useEffect(() => {
    void loadNotificationPrefs(true);
  }, []);

  if (snap.status === 'unavailable') return <LegacySuggestionsRow userId={userId} className={className} />;
  if (!snap.prefs) return null; // not asked yet / asking: nothing to show (no skeleton, no jump)

  const prefs = snap.prefs;
  const locked = lockedKeys(prefs, snap.minEnabled || DEFAULT_MIN_ENABLED);

  const rows: Array<{ key: NotificationKey; icon: React.ReactNode; title: string; hint: string }> = [
    { key: 'messages', icon: <MessageCircle className={iconClass} aria-hidden="true" />, title: t('settings.notifications.messages.title', 'Messages'), hint: t('settings.notifications.messages.hint', 'New messages, and hellos from Break the ice.') },
    { key: 'matches', icon: <HeartHandshake className={iconClass} aria-hidden="true" />, title: t('settings.notifications.matches.title', 'Matches'), hint: t('settings.notifications.matches.hint', 'New matches, and a nudge to say hi.') },
    { key: 'likes', icon: <Eye className={iconClass} aria-hidden="true" />, title: t('settings.notifications.likes.title', 'Likes & profile views'), hint: t('settings.notifications.likes.hint', 'Likes, Liked Me reminders and who viewed you.') },
    { key: 'suggestions', icon: <Sparkles className={iconClass} aria-hidden="true" />, title: t('settings.notifications.suggestions.title', 'Suggestions'), hint: t('settings.notifications.suggestions.hint', 'People you might like, a few times a day.') },
    { key: 'boost', icon: <Zap className={iconClass} aria-hidden="true" />, title: t('settings.notifications.boost.title', 'Boost'), hint: t('settings.notifications.boost.hint', 'When your Boost starts and ends, and when one is ready.') },
    { key: 'streak', icon: <Flame className={iconClass} aria-hidden="true" />, title: t('settings.notifications.streak.title', 'Streak reminders'), hint: t('settings.notifications.streak.hint', "Don't lose your daily streak, and your rewards.") },
    { key: 'games', icon: <Gamepad2 className={iconClass} aria-hidden="true" />, title: t('settings.notifications.games.title', 'Games'), hint: t('settings.notifications.games.hint', 'The weekly game.') },
    { key: 'news', icon: <Megaphone className={iconClass} aria-hidden="true" />, title: t('settings.notifications.news.title', 'News & offers'), hint: t('settings.notifications.news.hint', 'Tips, news and offers from DripLove.') },
  ];

  const onToggle = async (key: NotificationKey, on: boolean) => {
    const result = await setNotificationPref(key, on);
    if (result.ok) return;
    if (result.error === 'AT_LEAST_TWO') {
      toast({
        title: t('settings.notifications.atLeastTwoTitle', 'Two stay on'),
        description: t('settings.notifications.atLeastTwoToast', 'Keep at least two notifications on so you never miss a match or a message.'),
        variant: 'destructive',
      });
      return;
    }
    toast({ title: t('settings.notifications.saveError', "Couldn't save that"), description: t('common.tryAgain', 'Please try again.'), variant: 'destructive' });
  };

  return (
    <section className={className} aria-labelledby={`${lockNoteId}-heading`}>
      <h3 id={`${lockNoteId}-heading`} className="mb-2 px-1 text-xs font-semibold tracking-wide text-white/55">
        {t('settings.notifications.title', 'Notifications')}
      </h3>
      <div className="overflow-hidden rounded-lg border border-pink-500/20 bg-black text-white">
        {rows.map((row, i) => (
          <Row
            key={row.key}
            icon={row.icon}
            title={row.title}
            hint={row.hint}
            checked={prefs[row.key] !== false}
            onChange={(on) => void onToggle(row.key, on)}
            locked={locked.includes(row.key)}
            lockNoteId={lockNoteId}
            divider={i > 0}
          />
        ))}
        {locked.length > 0 && (
          <p id={lockNoteId} className="border-t border-white/10 px-3.5 py-2.5 text-[11px] leading-snug text-white/70" role="note">
            {t('settings.notifications.atLeastTwo', 'At least two notifications stay on so you never miss a match or a message.')}
          </p>
        )}
      </div>
      <p className="mt-2 flex items-start gap-1.5 px-1 text-[11px] leading-snug text-white/45">
        <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{t('settings.notifications.essentials', 'Account notices, like your welcome, a photo that needs another look and payments, are always sent.')}</span>
      </p>
    </section>
  );
};

export default NotificationSettings;
