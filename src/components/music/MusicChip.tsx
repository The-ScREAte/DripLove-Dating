import React from 'react';
import { ExternalLink, Music2, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getMusicProvider, isOpenableLink, linkHostLabel } from '@/utils/musicLink';
import { openExternalLink } from '@/utils/openExternalLink';
import EqualizerBars from '@/components/discover/EqualizerBars';
import { useMusicPlayer } from './useMusicPlayer';
import { pressHandlers } from './press';
import './music.css';

interface MusicChipProps {
  /** A share link the player can play (see isPlayableMusicLink). */
  link: string;
  /** "Burna Boy - Last Last". Empty -> "Play their song". */
  label?: string;
  /**
   * 'pill' = the compact glass chip on a photo caption / profile header (32px, 36px at size 'md').
   * 'row'  = the wide labelled row in the expanded details (a title, "Spotify - Tap to play", a play button).
   */
  variant?: 'pill' | 'row';
  size?: 'sm' | 'md';
  /** The viewer likes music too: a brighter ring. */
  shared?: boolean;
  /** 'row' only: the second line (their top artists...). Default: "{provider} - tap to play". */
  subtitle?: string;
  className?: string;
  /** -1 while the chip is folded away (details open) so the keyboard cannot land on something invisible. */
  tabIndex?: number;
}

/**
 * The control that plays someone's music in-app. ONE look on every surface: a pink-gradient orb with the equalizer
 * glyph, the label and a play triangle. Always visible when the person has a playable link; tapping opens the shared
 * MusicPlayerSheet. Press feedback starts at touch-down and the hit area is at least 44px.
 */
export const MusicChip: React.FC<MusicChipProps> = ({ link, label, variant = 'pill', size = 'sm', shared = false, subtitle, className, tabIndex }) => {
  const { t } = useTranslation();
  const { show, sheet } = useMusicPlayer(link, label?.trim() || undefined);
  const provider = getMusicProvider(link);
  const title = label?.trim() || t('music.playTheirSong', 'Play their song');
  const providerName = provider?.name;
  const aria = providerName
    ? t('music.playOn', { defaultValue: 'Play {{label}} on {{provider}}', label: title, provider: providerName })
    : t('music.play', { defaultValue: 'Play {{label}}', label: title });

  const onClick = (e: React.MouseEvent) => {
    // The chip sits on a swipeable card whose tap turns the photo: this tap is for the music only.
    e.stopPropagation();
    show();
  };

  if (variant === 'row') {
    return (
      <>
        <button
          type="button"
          className={`dl-music-row dl-focus${className ? ` ${className}` : ''}`}
          aria-label={aria}
          aria-haspopup="dialog"
          data-shared={shared || undefined}
          tabIndex={tabIndex}
          onClick={onClick}
          {...pressHandlers}
        >
          <span className="dl-music-orb" aria-hidden="true">
            <EqualizerBars tone="white" className="h-4" />
          </span>
          <span className="dl-music-row__text">
            <span className="dl-music-row__title block">
              {title}
            </span>
            <span className="dl-music-row__sub block">
              {subtitle
                ? providerName
                  ? `${providerName} · ${subtitle}`
                  : subtitle
                : providerName
                  ? t('music.tapToPlayOn', { defaultValue: '{{provider}} - tap to play', provider: providerName })
                  : t('music.tapToPlay', 'Tap to play')}
            </span>
          </span>
          <span className="dl-music-play" aria-hidden="true">
            <Play />
          </span>
        </button>
        {sheet}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        className={`dl-music-chip dl-hit dl-focus${className ? ` ${className}` : ''}`}
        data-size={size}
        data-shared={shared || undefined}
        aria-label={aria}
        aria-haspopup="dialog"
        tabIndex={tabIndex}
        onClick={onClick}
        {...pressHandlers}
      >
        <span className="dl-music-orb" aria-hidden="true">
          <EqualizerBars tone="white" />
        </span>
        <span className="dl-music-label" dir="auto">
          {title}
        </span>
        <span className="dl-music-play" aria-hidden="true">
          <Play />
        </span>
      </button>
      {sheet}
    </>
  );
};

interface MusicInfoChipProps {
  /** What we know: "Burna Boy · Tems", "Afrobeats · Amapiano", or just "Music". */
  text: string;
  shared?: boolean;
  className?: string;
}

/**
 * Their music, when all we know is the names (no link to play): a highlight chip with a music glyph. Deliberately not a
 * button - no play triangle, no gradient orb, no pressed state - so it never promises something it cannot do.
 */
export const MusicInfoChip: React.FC<MusicInfoChipProps> = ({ text, shared = false, className }) => {
  const { t } = useTranslation();
  return (
    <span
      className={`dl-chip ${shared ? 'dl-chip-shared ' : ''}dl-music-info rounded-full px-2.5 py-0.5 text-[clamp(9px,2.8vw,12px)] font-medium text-white/95${className ? ` ${className}` : ''}`}
      data-music-info=""
    >
      <Music2 aria-hidden="true" />
      {shared ? <span className="sr-only">{t('discover.caption.youBothLike', 'You both like')} </span> : null}
      <span dir="auto">{text}</span>
    </span>
  );
};

interface MusicOpenLinkProps {
  link: string;
  className?: string;
}

/**
 * A link the player cannot play (a Boomplay page, a movie trailer): a small, honest "Open link" that leaves the app,
 * never the music chip. Renders nothing for a link that is not a well-formed https URL.
 */
export const MusicOpenLink: React.FC<MusicOpenLinkProps> = ({ link, className }) => {
  const { t } = useTranslation();
  if (!isOpenableLink(link)) return null;
  const provider = getMusicProvider(link);
  const text = provider
    ? t('music.openIn', { defaultValue: 'Open in {{provider}}', provider: provider.name })
    : t('music.openLink', 'Open link');
  const host = linkHostLabel(link);
  return (
    <button
      type="button"
      className={`dl-music-open dl-hit dl-focus${className ? ` ${className}` : ''}`}
      title={host || undefined}
      aria-label={host && !provider ? `${text} (${host})` : text}
      onClick={(e) => {
        e.stopPropagation();
        void openExternalLink(link);
      }}
      {...pressHandlers}
    >
      {text}
      <ExternalLink aria-hidden="true" />
    </button>
  );
};

export default MusicChip;
