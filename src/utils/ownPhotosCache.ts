/**
 * The signed-in person's own photo list, remembered on this device so the Profile page (header avatar, photo strip,
 * completion meter) paints instantly instead of waiting on the user_images query every time it opens.
 * The live query still runs and replaces this; it is only a head start.
 */
export type OwnPhoto = {
  id: string;
  image_url: string;
  is_approved: boolean | null;
  moderation_status: string | null;
  label?: string | null;
  caption?: string | null;
};

const key = (userId: string) => `dl_own_photos_v1:${userId}`;

export function readOwnPhotos(userId: string | null | undefined): OwnPhoto[] {
  if (!userId) return [];
  try {
    const raw = localStorage.getItem(key(userId));
    const list = raw ? (JSON.parse(raw) as OwnPhoto[]) : [];
    return Array.isArray(list) ? list.filter((p) => p && typeof p.image_url === 'string') : [];
  } catch {
    return [];
  }
}

export function writeOwnPhotos(userId: string | null | undefined, photos: OwnPhoto[]): void {
  if (!userId) return;
  try {
    localStorage.setItem(key(userId), JSON.stringify(photos));
  } catch {
    // storage full / unavailable - the live query still works
  }
}
