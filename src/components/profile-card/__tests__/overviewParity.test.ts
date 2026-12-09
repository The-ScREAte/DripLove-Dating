import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as lucide from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PotentialMatch } from '@/types';
import { findFavoriteWithLink, type FavoriteEntry } from '@/constants/favorites';
import { INTEREST_ICONS, MAX_PINNED_SHARED_INTERESTS } from '@/constants/interestIcons';
import { setViewerVibe } from '@/utils/viewerVibe';
import { getPreviewHighlights } from '../../discover/MatchCardHelpers';
import { buildCaptionModel } from '../captionModel';

/**
 * THE BUG THIS GUARDS: on Circle a card's overview showed three small icons (music note, book, camera) - the interests you
 * and that person BOTH picked - but the opened profile showed no music at all, because its caption chips came from a
 * different, shuffled source. The overview and the opened profile must never disagree about what you both like.
 *
 * The overview's rule is CirclePage.getCompatibility: the person's interests that the viewer also picked and that have an
 * icon, in the person's order, first three shown. It is copied below as the reference; the opened profile (Circle deck,
 * Discover / DripCheck, Liked Me) builds its caption from getPreviewHighlights + buildCaptionModel.
 */
const overviewBadges = (viewer: string[] | undefined, other: string[] | undefined): string[] => {
  const mine = new Set(viewer || []);
  const shared = (other || []).filter((i) => mine.has(i));
  const withIcon: string[] = [];
  shared.forEach((i) => {
    if (INTEREST_ICONS[i]) withIcon.push(i);
  });
  return withIcon.slice(0, 3);
};

const person = (interests: string[], favorites: FavoriteEntry[] = []): PotentialMatch =>
  ({
    id: 'p1',
    first_name: 'Goddy',
    last_name: 'M',
    bio: 'I like long walks',
    interests,
    favorites,
    occupation: 'Designer',
    education_level: 'some_college',
    languages: ['English'],
    drinking: 'socially',
    introvert_extrovert: 80,
    images: [],
  }) as unknown as PotentialMatch;

/** What the opened profile shows for the viewer on one photo: chips, the shared ones, and the music chip. */
const opened = (p: PotentialMatch, viewer: string[], photo: number) => {
  const highlights = getPreviewHighlights(p, photo, viewer);
  const model = buildCaptionModel({ highlights, musicHighlight: findFavoriteWithLink(p.favorites as FavoriteEntry[]), viewerInterests: viewer });
  return { highlights, model };
};

const CASES: Array<{ name: string; viewer: string[]; other: string[]; favorites?: FavoriteEntry[] }> = [
  { name: 'the screenshot: music, book, camera', viewer: ['Music', 'Reading', 'Photography', 'Travel'], other: ['Music', 'Reading', 'Photography', 'Movies', 'Cooking'] },
  { name: 'music is the only thing in common', viewer: ['Music', 'Chess'], other: ['Cooking', 'Music', 'Gaming'] },
  { name: 'music in the middle of the person\'s list', viewer: ['Reading', 'Music', 'Travel'], other: ['Travel', 'Music', 'Reading', 'Art'] },
  { name: 'more than three in common (only three badges)', viewer: ['Travel', 'Music', 'Reading', 'Photography', 'Movies'], other: ['Movies', 'Photography', 'Reading', 'Music', 'Travel'] },
  { name: 'music is the fourth in common (no music badge on the card)', viewer: ['Travel', 'Movies', 'Reading', 'Music'], other: ['Travel', 'Movies', 'Reading', 'Music', 'Art'] },
  { name: 'in common but without an icon', viewer: ['Chess', 'Origami'], other: ['Chess', 'Origami', 'Music'] },
  { name: 'nothing in common', viewer: ['Gaming'], other: ['Music', 'Reading'] },
  { name: 'the viewer has no interests', viewer: [], other: ['Music', 'Reading'] },
  { name: 'the person has no interests', viewer: ['Music'], other: [] },
  { name: 'shared music + a playable song', viewer: ['Music', 'Travel'], other: ['Music', 'Travel', 'Art'], favorites: [{ category: 'Music', detail: 'Burna Boy', link: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' }] },
  { name: 'shared music + artists but no link', viewer: ['Music'], other: ['Music', 'Art'], favorites: [{ category: 'Music', detail: 'Tems', topArtists: ['Wizkid'] }] },
];

afterEach(() => setViewerVibe(null));

describe('the opened profile keeps the promise the overview card made', () => {
  for (const c of CASES) {
    describe(c.name, () => {
      const p = person(c.other, c.favorites);
      const badges = overviewBadges(c.viewer, c.other);

      it('the badges lead every page of the opened caption, in the same order', () => {
        for (let photo = 0; photo < 12; photo++) {
          const { highlights } = opened(p, c.viewer, photo);
          expect(highlights.slice(0, badges.length), `photo ${photo}`).toEqual(badges);
          // and nothing ELSE is pinned: no extra promise the overview did not make
          expect(highlights.slice(badges.length).filter((h) => c.viewer.includes(h) && badges.includes(h))).toEqual([]);
        }
      });

      it('every badge is visible on every photo - as a marked chip among the first three, or as the music chip', () => {
        for (let photo = 0; photo < 12; photo++) {
          const { model } = opened(p, c.viewer, photo);
          badges.forEach((label) => {
            if (label === 'Music') {
              expect(model.music, `photo ${photo}: music chip`).not.toBeNull();
              expect(model.music?.shared, `photo ${photo}: music chip is marked shared`).toBe(true);
            } else {
              const at = model.chips.findIndex((chip) => chip.label === label);
              expect(at, `photo ${photo}: ${label} shown`).toBeGreaterThanOrEqual(0);
              expect(at, `photo ${photo}: ${label} survives narrow phones`).toBeLessThan(3);
              expect(model.chips[at].shared).toBe(true);
            }
          });
        }
      });

      it('the bio page (it shows the bio instead of the chips) still shows what you both like', () => {
        for (let photo = 0; photo < 12; photo++) {
          const { model } = opened(p, c.viewer, photo);
          const stillVisible = [...model.sharedChips.map((chip) => chip.label), ...(model.music?.shared ? ['Music'] : [])];
          badges.forEach((label) => expect(stillVisible, `photo ${photo}`).toContain(label));
        }
      });

      it('music is on the opened profile exactly when the card advertised it (a link or artists add more, never less)', () => {
        const advertised = badges.includes('Music');
        for (let photo = 0; photo < 12; photo++) {
          const { model } = opened(p, c.viewer, photo);
          if (advertised) expect(model.music).not.toBeNull();
        }
      });
    });
  }

  it('the music chip is a PLAY chip when they shared a song, an info chip when all we know is that they like music', () => {
    const song = opened(person(['Music', 'Art'], [{ category: 'Music', link: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT' }]), ['Music'], 3);
    expect(song.model.music?.kind).toBe('play');
    const plain = opened(person(['Music', 'Art']), ['Music'], 3);
    expect(plain.model.music).toEqual({ kind: 'info', names: [], genres: [], shared: true });
  });

  it('reads the viewer from the store MainApp fills - the same profile row the Circle overview uses', () => {
    const p = person(['Music', 'Reading', 'Photography', 'Movies']);
    const viewer = ['Reading', 'Photography', 'Music'];
    setViewerVibe({ id: 'me', interests: viewer, favorites: [] });
    for (let photo = 0; photo < 6; photo++) {
      expect(getPreviewHighlights(p, photo).slice(0, 3)).toEqual(overviewBadges(viewer, p.interests as string[]));
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Tripwires on the other files: the guarantee only holds while they keep using the same source.
// ---------------------------------------------------------------------------------------------------------------

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

describe('the overview card and the opened profile stay on the same data source', () => {
  const circle = read('../../CirclePage.tsx');

  it('the overview draws its icons from the shared map (or an identical copy of it)', () => {
    if (/from ['"]@\/constants\/interestIcons['"]/.test(circle)) {
      expect(circle, 'CirclePage must not keep a second INTEREST_ICONS once it imports the shared one').not.toMatch(/const INTEREST_ICONS\b/);
      return;
    }
    const local = circle.match(/const INTEREST_ICONS[^=]*=\s*\{([\s\S]*?)\n\};/);
    expect(local, 'CirclePage defines no INTEREST_ICONS and does not import constants/interestIcons').not.toBeNull();
    const pairs = [...local![1].matchAll(/^\s*([A-Za-z]+):\s*([A-Za-z0-9]+),?\s*$/gm)].map((m) => [m[1], m[2]] as const);
    expect(pairs.map(([key]) => key).sort()).toEqual(Object.keys(INTEREST_ICONS).sort());
    for (const [key, icon] of pairs) {
      expect((lucide as unknown as Record<string, unknown>)[icon], `${key} -> ${icon}`).toBe(INTEREST_ICONS[key]);
    }
  });

  it('the overview shows as many badges as the opened profile pins', () => {
    const counts = [...circle.matchAll(/interestIcons\.slice\(0,\s*(\d+)\)/g)].map((m) => Number(m[1]));
    expect(counts.length, 'CirclePage no longer slices its interestIcons - update the pinned count with it').toBeGreaterThan(0);
    for (const n of counts) expect(n).toBe(MAX_PINNED_SHARED_INTERESTS);
  });

  it('the overview picks the shared interests the way the opened profile does (viewer set membership on raw strings, person order)', () => {
    if (/from ['"]@\/constants\/interestIcons['"]/.test(circle)) return; // it uses the shared selection itself
    expect(circle).toMatch(/const myInterests = new Set\(me\.interests \|\| \[\]\)/);
    expect(circle).toMatch(/\(other\.interests \|\| \[\]\)\.filter\(\(i\) => myInterests\.has\(i\)\)/);
  });

  it.each([
    ['Discover / DripCheck', '../../discover/MatchCard.tsx'],
    ['Liked Me', '../../LikedMePage.tsx'],
    ['the Circle deck (profile preview)', '../../profile/ProfilePreviewModal.tsx'],
  ])('%s builds its caption from the shared helpers', (_name, file) => {
    const source = read(file);
    expect(source).toMatch(/getPreviewHighlights\(/);
    expect(source).toMatch(/findFavoriteWithLink\(/);
    expect(source).toMatch(/<ProfileCaption/);
    expect(source).toMatch(/musicHighlight=\{musicHighlight\}/);
  });
});
