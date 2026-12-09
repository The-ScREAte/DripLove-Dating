import {
  BookOpen,
  Camera,
  ChefHat,
  Clapperboard,
  Compass,
  Cpu,
  Disc3,
  Dumbbell,
  Gamepad2,
  Laugh,
  Mountain,
  Music,
  Palette,
  PawPrint,
  Plane,
  Shirt,
  Trees,
  Trophy,
  UtensilsCrossed,
  Waves,
  type LucideIcon,
} from 'lucide-react';

// One icon per interest tag (see src/constants/formData.ts) - shown as the
// shared-thing badge on a card instead of spelling the interest out as text.
// (Copied from CirclePage, whose overview cards draw their "you both like" badges from the same map.)
export const INTEREST_ICONS: Record<string, LucideIcon> = {
  Travel: Plane,
  Music: Music,
  Movies: Clapperboard,
  Sports: Trophy,
  Reading: BookOpen,
  Cooking: ChefHat,
  Photography: Camera,
  Dancing: Disc3,
  Gaming: Gamepad2,
  Art: Palette,
  Fitness: Dumbbell,
  Nature: Trees,
  Technology: Cpu,
  Fashion: Shirt,
  Food: UtensilsCrossed,
  Animals: PawPrint,
  Adventure: Compass,
  Comedy: Laugh,
  Beach: Waves,
  Mountains: Mountain,
};

/** The icon for an interest tag, or undefined (own keys only, so "constructor" never resolves to a function). */
export const interestIconFor = (label: string): LucideIcon | undefined =>
  Object.prototype.hasOwnProperty.call(INTEREST_ICONS, label) ? INTEREST_ICONS[label] : undefined;

/** The overview cards show at most this many "you both like" badges; the opened profile pins the same ones. */
export const MAX_PINNED_SHARED_INTERESTS = 3;

const stringList = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : []);

/**
 * The person's interests that the viewer ALSO picked and that have an icon, in the order of the person's own list - the
 * exact selection behind the overview card's badges (CirclePage getCompatibility: Set membership on the raw strings).
 */
export const sharedInterestsWithIcon = (personInterests: unknown, viewerInterests: unknown): string[] => {
  const mine = new Set(stringList(viewerInterests));
  if (mine.size === 0) return [];
  const out: string[] = [];
  for (const interest of stringList(personInterests)) {
    if (mine.has(interest) && interestIconFor(interest) && !out.includes(interest)) out.push(interest);
  }
  return out;
};

/** The shared interests an opened profile keeps in front of the viewer on EVERY page: the first three badges. */
export const pinnedSharedInterests = (personInterests: unknown, viewerInterests: unknown): string[] =>
  sharedInterestsWithIcon(personInterests, viewerInterests).slice(0, MAX_PINNED_SHARED_INTERESTS);
