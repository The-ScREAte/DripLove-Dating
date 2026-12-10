import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { adminGetProfiles } from '@/utils/adminProfiles';
import {
  REPORT_CATEGORIES,
  chunk,
  matchReportsToImages,
  reportFilterExpression,
  storageObjectPath,
  summarizeBulk,
} from '@/utils/reportModeration';
import { Eye, Trash2, CheckCircle, XCircle, Clock, AlertTriangle, User, Pencil, ImageOff, Loader2, X, Check, Camera } from 'lucide-react';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import ImageViewer from '@/components/ImageViewer';
import { getRawStorageUrl } from '@/utils/imageOptimizer';
import { fetchUsersWithoutPhotos } from '@/utils/adminNoPhotoUsers';
import NoPhotoUsersTab from './NoPhotoUsersTab';
// Lazy, not a static import: PhotoCropModal needs its own isolated build
// chunk (see vite.config.ts) to avoid a circular-chunk crash with this
// component's own 'admin-tools' chunk.
const PhotoCropModal = React.lazy(() => import('@/components/profile/PhotoCropModal'));

interface PendingImage {
  id: string;
  image_url: string;
  is_approved: boolean;
  moderation_status: string;
  moderation_notes?: string;
  moderation_reason?: string;
  face_similarity?: number | null;
  created_at: string;
  user_id: string;
  profile?: {
    first_name: string;
    last_name: string;
    email: string;
  };
}

// Legacy reason codes from before the default-to-live policy change are
// kept here too, so any pre-existing pending/flagged backlog still renders
// a readable label instead of a raw code.
const MODERATION_REASON_LABELS: Record<string, string> = {
  explicit_content: 'Explicit nudity or sexual content',
  face_weak_match: 'Face is a weak match to verified identity',
  face_no_match: "Face doesn't match verified identity",
  moderation_check_failed: 'Automatic check failed',
  nudity_or_inappropriate: 'Nudity or inappropriate content',
  celebrity_detected: 'Public figure or celebrity detected',
  face_mismatch: "Doesn't match verified identity",
  no_face_detected: 'No face detected',
  identity_not_verified: 'Identity not verified',
  moderation_failed: 'Automatic check failed',
};

interface ReportedImage {
  id: string;
  reporter_id: string;
  reported_user_id: string;
  image_url: string;
  reason: string;
  status: string;
  reported_at: string;
  reviewed_by?: string;
  reviewed_at?: string;
  admin_notes?: string;
  reporter_profile?: {
    first_name: string;
    last_name: string;
    email: string;
  };
  reported_user_profile?: {
    first_name: string;
    last_name: string;
    email: string;
  };
}

interface ImageModerationPanelProps {
  onViewProfile?: (userId: string) => void;
  deletedUserIds?: ReadonlySet<string>;
}

interface AdminProfileRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
}

type BulkAction = 'ignore' | 'delete';

// Reports are processed 50 at a time (one .in('id', ...) per batch); the
// reject_image RPC is per photo, so those run a few at a time within a batch.
const BULK_BATCH_SIZE = 50;

// Filter chips for the Reported tab. Counts come from one HEAD count query each.
const REPORT_FILTER_CHIPS: Array<{ key: string; chip: string; always?: boolean }> = [
  { key: 'all', chip: 'All', always: true },
  { key: 'recommend', chip: 'Recommend removing' },
  ...REPORT_CATEGORIES.map((c) => ({ key: c.key, chip: c.chip })),
  { key: 'user', chip: 'User reports' },
];

const BULK_VERB: Record<BulkAction, string> = { ignore: 'Ignored', delete: 'Deleted' };
const BULK_PROGRESS: Record<BulkAction, string> = { ignore: 'Ignoring reports', delete: 'Deleting photos' };

const ImageModerationPanel = ({ onViewProfile, deletedUserIds }: ImageModerationPanelProps) => {
  // Tracks image ids whose <img> failed to load, so we swap in a clean
  // placeholder instead of the browser's own broken-image glyph.
  const [brokenImageIds, setBrokenImageIds] = useState<Set<string>>(new Set());
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([]);
  // Live photos (moderation_status='approved') that moderate-image flagged
  // with a non-blocking moderation_reason - a weak/no face match, or the AI
  // check itself failing. Already visible to everyone; this is just a
  // worklist for admins to glance at, not an approval queue.
  const [faceReviewImages, setFaceReviewImages] = useState<PendingImage[]>([]);
  const [reportedImages, setReportedImages] = useState<ReportedImage[]>([]);
  const [loadingPending, setLoadingPending] = useState(false);
  const [loadingFaceReview, setLoadingFaceReview] = useState(false);
  const [loadingReported, setLoadingReported] = useState(false);
  // Pending reports load 50 at a time ("Load more" fetches the next 50); the tab shows the real total.
  const [reportedTotal, setReportedTotal] = useState(0);
  // Members with no live profile photo (the "No photos" tab); null until the first count arrives.
  const [noPhotoTotal, setNoPhotoTotal] = useState<number | null>(null);
  const [loadingMoreReported, setLoadingMoreReported] = useState(false);
  const [approvingImages, setApprovingImages] = useState<Record<string, boolean>>({});
  const [rejectingImages, setRejectingImages] = useState<Record<string, boolean>>({});
  const [clearingFaceReview, setClearingFaceReview] = useState<Record<string, boolean>>({});
  const [processingReports, setProcessingReports] = useState<Record<string, boolean>>({});
  const [viewerOpen, setViewerOpen] = useState(false);
  const [viewerImages, setViewerImages] = useState<string[]>([]);
  const [viewerInitialIndex, setViewerInitialIndex] = useState(0);
  // reportedImageId is set only when cropping was opened from the Reported
  // Images tab - that table keeps its own frozen image_url snapshot from
  // report time (not a live reference to user_images), so uploadCroppedPhoto
  // updating user_images alone leaves this tab's own thumbnail looking
  // unchanged after a "successful" crop. See onSaved below.
  const [croppingImage, setCroppingImage] = useState<{ userId: string; url: string; reportedImageId?: string } | null>(null);
  // Reported tab: server-side category filter, per-chip counts, bulk selection.
  const [reportFilter, setReportFilter] = useState('all');
  const reportFilterRef = useRef('all');
  const reportFetchSeq = useRef(0);
  const [reportCounts, setReportCounts] = useState<Record<string, number>>({});
  const [selectedReports, setSelectedReports] = useState<Set<string>>(new Set());
  const lastToggledIndex = useRef<number | null>(null);
  const [bulkProgress, setBulkProgress] = useState<{ action: BulkAction; done: number; total: number } | null>(null);
  // Reports waiting on the "Delete permanently" confirmation. `single` = the
  // per-card Delete (which also notifies the member); otherwise the bulk path.
  const [confirmDelete, setConfirmDelete] = useState<{ ids: string[]; single: boolean } | null>(null);
  
  useEffect(() => {
    if (!deletedUserIds?.size) return;
    setPendingImages((prev) => prev.filter((img) => !deletedUserIds.has(img.user_id)));
    setFaceReviewImages((prev) => prev.filter((img) => !deletedUserIds.has(img.user_id)));
    setReportedImages((prev) => prev.filter((report) => !deletedUserIds.has(report.reported_user_id)));
    fetchReportCounts();
  }, [deletedUserIds]);

  // Get current admin user for push notifications
  const [currentAdminId, setCurrentAdminId] = useState<string | null>(null);
  const { sendAdminNotification, sendNotification } = usePushNotifications(currentAdminId || undefined);

  useEffect(() => {
    const getCurrentAdmin = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        setCurrentAdminId(user.id);
      }
    };
    getCurrentAdmin();
  }, []);

  const fetchPendingImages = useCallback(async () => {
    try {
      setLoadingPending(true);
      const { data, error } = await supabase
        .from('user_images')
        .select(`
          id,
          image_url,
          is_approved,
          moderation_status,
          moderation_notes,
          moderation_reason,
          face_similarity,
          created_at,
          user_id
        `)
        .in('moderation_status', ['pending', 'flagged'])
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) throw error;

      // Fetch user profiles for these images
      if (data && data.length > 0) {
        const userIds = [...new Set(data.map(img => img.user_id))];
        const { data: profiles, error: profilesError } = await adminGetProfiles<AdminProfileRow>({
          ids: userIds,
          fallbackColumns: 'id, first_name, last_name, email',
        });

        if (profilesError) throw profilesError;

        const imagesWithProfiles = data.map(img => ({
          ...img,
          profile: profiles?.find(p => p.id === img.user_id)
        }));

        setPendingImages(imagesWithProfiles);
      } else {
        setPendingImages([]);
      }
    } catch (error) {
      console.error('Error fetching pending images:', error);
      toast({
        title: 'Error',
        description: 'Failed to load pending images',
        variant: 'destructive'
      });
    } finally {
      setLoadingPending(false);
    }
  }, [toast]);

  const fetchFaceReviewImages = useCallback(async () => {
    try {
      setLoadingFaceReview(true);
      const { data, error } = await supabase
        .from('user_images')
        .select(`
          id,
          image_url,
          is_approved,
          moderation_status,
          moderation_notes,
          moderation_reason,
          face_similarity,
          created_at,
          user_id
        `)
        .eq('moderation_status', 'approved')
        .not('moderation_reason', 'is', null)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) throw error;

      if (data && data.length > 0) {
        const userIds = [...new Set(data.map(img => img.user_id))];
        const { data: profiles, error: profilesError } = await adminGetProfiles<AdminProfileRow>({
          ids: userIds,
          fallbackColumns: 'id, first_name, last_name, email',
        });

        if (profilesError) throw profilesError;

        setFaceReviewImages(data.map(img => ({
          ...img,
          profile: profiles?.find(p => p.id === img.user_id)
        })));
      } else {
        setFaceReviewImages([]);
      }
    } catch (error) {
      console.error('Error fetching face review images:', error);
      toast({
        title: 'Error',
        description: 'Failed to load photos needing a glance',
        variant: 'destructive'
      });
    } finally {
      setLoadingFaceReview(false);
    }
  }, [toast]);

  // Uses the current chip filter (server-side, so the total and paging match it).
  // A sequence number drops responses from a filter the admin already left.
  const fetchReportedImages = useCallback(async (offset = 0) => {
    const append = offset > 0;
    const seq = ++reportFetchSeq.current;
    try {
      if (append) setLoadingMoreReported(true); else setLoadingReported(true);
      let query = supabase
        .from('reported_images')
        .select('*', { count: 'exact' })
        .eq('status', 'pending'); // Only show pending reports, not resolved ones
      const filterExpr = reportFilterExpression(reportFilterRef.current);
      if (filterExpr) query = query.or(filterExpr);
      const { data, error, count } = await query
        .order('reported_at', { ascending: false })
        .range(offset, offset + 49);
      if (seq !== reportFetchSeq.current) return;
      if (typeof count === 'number') setReportedTotal(count);

      if (error) throw error;

      // Fetch profiles for reporters and reported users
      if (data && data.length > 0) {
        const reporterIds = [...new Set(data.map(img => img.reporter_id))];
        const reportedUserIds = [...new Set(data.map(img => img.reported_user_id))];
        const allUserIds = [...new Set([...reporterIds, ...reportedUserIds])];

        const { data: profiles, error: profilesError } = await adminGetProfiles<AdminProfileRow>({
          ids: allUserIds,
          fallbackColumns: 'id, first_name, last_name, email',
        });

        if (profilesError) throw profilesError;
        if (seq !== reportFetchSeq.current) return;

        const reportsWithProfiles = data.map(report => ({
          ...report,
          reporter_profile: profiles?.find(p => p.id === report.reporter_id),
          reported_user_profile: profiles?.find(p => p.id === report.reported_user_id)
        }));

        setReportedImages((prev) => {
          if (!append) return reportsWithProfiles;
          const seen = new Set(prev.map((r) => r.id));
          return [...prev, ...reportsWithProfiles.filter((r) => !seen.has(r.id))];
        });
      } else if (!append) {
        setReportedImages([]);
      }
    } catch (error) {
      console.error('Error fetching reported images:', error);
      toast({
        title: 'Error',
        description: 'Failed to load reported images',
        variant: 'destructive'
      });
    } finally {
      if (seq === reportFetchSeq.current) {
        setLoadingReported(false);
        setLoadingMoreReported(false);
      }
    }
  }, [toast]);

  // One HEAD count query per chip (no rows transferred).
  const fetchReportCounts = useCallback(async () => {
    const entries = await Promise.all(REPORT_FILTER_CHIPS.map(async ({ key }) => {
      let query = supabase
        .from('reported_images')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending');
      const filterExpr = reportFilterExpression(key);
      if (filterExpr) query = query.or(filterExpr);
      const { count, error } = await query;
      return [key, error ? undefined : count ?? undefined] as const;
    }));
    const next: Record<string, number> = {};
    for (const [key, count] of entries) if (typeof count === 'number') next[key] = count;
    setReportCounts(next);
    const total = next[reportFilterRef.current];
    if (typeof total === 'number') setReportedTotal(total);
  }, []);

  useEffect(() => {
    fetchPendingImages();
    fetchFaceReviewImages();
    fetchReportedImages();
    fetchReportCounts();
  }, [fetchPendingImages, fetchFaceReviewImages, fetchReportedImages, fetchReportCounts]);

  // The "No photos" tab label shows the real total from the first moment (the tab loads its own list when opened).
  useEffect(() => {
    let cancelled = false;
    void fetchUsersWithoutPhotos({ limit: 1 }).then((page) => {
      if (!cancelled && !page.error) setNoPhotoTotal(page.total);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const dismissReport = (reportId: string) => {
    setReportedImages((prev) => prev.filter((r) => r.id !== reportId));
    setReportedTotal((total) => Math.max(0, total - 1));
    setSelectedReports((prev) => {
      const next = new Set(prev);
      next.delete(reportId);
      return next;
    });
    fetchReportCounts();
  };

  const changeReportFilter = (key: string) => {
    if (key === reportFilterRef.current || bulkProgress) return;
    reportFilterRef.current = key;
    setReportFilter(key);
    setSelectedReports(new Set());
    lastToggledIndex.current = null;
    setReportedImages([]);
    fetchReportedImages();
  };

  // ---- Bulk selection ----
  const toggleReportSelected = (reportId: string, index: number, range: boolean) => {
    setSelectedReports((prev) => {
      const next = new Set(prev);
      const turnOn = !prev.has(reportId);
      // Shift-click on desktop selects/deselects everything between the last click and this one.
      if (range && lastToggledIndex.current !== null) {
        const [a, b] = [lastToggledIndex.current, index].sort((x, y) => x - y);
        for (const r of reportedImages.slice(a, b + 1)) {
          if (turnOn) next.add(r.id); else next.delete(r.id);
        }
      } else if (turnOn) next.add(reportId); else next.delete(reportId);
      return next;
    });
    lastToggledIndex.current = index;
  };

  // Keep the selection to reports that are still on screen.
  useEffect(() => {
    setSelectedReports((prev) => {
      if (prev.size === 0) return prev;
      const shown = new Set(reportedImages.map((r) => r.id));
      const next = new Set([...prev].filter((id) => shown.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [reportedImages]);

  const allShownSelected = reportedImages.length > 0 && reportedImages.every((r) => selectedReports.has(r.id));
  const toggleSelectAllShown = () => {
    setSelectedReports(allShownSelected ? new Set() : new Set(reportedImages.map((r) => r.id)));
    lastToggledIndex.current = null;
  };

  // Esc clears the selection on desktop.
  useEffect(() => {
    if (selectedReports.size === 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !bulkProgress && !confirmDelete) setSelectedReports(new Set());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedReports.size, bulkProgress, confirmDelete]);

  // ---- Bulk actions ----
  // Marks pending reports reviewed. The status guard means a report someone
  // else already handled is never flipped back. admin_notes is kept, so the
  // review note (why it was flagged) stays on the record.
  const closeReports = async (ids: string[], status: 'ignored' | 'resolved', adminId: string | null) => {
    if (ids.length === 0) return;
    const { error } = await supabase
      .from('reported_images')
      .update({ status, reviewed_by: adminId, reviewed_at: new Date().toISOString() })
      .in('id', ids)
      .eq('status', 'pending');
    if (error) throw error;
  };

  // The live user_images rows behind a batch of reports (same owner + URL).
  const findReportedPhotos = async (reports: ReportedImage[]) => {
    const userIds = [...new Set(reports.map((r) => r.reported_user_id))];
    const { data, error } = await supabase
      .from('user_images')
      .select('id, image_url, user_id, moderation_status')
      .in('user_id', userIds);
    if (error) throw error;
    return matchReportsToImages(reports, data ?? []);
  };

  const runBulkAction = async (action: BulkAction, reportIds: string[]) => {
    const wanted = new Set(reportIds);
    const targets = reportedImages.filter((r) => wanted.has(r.id));
    if (targets.length === 0 || bulkProgress || loadingMoreReported) return;
    const adminId = currentAdminId ?? (await supabase.auth.getUser()).data.user?.id ?? null;
    const failed = new Set<string>();
    let storageKept = 0;
    let done = 0;
    setBulkProgress({ action, done: 0, total: targets.length });
    setProcessingReports((prev) => ({ ...prev, ...Object.fromEntries(targets.map((r) => [r.id, true])) }));

    for (const batch of chunk(targets, BULK_BATCH_SIZE)) {
      try {
        if (action === 'ignore') {
          await closeReports(batch.map((r) => r.id), 'ignored', adminId);
        } else {
          const pairs = await findReportedPhotos(batch);
          const photoIds = [...new Set(pairs.flatMap((p) => (p.image ? [p.image.id] : [])))];

          if (photoIds.length > 0) {
            // Permanent delete, by row id (never by URL alone).
            const { error } = await supabase.from('user_images').delete().in('id', photoIds);
            if (error) throw error;
            // Best effort: storage only lets the file's owner delete it.
            const paths = [...new Set(pairs.flatMap((p) => {
              const path = p.image ? storageObjectPath(p.image.image_url) : null;
              return path ? [path] : [];
            }))];
            try {
              const { data: removed, error: storageError } = await supabase.storage.from('user-photos').remove(paths);
              if (storageError) throw storageError;
              storageKept += Math.max(0, paths.length - (removed?.length ?? 0));
            } catch (storageError) {
              console.error('Bulk storage deletion error:', storageError);
              storageKept += paths.length;
            }
          }

          // A report whose photo is already gone just gets closed.
          const okIds: string[] = [];
          for (const p of pairs) {
            okIds.push(p.report.id);
          }
          await closeReports(okIds, 'resolved', adminId);
        }
      } catch (error) {
        console.error(`Bulk ${action} batch failed:`, error);
        batch.forEach((r) => failed.add(r.id));
      }
      done += batch.length;
      setBulkProgress({ action, done, total: targets.length });
    }

    const summary = summarizeBulk(BULK_VERB[action], targets.length - failed.size, targets.length);
    const storageNote = action === 'delete' && storageKept > 0
      ? ` ${storageKept} stored file${storageKept === 1 ? ' was' : 's were'} kept (storage only lets the owner delete).`
      : '';
    toast({
      title: summary.title,
      description: summary.description + storageNote,
      variant: summary.failed ? 'destructive' : undefined,
    });

    setProcessingReports((prev) => {
      const next = { ...prev };
      targets.forEach((r) => { delete next[r.id]; });
      return next;
    });
    // Drop the handled reports in place (keeps what's loaded and the failures
    // selected for a retry), then re-count without replacing the visible lists.
    const handled = new Set(targets.filter((r) => !failed.has(r.id)).map((r) => r.id));
    setReportedImages((prev) => prev.filter((r) => !handled.has(r.id)));
    setReportedTotal((t) => Math.max(0, t - handled.size));
    setSelectedReports(failed);
    lastToggledIndex.current = null;
    setBulkProgress(null);
    fetchReportCounts();
    if (action === 'delete') {
      const deletedPhotos = new Set(targets.filter((r) => handled.has(r.id)).map((r) => `${r.reported_user_id}:${r.image_url}`));
      setPendingImages((prev) => prev.filter((img) => !deletedPhotos.has(`${img.user_id}:${img.image_url}`)));
      setFaceReviewImages((prev) => prev.filter((img) => !deletedPhotos.has(`${img.user_id}:${img.image_url}`)));
    }
  };

  const handleApproveImage = async (imageId: string) => {
    try {
      setApprovingImages(prev => ({ ...prev, [imageId]: true }));

      // Get image details before approving
      const imageToApprove = pendingImages.find(img => img.id === imageId);
      
      const { error } = await supabase.rpc('approve_image', {
        image_id: imageId,
        admin_notes: 'Approved by admin'
      });

      if (error) throw error;

      // Send push notification to user
      if (imageToApprove?.user_id) {
        try {
          await sendAdminNotification(
            'Your photo is approved',
            "It's now on your profile for people to see.",
            imageToApprove.user_id
          );
          void 0;
        } catch (notifError) {
          console.error('📤 Failed to send approval notification:', notifError);
          // Don't fail the approval if notification fails
        }
      }

      toast({
        title: 'Success',
        description: 'Image approved successfully'
      });

      // Remove the approved image from state immediately
      setPendingImages(prev => prev.filter(img => img.id !== imageId));
    } catch (error) {
      console.error('Error approving image:', error);
      toast({
        title: 'Error',
        description: 'Failed to approve image',
        variant: 'destructive'
      });
    } finally {
      setApprovingImages(prev => ({ ...prev, [imageId]: false }));
    }
  };

  const handleRejectImage = async (imageId: string) => {
    try {
      setRejectingImages(prev => ({ ...prev, [imageId]: true }));

      // Get image details before rejecting - the image being rejected may
      // be coming from the legacy Pending tab or the live Face Review tab.
      const imageToReject = pendingImages.find(img => img.id === imageId)
        || faceReviewImages.find(img => img.id === imageId);

      // reject_image() now marks the row moderation_status='rejected' and
      // frees its image_order slot instead of deleting it, so there's an
      // audit trail of what was rejected and why - the row and its storage
      // file are deliberately left in place, just hidden from other users
      // (RLS only surfaces is_approved = true rows to non-owners).
      const { error } = await supabase.rpc('reject_image', {
        image_id: imageId,
        admin_notes: 'Rejected by admin - inappropriate content'
      });

      if (error) throw error;

      // Send push notification to user - type 'image_rejected' (not the
      // generic 'admin' sendAdminNotification sends) so tapping it routes to
      // Profile instead of Discover; sendAdminNotification's global cooldown
      // is also meant for broadcast-style announcements, not a per-rejection
      // notice that could otherwise get silently suppressed if another admin
      // notification just fired for a different user.
      if (imageToReject?.user_id) {
        try {
          await sendNotification({
            title: 'Photo not approved',
            body: "One photo didn't meet our guidelines. Add a new one anytime.",
            userId: imageToReject.user_id,
            type: 'image_rejected',
          });
        } catch (notifError) {
          console.error('📤 Failed to send rejection notification:', notifError);
          // Don't fail the rejection if notification fails
        }
      }

      toast({
        title: 'Success',
        description: 'Image rejected and hidden from other users'
      });

      // Remove the rejected image from whichever list it was showing in
      setPendingImages(prev => prev.filter(img => img.id !== imageId));
      setFaceReviewImages(prev => prev.filter(img => img.id !== imageId));
    } catch (error) {
      console.error('Error rejecting image:', error);
      toast({
        title: 'Error',
        description: 'Failed to reject image',
        variant: 'destructive'
      });
    } finally {
      setRejectingImages(prev => ({ ...prev, [imageId]: false }));
    }
  };

  const handleClearFaceReview = async (imageId: string) => {
    try {
      setClearingFaceReview(prev => ({ ...prev, [imageId]: true }));

      // Just clears moderation_reason - the photo was already live the
      // whole time, this only marks that a human looked at it.
      const { error } = await supabase.rpc('clear_face_review', {
        image_id: imageId,
        admin_notes: 'Reviewed by admin - no issue found'
      });

      if (error) throw error;

      toast({
        title: 'Success',
        description: 'Marked as reviewed'
      });

      setFaceReviewImages(prev => prev.filter(img => img.id !== imageId));
    } catch (error) {
      console.error('Error clearing face review:', error);
      toast({
        title: 'Error',
        description: 'Failed to mark as reviewed',
        variant: 'destructive'
      });
    } finally {
      setClearingFaceReview(prev => ({ ...prev, [imageId]: false }));
    }
  };

  const handleIgnoreReport = async (reportId: string) => {
    try {
      setProcessingReports(prev => ({ ...prev, [reportId]: true }));

      const { error } = await supabase
        .from('reported_images')
        .update({
          status: 'ignored',
          reviewed_by: (await supabase.auth.getUser()).data.user?.id,
          reviewed_at: new Date().toISOString(),
          admin_notes: 'Report reviewed and ignored by admin'
        })
        .eq('id', reportId);

      if (error) throw error;

      toast({
        title: 'Success',
        description: 'Report ignored successfully'
      });

      dismissReport(reportId);
    } catch (error) {
      console.error('Error ignoring report:', error);
      toast({
        title: 'Error',
        description: 'Failed to ignore report',
        variant: 'destructive'
      });
    } finally {
      setProcessingReports(prev => ({ ...prev, [reportId]: false }));
    }
  };

  const handleDeleteReportedImage = async (reportId: string, imageUrl: string, reportedUserId: string) => {
    // The card leaves the screen straight away; the database/storage work below takes a few seconds.
    // If it fails the card is put back.
    const removedReport = reportedImages.find((r) => r.id === reportId);
    const removedAt = reportedImages.findIndex((r) => r.id === reportId);
    dismissReport(reportId);
    try {
      setProcessingReports(prev => ({ ...prev, [reportId]: true }));

      // Delete from database - try specific user/image combination first
      const { error: deleteError } = await supabase
        .from('user_images')
        .delete()
        .eq('image_url', imageUrl)
        .eq('user_id', reportedUserId);

      if (deleteError) {
        console.error('Delete specific image error:', deleteError);
        
        // Try deleting by URL only as fallback
        const { error: deleteByUrlError } = await supabase
          .from('user_images')
          .delete()
          .eq('image_url', imageUrl);

        if (deleteByUrlError) {
          console.error('Delete by URL error:', deleteByUrlError);
          throw deleteByUrlError;
        }
      }

      // Send push notification to user about image deletion - see the
      // matching comment in handleRejectImage above for why this uses
      // sendNotification/'image_rejected' rather than sendAdminNotification.
      // Not awaited: the admin should not wait on the push.
      void sendNotification({
        title: 'Photo not approved',
        body: "One photo didn't meet our guidelines. Add a new one anytime.",
        userId: reportedUserId,
        type: 'image_rejected',
      }).catch((notifError) => console.error('📤 Failed to send deletion notification:', notifError));

      // Delete from storage. The object path is "<userId>/<file>", so take everything
      // after the bucket name, not just the last segment. Storage delete is limited
      // to the file's owner by RLS, so for an admin this can remove nothing - track it
      // so the confirmation below doesn't claim more than happened.
      let storageRemoved = false;
      try {
        const marker = '/user-photos/';
        const idx = imageUrl.indexOf(marker);
        const objectPath = idx >= 0
          ? decodeURIComponent(imageUrl.slice(idx + marker.length).split('?')[0])
          : imageUrl.split('/').pop();
        if (objectPath) {
          const { data: removed, error: storageError } = await supabase.storage
            .from('user-photos')
            .remove([objectPath]);

          if (storageError) {
            console.error('Storage deletion error:', storageError);
            // Continue even if storage deletion fails
          } else {
            storageRemoved = (removed?.length ?? 0) > 0;
          }
        }
      } catch (storageError) {
        console.error('Storage deletion exception:', storageError);
        // Continue even if storage deletion fails
      }

      // Update the report status
      const { error: updateReportError } = await supabase
        .from('reported_images')
        .update({
          status: 'resolved',
          reviewed_by: (await supabase.auth.getUser()).data.user?.id,
          reviewed_at: new Date().toISOString(),
          admin_notes: 'Image permanently deleted by admin due to inappropriate content'
        })
        .eq('id', reportId);

      if (updateReportError) {
        console.error('Update report error:', updateReportError);
        throw updateReportError;
      }

      toast({
        title: 'Success',
        description: storageRemoved
          ? 'Inappropriate image permanently deleted from database and storage'
          : 'Image removed from the app. The stored file could not be deleted (storage only lets the owner delete it).'
      });

      setPendingImages((prev) => prev.filter((img) => img.user_id !== reportedUserId || img.image_url !== imageUrl));
      setFaceReviewImages((prev) => prev.filter((img) => img.user_id !== reportedUserId || img.image_url !== imageUrl));
    } catch (error) {
      console.error('Error deleting reported image:', error);
      if (removedReport) {
        setReportedImages((prev) => {
          if (prev.some((r) => r.id === reportId)) return prev;
          const next = [...prev];
          next.splice(Math.min(Math.max(removedAt, 0), next.length), 0, removedReport);
          return next;
        });
        setReportedTotal((total) => total + 1);
        fetchReportCounts();
      }
      toast({
        title: 'Error',
        description: 'Failed to permanently delete reported image',
        variant: 'destructive'
      });
    } finally {
      setProcessingReports(prev => ({ ...prev, [reportId]: false }));
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'pending':
        return <Badge variant="secondary" className="bg-yellow-100 text-yellow-800"><Clock className="w-3 h-3 mr-1" />Pending</Badge>;
      case 'resolved':
        return <Badge variant="secondary" className="bg-green-100 text-green-800"><CheckCircle className="w-3 h-3 mr-1" />Resolved</Badge>;
      case 'ignored':
        return <Badge variant="secondary" className="bg-gray-100 text-gray-800"><XCircle className="w-3 h-3 mr-1" />Ignored</Badge>;
      default:
        return <Badge variant="secondary">{status}</Badge>;
    }
  };

  const handleImageClick = (imageUrl: string) => {
    setViewerImages([imageUrl]);
    setViewerInitialIndex(0);
    setViewerOpen(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Eye className="w-4 h-4 text-pink-200" />
        <h2 className="text-base font-semibold text-white">Image Moderation</h2>
      </div>

      <ImageViewer
        isOpen={viewerOpen}
        onClose={() => setViewerOpen(false)}
        images={viewerImages}
        initialIndex={viewerInitialIndex}
      />

      {croppingImage && (
        <React.Suspense fallback={null}>
          <PhotoCropModal
            imageUrl={croppingImage.url}
            userId={croppingImage.userId}
            onClose={() => setCroppingImage(null)}
            onSaved={async (newUrl) => {
              // uploadCroppedPhoto only repoints the live user_images row.
              // reported_images.image_url is its own frozen snapshot from
              // report time, so it has to be updated here too, or this tab's
              // thumbnail keeps showing the pre-crop photo forever.
              if (croppingImage.reportedImageId) {
                const { error } = await supabase
                  .from('reported_images')
                  .update({ image_url: newUrl })
                  .eq('id', croppingImage.reportedImageId);
                if (error) console.error('Error updating reported_images snapshot:', error);
              }
              setCroppingImage(null);
              fetchPendingImages();
              fetchReportedImages();
            }}
          />
        </React.Suspense>
      )}

      <Tabs defaultValue="pending" className="w-full">
        <TabsList className="flex w-full overflow-x-auto justify-start gap-1">
          <TabsTrigger value="pending" className="flex items-center gap-2 text-xs shrink-0">
            <Clock className="w-3 h-3" />
            Pending Approval ({pendingImages.length})
          </TabsTrigger>
          <TabsTrigger value="face-review" className="flex items-center gap-2 text-xs shrink-0">
            <Eye className="w-3 h-3" />
            Needs a Glance ({faceReviewImages.length})
          </TabsTrigger>
          <TabsTrigger value="reported" className="flex items-center gap-2 text-xs shrink-0">
            <AlertTriangle className="w-3 h-3" />
            Reported Images ({reportCounts.all ?? (reportFilter === 'all' ? reportedTotal : '...')})
          </TabsTrigger>
          <TabsTrigger value="no-photos" className="flex items-center gap-2 text-xs shrink-0">
            <Camera className="w-3 h-3" />
            No Photos ({noPhotoTotal ?? '...'})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="pending" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Clock className="w-4 h-4" />
                Images Pending Approval
              </CardTitle>
            </CardHeader>
            <CardContent>
              {loadingPending ? (
                <div className="text-center py-6 text-sm">Loading pending images...</div>
              ) : pendingImages.length === 0 ? (
                <div className="text-center py-6 text-gray-500 text-sm">No images pending approval</div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {pendingImages.map((image) => (
                    <Card key={image.id} className="border-yellow-200">
                      <CardContent className="p-2">
                        <div className="relative mb-2">
                          {brokenImageIds.has(image.id) ? (
                            <div className="w-full aspect-[3/4] rounded-md bg-neutral-800 border border-pink-500/20 flex flex-col items-center justify-center gap-1 text-gray-500">
                              <ImageOff className="w-5 h-5" />
                              <span className="text-[10px]">Unavailable</span>
                            </div>
                          ) : (
                            <img
                              loading="lazy"
                              decoding="async"
                              src={getRawStorageUrl(image.image_url)}
                              alt="Pending approval"
                              className="w-full aspect-[3/4] object-contain bg-neutral-900 rounded-md cursor-pointer hover:opacity-90 transition-opacity"
                              onClick={() => handleImageClick(image.image_url)}
                              onError={() => setBrokenImageIds((prev) => new Set(prev).add(image.id))}
                            />
                          )}
                          <Badge className={`absolute top-1 right-1 text-[10px] h-4 ${
                            image.moderation_status === 'flagged' ? 'bg-red-500' : 'bg-yellow-500'
                          }`}>
                            {image.moderation_status === 'flagged' ? 'Flagged' : 'Pending'}
                          </Badge>
                        </div>

                        <div className="space-y-1 mb-2">
                          <div className="flex items-center gap-1 text-[10px]">
                            <User className="w-2.5 h-2.5" />
                            <span className="font-medium truncate">
                              {image.profile ?
                                `${image.profile.first_name} ${image.profile.last_name}` :
                                'Unknown User'
                              }
                            </span>
                          </div>
                          {image.moderation_reason && (
                            <div className="flex items-center gap-1 text-[9px] text-red-500">
                              <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate">
                                {MODERATION_REASON_LABELS[image.moderation_reason] || image.moderation_reason}
                                {image.moderation_reason === 'face_mismatch' && typeof image.face_similarity === 'number'
                                  ? ` (${Math.round(image.face_similarity)}%)`
                                  : ''}
                              </span>
                            </div>
                          )}
                          <div className="text-[9px] text-gray-500">
                            {new Date(image.created_at).toLocaleDateString()}
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {onViewProfile && (
                            <Button
                              size="icon"
                              variant="outline"
                              className="text-blue-600 hover:text-blue-700 h-7 w-7"
                              title="View User"
                              onClick={() => onViewProfile(image.user_id)}
                              disabled={approvingImages[image.id] || rejectingImages[image.id]}
                            >
                              <Eye className="w-3 h-3" />
                            </Button>
                          )}
                          <Button
                            size="icon"
                            variant="outline"
                            className="h-7 w-7"
                            title="Crop photo"
                            onClick={() => setCroppingImage({ userId: image.user_id, url: image.image_url })}
                            disabled={approvingImages[image.id] || rejectingImages[image.id]}
                          >
                            <Pencil className="w-3 h-3" />
                          </Button>
                          <Button
                            size="icon"
                            className="bg-green-600 hover:bg-green-700 h-7 w-7"
                            title="Approve"
                            onClick={() => handleApproveImage(image.id)}
                            disabled={approvingImages[image.id]}
                          >
                            <CheckCircle className="w-3 h-3" />
                          </Button>
                          <Button
                            size="icon"
                            variant="destructive"
                            className="h-7 w-7"
                            title="Delete"
                            aria-label="Delete"
                            onClick={() => handleRejectImage(image.id)}
                            disabled={rejectingImages[image.id]}
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="no-photos" className="mt-4">
          <NoPhotoUsersTab onViewProfile={onViewProfile} deletedUserIds={deletedUserIds} onTotal={setNoPhotoTotal} />
        </TabsContent>

        <TabsContent value="face-review" className="mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Eye className="w-4 h-4" />
                Live Photos Needing a Glance
              </CardTitle>
              <p className="text-xs text-gray-500">
                These are already visible to everyone - AWS Rekognition just couldn't clearly match the face to the
                account's verified identity. Nothing is blocked; this is only a worklist.
              </p>
            </CardHeader>
            <CardContent>
              {loadingFaceReview ? (
                <div className="text-center py-6 text-sm">Loading...</div>
              ) : faceReviewImages.length === 0 ? (
                <div className="text-center py-6 text-gray-500 text-sm">Nothing needs a glance right now</div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {faceReviewImages.map((image) => (
                    <Card key={image.id} className="border-blue-200">
                      <CardContent className="p-2">
                        <div className="relative mb-2">
                          {brokenImageIds.has(image.id) ? (
                            <div className="w-full aspect-[3/4] rounded-md bg-neutral-800 border border-pink-500/20 flex flex-col items-center justify-center gap-1 text-gray-500">
                              <ImageOff className="w-5 h-5" />
                              <span className="text-[10px]">Unavailable</span>
                            </div>
                          ) : (
                            <img
                              loading="lazy"
                              decoding="async"
                              src={getRawStorageUrl(image.image_url)}
                              alt="Live, needs a glance"
                              className="w-full aspect-[3/4] object-contain bg-neutral-900 rounded-md cursor-pointer hover:opacity-90 transition-opacity"
                              onClick={() => handleImageClick(image.image_url)}
                              onError={() => setBrokenImageIds((prev) => new Set(prev).add(image.id))}
                            />
                          )}
                          <Badge className="absolute top-1 right-1 bg-blue-500 text-[10px] h-4">
                            Live
                          </Badge>
                        </div>

                        <div className="space-y-1 mb-2">
                          <div className="flex items-center gap-1 text-[10px]">
                            <User className="w-2.5 h-2.5" />
                            <span className="font-medium truncate">
                              {image.profile ?
                                `${image.profile.first_name} ${image.profile.last_name}` :
                                'Unknown User'
                              }
                            </span>
                          </div>
                          {image.moderation_reason && (
                            <div className="flex items-center gap-1 text-[9px] text-blue-500">
                              <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate">
                                {MODERATION_REASON_LABELS[image.moderation_reason] || image.moderation_reason}
                                {typeof image.face_similarity === 'number'
                                  ? ` (${Math.round(image.face_similarity)}%)`
                                  : ''}
                              </span>
                            </div>
                          )}
                          <div className="text-[9px] text-gray-500">
                            {new Date(image.created_at).toLocaleDateString()}
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {onViewProfile && (
                            <Button
                              size="icon"
                              variant="outline"
                              className="text-blue-600 hover:text-blue-700 h-7 w-7"
                              title="View User"
                              onClick={() => onViewProfile(image.user_id)}
                              disabled={clearingFaceReview[image.id] || rejectingImages[image.id]}
                            >
                              <Eye className="w-3 h-3" />
                            </Button>
                          )}
                          <Button
                            size="icon"
                            className="bg-green-600 hover:bg-green-700 h-7 w-7"
                            title="Looks fine - mark reviewed"
                            onClick={() => handleClearFaceReview(image.id)}
                            disabled={clearingFaceReview[image.id]}
                          >
                            <CheckCircle className="w-3 h-3" />
                          </Button>
                          <Button
                            size="icon"
                            variant="destructive"
                            className="h-7 w-7"
                            title="Delete"
                            aria-label="Delete"
                            onClick={() => handleRejectImage(image.id)}
                            disabled={rejectingImages[image.id]}
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="reported" className="mt-4">
          <Card>
            <CardHeader className="pb-3 space-y-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <AlertTriangle className="w-4 h-4" />
                Reported Images
                {reportFilter !== 'all' && !loadingReported && (
                  <span className="ml-auto text-xs font-normal text-gray-500">{reportedTotal} in this filter</span>
                )}
              </CardTitle>
              {/* Category chips: server-side filter on admin_notes, one count query each. */}
              <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 md:flex-wrap md:overflow-visible" role="group" aria-label="Filter reports">
                {REPORT_FILTER_CHIPS
                  .filter((c) => c.always || c.key === reportFilter || (reportCounts[c.key] ?? 0) > 0)
                  .map((c) => {
                    const active = c.key === reportFilter;
                    const count = reportCounts[c.key];
                    return (
                      <button
                        key={c.key}
                        type="button"
                        aria-pressed={active}
                        disabled={!!bulkProgress}
                        onClick={() => changeReportFilter(c.key)}
                        className={`shrink-0 inline-flex items-center gap-1.5 rounded-full border px-3 h-7 text-xs font-medium whitespace-nowrap transition-colors disabled:opacity-50 ${
                          active
                            ? 'border-transparent bg-pink-600 text-white'
                            : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
                        }`}
                      >
                        {c.chip}
                        {typeof count === 'number' && (
                          <span className={`tabular-nums ${active ? 'text-pink-100' : 'text-gray-400'}`}>{count}</span>
                        )}
                      </button>
                    );
                  })}
              </div>
            </CardHeader>
            <CardContent className={selectedReports.size > 0 || bulkProgress ? 'pb-44 md:pb-28' : undefined}>
              {!loadingReported && reportedImages.length > 0 && (
                <div className="mb-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={allShownSelected}
                    disabled={!!bulkProgress}
                    onClick={toggleSelectAllShown}
                    className="inline-flex h-8 items-center gap-2 rounded-md pr-2 text-xs font-medium text-gray-700 disabled:opacity-50"
                  >
                    <span className={`flex h-5 w-5 items-center justify-center rounded-md border-2 ${allShownSelected ? 'border-transparent bg-pink-600 text-white' : 'border-gray-300 bg-white'}`}>
                      {allShownSelected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                    </span>
                    Select all shown ({reportedImages.length})
                  </button>
                  <span className="hidden md:inline text-[11px] text-gray-400">Shift-click to select a range · Esc clears</span>
                </div>
              )}
              {loadingReported ? (
                <div className="text-center py-6 text-sm">Loading reported images...</div>
              ) : reportedImages.length === 0 ? (
                <div className="text-center py-6 text-gray-500 text-sm">No reported images</div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {reportedImages.map((report, index) => {
                    const selected = selectedReports.has(report.id);
                    const busy = !!processingReports[report.id] || !!bulkProgress;
                    return (
                    <Card
                      key={report.id}
                      data-report-id={report.id}
                      className={`transition-shadow ${selected ? 'border-pink-500 ring-2 ring-pink-500' : 'border-red-200'}`}
                    >
                      <CardContent className="p-3">
                        <div className="relative mb-2">
                          {brokenImageIds.has(report.id) ? (
                            <div className="w-full aspect-[3/4] rounded-lg bg-neutral-800 border border-pink-500/20 flex flex-col items-center justify-center gap-1 text-gray-500">
                              <ImageOff className="w-6 h-6" />
                              <span className="text-[10px]">Unavailable</span>
                            </div>
                          ) : (
                            <img
                              loading="lazy"
                              decoding="async"
                              src={getRawStorageUrl(report.image_url)}
                              alt="Reported content"
                              className="w-full aspect-[3/4] max-h-[26rem] object-contain bg-neutral-900 rounded-lg cursor-pointer hover:opacity-90 transition-opacity"
                              onClick={() => handleImageClick(report.image_url)}
                              onError={() => setBrokenImageIds((prev) => new Set(prev).add(report.id))}
                            />
                          )}
                          {/* 44px hit area; the box itself sits in the photo's corner. */}
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={selected}
                            aria-label={selected ? 'Deselect report' : 'Select report'}
                            disabled={busy}
                            onClick={(e) => toggleReportSelected(report.id, index, e.shiftKey)}
                            className="absolute left-0 top-0 flex h-11 w-11 items-center justify-center disabled:opacity-60"
                          >
                            <span className={`flex h-7 w-7 items-center justify-center rounded-md border-2 shadow ${selected ? 'border-white bg-pink-600 text-white' : 'border-white bg-black/30'}`}>
                              {selected && <Check className="h-4 w-4" strokeWidth={3} />}
                            </span>
                          </button>
                          {getStatusBadge(report.status)}
                        </div>

                        {/* Tapping the details also toggles selection (fast on a phone). */}
                        <div
                          className="space-y-1 mb-2 cursor-pointer select-none"
                          onClick={(e) => { if (!busy) toggleReportSelected(report.id, index, e.shiftKey); }}
                        >
                          <div className="text-xs">
                            <div className="font-medium text-red-600">Reported by:</div>
                            <div className="text-[11px]">
                              {report.reporter_profile ?
                                `${report.reporter_profile.first_name} ${report.reporter_profile.last_name}` :
                                'Unknown User'
                              }
                            </div>
                          </div>

                          <div className="text-xs">
                            <div className="font-medium text-gray-700">Image owner:</div>
                            <div className="text-[11px]">
                              {report.reported_user_profile ?
                                `${report.reported_user_profile.first_name} ${report.reported_user_profile.last_name}` :
                                'Unknown User'
                              }
                            </div>
                          </div>

                          <div className="text-xs">
                            <div className="font-medium">Reason:</div>
                            <div className="text-[11px]">{report.reason || 'No reason provided'}</div>
                            {report.status === 'pending' && report.admin_notes && (
                              <div className="mt-0.5 text-[11px] text-gray-500">{report.admin_notes}</div>
                            )}
                          </div>

                          <div className="text-[11px] text-gray-500">
                            Reported: {new Date(report.reported_at).toLocaleDateString()}
                          </div>

                          {report.reviewed_at && (
                            <div className="text-[11px] text-gray-500">
                              Reviewed: {new Date(report.reviewed_at).toLocaleDateString()}
                            </div>
                          )}
                        </div>

                        {report.status === 'pending' && (
                          <div className="flex items-center gap-1.5">
                            {onViewProfile && (
                              <Button
                                size="icon"
                                variant="outline"
                                className="text-blue-600 hover:text-blue-700 h-8 w-8 shrink-0"
                                title="View User"
                                aria-label="View user"
                                onClick={() => onViewProfile(report.reported_user_id)}
                                disabled={busy}
                              >
                                <Eye className="w-4 h-4" />
                              </Button>
                            )}
                            <Button
                              size="icon"
                              variant="outline"
                              className="h-8 w-8 shrink-0"
                              title="Crop photo"
                              aria-label="Crop photo"
                              onClick={() => setCroppingImage({ userId: report.reported_user_id, url: report.image_url, reportedImageId: report.id })}
                              disabled={busy}
                            >
                              <Pencil className="w-4 h-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="outline"
                              className="h-8 w-8 shrink-0"
                              title="Ignore report"
                              aria-label="Ignore report"
                              onClick={() => handleIgnoreReport(report.id)}
                              disabled={busy}
                            >
                              <XCircle className="w-4 h-4" />
                            </Button>
                            <Button
                              size="icon"
                              variant="destructive"
                              className="h-8 w-8 shrink-0"
                              title="Delete permanently"
                              aria-label="Delete permanently"
                              onClick={() => setConfirmDelete({ ids: [report.id], single: true })}
                              disabled={busy}
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                    );
                  })}
                </div>
              )}
              {!loadingReported && reportedImages.length < reportedTotal && (
                <div className="mt-4 flex justify-center">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-10 md:h-9"
                    onClick={() => fetchReportedImages(reportedImages.length)}
                    disabled={loadingMoreReported || !!bulkProgress}
                  >
                    {loadingMoreReported ? 'Loading...' : `Load more (${reportedTotal - reportedImages.length} left)`}
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Bulk action bar: pinned to the bottom while anything is selected. */}
          {(selectedReports.size > 0 || bulkProgress) && (
            <div className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 shadow-[0_-4px_16px_rgba(0,0,0,0.12)] backdrop-blur pb-[calc(env(safe-area-inset-bottom)+0.5rem)]">
              <div className="mx-auto max-w-5xl px-3 pt-2 text-gray-900">
                {bulkProgress ? (
                  <div className="py-1.5" role="status" aria-live="polite" data-bulk-progress>
                    <div className="mb-1.5 flex items-center gap-2 text-xs font-medium">
                      <Loader2 className="h-4 w-4 animate-spin text-pink-600" />
                      {BULK_PROGRESS[bulkProgress.action]}... {bulkProgress.done} of {bulkProgress.total}
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                      <div
                        className="h-full rounded-full bg-pink-600 transition-[width] duration-300"
                        style={{ width: `${Math.round((bulkProgress.done / Math.max(1, bulkProgress.total)) * 100)}%` }}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-2 md:flex-row md:items-center">
                    <div className="flex items-center justify-between gap-2 md:justify-start">
                      <span className="text-sm font-semibold tabular-nums">{selectedReports.size} selected</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-9 gap-1 px-2 text-xs text-gray-600"
                        onClick={() => setSelectedReports(new Set())}
                      >
                        <X className="h-3.5 w-3.5" /> Clear
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 md:ml-auto md:flex">
                      <Button
                        variant="outline"
                        className="h-11 md:h-9 gap-1.5 text-xs"
                        disabled={loadingMoreReported}
                        onClick={() => runBulkAction('ignore', [...selectedReports])}
                      >
                        <XCircle className="h-4 w-4" /> Ignore
                      </Button>
                      <Button
                        variant="destructive"
                        className="h-11 md:h-9 gap-1.5 text-xs"
                        disabled={loadingMoreReported}
                        onClick={() => setConfirmDelete({ ids: [...selectedReports], single: false })}
                      >
                        <Trash2 className="h-4 w-4" /> Delete permanently
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          <AlertDialog open={!!confirmDelete} onOpenChange={(open) => { if (!open) setConfirmDelete(null); }}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Delete {confirmDelete?.ids.length === 1 ? 'this photo' : `${confirmDelete?.ids.length ?? 0} photos`} permanently?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  The photo{confirmDelete?.ids.length === 1 ? ' is' : 's are'} removed from the member's profile for good and
                  the report{confirmDelete?.ids.length === 1 ? ' is' : 's are'} closed. This can't be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  className="bg-red-600 text-white hover:bg-red-700"
                  onClick={() => {
                    const pending = confirmDelete;
                    setConfirmDelete(null);
                    if (!pending) return;
                    if (pending.single) {
                      const report = reportedImages.find((r) => r.id === pending.ids[0]);
                      if (report) handleDeleteReportedImage(report.id, report.image_url, report.reported_user_id);
                    } else {
                      runBulkAction('delete', pending.ids);
                    }
                  }}
                >
                  Delete permanently
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default ImageModerationPanel; 