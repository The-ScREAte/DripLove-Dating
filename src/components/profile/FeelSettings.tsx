import React, { useId, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Volume2, VolumeX, Vibrate } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { haptic, playSfxFromTap, hapticsEnabled, setHapticsEnabled, soundEnabled, setSoundEnabled, subscribeFeelPrefs } from '@/lib/feel';

/** The pink-on / white-20-off colours, at a compact size: track 36x20, thumb 16, travel 16 (the track has a 2px border each side). */
const COMPACT_SWITCH =
  'h-5 w-9 shrink-0 [&>span]:h-4 [&>span]:w-4 data-[state=checked]:[&>span]:translate-x-4 data-[state=checked]:bg-pink-500 data-[state=unchecked]:bg-white/20';

export interface FeelRowProps {
  icon: React.ReactNode;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  divider?: boolean;
  /** The switch cannot be turned off right now (only the minimum is left on). `lockNoteId` is the line that says why. */
  locked?: boolean;
  lockNoteId?: string;
  /** No side padding: the row already sits inside a section whose body has its own (the Notifications section). */
  flush?: boolean;
}

/** One switch row. The whole row is the tap target, not just the small switch; at least 44px tall. */
export const FeelRow = ({ icon, title, hint, checked, onChange, divider, locked, lockNoteId, flush }: FeelRowProps) => {
  const id = useId();
  return (
    <label
      htmlFor={`${id}-switch`}
      className={`flex min-h-[44px] select-none items-center justify-between gap-3 ${flush ? 'px-0' : 'px-3.5'} py-2 ${locked ? 'cursor-not-allowed' : 'cursor-pointer'} ${divider ? 'border-t border-white/10' : ''}`}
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
        // A compact switch (36x20, thumb 16): the shared Switch is untouched, only this card shrinks it. The tap target is
        // still the whole row (44px+), so a smaller control is no harder to hit.
        className={COMPACT_SWITCH}
      />
    </label>
  );
};

const feelIconClass = 'h-4 w-4 shrink-0 text-pink-400';

/**
 * The two per-device switches for the app's felt layer - little sounds (match, messages) and touch feedback (vibration).
 * Both default to on. The values live in the feel library (per device, not per account); these rows only read and write
 * them, and stay in step if anything else changes them. They render INSIDE the Notifications card (profile/
 * NotificationSettings.tsx), under "On this device" - there is no separate card for them any more.
 */
export const DeviceFeelRows = ({ divider = false, flush = false }: { divider?: boolean; flush?: boolean }) => {
  const { t } = useTranslation();
  const sound = useSyncExternalStore(subscribeFeelPrefs, soundEnabled, soundEnabled);
  const touch = useSyncExternalStore(subscribeFeelPrefs, hapticsEnabled, hapticsEnabled);

  const onSound = (on: boolean) => {
    setSoundEnabled(on);
    if (on) playSfxFromTap('pop'); // a small taste of what was just switched on (starts the engine if sound was off at launch)
    haptic('select'); // (only if Touch feedback is on)
  };
  const onTouch = (on: boolean) => {
    setHapticsEnabled(on);
    if (on) haptic('medium');
  };

  return (
    <>
      <FeelRow
        icon={sound ? <Volume2 className={feelIconClass} aria-hidden="true" /> : <VolumeX className={feelIconClass} aria-hidden="true" />}
        title={t('settings.sounds', 'Sounds')}
        hint={t('settings.soundsHint', 'Little sounds for matches and messages.')}
        checked={sound}
        onChange={onSound}
        divider={divider}
        flush={flush}
      />
      <FeelRow
        icon={<Vibrate className={feelIconClass} aria-hidden="true" />}
        title={t('settings.touchFeedback', 'Touch feedback')}
        hint={t('settings.touchFeedbackHint', 'A soft buzz when you match, like and send.')}
        checked={touch}
        onChange={onTouch}
        divider
        flush={flush}
      />
    </>
  );
};
