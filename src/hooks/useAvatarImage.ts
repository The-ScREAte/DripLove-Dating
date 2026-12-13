import { useEffect, useState } from 'react';
import { getCachedAvatar } from '@/cache/chatCache';
import { loadAvatarBlobUrl } from '@/utils/avatarLoader';

/** The member's small profile picture (a blob URL) or null while it loads / when they have none. Shared by every avatar. */
export function useAvatarImage(userId: string | undefined): string | null {
  // A picture another screen already loaded is there at once, with no extra render and no request.
  const cached = userId ? getCachedAvatar(userId) : undefined;
  const [loaded, setLoaded] = useState<{ id: string; url: string } | null>(null);

  useEffect(() => {
    if (!userId || cached) return undefined;
    let cancelled = false;
    void loadAvatarBlobUrl(userId).then((url) => { if (!cancelled && url) setLoaded({ id: userId, url }); });
    return () => { cancelled = true; };
  }, [userId, cached]);

  // (tied to the member it was loaded for: a different member never shows the previous one's picture)
  return cached ?? (loaded && loaded.id === userId ? loaded.url : null);
}
