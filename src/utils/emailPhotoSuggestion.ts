/**
 * The profile picture already tied to someone's email (their Google account
 * photo, or their Gravatar), offered as a ready-made first photo during
 * onboarding. It is only ever a suggestion: the person keeps, changes or
 * removes it, and it goes through exactly the same compression + moderation
 * pipeline as a photo they picked themselves.
 *
 * Privacy: only the person's own email / own auth metadata is ever used, the
 * email is never logged, and only the SHA-256 hash of it leaves the device
 * (that is how Gravatar works).
 *
 * CORS: both lh3.googleusercontent.com and www.gravatar.com answer with
 * `Access-Control-Allow-Origin: *`, so a plain fetch works on the web; in the
 * native apps CapacitorHttp routes the GET natively, so no proxy is needed.
 */

export type PhotoSuggestionSource = 'google' | 'gravatar';

export interface PhotoSuggestion {
  file: File;
  source: PhotoSuggestionSource;
}

/** Big enough for a sharp main photo; compression brings it down to the app's usual size. */
const SUGGESTION_SIZE = 1024;
/** Never let a slow image host hold anything up. */
export const SUGGESTION_TIMEOUT_MS = 4000;
/** Profile pictures are small; anything bigger than this is not one. */
const MAX_SUGGESTION_BYTES = 5 * 1024 * 1024;

// ---------------------------------------------------------------- pure helpers

/** Lower-case hex SHA-256 of a string (Web Crypto). */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Gravatar URL for an email: SHA-256 of the trimmed, lower-cased address,
 * `d=404` so "no Gravatar" is a 404 instead of a generated placeholder.
 * Null when the email is unusable.
 */
export async function gravatarUrl(email: string | null | undefined, size = SUGGESTION_SIZE): Promise<string | null> {
  const normalized = (email || '').trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return null;
  if (typeof crypto === 'undefined' || !crypto.subtle) return null;
  const hash = await sha256Hex(normalized);
  return `https://www.gravatar.com/avatar/${hash}?s=${size}&d=404`;
}

const isGoogleImageHost = (host: string) => host === 'googleusercontent.com' || host.endsWith('.googleusercontent.com');

/**
 * Turns the small Google account photo URL (which ends in a size suffix such
 * as `=s96-c`, or carries a `/s96-c/` path segment in the older format) into
 * a large version. Returns null for anything that isn't an https Google image
 * URL, or for Google's generic "no photo" default.
 */
export function upsizeGooglePhotoUrl(raw: string | null | undefined, size = SUGGESTION_SIZE): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !isGoogleImageHost(url.hostname)) return null;
  if (isGoogleDefaultAvatarUrl(url.href)) return null;
  // very old format sized with ?sz=50 - drop it, the suffix below sets the size
  url.searchParams.delete('sz');

  const href = url.href;
  // Modern: .../a/ACg8oc...=s96-c  (also =s96, =s96-c-k-no, =w96-h96-p ...)
  const eq = href.lastIndexOf('=');
  const slash = href.lastIndexOf('/');
  if (eq > slash) return `${href.slice(0, eq)}=s${size}-c`;
  // Legacy: .../AAAAAAAAAAI/AAAAAAAAAAA/xyz/s96-c/photo.jpg
  const legacy = href.replace(/\/s\d+(-c)?\/(?=[^/]+$)/, `/s${size}-c/`);
  if (legacy !== href) return legacy;
  // No size given at all.
  return `${href}=s${size}-c`;
}

/** Google's shared "no photo" image (the grey silhouette). */
export function isGoogleDefaultAvatarUrl(url: string): boolean {
  return /\/a\/default-user\b/.test(url) || /\/AAAAAAAAAAI\/AAAAAAAAAAA\/[^/]+\/s\d+(-c)?\/photo\.jpg/i.test(url);
}

/** The Google photo URL from the person's own auth metadata, if any. */
export function googlePhotoFromMetadata(meta: Record<string, unknown> | null | undefined): string | null {
  if (!meta) return null;
  for (const key of ['avatar_url', 'picture']) {
    const value = meta[key];
    const upsized = typeof value === 'string' ? upsizeGooglePhotoUrl(value) : null;
    if (upsized) return upsized;
  }
  return null;
}

/**
 * Google's auto-generated letter avatars (one initial on a flat colour) look
 * like any other account photo by URL, so they are recognised by their pixels:
 * almost the whole image is one or two flat colours. Takes RGBA pixel data
 * from a small downscaled copy. Real photos spread over many colours.
 */
export function looksLikeLetterAvatar(rgba: Uint8ClampedArray | Uint8Array): boolean {
  const counts = new Map<number, number>();
  let total = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue; // transparent corners of round avatars
    // 4 bits per channel: tolerant of JPEG noise, still separates real colours.
    const key = ((rgba[i] >> 4) << 8) | ((rgba[i + 1] >> 4) << 4) | (rgba[i + 2] >> 4);
    counts.set(key, (counts.get(key) || 0) + 1);
    total++;
  }
  if (total === 0) return true;
  const top = [...counts.values()].sort((a, b) => b - a);
  const topTwo = (top[0] || 0) + (top[1] || 0);
  return topTwo / total >= 0.85;
}

/**
 * Whether a suggestion that just arrived may go into slot 1. It never
 * replaces or pushes aside anything the person did themselves: once they've
 * added, picked or removed a photo on this step, or the suggestion was
 * already offered once, it stays out of the way.
 */
export function shouldApplySuggestion(state: { imageCount: number; userTouchedPhotos: boolean; alreadyOffered: boolean }): boolean {
  return state.imageCount === 0 && !state.userTouchedPhotos && !state.alreadyOffered;
}

/** Apple sign-in never exposes a photo (and often hides the real email). */
export function isAppleAccount(appMetadata: Record<string, unknown> | null | undefined, email?: string | null): boolean {
  if ((email || '').toLowerCase().endsWith('@privaterelay.appleid.com')) return true;
  if (!appMetadata) return false;
  const provider = appMetadata.provider;
  const providers = Array.isArray(appMetadata.providers) ? appMetadata.providers : [];
  return provider === 'apple' && !providers.includes('google');
}

// ------------------------------------------------------------------- fetching

async function fetchImageFile(url: string, name: string, signal: AbortSignal): Promise<File | null> {
  const res = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  if (!res.ok) return null;
  const blob = await res.blob();
  const type = (blob.type || res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!type.startsWith('image/') || blob.size === 0 || blob.size > MAX_SUGGESTION_BYTES) return null;
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : type === 'image/gif' ? 'gif' : 'jpg';
  return new File([blob], `${name}.${ext}`, { type });
}

/** Downscale and read pixels; null when this environment can't decode it. */
async function samplePixels(file: File): Promise<Uint8ClampedArray | null> {
  try {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 32;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, 32, 32);
      return ctx.getImageData(0, 0, 32, 32).data;
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
}

/**
 * Looks for the person's email profile picture: Google account photo first,
 * then Gravatar. Resolves to null when there is none, when Apple is the only
 * sign-in, or when nothing arrives within the timeout. Never throws.
 */
export async function findEmailPhotoSuggestion(input: {
  email: string | null | undefined;
  userMetadata?: Record<string, unknown> | null;
  appMetadata?: Record<string, unknown> | null;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<PhotoSuggestion | null> {
  if (isAppleAccount(input.appMetadata, input.email)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? SUGGESTION_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  input.signal?.addEventListener('abort', onOuterAbort);

  try {
    const googleUrl = googlePhotoFromMetadata(input.userMetadata);
    if (googleUrl) {
      try {
        const file = await fetchImageFile(googleUrl, 'google-photo', controller.signal);
        if (file) {
          const pixels = await samplePixels(file);
          if (!pixels || !looksLikeLetterAvatar(pixels)) return { file, source: 'google' };
        }
      } catch {
        /* fall through to Gravatar */
      }
    }
    if (controller.signal.aborted) return null;

    const gUrl = await gravatarUrl(input.email);
    if (!gUrl) return null;
    try {
      const file = await fetchImageFile(gUrl, 'gravatar-photo', controller.signal);
      return file ? { file, source: 'gravatar' } : null;
    } catch {
      return null;
    }
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', onOuterAbort);
  }
}
