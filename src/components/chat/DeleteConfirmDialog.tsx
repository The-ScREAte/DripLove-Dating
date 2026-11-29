import React from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { useTranslation } from 'react-i18next';

import { useBackClose } from '@/utils/backStack';
interface DeleteConfirmDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  deleteType: 'me' | 'everyone';
}

const DeleteConfirmDialog: React.FC<DeleteConfirmDialogProps> = ({
  isOpen,
  onClose,
  onConfirm,
  deleteType
}) => {
  const { t } = useTranslation();
  // Android hardware back closes the dialog (hook must run before the early return below).
  useBackClose(isOpen, onClose);
  if (!isOpen) return null;

  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  // Portalled onto <body>: this dialog is opened from a message bubble, which lives inside a
  // virtualized row positioned with `transform` - that turns `position: fixed` into "fixed to the
  // row", so the dialog used to paint inside the conversation over the messages, with no backdrop.
  return createPortal(
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-6"
      style={{ animation: 'dl-fade var(--dl-dur) var(--dl-ease-out) backwards' }}
      onClick={onClose}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="dl-delete-msg-title"
        className="dl-pop bg-neutral-950 border border-white/10 rounded-2xl shadow-[0_10px_30px_rgba(0,0,0,0.6)] w-full max-w-[18rem] p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <p id="dl-delete-msg-title" className="text-[15px] font-semibold text-white text-center">
          {t('deleteMessage.confirmTitle')}
        </p>
        <p className="mt-1 mb-4 text-xs leading-snug text-white/55 text-center">
          {deleteType === 'everyone'
            ? t('deleteMessage.everyoneBody', 'It will be removed for both of you.')
            : t('deleteMessage.meBody', 'It will be removed from your view only.')}
        </p>

        <div className="flex gap-2">
          <Button variant="line" size="md" className="flex-1 text-white" onClick={onClose}>
            {t('deleteMessage.cancel')}
          </Button>
          <Button variant="danger" size="md" className="flex-1" onClick={handleConfirm}>
            {t('deleteMessage.delete')}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default DeleteConfirmDialog;
