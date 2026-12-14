import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '@/hooks/use-toast';
import { buildInviteMessage, fetchMyInvite, shareInvite, INVITE_SHARE_TEMPLATE } from '@/services/invite';

/** One way to share the invite everywhere (Account row, post-match card): the plan's message, the phone's share sheet. */
export function useInviteShare(): { share: (link: string) => Promise<boolean>; sharing: boolean } {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [sharing, setSharing] = useState(false);

  const share = useCallback(
    async (link: string): Promise<boolean> => {
      setSharing(true);
      try {
        const message = buildInviteMessage(link, t('invite.shareMessage', INVITE_SHARE_TEMPLATE));
        const result = await shareInvite(message);
        if (result === 'copied') toast({ title: t('invite.copied', 'Link copied'), description: t('invite.copiedHint', 'Paste it to a friend.') });
        else if (result === 'failed') toast({ title: t('invite.shareFailed', "Couldn't share that"), description: t('common.tryAgain', 'Please try again.'), variant: 'destructive' });
        if (result === 'shared' || result === 'copied') void fetchMyInvite(true); // refresh the counts
        return result === 'shared' || result === 'copied';
      } finally {
        setSharing(false);
      }
    },
    [t, toast],
  );

  return { share, sharing };
}
