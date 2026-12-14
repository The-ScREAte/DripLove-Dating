import React, { useId, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Volume2, VolumeX, Vibrate } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { haptic, playSfxFromTap, hapticsEnabled, setHapticsEnabled, soundEnabled, setSoundEnabled, subscribeFeelPrefs } from '@/lib/feel';

/**
 * A compact switch: track 28x16, thumb 12 and WHITE (the shared Switch's thumb takes the theme background, which is dark
 * navy and looks heavy on the pink track), travel 12. Pink when on, white/20 when off. NOTE the two colours are written as
 * arbitrary values on purpose: index.css remaps every `bg-white` / `bg-white/NN` utility (variants included) to the app's
 * light-pink tint with !important, which would turn a `bg-white` thumb into pale pink and the off track into pink-grey. The shared Switch is untouched: only
 * this card shrinks it. The tap target is still the whole row (44px+), so a smaller control is no harder to hit.
 * (The track has a 2px transparent border each side: inner 24x12, so the 12px thumb fills it exactly and travels 12px.)
 */
export const COMPACT_SWITCH =
  'h-4 w-7 shrink-0 [&>span]:h-3 [&>span]:w-3 [&>span]:bg-[#fff] [&>span]:shadow-sm data-[state=checked]:[&>span]:translate-x-3 data-[state=checked]:bg-pink-500 data-[state=unchecked]:bg-[rgba(255,255,255,0.2)]';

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
      className={`flex min-h-[44px] select-none items-center justify-between gap-3 ${flush ? 'px-0' : 'px-3.5'} py-1.5 ${locked ? 'cursor-not-allowed' : 'cursor-pointer'} ${divider ? 'border-t border-white/10' : ''}`}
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
        hint={t('settings.soundsHint', 'Little sounds in the app.')}
        checked={sound}
        onChange={onSound}
        divider={divider}
        flush={flush}
      />
      <FeelRow
        icon={<Vibrate className={feelIconClass} aria-hidden="true" />}
        title={t('settings.touchFeedback', 'Touch feedback')}
        hint={t('settings.touchFeedbackHint', 'A soft buzz when you match.')}
        checked={touch}
        onChange={onTouch}
        divider
        flush={flush}
      />
    </>
  );
};
