import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { user_id: string; image_url: string };
const state = {
  rows: [] as Row[],
  queries: [] as string[][],
  blob: (url: string): string => (url.includes('/thumbs/') ? 'blob:thumb' : 'blob:full'),
  missing: new Set<string>(),
};

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    from: () => {
      const b: Record<string, unknown> = {};
      let ids: string[] = [];
      b.select = () => b;
      b.in = (_c: string, v: string[]) => { ids = v; state.queries.push(v); return b; };
      b.eq = () => b;
      b.order = async () => ({ data: state.rows.filter((r) => ids.includes(r.user_id)), error: null });
      return b;
    },
  },
}));
vi.mock('@/utils/imageCache', () => ({ preloadImageToBlob: vi.fn(async (url: string) => state.blob(url)) }));
vi.mock('@/utils/photoThumbnails', () => ({
  thumbnailUrlFor: (u: string) => u.replace('/user-photos/', '/user-photos/thumbs/'),
  isThumbnailKnownMissing: (u: string) => state.missing.has(u),
  markThumbnailMissing: (u: string) => { state.missing.add(u); },
}));

const photo = (user: string, n = 1) => `https://x.supabase.co/storage/v1/object/public/user-photos/${user}/${n}.jpg`;

async function fresh() {
  vi.resetModules();
  const chat = await import('@/cache/chatCache');
  chat.chatCache.avatars = {};
  return { ...(await import('../avatarLoader')), chat };
}

beforeEach(() => {
  state.rows = [];
  state.queries = [];
  state.missing = new Set();
  state.blob = (url) => (url.includes('/thumbs/') ? 'blob:thumb' : 'blob:full');
});

describe('avatar loader', () => {
  it('a chat list of many people asks the database ONCE, not once per person', async () => {
    const { loadAvatarBlobUrl } = await fresh();
    const ids = Array.from({ length: 40 }, (_, i) => `u${i}`);
    state.rows = ids.map((id) => ({ user_id: id, image_url: photo(id) }));
    const results = await Promise.all(ids.map((id) => loadAvatarBlobUrl(id)));
    expect(state.queries).toHaveLength(1);
    expect(state.queries[0]).toHaveLength(40);
    expect(results.every((r) => r === 'blob:thumb')).toBe(true);
  });

  it('very large lists are asked in chunks of 60', async () => {
    const { loadAvatarBlobUrl } = await fresh();
    const ids = Array.from({ length: 130 }, (_, i) => `u${i}`);
    state.rows = ids.map((id) => ({ user_id: id, image_url: photo(id) }));
    await Promise.all(ids.map((id) => loadAvatarBlobUrl(id)));
    expect(state.queries.map((q) => q.length)).toEqual([60, 60, 10]);
  });

  it('a picture already loaded this session costs no query at all', async () => {
    const { loadAvatarBlobUrl, chat } = await fresh();
    chat.cacheAvatar('u1', 'blob:cached');
    expect(await loadAvatarBlobUrl('u1')).toBe('blob:cached');
    expect(state.queries).toHaveLength(0);
  });

  it('two avatars asking for the same person share one request', async () => {
    const { loadAvatarBlobUrl } = await fresh();
    state.rows = [{ user_id: 'u1', image_url: photo('u1') }];
    const [a, b] = await Promise.all([loadAvatarBlobUrl('u1'), loadAvatarBlobUrl('u1')]);
    expect(a).toBe('blob:thumb');
    expect(b).toBe('blob:thumb');
    expect(state.queries).toEqual([['u1']]);
  });

  it('uses the member\'s FIRST approved photo (the database returns them in image_order)', async () => {
    const { loadAvatarBlobUrl } = await fresh();
    state.rows = [{ user_id: 'u1', image_url: photo('u1', 1) }, { user_id: 'u1', image_url: photo('u1', 2) }];
    const seen: string[] = [];
    state.blob = (url) => { seen.push(url); return 'blob:thumb'; };
    await loadAvatarBlobUrl('u1');
    expect(seen).toEqual([photo('u1', 1).replace('/user-photos/', '/user-photos/thumbs/')]);
  });

  it('a photo with no thumbnail yet falls back to the full image, and the missing thumbnail is remembered', async () => {
    const { loadAvatarBlobUrl, chat } = await fresh();
    state.rows = [{ user_id: 'u1', image_url: photo('u1') }];
    state.blob = (url) => (url.includes('/thumbs/') ? url : 'blob:full'); // the thumbnail request fails: the original URL comes back
    expect(await loadAvatarBlobUrl('u1')).toBe('blob:full');
    expect(state.missing.size).toBe(1);
    expect(chat.getCachedAvatar('u1')).toBe('blob:full');
  });

  it('a member with no approved photo resolves to null (initials)', async () => {
    const { loadAvatarBlobUrl } = await fresh();
    expect(await loadAvatarBlobUrl('nobody')).toBeNull();
    expect(await loadAvatarBlobUrl('')).toBeNull();
  });
});
