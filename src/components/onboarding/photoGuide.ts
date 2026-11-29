/**
 * The photo guide shown on the photo step: what a good profile photo looks like,
 * what to avoid, and what is never allowed.
 *
 * The example pictures are AI-generated people made for this guide (nobody real,
 * never a member's photo). They live in public/onboarding as small WebP files
 * (320x400, a few KB each) so they ship with the app and cost almost nothing on
 * a slow connection. Every caption still makes sense if a picture fails to load.
 */

export interface PhotoExample {
  id: string;
  /** file in public/onboarding */
  image: string | null;
  /** i18n key under onboarding.guide + the English text (also the fallback) */
  captionKey: string;
  caption: string;
  /** what the picture shows, for screen readers */
  alt: string;
}

export const PHOTO_GUIDE_DIR = '/onboarding';

export const GOOD_EXAMPLES: PhotoExample[] = [
  {
    id: 'clear-face',
    image: 'do-clear-face.webp',
    captionKey: 'onboarding.guide.good.clearFace',
    caption: 'Clear face',
    alt: 'A woman smiling at the camera in soft daylight, her face easy to see',
  },
  {
    id: 'natural-smile',
    image: 'do-natural-smile.webp',
    captionKey: 'onboarding.guide.good.naturalSmile',
    caption: 'Just you',
    alt: 'A man on his own, laughing naturally outdoors',
  },
  {
    id: 'full-length',
    image: 'do-full-length.webp',
    captionKey: 'onboarding.guide.good.fullLength',
    caption: 'Full body',
    alt: 'A woman standing on a street, shown from head to toe',
  },
];

export const AVOID_EXAMPLES: PhotoExample[] = [
  {
    id: 'hidden-face',
    image: 'dont-hidden-face.webp',
    captionKey: 'onboarding.guide.avoid.hiddenFace',
    caption: 'Hidden face',
    alt: 'A man whose face is hidden by dark sunglasses and a cap',
  },
  {
    id: 'group',
    image: 'dont-group.webp',
    captionKey: 'onboarding.guide.avoid.group',
    caption: 'Group shots',
    alt: 'Five friends standing together, none of them standing out',
  },
  {
    id: 'filter',
    image: 'dont-filter.webp',
    captionKey: 'onboarding.guide.avoid.filter',
    caption: 'Filters',
    alt: 'A selfie covered by a puppy-ears filter and sparkles',
  },
];

/** Never allowed - these are removed. One short line in the guide, no pictures. */
export const NEVER_ALLOWED: { id: string; key: string; text: string }[] = [
  { id: 'nudity', key: 'onboarding.guide.never.nudity', text: 'Nudity' },
  { id: 'children', key: 'onboarding.guide.never.children', text: 'Kids alone' },
  { id: 'someone-else', key: 'onboarding.guide.never.someoneElse', text: "Someone else's photos" },
];

/** The three faces shown as a small preview on the photo step itself. */
export const PEEK_EXAMPLES: PhotoExample[] = GOOD_EXAMPLES.slice(0, 3);

export const exampleSrc = (example: PhotoExample): string | null =>
  example.image ? `${PHOTO_GUIDE_DIR}/${example.image}` : null;

/* ---- "shown once, gently, before the first upload" ---- */

// v2: "seen" now means the person tapped Okay on the tips (v1 was set the moment the tips opened, so
// devices that only glimpsed them, or opened them while testing, never got them on their first tap).
export const PHOTO_GUIDE_SEEN_KEY = 'dl_photo_guide_seen_v2';

type SeenStore = Pick<Storage, 'getItem' | 'setItem'>;

const defaultStore = (): SeenStore | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

// If the phone can't store anything, remember it for this app session instead: the tips then show once
// per session rather than never.
let seenThisSession = false;

/** Has this person already okayed the tips on this device (or in this session)? */
export function hasSeenPhotoGuide(store: SeenStore | null = defaultStore()): boolean {
  if (seenThisSession) return true;
  if (!store) return false;
  try {
    return store.getItem(PHOTO_GUIDE_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

export function markPhotoGuideSeen(store: SeenStore | null = defaultStore()): void {
  seenThisSession = true;
  try {
    store?.setItem(PHOTO_GUIDE_SEEN_KEY, '1');
  } catch {
    /* remembered for this session only */
  }
}

/** Tests only. */
export function resetPhotoGuideSessionForTests(): void {
  seenThisSession = false;
}

/**
 * Should tapping "Add photo" open the tips first? Yes until they've tapped Okay once, as long as the person
 * hasn't picked any photos of their own yet (a pre-filled email picture doesn't count).
 */
export function shouldOfferGuideFirst(photoCount: number, store: SeenStore | null = defaultStore()): boolean {
  return photoCount === 0 && !hasSeenPhotoGuide(store);
}
