import React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ShieldCheck } from 'lucide-react';

interface VerifyIdentityPromptProps {
  open: boolean;
  onClose: () => void;
  // Takes the user to Profile with the Photos section expanded (showing the
  // "Verify Identity" card there), rather than jumping straight into the
  // camera capture flow.
  onVerifyNow?: () => void;
}

const VerifyIdentityPrompt = ({ open, onClose, onVerifyNow }: VerifyIdentityPromptProps) => {
  const handleVerifyNow = () => {
    onClose();
    onVerifyNow?.();
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="w-[calc(100%-2rem)] rounded-2xl sm:max-w-sm bg-black border border-pink-500/30 text-white p-6 text-center">
        <DialogHeader>
          <div className="w-14 h-14 bg-purple-500/10 rounded-full flex items-center justify-center mx-auto mb-2">
            <ShieldCheck className="w-7 h-7 text-purple-400" />
          </div>
          <DialogTitle className="text-white text-center">Show you're really you</DialogTitle>
          <DialogDescription className="text-gray-300 text-center">
            A quick face check adds a verified badge to your profile, so people know you're real. It takes about a minute.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2 mt-2">
          <Button variant="primary" size="md" className="w-full"
            onClick={handleVerifyNow}
          >
            Verify now
          </Button>
          <Button variant="quiet" size="md" className="w-full"
            onClick={onClose}
          >
            Maybe later
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default VerifyIdentityPrompt;
