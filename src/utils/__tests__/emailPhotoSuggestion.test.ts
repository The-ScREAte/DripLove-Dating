import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  findEmailPhotoSuggestion,
  googlePhotoFromMetadata,
  gravatarUrl,
  isAppleAccount,
  isGoogleDefaultAvatarUrl,
  looksLikeLetterAvatar,
  sha256Hex,
  shouldApplySuggestion,
  upsizeGooglePhotoUrl,
} from '../emailPhotoSuggestion';

describe('gravatarUrl', () => {
  it('hashes the trimmed, lower-cased email with SHA-256 and asks for a 404 when there is none', async () => {
    const expected = await sha256Hex('someone@example.com');
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
    await expect(gravatarUrl('  SomeOne@Example.com ')).resolves.toBe(
      `https://www.gravatar.com/avatar/${expected}?s=1024&d=404`,
    );
  });

  it('matches the known SHA-256 of a fixed string', async () => {
    await expect(sha256Hex('abc')).resolves.toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('returns null for empty or malformed emails', async () => {
    await expect(gravatarUrl('')).resolves.toBeNull();
    await expect(gravatarUrl(null)).resolves.toBeNull();
    await expect(gravatarUrl('not-an-email')).resolves.toBeNull();
  });
});

describe('upsizeGooglePhotoUrl', () => {
  it('swaps the modern size suffix for a large one', () => {
    expect(upsizeGooglePhotoUrl('https://lh3.googleusercontent.com/a/ACg8ocJabc123=s96-c')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocJabc123=s1024-c',
    );
    expect(upsizeGooglePhotoUrl('https://lh3.googleusercontent.com/a/ACg8ocJabc123=s96')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocJabc123=s1024-c',
    );
    expect(upsizeGooglePhotoUrl('https://lh3.googleusercontent.com/a-/AOh14Gx=w96-h96-p')).toBe(
      'https://lh3.googleusercontent.com/a-/AOh14Gx=s1024-c',
    );
  });

  it('handles the legacy path-segment size and URLs without any size', () => {
    expect(upsizeGooglePhotoUrl('https://lh5.googleusercontent.com/-XdUIqdM/AAAAAAAAAAI/AAAAAAAAAAB/4252rscbv5M/s96-c/photo.jpg')).toBe(
      'https://lh5.googleusercontent.com/-XdUIqdM/AAAAAAAAAAI/AAAAAAAAAAB/4252rscbv5M/s1024-c/photo.jpg',
    );
    expect(upsizeGooglePhotoUrl('https://lh3.googleusercontent.com/a/ACg8ocJabc123')).toBe(
      'https://lh3.googleusercontent.com/a/ACg8ocJabc123=s1024-c',
    );
  });

  it('rejects non-Google hosts, plain http and junk', () => {
    expect(upsizeGooglePhotoUrl('https://evil.example.com/a/x=s96-c')).toBeNull();
    expect(upsizeGooglePhotoUrl('https://googleusercontent.com.evil.com/a/x=s96-c')).toBeNull();
    expect(upsizeGooglePhotoUrl('http://lh3.googleusercontent.com/a/x=s96-c')).toBeNull();
    expect(upsizeGooglePhotoUrl('not a url')).toBeNull();
    expect(upsizeGooglePhotoUrl(undefined)).toBeNull();
  });

  it("skips Google's generic no-photo image", () => {
    expect(isGoogleDefaultAvatarUrl('https://lh3.googleusercontent.com/a/default-user=s96-c')).toBe(true);
    expect(upsizeGooglePhotoUrl('https://lh3.googleusercontent.com/a/default-user=s96-c')).toBeNull();
    expect(upsizeGooglePhotoUrl('https://lh3.googleusercontent.com/-x/AAAAAAAAAAI/AAAAAAAAAAA/abc/s96-c/photo.jpg')).toBeNull();
  });
});

describe('googlePhotoFromMetadata', () => {
  it('prefers avatar_url, falls back to picture, ignores anything else', () => {
    expect(googlePhotoFromMetadata({ avatar_url: 'https://lh3.googleusercontent.com/a/A=s96-c' })).toBe(
      'https://lh3.googleusercontent.com/a/A=s1024-c',
    );
    expect(googlePhotoFromMetadata({ avatar_url: 'https://example.com/me.png', picture: 'https://lh3.googleusercontent.com/a/B=s96-c' })).toBe(
      'https://lh3.googleusercontent.com/a/B=s1024-c',
    );
    expect(googlePhotoFromMetadata({ full_name: 'X' })).toBeNull();
    expect(googlePhotoFromMetadata(null)).toBeNull();
  });
});

describe('looksLikeLetterAvatar', () => {
  const pixels = (fill: (i: number) => [number, number, number]) => {
    const out = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 32 * 32; i++) {
      const [r, g, b] = fill(i);
      out.set([r, g, b, 255], i * 4);
    }
    return out;
  };

  it('flags a flat colour with a white initial', () => {
    const letter = pixels((i) => (i % 32 > 12 && i % 32 < 18 ? [255, 255, 255] : [92, 107, 192]));
    expect(looksLikeLetterAvatar(letter)).toBe(true);
  });

  it('lets a varied photo through', () => {
    const photo = pixels((i) => [(i * 37) % 256, (i * 91) % 256, (i * 13) % 256]);
    expect(looksLikeLetterAvatar(photo)).toBe(false);
  });
});

describe('shouldApplySuggestion', () => {
  it('only fills an empty, untouched grid, once', () => {
    expect(shouldApplySuggestion({ imageCount: 0, userTouchedPhotos: false, alreadyOffered: false })).toBe(true);
    // a photo is already there (picked, or restored from an earlier visit)
    expect(shouldApplySuggestion({ imageCount: 1, userTouchedPhotos: false, alreadyOffered: false })).toBe(false);
    // the person picked or removed something on this step
    expect(shouldApplySuggestion({ imageCount: 0, userTouchedPhotos: true, alreadyOffered: false })).toBe(false);
    // it was offered already (e.g. removed, then came back to the step)
    expect(shouldApplySuggestion({ imageCount: 0, userTouchedPhotos: false, alreadyOffered: true })).toBe(false);
  });
});

describe('isAppleAccount', () => {
  it('recognises Apple sign-ins and private relay addresses', () => {
    expect(isAppleAccount({ provider: 'apple', providers: ['apple'] })).toBe(true);
    expect(isAppleAccount(null, 'abc@privaterelay.appleid.com')).toBe(true);
    expect(isAppleAccount({ provider: 'apple', providers: ['apple', 'google'] })).toBe(false);
    expect(isAppleAccount({ provider: 'google', providers: ['google'] })).toBe(false);
    expect(isAppleAccount({ provider: 'email' }, 'me@example.com')).toBe(false);
  });
});

describe('findEmailPhotoSuggestion', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('makes no request at all for Apple accounts', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(findEmailPhotoSuggestion({ email: 'x@privaterelay.appleid.com' })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns the Gravatar image as a File when one exists', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await findEmailPhotoSuggestion({ email: 'me@example.com' });
    expect(result?.source).toBe('gravatar');
    expect(result?.file.type).toBe('image/png');
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/^https:\/\/www\.gravatar\.com\/avatar\/[0-9a-f]{64}\?s=1024&d=404$/);
  });

  it('returns null when Gravatar answers 404 or something that is not an image', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } })));
    await expect(findEmailPhotoSuggestion({ email: 'me@example.com' })).resolves.toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } })));
    await expect(findEmailPhotoSuggestion({ email: 'me@example.com' })).resolves.toBeNull();
  });

  it('tries the Google photo first, then falls back to Gravatar', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('googleusercontent')
        ? new Response('err', { status: 403 })
        : new Response(new Blob([new Uint8Array([9])], { type: 'image/jpeg' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const result = await findEmailPhotoSuggestion({
      email: 'me@gmail.com',
      userMetadata: { avatar_url: 'https://lh3.googleusercontent.com/a/ACg8oc=s96-c' },
      appMetadata: { provider: 'google', providers: ['google'] },
    });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe('https://lh3.googleusercontent.com/a/ACg8oc=s1024-c');
    expect(result?.source).toBe('gravatar');
  });

  it('uses the Google photo when it loads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([new Uint8Array([9])], { type: 'image/jpeg' }), { status: 200 })));
    const result = await findEmailPhotoSuggestion({
      email: 'me@gmail.com',
      userMetadata: { picture: 'https://lh3.googleusercontent.com/a/ACg8oc=s96-c' },
    });
    expect(result?.source).toBe('google');
  });

  it('gives up quietly after the timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          }),
      ),
    );
    await expect(findEmailPhotoSuggestion({ email: 'me@example.com', timeoutMs: 20 })).resolves.toBeNull();
  });
});
