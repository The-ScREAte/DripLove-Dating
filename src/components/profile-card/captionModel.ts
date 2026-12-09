// What the photo caption shows under the name, decided as plain data so it is unit-tested without a DOM:
//   - the highlight chips (with the ones the viewer ALSO picked marked as "shared"),
//   - the person's music: a play chip when they shared a playable link, an informational chip when all we know is
//     their artists / genres / that they like Music.
// ProfileCaption only renders this.

import { musicChipLabel, type FavoriteEntry } from '@/constants/favorites';
import { isPlayableMusicLink } from '@/utils/musicLink';

export interface CaptionChip {
  label: string;
  /** The viewer picked this interest too ("you both like it"). */
  shared: boolean;
}

export type CaptionMusic =
  | { kind: 'play'; link: string; label: string; shared: boolean }
  | { kind: 'info'; names: string[]; genres: string[]; shared: boolean };

export interface CaptionModel {
  /** Highlight chips, pinned shared ones first (as getPreviewHighlights ordered them). */
  chips: CaptionChip[];
  /** The shared subset - what stays visible on the pages that show the bio instead of the chips. */
  sharedChips: CaptionChip[];
  music: CaptionMusic | null;
}

const MUSIC_INTEREST = 'Music';
/** The Music favorite shows in the highlight pool as "🎵 <what they typed>" (see buildHighlightPool). */
const MUSIC_FAVORITE_CHIP = /^🎵\s/;

const stringSet = (raw: unknown): Set<string> =>
  new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);

const uniq = (list: string[]): string[] => [...new Set(list)];

export const buildCaptionModel = (input: {
  highlights: readonly string[];
  musicHighlight?: FavoriteEntry | null;
  viewerInterests?: unknown;
}): CaptionModel => {
  const viewer = stringSet(input.viewerInterests);
  const highlights = uniq(input.highlights.filter((h): h is string => typeof h === 'string' && h.trim().length > 0));
  const fav = input.musicHighlight ?? null;

  // The shared Music interest is pinned to every page, so seeing it in the highlights while the viewer has it too
  // means "you both like music".
  const sharedMusicInterest = viewer.has(MUSIC_INTEREST) && highlights.includes(MUSIC_INTEREST);

  let music: CaptionMusic | null = null;
  const link = typeof fav?.link === 'string' ? fav.link.trim() : '';
  if (link && isPlayableMusicLink(link)) {
    music = { kind: 'play', link, label: musicChipLabel(fav), shared: sharedMusicInterest };
  } else {
    const names = uniq(
      [fav?.detail, ...(Array.isArray(fav?.topArtists) ? fav.topArtists : [])]
        .filter((n): n is string => typeof n === 'string')
        .map((n) => n.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    );
    const genres = Array.isArray(fav?.genres) ? fav.genres.filter((g): g is string => typeof g === 'string') : [];
    if (names.length > 0 || genres.length > 0) music = { kind: 'info', names, genres, shared: sharedMusicInterest };
    else if (sharedMusicInterest) music = { kind: 'info', names: [], genres: [], shared: true };
  }

  // The music chip already says "music": a plain Music interest chip (or the 🎵 favorite chip) next to it is noise.
  const chips: CaptionChip[] = highlights
    .filter((label) => !(music && (label === MUSIC_INTEREST || MUSIC_FAVORITE_CHIP.test(label))))
    .map((label) => ({ label, shared: viewer.has(label) }));

  return { chips, sharedChips: chips.filter((c) => c.shared), music };
};
