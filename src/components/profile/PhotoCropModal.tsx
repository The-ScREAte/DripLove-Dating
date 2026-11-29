import React, { useState } from 'react';
import type { Area } from 'react-easy-crop';
import CropEditor from '@/components/shared/CropEditor';
import { useToast } from '@/hooks/use-toast';
import { supabase } from '@/integrations/supabase/client';
import { getCroppedImageBlob } from '@/utils/cropImage';
import { uploadPhotoThumbnail, withThumbnailPaths } from '@/utils/photoThumbnails';

// Same aspect ratio the app actually displays profile photos in - a tall,
// portrait frame close to the swipe card's own proportions (which itself
// varies slightly by device, but this is representative of all three:
// Discover, Liked Me, and the profile preview all crop with object-cover
// against a box noticeably taller than it is wide).
const PROFILE_PHOTO_ASPECT = 3 / 4;

interface PhotoCropModalProps {
  imageUrl: string;
  /** The untouched original to crop from, when `imageUrl` is itself an earlier crop - so a second edit can
   *  still reach the whole photo. `originalUrl` handed back stays `imageUrl` (the slot being replaced). */
  cropFromUrl?: string;
  userId: string;
  onClose: () => void;
  /** Legacy immediate-save flow (Image Management): uploads right here. */
  onSaved?: (newUrl: string) => void;
  /**
   * Deferred flow (profile preview): hands the cropped result back to the
   * parent WITHOUT uploading, so the user can review it in the real preview
   * and then explicitly Save or Cancel there.
   */
  onApply?: (result: { blob: Blob; previewUrl: string; originalUrl: string }) => void;
}

/**
 * Persists a cropped photo: uploads the blob, repoints the existing
 * user_images row at it (keeps order + approval), and best-effort deletes the
 * old object. Shared by the immediate flow here and the deferred Save in
 * ProfilePreviewModal.
 */
export const uploadCroppedPhoto = async (
  userId: string,
  originalUrl: string,
  blob: Blob
): Promise<string> => {
  const safeFile = new File([blob], `${Date.now()}.jpg`, { type: 'image/jpeg' });
  const fileName = `${userId}/${Date.now()}-${Math.random().toString(36).substring(2)}.jpg`;

  const { data: uploadData, error: uploadError } = await supabase.storage
    .from('user-photos')
    .upload(fileName, safeFile, { contentType: 'image/jpeg', cacheControl: '3600', upsert: false });
  if (uploadError) throw uploadError;

  const storedPath = uploadData?.path;
  if (!storedPath) throw new Error('Upload succeeded but no path returned from storage');
  void uploadPhotoThumbnail(storedPath, safeFile);

  const { data: urlData } = await supabase.storage.from('user-photos').getPublicUrl(storedPath);
  if (!urlData?.publicUrl) throw new Error('Failed to generate public image URL');
  const newUrl = urlData.publicUrl;

  const { error: dbError } = await supabase
    .from('user_images')
    .update({ image_url: newUrl })
    .eq('user_id', userId)
    .eq('image_url', originalUrl);
  if (dbError) throw dbError;

  // Best-effort cleanup of the old object - deliberately not awaited. Nothing
  // downstream depends on it (the DB row already points at newUrl), so it
  // was only adding a third sequential network round-trip to every crop
  // save's perceived latency for zero benefit; errors are still swallowed,
  // it just no longer blocks the caller's UI (toast/spinner) from resolving.
  const urlParts = originalUrl.split('/');
  const bucketIndex = urlParts.findIndex((part) => part === 'user-photos');
  if (bucketIndex !== -1 && bucketIndex < urlParts.length - 1) {
    const oldPath = urlParts.slice(bucketIndex + 1).join('/');
    void supabase.storage.from('user-photos').remove(withThumbnailPaths([oldPath])).catch(() => {});
  }

  return newUrl;
};

const PhotoCropModal: React.FC<PhotoCropModalProps> = ({ imageUrl, cropFromUrl, userId, onClose, onSaved, onApply }) => {
  const { toast } = useToast();
  const [isSaving, setIsSaving] = useState(false);
  const sourceUrl = cropFromUrl || imageUrl;

  const handleSave = async (pixels: Area) => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      const blob = await getCroppedImageBlob(sourceUrl, pixels);

      // Deferred flow: don't touch storage or the database yet - just hand the
      // crop back so it can be previewed, then saved or discarded by the user.
      if (onApply) {
        onApply({ blob, previewUrl: URL.createObjectURL(blob), originalUrl: imageUrl });
        onClose();
        return;
      }

      const newUrl = await uploadCroppedPhoto(userId, imageUrl, blob);
      toast({ title: 'Photo updated', description: 'Your cropped photo has been saved.' });
      onSaved?.(newUrl);
      onClose();
    } catch (error) {
      console.error('Error saving cropped photo:', error);
      toast({
        title: "Couldn't save your cropped photo",
        description: 'Check your connection and try again.',
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <CropEditor
      imageUrl={sourceUrl}
      aspect={PROFILE_PHOTO_ASPECT}
      busy={isSaving}
      confirmLabel={onApply ? 'Done' : 'Save'}
      busyLabel={onApply ? 'Applying...' : 'Saving...'}
      onCancel={onClose}
      onConfirm={handleSave}
    />
  );
};

export default PhotoCropModal;
