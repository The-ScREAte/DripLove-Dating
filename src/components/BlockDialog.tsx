
import React, { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { supabase } from '@/integrations/supabase/client';
import { invalidateBlockRows } from '@/utils/blockCounterparts';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from 'react-i18next';

import { useBackClose } from '@/utils/backStack';
interface BlockDialogProps {
  isOpen: boolean;
  onClose: () => void;
  userToBlock: {
    id: string;
    first_name: string;
    last_name: string;
  } | null;
  currentUserId: string;
  onBlockSuccess: () => void;
}

const BlockDialog = ({ isOpen, onClose, userToBlock, currentUserId, onBlockSuccess }: BlockDialogProps) => {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [isBlocking, setIsBlocking] = useState(false);
  const { toast } = useToast();
  // Android hardware back closes the dialog (Radix already handles Escape).
  useBackClose(isOpen, onClose, { escape: false });

  const handleBlock = async () => {
    if (!userToBlock) return;
    
    // Validate we're not trying to block ourselves
    if (currentUserId === userToBlock.id) {
      toast({
        title: t('chat.error'),
        description: "You can't block yourself.",
        variant: "destructive",
      });
      return;
    }

    setIsBlocking(true);
    try {
      const { error } = await supabase
        .from('blocks')
        .insert({
          blocker_id: currentUserId,
          blocked_id: userToBlock.id,
          reason: reason.trim() || null
        });

      if (error) {
        console.error('Error blocking user:', error);
        throw error;
      }
      invalidateBlockRows();

      toast({
        title: t('block.blocked'),
        description: t('block.blockedDesc', { name: userToBlock.first_name }),
      });

      onBlockSuccess();
      onClose();
      setReason('');
    } catch (error: unknown) {
      console.error('Error blocking user:', error);
      toast({
        title: t('chat.error'),
        description: (error instanceof Error && error.message) || t('block.errorFailed'),
        variant: "destructive",
      });
    } finally {
      setIsBlocking(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="bg-black border border-pink-500/50 text-white">
        <DialogHeader>
          <DialogTitle className="text-white">
            {t('block.title', { name: `${userToBlock?.first_name} ${userToBlock?.last_name}` })}
          </DialogTitle>
          <DialogDescription className="text-gray-300">
            {t('block.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label htmlFor="reason" className="text-gray-300">{t('block.reasonOptional')}</Label>
            <Textarea tone="dark"
              id="reason"
              placeholder={t('block.placeholder')}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="mt-1"
            />
          </div>
        </div>

        <DialogFooter className="flex-row justify-end gap-2 space-x-0">
          <Button variant="line" size="md" className="text-white flex-1" onClick={onClose} disabled={isBlocking}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" size="md" className="flex-1"
            onClick={handleBlock}
            disabled={isBlocking}
          >
            {isBlocking ? t('block.blocking') : t('block.blockUser')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default BlockDialog;
