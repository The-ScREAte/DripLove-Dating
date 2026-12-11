/**
 * Five tappable stars. A radiogroup: each star is a 44px radio (the star inside is smaller), arrow keys move between them and
 * Enter / Space / a tap commits. Press and hover preview the fill. Works controlled (`value`) or on its own, makes no network
 * calls, ticks the Touch-feedback haptic on a commit, and sits still for reduced motion (see rating.css).
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Star } from 'lucide-react';
import { haptic } from '@/lib/feel';
import { STAR_COUNT, starKeyTarget } from './starKeyboard';
import './rating.css';

const SIZES = {
  md: { button: 'h-11 w-11', icon: 'h-7 w-7' },
  lg: { button: 'h-12 w-12', icon: 'h-9 w-9' },
} as const;

export interface StarRatingProps {
  /** Controlled value, 0 for none. Omit to let the component hold it. */
  value?: number;
  defaultValue?: number;
  /** The person committed a rating (tap, Enter or Space). */
  onSelect?: (stars: number) => void;
  disabled?: boolean;
  size?: keyof typeof SIZES;
  className?: string;
  'aria-label'?: string;
}

const StarRating = ({ value, defaultValue = 0, onSelect, disabled = false, size = 'md', className = '', 'aria-label': ariaLabel }: StarRatingProps) => {
  const { t } = useTranslation();
  const [inner, setInner] = useState(defaultValue);
  const selected = value ?? inner;
  const [preview, setPreview] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const shown = preview || selected;
  // Roving tabindex: one tab stop - the chosen star, else the first.
  const tabStop = active ?? (selected > 0 ? selected - 1 : 0);
  const { button, icon } = SIZES[size];

  const label = (n: number) => (n === 1 ? t('rating.starOne', '1 star') : t('rating.starMany', { n, defaultValue: '{{n}} stars' }));

  const commit = (n: number) => {
    if (disabled) return;
    setInner(n);
    setPreview(0);
    haptic('select');
    onSelect?.(n);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const rtl = typeof document !== 'undefined' && document.documentElement.dir === 'rtl';
    const target = starKeyTarget(e.key, index, rtl);
    if (target === null) return;
    e.preventDefault();
    setActive(target);
    setPreview(target + 1);
    refs.current[target]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel ?? t('rating.starsGroup', 'Rate DripLove')}
      aria-disabled={disabled || undefined}
      className={`inline-flex items-center ${className}`}
      onPointerLeave={() => setPreview(0)}
      // Moving focus from one star to another (arrow keys, a press) must not wipe the preview: only leaving the group does.
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPreview(0);
      }}
    >
      {Array.from({ length: STAR_COUNT }, (_, i) => {
        const n = i + 1;
        const on = n <= shown;
        return (
          <button
            key={n}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={selected === n}
            aria-label={label(n)}
            tabIndex={i === tabStop ? 0 : -1}
            disabled={disabled}
            data-on={on}
            data-picked={selected >= n ? 'true' : undefined}
            style={{ ['--i' as string]: i }}
            className={`dl-star-btn ${button}`}
            onClick={() => commit(n)}
            onKeyDown={(e) => onKeyDown(e, i)}
            onPointerEnter={() => !disabled && setPreview(n)}
            onPointerDown={() => !disabled && setPreview(n)}
            onFocus={() => setActive(i)}
          >
            <Star className={`${icon} ${on ? 'fill-yellow-400 text-yellow-400' : 'fill-transparent text-white/35'}`} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
};

export default StarRating;
