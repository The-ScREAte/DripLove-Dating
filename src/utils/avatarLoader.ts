import { supabase } from '@/integrations/supabase/client';
import { preloadImageToBlob } from '@/utils/imageCache';
import { cacheAvatar, getCachedAvatar } from '@/cache/chatCache';
import { thumbnailUrlFor, isThumbnailKnownMissing, markThumbnailMissing } from '@/utils/photoThumbnails';

/**
 * One way to load a member's small profile picture (chat rows, the "New matches" strip), shared by every avatar:
 *  - a picture already loaded this session is returned at once (the shared avatar cache);
 *  - all the avatars that ask within the same moment are answered by ONE database query (a chat list of 100 people used to
 *    send 100 queries, one per row);
 *  - two avatars asking for the same person share one request;
 *  - the small thumbnail is fetched (a profile photo's full-size original only when a thumbnail does not exist yet), as a blob.
 * The picture chosen is the same as before: the member's first approved photo (lowest image_order).
 */

const BATCH_WINDOW_MS = 8;
const BATCH_MAX_IDS = 60;

type Resolver = (imageUrl: string | null) => void;
const waiting = new Map<string, Resolver[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const inFlight = new Map<string, Promise<string | null>>();

async function queryFirstImageUrls(ids: string[]): Promise<Map<string, string>> {
  const firstByUser = new Map<string, string>();
  try {
    const { data, error } = await supabase
      .from('user_images')
      .select('user_id, image_url, is_approved')
      .in('user_id', ids)
      .eq('is_approved', true)
      .order('image_order', { ascending: true });
    if (error || !Array.isArray(data)) return firstByUser;
    for (const row of data as Array<{ user_id: string; image_url: string }>) {
      if (row?.user_id && row.image_url && !firstByUser.has(row.user_id)) firstByUser.set(row.user_id, row.image_url); // lowest image_order first
    }
  } catch {
    // no picture this time: the avatar shows initials
  }
  return firstByUser;
}

function flush(): void {
  flushTimer = null;
  const ids = [...waiting.keys()];
  for (let i = 0; i < ids.length; i += BATCH_MAX_IDS) {
    const chunk = ids.slice(i, i + BATCH_MAX_IDS);
    const resolvers = new Map(chunk.map((id) => [id, waiting.get(id) ?? []]));
    chunk.forEach((id) => waiting.delete(id));
    void queryFirstImageUrls(chunk).then((found) => {
      for (const [id, list] of resolvers) {
        const url = found.get(id) ?? null;
        list.forEach((resolve) => resolve(url));
      }
    });
  }
}

/** The member's first approved photo URL, fetched together with every other avatar asking in the same moment. */
export function firstPhotoUrlOf(userId: string): Promise<string | null> {
  return new Promise((resolve) => {
    const list = waiting.get(userId);
    if (list) list.push(resolve);
    else waiting.set(userId, [resolve]);
    if (!flushTimer) flushTimer = setTimeout(flush, BATCH_WINDOW_MS);
  });
}

async function loadAvatarBlobUrlUncached(userId: string): Promise<string | null> {
  const imageUrl = await firstPhotoUrlOf(userId);
  if (!imageUrl) return null;

  // An avatar is tiny: fetch the photo's small thumbnail; photos uploaded before thumbnails existed fall back to the full image.
  const thumbUrl = thumbnailUrlFor(imageUrl);
  let blobUrl = '';
  if (thumbUrl && !isThumbnailKnownMissing(thumbUrl)) {
    const fromThumb = await preloadImageToBlob(thumbUrl);
    if (fromThumb.startsWith('blob:')) blobUrl = fromThumb;
    else markThumbnailMissing(thumbUrl);
  }
  if (!blobUrl) blobUrl = await preloadImageToBlob(imageUrl);
  if (!blobUrl) return null;
  cacheAvatar(userId, blobUrl);
  return blobUrl;
}

/** A blob URL for the member's small picture (cached for the session), or null when they have none. Never rejects. */
export function loadAvatarBlobUrl(userId: string): Promise<string | null> {
  if (!userId) return Promise.resolve(null);
  const cached = getCachedAvatar(userId);
  if (cached) return Promise.resolve(cached);
  const running = inFlight.get(userId);
  if (running) return running;
  const promise = loadAvatarBlobUrlUncached(userId)
    .catch(() => null)
    .finally(() => { inFlight.delete(userId); });
  inFlight.set(userId, promise);
  return promise;
}
