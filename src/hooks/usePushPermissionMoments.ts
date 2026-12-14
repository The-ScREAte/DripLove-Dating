import { useEffect } from 'react';
import { noteFirstSignal } from '@/services/pushPermission';

/**
 * Listens for the two moments that earn the notification ask - the member's first like and their first match - from the
 * app-wide events the swipe screens already send ('swipePersisted' for a like, 'newMatch' for a match), so no screen needs
 * to know about it. noteFirstSignal does nothing once the phone has answered, so this is cheap to leave on.
 */
export function usePushPermissionMoments(userId: string | undefined): void {
  useEffect(() => {
    if (!userId) return undefined;
    const onLike = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string }>).detail;
      if (detail?.type === 'like') void noteFirstSignal('like');
    };
    const onMatch = (event: Event) => {
      const detail = (event as CustomEvent<{ userId?: string }>).detail;
      if (!detail?.userId || detail.userId === userId) void noteFirstSignal('match');
    };
    window.addEventListener('swipePersisted', onLike);
    window.addEventListener('newMatch', onMatch);
    return () => {
      window.removeEventListener('swipePersisted', onLike);
      window.removeEventListener('newMatch', onMatch);
    };
  }, [userId]);
}
