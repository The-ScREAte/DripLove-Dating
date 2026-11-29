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
  /** file in public/onboarding, or null for the one example that is drawn in CSS */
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
    caption: 'Clear face, good light',
    alt: 'A woman smiling at the camera in soft daylight, her face easy to see',
  },
  {
    id: 'natural-smile',
    image: 'do-natural-smile.webp',
    captionKey: 'onboarding.guide.good.naturalSmile',
    caption: 'Just you, relaxed and smiling',
    alt: 'A man on his own, laughing naturally outdoors',
  },
  {
    id: 'full-length',
    image: 'do-full-length.webp',
    captionKey: 'onboarding.guide.good.fullLength',
    caption: 'A full-length photo as your second',
    alt: 'A woman standing on a street, shown from head to toe',
  },
  {
    id: 'activity',
    image: 'do-activity.webp',
    captionKey: 'onboarding.guide.good.activity',
    caption: 'Doing something you love',
    alt: 'A man cooking at home and smiling at the camera',
  },
];

export const AVOID_EXAMPLES: PhotoExample[] = [
  {
    id: 'hidden-face',
    image: 'dont-hidden-face.webp',
    captionKey: 'onboarding.guide.avoid.hiddenFace',
    caption: 'Sunglasses or a hidden face',
    alt: 'A man whose face is hidden by dark sunglasses and a cap',
  },
  {
    id: 'group',
    image: 'dont-group.webp',
    captionKey: 'onboarding.guide.avoid.group',
    caption: 'Group shots. Which one is you?',
    alt: 'Five friends standing together, none of them standing out',
  },
  {
    id: 'filter',
    image: 'dont-filter.webp',
    captionKey: 'onboarding.guide.avoid.filter',
    caption: 'Heavy filters',
    alt: 'A selfie covered by a puppy-ears filter and sparkles',
  },
  {
    id: 'dark',
    image: 'dont-dark.webp',
    captionKey: 'onboarding.guide.avoid.dark',
    caption: 'Too dark or blurry',
    alt: 'A dark, blurry photo where the face is hard to see',
  },
  {
    id: 'screenshot',
    image: null,
    captionKey: 'onboarding.guide.avoid.screenshot',
    caption: 'Screenshots and memes',
    alt: 'A phone screenshot of a meme instead of a photo',
  },
];

/** Never allowed - these are removed. Words only: no picture needed, and none wanted. */
export const NEVER_ALLOWED: { id: string; key: string; text: string }[] = [
  { id: 'nudity', key: 'onboarding.guide.never.nudity', text: 'Nudity or sexual photos' },
  { id: 'children', key: 'onboarding.guide.never.children', text: 'Children on their own' },
  { id: 'someone-else', key: 'onboarding.guide.never.someoneElse', text: "Someone else's photos" },
];

/** The three faces shown as a small preview on the photo step itself. */
export const PEEK_EXAMPLES: PhotoExample[] = GOOD_EXAMPLES.slice(0, 3);

export const exampleSrc = (example: PhotoExample): string | null =>
  example.image ? `${PHOTO_GUIDE_DIR}/${example.image}` : null;

/* ---- "shown once, gently, before the first upload" ---- */

export const PHOTO_GUIDE_SEEN_KEY = 'dl_photo_guide_seen_v1';

type SeenStore = Pick<Storage, 'getItem' | 'setItem'>;

const defaultStore = (): SeenStore | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
};

/** Has this person already been shown the guide on this device? Storage trouble counts as "yes":
 *  the guide must never get in the way twice just because storage is unavailable. */
export function hasSeenPhotoGuide(store: SeenStore | null = defaultStore()): boolean {
  if (!store) return true;
  try {
    return store.getItem(PHOTO_GUIDE_SEEN_KEY) === '1';
  } catch {
    return true;
  }
}

export function markPhotoGuideSeen(store: SeenStore | null = defaultStore()): void {
  try {
    store?.setItem(PHOTO_GUIDE_SEEN_KEY, '1');
  } catch {
    /* nothing to remember it in - hasSeenPhotoGuide then answers "yes" anyway */
  }
}

/**
 * Should tapping "Add photos" open the guide first? Only the very first time, and only while the
 * person has no photos yet (someone who already has photos - a pre-filled email picture, a resumed
 * profile - goes straight to the picker).
 */
export function shouldOfferGuideFirst(photoCount: number, store: SeenStore | null = defaultStore()): boolean {
  return photoCount === 0 && !hasSeenPhotoGuide(store);
}
