import { Bell } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { askPhoneForPushPermission, pushAskCopy, rememberPushDecline } from '@/services/pushPermission';

/**
 * The one-line reason shown before the phone's own notification prompt - after the member's first like or match, never at
 * launch. "Not now" is a real answer: it is remembered and the member is asked again no sooner than a few days later.
 */
const PushPermissionExplainer = ({ moment, onClose }: { moment?: 'like' | 'match'; onClose: (converted: boolean) => void }) => {
  const { t } = useTranslation();
  const copy = pushAskCopy(t, moment);

  const onAllow = () => {
    void askPhoneForPushPermission(); // (marks the phone's prompt as busy at once, so no other popup opens over it)
    onClose(true);
  };
  const onLater = () => {
    rememberPushDecline();
    onClose(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onLater()}>
      <DialogContent className="w-[calc(100%-2rem)] rounded-2xl sm:max-w-sm bg-black border border-pink-500/30 text-white p-6 text-center">
        <DialogHeader>
          <div className="w-14 h-14 bg-pink-500/10 rounded-full flex items-center justify-center mx-auto mb-2">
            <Bell className="w-7 h-7 text-pink-400" aria-hidden="true" />
          </div>
          <DialogTitle className="text-white text-center">{copy.title}</DialogTitle>
          <DialogDescription className="text-gray-300 text-center">{copy.body}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2 mt-2">
          <Button variant="primary" size="md" className="w-full" onClick={onAllow}>
            {t('pushAsk.allow', 'Turn on notifications')}
          </Button>
          <Button variant="quiet" size="md" className="w-full" onClick={onLater}>
            {t('pushAsk.later', 'Not now')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default PushPermissionExplainer;
