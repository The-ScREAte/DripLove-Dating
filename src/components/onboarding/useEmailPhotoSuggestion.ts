import { useEffect, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { findEmailPhotoSuggestion, type PhotoSuggestion } from '@/utils/emailPhotoSuggestion';

/**
 * Looks up the profile picture tied to the person's own email in the
 * background (Google account photo, then Gravatar) so it's ready by the time
 * they reach the photo step. Never blocks anything: resolves within a few
 * seconds or not at all, and simply stays null when there's nothing.
 *
 * `email` is the signed-in account's address (complete-profile) or the one
 * they just entered and moved on from (sign-up); empty = don't look yet.
 */
export function useEmailPhotoSuggestion(email: string, user: User | null): PhotoSuggestion | null {
  const [found, setFound] = useState<{ key: string; suggestion: PhotoSuggestion | null } | null>(null);
  const key = email.trim().toLowerCase();
  const userId = user?.id ?? '';

  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    findEmailPhotoSuggestion({
      email: key,
      // Only the signed-in person's own metadata (sign-up has none yet).
      userMetadata: user && user.email?.toLowerCase() === key ? user.user_metadata : null,
      appMetadata: user ? user.app_metadata : null,
      signal: controller.signal,
    })
      .then((suggestion) => {
        if (!controller.signal.aborted) setFound({ key, suggestion });
      })
      .catch(() => {
        /* no suggestion - the photo step works exactly as before */
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, userId]);

  return found && found.key === key ? found.suggestion : null;
}
