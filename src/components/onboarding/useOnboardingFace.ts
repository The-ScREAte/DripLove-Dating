import { useCallback, useEffect, useState } from 'react';
import { fetchMyProfile } from '@/utils/myProfile';
import { useToast } from '@/hooks/use-toast';
import type { OnboardingMode } from './types';

/** localStorage keys the two flows have always used - kept so an interrupted
 *  flow still resumes (and the submit pipelines read the same key). */
export const FACE_STORAGE_KEY: Record<OnboardingMode, string> = {
  register: 'pending_face_verification',
  complete: 'pending_face_verification_profile',
};

/**
 * Face verification state shared by both flows: validates (duplicate check)
 * without indexing, stashes the capture locally until final submit, and - for
 * an already-signed-in user - treats a face already on file as verified.
 */
export function useOnboardingFace(mode: OnboardingMode, userId: string | null) {
  const { toast } = useToast();
  const storageKey = FACE_STORAGE_KEY[mode];
  const [faceVerified, setFaceVerified] = useState(false);
  // true once we know whether a face is already on file (local capture or DB),
  // so the wizard can decide which steps to skip without a flash
  const [faceChecked, setFaceChecked] = useState(false);
  // true once the person taps "Verify": the intro goes away and only the camera shows
  const [capturing, setCapturing] = useState(false);

  // Restore from localStorage on mount.
  useEffect(() => {
    try {
      if (localStorage.getItem(storageKey)) setFaceVerified(true);
    } catch {
      /* storage unavailable - user just verifies again */
    }
  }, [storageKey]);

  // An already-signed-in user may have a face on file (e.g. OAuth user who
  // verified earlier) - that counts, same as the old complete-profile page.
  useEffect(() => {
    if (!userId) {
      setFaceChecked(true);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        // Own full row via get_my_profile (face_descriptor is not publicly readable).
        const { data: profile } = await fetchMyProfile(userId);
        if (!cancelled && profile?.face_descriptor) setFaceVerified(true);
      } finally {
        if (!cancelled) setFaceChecked(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // <FaceVerification> has already checked this capture with the server (face-verify, validate_only:
  // a face is there and it isn't already on another account) before it calls us - so there is no
  // second request here. We only keep the capture on this device until the final submit indexes it.
  const handleFaceVerified = useCallback(
    (faceImageBase64: string) => {
      try {
        localStorage.setItem(storageKey, faceImageBase64);
      } catch {
        // Nowhere to keep it until the account is saved (storage full / blocked).
        toast({ title: "Couldn't save your face check", description: 'Free up some space on your phone and try again.', variant: 'destructive' });
        return;
      }
      setFaceVerified(true);
    },
    [storageKey, toast],
  );

  return {
    faceVerified,
    faceChecked,
    capturing,
    setCapturing,
    handleFaceVerified,
    storageKey,
  };
}
