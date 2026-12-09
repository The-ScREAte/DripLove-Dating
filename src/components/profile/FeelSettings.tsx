import React, { useId, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Volume2, VolumeX, Vibrate } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { haptic, playSfxFromTap, hapticsEnabled, setHapticsEnabled, soundEnabled, setSoundEnabled, subscribeFeelPrefs } from '@/lib/feel';

interface FeelRowProps {
  icon: React.ReactNode;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  divider?: boolean;
}

/** One switch row, styled like the "Smart suggestions" row next to it. The whole row is the tap target, not just the small switch. */
const FeelRow = ({ icon, title, hint, checked, onChange, divider }: FeelRowProps) => {
  const id = useId();
  return (
    <label
      htmlFor={`${id}-switch`}
      className={`flex cursor-pointer select-none items-center justify-between gap-3 px-3.5 py-2.5 ${divider ? 'border-t border-white/10' : ''}`}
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
        onCheckedChange={onChange}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-hint`}
        className="shrink-0 data-[state=checked]:bg-pink-500 data-[state=unchecked]:bg-white/20"
      />
    </label>
  );
};

const iconClass = 'h-4 w-4 shrink-0 text-pink-400';

/**
 * Profile > Account: the two per-device switches for the app's felt layer - little sounds (match, messages) and touch
 * feedback (vibration). Both default to on. The values live in the feel library (per device, not per account); this card
 * only reads and writes them, and stays in step if anything else changes them.
 */
const FeelSettings = ({ className = '' }: { className?: string }) => {
  const { t } = useTranslation();
  const sound = useSyncExternalStore(subscribeFeelPrefs, soundEnabled, () => true);
  const touch = useSyncExternalStore(subscribeFeelPrefs, hapticsEnabled, () => true);

  const onSound = (on: boolean) => {
    setSoundEnabled(on);
    if (on) playSfxFromTap('pop'); // a small taste of what was just switched on (starts the engine if sound was off at launch)
  };
  const onTouch = (on: boolean) => {
    setHapticsEnabled(on);
    if (on) haptic('medium');
  };

  return (
    <div className={`overflow-hidden rounded-lg border border-pink-500/20 bg-black text-white ${className}`}>
      <FeelRow
        icon={sound ? <Volume2 className={iconClass} aria-hidden="true" /> : <VolumeX className={iconClass} aria-hidden="true" />}
        title={t('settings.sounds', 'Sounds')}
        hint={t('settings.soundsHint', 'Little sounds for matches and messages.')}
        checked={sound}
        onChange={onSound}
      />
      <FeelRow
        icon={<Vibrate className={iconClass} aria-hidden="true" />}
        title={t('settings.touchFeedback', 'Touch feedback')}
        hint={t('settings.touchFeedbackHint', 'A soft buzz when you match, like and send.')}
        checked={touch}
        onChange={onTouch}
        divider
      />
    </div>
  );
};

export default FeelSettings;
