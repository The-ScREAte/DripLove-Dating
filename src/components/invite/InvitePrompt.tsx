import { Gift } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { invitePromptCopy, type InvitePromptPayload } from '@/services/invitePrompt';
import { useInviteShare } from './useInviteShare';

/** The quiet card after a match or a good Boost result: one line, one button, an easy "Not now". */
const InvitePrompt = ({ payload, onClose }: { payload: InvitePromptPayload; onClose: (converted: boolean) => void }) => {
  const { t } = useTranslation();
  const { share, sharing } = useInviteShare();
  const copy = invitePromptCopy(t, payload.moment);

  const onInvite = async () => {
    const shared = await share(payload.link, payload.code);
    if (shared) onClose(true);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose(false)}>
      <DialogContent className="w-[calc(100%-2rem)] rounded-2xl sm:max-w-sm bg-black border border-pink-500/30 text-white p-6 text-center">
        <DialogHeader>
          <div className="w-14 h-14 bg-pink-500/10 rounded-full flex items-center justify-center mx-auto mb-2">
            <Gift className="w-7 h-7 text-pink-400" aria-hidden="true" />
          </div>
          <DialogTitle className="text-white text-center">{copy.title}</DialogTitle>
          <DialogDescription className="text-gray-300 text-center">{copy.body}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2 mt-2">
          <Button variant="primary" size="md" className="w-full" disabled={sharing} onClick={() => void onInvite()}>
            {t('invite.cta', 'Invite a friend')}
          </Button>
          <Button variant="quiet" size="md" className="w-full" onClick={() => onClose(false)}>
            {t('invite.notNow', 'Not now')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default InvitePrompt;
