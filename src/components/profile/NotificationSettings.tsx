import React, { useEffect, useId, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, ChevronDown, EyeOff, Eye, Flame, Gamepad2, HeartHandshake, Lightbulb, Megaphone, MessageCircle, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { ACCOUNT_CARD } from '@/components/profile/accountCard';
import { haptic } from '@/lib/feel';
import { DeviceFeelRows, FeelRow } from '@/components/profile/FeelSettings';
import { useDeviceFeelState } from '@/components/profile/useDeviceFeelState';
import NotificationPromises from '@/components/notifications/NotificationPromises';
import {
  DEFAULT_MIN_ENABLED,
  NOTIFICATION_KEYS,
  OFFERS_CONSENT_TEXT,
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
  type PrefKey,
} from '@/services/notificationPrefs';

const feelIconClass = 'h-4 w-4 shrink-0 text-pink-400';

/** A quiet sub-heading inside the section ("What you get", "On this device"), with an optional action at its right. */
const SubHeading = ({ children, action, divider = true }: { children: React.ReactNode; action?: React.ReactNode; divider?: boolean }) => (
  <div className={`flex min-h-[36px] items-center justify-between gap-3 pt-0.5 ${divider ? 'border-t border-white/10' : ''}`}>
    <h4 className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-white/45">{children}</h4>
    {action}
  </div>
);

/** One row that is information, not a choice: no switch. These are the notices the server never lets a member switch off. */
const AlwaysOnRow = () => {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-[44px] items-start gap-2.5 py-2">
      <ShieldCheck className={`${feelIconClass} mt-0.5`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold leading-tight">{t('settings.notifications.importantNotices.title', 'Important notices')}</span>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold leading-none text-emerald-300">
            {t('settings.notifications.alwaysOn', 'Always on')}
          </span>
        </div>
        <span className="block text-[11px] leading-snug text-white/55">{t('settings.notifications.importantNotices.hint', 'Welcome, photo reviews, payments and safety alerts.')}</span>
      </div>
    </div>
  );
};

/**
 * What is inside the section once it is open: one switch for each kind of notification the app sends ("What you get"),
 * then the per-device sounds and touch feedback ("On this device"). At least two of the eight always stay on (when only
 * two are left, those two are locked and the section says why). Mounted only when the section is expanded - so nothing
 * here renders or asks the server for anything until the member opens it.
 */
const NotificationRows = ({ userId, onShowPromises }: { userId?: string; onShowPromises?: () => void }) => {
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
    { key: 'messages', icon: <MessageCircle className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.messages.title', 'Messages'), hint: t('settings.notifications.messages.hint', 'New messages and hellos.') },
    { key: 'matches', icon: <HeartHandshake className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.matches.title', 'Matches'), hint: t('settings.notifications.matches.hint', 'New matches and nudges.') },
    { key: 'likes', icon: <Eye className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.likes.title', 'Likes & profile views'), hint: t('settings.notifications.likes.hint', 'Likes and who viewed you.') },
    { key: 'suggestions', icon: <Sparkles className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.suggestions.title', 'Smart suggestions'), hint: t('settings.notifications.suggestions.hint', 'People you might like.') },
    { key: 'boost', icon: <Zap className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.boost.title', 'Boost'), hint: t('settings.notifications.boost.hint', "Your Boost's start and end.") },
    { key: 'streak', icon: <Flame className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.streak.title', 'Streak reminders'), hint: t('settings.notifications.streak.hint', 'Keep your daily streak.') },
    { key: 'games', icon: <Gamepad2 className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.games.title', 'Games'), hint: t('settings.notifications.games.hint', 'The weekly game.') },
    { key: 'news', icon: <Lightbulb className={feelIconClass} aria-hidden="true" />, title: t('settings.notifications.news.title', 'Tips & updates'), hint: t('settings.notifications.news.hint', 'Ways to get seen and what is new.') },
  ];

  const onToggle = async (key: PrefKey, next: boolean) => {
    haptic('select'); // a small tick (only if Touch feedback is on)
    const result = await setNotificationPref(key, next);
    if (result.ok) return;
    // ('in' narrows reliably even without strictNullChecks, which this project does not use)
    if ('error' in result && result.error === 'AT_LEAST_TWO') {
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
      <p className="mb-0.5 text-[11px] leading-snug text-white/55">{t('settings.notifications.subtitle', 'Choose what DripLove tells you about')}</p>
      <div>
        {/* What you get */}
        <SubHeading
          divider={false}
          action={
            somethingOff ? (
              <button
                type="button"
                onClick={onTurnAllOn}
                className="relative -mr-2 -my-1.5 h-11 min-h-0 shrink-0 whitespace-nowrap rounded-md px-2 text-xs font-semibold text-pink-300 transition-opacity after:absolute after:-inset-1.5 after:content-[''] hover:text-pink-200 active:opacity-70"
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

        {/* Offers and news: an explicit opt-in, OFF until the member switches it on (Apple 4.5.4). It is not one of the eight,
            so it never counts towards the "at least two" rule. */}
        <SubHeading>{t('settings.notifications.offers.heading', 'Offers and news')}</SubHeading>
        <FeelRow
          icon={<Megaphone className={feelIconClass} aria-hidden="true" />}
          title={t('settings.notifications.offers.title', 'Offers and news')}
          hint={t('settings.notifications.offers.consent', OFFERS_CONSENT_TEXT)}
          checked={prefs.offers === true}
          onChange={(next) => void onToggle('offers', next)}
          flush
        />

        {/* Privacy */}
        <SubHeading>{t('settings.notifications.privacy', 'Privacy')}</SubHeading>
        <FeelRow
          icon={<EyeOff className={feelIconClass} aria-hidden="true" />}
          title={t('settings.notifications.discreet.title', 'Discreet mode')}
          hint={t('settings.notifications.discreet.hint', 'Every notification reads "DripLove · You have a new notification".')}
          checked={prefs.discreet === true}
          onChange={(next) => void onToggle('discreet', next)}
          flush
        />

        {/* On this device */}
        <SubHeading>{t('settings.notifications.onThisDevice', 'On this device')}</SubHeading>
        <DeviceFeelRows flush />

        {/* Always on: information, not a choice (the account essentials the server never lets a member switch off) */}
        <SubHeading>{t('settings.notifications.alwaysOn', 'Always on')}</SubHeading>
        <AlwaysOnRow />

        {/* The seven promises every notification keeps */}
        <SubHeading
          action={
            onShowPromises ? (
              <button
                type="button"
                onClick={onShowPromises}
                className="relative -mr-2 -my-1.5 h-11 min-h-0 shrink-0 whitespace-nowrap rounded-md px-2 text-xs font-semibold text-pink-300 transition-opacity after:absolute after:-inset-1.5 after:content-[''] hover:text-pink-200 active:opacity-70"
              >
                {t('settings.notifications.readPromises', 'Read more')}
              </button>
            ) : null
          }
        >
          {t('settings.notifications.promisesHeading', 'Our promises')}
        </SubHeading>
        <NotificationPromises />
      </div>
    </div>
  );
};

/**
 * Profile > Account > Notifications - ONE place for everything the app can tell a member about, and how it tells them.
 * It is an item of Account (right under the rating): one card in the Account card style, whose header row (bell, title, how many are on, chevron) is all that shows, closed
 * until the member taps it. The header already shows the state ("6 of 8 on") so nothing needs opening to see it, and it
 * costs nothing: it only reads this phone's copy of the choices (no network). The rows, and any talking to the server,
 * only exist once the section is open. The choices work on the phone alone and sync to the server whenever it can take
 * them (services/notificationPrefs.ts).
 */
const NotificationSettings = ({
  userId,
  className = '',
  defaultOpen = false,
  onShowPromises,
}: {
  userId?: string;
  className?: string;
  defaultOpen?: boolean;
  /** Opens the full "Our notification promises" page (Account passes it; the card shows its "Read more" only when given). */
  onShowPromises?: () => void;
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = useId();
  const snap = useSyncExternalStore(subscribeNotificationPrefs, getNotificationPrefsSnapshot, getNotificationPrefsSnapshot);

  // The summary needs the member's choices (a synchronous read of this phone's copy): bind them, nothing more.
  useEffect(() => {
    if (userId) bindNotificationPrefsUser(userId);
  }, [userId]);

  const prefs = snap.prefs ?? initialNotificationPrefs(userId);
  const on = enabledCount(prefs);
  const total = NOTIFICATION_KEYS.length;

  return (
    <section id="section-notifications" className={`${ACCOUNT_CARD} ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
      >
        <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-pink-500/15 text-pink-300">
          <Bell className="h-3.5 w-3.5" strokeWidth={2.1} />
        </span>
        <span className="min-w-0 flex-1 text-[15px] font-semibold leading-tight text-white/90">{t('settings.notifications.title', 'Notifications')}</span>
        <span
          className="shrink-0 whitespace-nowrap rounded-full bg-pink-500/15 px-2 py-0.5 text-[11px] font-semibold leading-none text-pink-200"
          aria-label={t('settings.notifications.statusLabel', '{{on}} of {{total}} notifications on', { on, total })}
          aria-live="polite"
        >
          {t('settings.notifications.status', '{{on}} of {{total}} on', { on, total })}
        </span>
        <ChevronDown className={`h-5 w-5 shrink-0 text-white/70 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div id={bodyId} className="border-t border-white/10 px-3 pb-1 pt-1.5">
          <NotificationRows userId={userId} onShowPromises={onShowPromises} />
        </div>
      )}
    </section>
  );
};

export default NotificationSettings;
