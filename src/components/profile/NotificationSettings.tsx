import React, { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, Eye, Flame, Gamepad2, HeartHandshake, Megaphone, MessageCircle, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import CollapsibleSection from '@/components/ui/CollapsibleSection';
import { ACCENTS } from '@/components/profile/sectionAccents';
import { useToast } from '@/hooks/use-toast';
import { haptic } from '@/lib/feel';
import { DeviceFeelRows, FeelRow } from '@/components/profile/FeelSettings';
import { useDeviceFeelState } from '@/components/profile/useDeviceFeelState';
import {
  DEFAULT_MIN_ENABLED,
  NOTIFICATION_KEYS,
  bindNotificationPrefsUser,
  enabledCount,
  getNotificationPrefsSnapshot,
  initialNotificationPrefs,
  loadNotificationPrefs,
  lockedKeys,
  setNotificationPref,
  subscribeNotificationPrefs,
  turnAllNotificationPrefsOn,
  type NotificationKey,
} from '@/services/notificationPrefs';

const feelIconClass = 'h-4 w-4 shrink-0 text-pink-400';

/** A quiet sub-heading inside the section ("What you get", "On this device"), with an optional action at its right. */
const SubHeading = ({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) => (
  <div className="flex min-h-[36px] items-center justify-between gap-3 border-t border-white/10 pt-0.5 first:border-t-0">
    <h4 className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-white/45">{children}</h4>
    {action}
  </div>
);

/**
 * What is inside the section once it is open: one switch for each kind of notification the app sends ("What you get"),
 * then the per-device sounds and touch feedback ("On this device"). At least two of the eight always stay on (when only
 * two are left, those two are locked and the section says why). Mounted only when the section is expanded - so nothing
 * here renders or asks the server for anything until the member opens it.
 */
const NotificationRows = ({ userId }: { userId?: string }) => {
  const { t } = useTranslation();
  const { toast } = useToast();
  const lockNoteId = useId();
  const snap = useSyncExternalStore(subscribeNotificationPrefs, getNotificationPrefsSnapshot, getNotificationPrefsSnapshot);
  const device = useDeviceFeelState();

  // Opened: refresh the choices from the server (another phone may have changed them) and sync anything waiting.
  useEffect(() => {
    void loadNotificationPrefs(true);
  }, []);

  const prefs = snap.prefs ?? initialNotificationPrefs(userId); // drawn on the very first frame: no skeleton, no jump
  const min = snap.minEnabled || DEFAULT_MIN_ENABLED;
  const locked = lockedKeys(prefs, min);
  const somethingOff = enabledCount(prefs) < NOTIFICATION_KEYS.length || !device.sound || !device.touch;

  const rows: Array<{ key: NotificationKey; icon: React.ReactNode; title: string; hint: string }> = [
    { key: 'messages', icon: <MessageCircle className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.messages.title', 'Messages'), hint: t('settings.notifications.messages.hint', 'New messages, and hellos from Break the ice.') },
    { key: 'matches', icon: <HeartHandshake className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.matches.title', 'Matches'), hint: t('settings.notifications.matches.hint', 'New matches, and a nudge to say hi.') },
    { key: 'likes', icon: <Eye className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.likes.title', 'Likes & profile views'), hint: t('settings.notifications.likes.hint', 'Likes, Liked Me reminders and who viewed you.') },
    { key: 'suggestions', icon: <Sparkles className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.suggestions.title', 'Smart suggestions'), hint: t('settings.notifications.suggestions.hint', 'People you might like, a few times a day.') },
    { key: 'boost', icon: <Zap className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.boost.title', 'Boost'), hint: t('settings.notifications.boost.hint', 'When your Boost starts and ends, and when one is ready.') },
    { key: 'streak', icon: <Flame className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.streak.title', 'Streak reminders'), hint: t('settings.notifications.streak.hint', "Don't lose your daily streak, and your rewards.") },
    { key: 'games', icon: <Gamepad2 className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.games.title', 'Games'), hint: t('settings.notifications.games.hint', 'The weekly game.') },
    { key: 'news', icon: <Megaphone className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.news.title', 'News & offers'), hint: t('settings.notifications.news.hint', 'Tips, news and offers from DripLove.') },
  ];

  const onToggle = async (key: NotificationKey, next: boolean) => {
    haptic('select'); // a small tick (only if Touch feedback is on)
    const result = await setNotificationPref(key, next);
    if (result.ok) return;
    if (result.error === 'AT_LEAST_TWO') {
      haptic('warning');
      toast({
        title: t('settings.notifications.atLeastTwoTitle', 'Two stay on'),
        description: t('settings.notifications.atLeastTwoToast', 'Keep at least two notifications on so you never miss a match or a message.'),
        variant: 'destructive',
      });
      return;
    }
    toast({ title: t('settings.notifications.saveError', "Couldn't save that"), description: t('common.tryAgain', 'Please try again.'), variant: 'destructive' });
  };

  const onTurnAllOn = () => {
    haptic('select');
    device.turnAllOn();
    void turnAllNotificationPrefsOn();
  };

  return (
    <div className="text-white">
      <p className="mb-1 text-[11px] leading-snug text-white/55">{t('settings.notifications.subtitle', 'Choose what DripLove tells you about')}</p>
      <div>
        {/* What you get */}
        <SubHeading
          action={
            somethingOff ? (
              <button
                type="button"
                onClick={onTurnAllOn}
                className="relative -mr-2 h-8 shrink-0 whitespace-nowrap rounded-md px-2 text-xs font-semibold text-pink-300 transition-opacity after:absolute after:-inset-1.5 after:content-[''] hover:text-pink-200 active:opacity-70"
              >
                {t('settings.notifications.turnAllOn', 'Turn everything on')}
              </button>
            ) : null
          }
        >
          {t('settings.notifications.whatYouGet', 'What you get')}
        </SubHeading>
        {rows.map((row, i) => (
          <FeelRow
            key={row.key}
            icon={row.icon}
            title={row.title}
            hint={row.hint}
            checked={prefs[row.key] !== false}
            onChange={(next) => void onToggle(row.key, next)}
            locked={locked.includes(row.key)}
            lockNoteId={lockNoteId}
            divider={i > 0}
            flush
          />
        ))}
        {locked.length > 0 && (
          <p id={lockNoteId} role="note" className="mb-2 mt-1 rounded-md bg-white/[0.06] px-2.5 py-2 text-[11px] leading-snug text-white/70">
            {t('settings.notifications.atLeastTwo', 'At least two notifications stay on so you never miss a match or a message.')}
          </p>
        )}

        {/* On this device */}
        <SubHeading>{t('settings.notifications.onThisDevice', 'On this device')}</SubHeading>
        <DeviceFeelRows flush />

        {/* What is never switchable */}
        <p className="flex items-start gap-1.5 border-t border-white/10 pt-2 text-[11px] leading-snug text-white/45">
          <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('settings.notifications.essentials', 'Account notices, like your welcome, a photo that needs another look and payments, are always sent.')}</span>
        </p>
      </div>
    </div>
  );
};

/**
 * Profile > Notifications (right above Account) - ONE place for everything the app can tell a member about, and how it tells them.
 * It is a section like the others on this page: closed until the member taps its header, which already shows the state
 * ("6 of 8 on") so nothing needs opening to see it. The header costs nothing: it reads this phone's copy of the choices
 * (kept warm by MainApp). The rows, and any talking to the server, only exist once the section is open.
 * The choices work on the phone alone and sync to the server whenever it can take them (services/notificationPrefs.ts).
 */
const NotificationSettings = ({
  userId,
  className = '',
  isOpen,
  onToggle,
  defaultOpen = false,
}: {
  userId?: string;
  className?: string;
  /** Open/close controlled by the page's accordion (ProfilePage). Left out, the section keeps its own state (closed by default). */
  isOpen?: boolean;
  onToggle?: () => void;
  defaultOpen?: boolean;
}) => {
  const { t } = useTranslation();
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const open = isOpen ?? ownOpen;
  const snap = useSyncExternalStore(subscribeNotificationPrefs, getNotificationPrefsSnapshot, getNotificationPrefsSnapshot);

  // The summary needs the member's choices (a synchronous read of this phone's copy): bind them, nothing more.
  useEffect(() => {
    if (userId) bindNotificationPrefsUser(userId);
  }, [userId]);

  const prefs = snap.prefs ?? initialNotificationPrefs(userId);
  const on = enabledCount(prefs);
  const total = NOTIFICATION_KEYS.length;

  return (
    <CollapsibleSection
      id="section-notifications"
      title={t('settings.notifications.title', 'Notifications')}
      isOpen={open}
      onToggle={onToggle ?? (() => setOwnOpen((v) => !v))}
      accent={ACCENTS.pink}
      icon={Bell}
      className={className}
      headerRight={
        <span
          className="whitespace-nowrap rounded-full bg-pink-500/15 px-2 py-0.5 text-[11px] font-semibold leading-none text-pink-200"
          aria-label={t('settings.notifications.statusLabel', '{{on}} of {{total}} notifications on', { on, total })}
          aria-live="polite"
        >
          {t('settings.notifications.status', '{{on}} of {{total}} on', { on, total })}
        </span>
      }
    >
      <NotificationRows userId={userId} />
    </CollapsibleSection>
  );
};

export default NotificationSettings;
