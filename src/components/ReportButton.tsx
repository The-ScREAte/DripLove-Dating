import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';

interface ReportButtonProps {
  reporterId: string;
  reportedUserId: string;
  contentType: 'profile' | 'message' | 'image';
  contentId?: string; // message id, image url, etc.
  className?: string;
}

const REASONS = [
  'Spam',
  'Nudity',
  'Abuse',
  'Hate',
  'Harassment',
  'Fake Profile',
  'Other',
];

const ReportButton: React.FC<ReportButtonProps> = ({
  reporterId,
  reportedUserId,
  contentType,
  contentId,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    if (open) {
      const prev = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = prev;
      };
    }
    return;
  }, [open]);

  const handleSubmit = async () => {
    if (!reason) return;
    setLoading(true);
    let error: any = null;
    if (contentType === 'message') {
      if (!reporterId) {
        setLoading(false);
        toast({ title: "Couldn't send report", description: 'Please sign in and try again.', variant: 'destructive' });
        return;
      }
      const res = await supabase.from('reported_chats').insert({
        reporter_id: reporterId,
        reported_user_id: reportedUserId,
        // Schema requires non-null chat_id; use empty string when contentId is not a message id
        chat_id: contentId || '',
        reason,
        description
      });
      void 0;
      error = res.error;
    } else {
      const res = await supabase.from('admin_actions').insert({
        action_type: 'report',
        target_user_id: reportedUserId,
        details: {
          reporter_id: reporterId,
          content_type: contentType,
          content_id: contentId,
          reason,
          description,
        }
      });
      void 0;
      error = res.error;
    }
    setLoading(false);
    setOpen(false);
    setReason('');
    setDescription('');
    if (error) {
      toast({ title: "Couldn't send report", description: 'Check your connection and try again.', variant: 'destructive' });
    } else {
      toast({ title: 'Report sent', description: 'Thanks for helping keep DripLove safe. Our team will take a look.' });
    }
  };

  return (
    <div className={className}>
      <Button variant="line" size="sm" onClick={() => setOpen(true)}>
        Report
      </Button>
      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-40">
          <div className="bg-white rounded-lg shadow-lg p-6 w-full max-w-xs">
            <h3 className="font-semibold mb-2">Report</h3>
            <label className="block mb-2 text-sm">Reason</label>
            <select
              className="w-full border rounded p-2 pr-8 mb-3"
              value={reason}
              onChange={e => setReason(e.target.value)}
            >
              <option value="">Choose a reason</option>
              {REASONS.map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
            <label className="block mb-2 text-sm">Details (optional)</label>
            <textarea
              className="w-full border rounded p-2 mb-3"
              rows={2}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Tell us what happened"
            />
            <div className="flex gap-2 justify-end">
              <Button variant="quiet" size="sm" onClick={() => setOpen(false)} disabled={loading}>Cancel</Button>
              <Button variant="primary" size="sm" onClick={handleSubmit} disabled={!reason || loading}>
                {loading ? 'Sending...' : 'Send report'}
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default ReportButton;
