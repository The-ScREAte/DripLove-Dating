import { useCallback, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { invokeImageModeration } from '@/utils/invokeImageModeration';
import { withRetry } from '@/utils/withRetry';
import { compressImage } from '@/utils/imageCompression';
import { fileToBase64 } from '@/utils/faceVerificationUtils';
import { isSupportedImageFile, MAX_SOURCE_PHOTO_BYTES } from '@/utils/imageNormalizer';
import { uploadPhotoThumbnail, withThumbnailPaths } from '@/utils/photoThumbnails';
import { getFileHash } from '@/utils/fileHash';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from 'react-i18next';
import { shouldApplySuggestion, type PhotoSuggestion } from '@/utils/emailPhotoSuggestion';
import type { ImageUpload } from './types';

interface Options {
  /** The signed-in user who owns photo rows. Null until the account exists
   *  (sign-up creates it only at the very end) - photos picked before then
   *  stay 'pending' and are uploaded for real during the final submit. */
  userId: string | null;
  maxPhotos: number;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const extractStoragePath = (url: string): string | undefined => {
  try {
    const marker = '/storage/v1/object/public/user-photos/';
    const parsed = new URL(url);
    const idx = parsed.pathname.indexOf(marker);
    return idx === -1 ? undefined : decodeURIComponent(parsed.pathname.slice(idx + marker.length));
  } catch {
    return undefined;
  }
};

/**
 * Everything about the photo step, shared by sign-up and complete-profile:
 * picking, HEIC/RAW -> JPEG compression, duplicate detection, live upload +
 * moderation as soon as a photo is picked, cropping, removal and cleanup.
 */
export function useOnboardingPhotos({ userId, maxPhotos }: Options) {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [images, setImages] = useState<ImageUpload[]>([]);
  const [croppingImage, setCroppingImage] = useState<{ preview: string } | null>(null);
  // Always the latest grid (handlers below otherwise see the render they started in).
  const imagesRef = useRef(images);
  imagesRef.current = images;
  // The email profile picture is offered at most once, and never after the
  // person has picked or removed a photo themselves.
  const userTouchedRef = useRef(false);
  const suggestionOfferedRef = useRef(false);

  /** Rebuild the grid from rows already saved for this user (survives reloads,
   *  unlike blob: preview URLs which die with the page that made them). */
  const restoreFromDatabase = useCallback(async (ownerId: string) => {
    const { data: existingRows } = await supabase
      .from('user_images')
      .select('id, image_url, image_order, is_approved, moderation_status')
      .eq('user_id', ownerId)
      .order('image_order', { ascending: true });

    if (existingRows && existingRows.length > 0) {
      setImages(
        existingRows
          .filter((row) => row.image_order > 0)
          .map(
            (row): ImageUpload => ({
              file: null,
              preview: row.image_url,
              status: row.moderation_status === 'rejected' ? 'rejected' : row.is_approved ? 'approved' : 'pending',
              imageId: row.id,
              filePath: extractStoragePath(row.image_url),
            }),
          ),
      );
    }
  }, []);

  // Checks a photo for real (AWS Rekognition) right away, the moment it's
  // picked, instead of deferring to final submit - so the user finds out
  // immediately if a photo needs replacing. Needs a real DB row to attach the
  // result to, which needs the account to exist; before that it falls back to
  // 'pending' and final submit uploads it. Shared by the picker and re-crop.
  const uploadAndModerateImage = (file: File, preview: string, order: number, opts: { suggested?: boolean } = {}) => {
    if (!userId) {
      setImages((prev) => prev.map((img) => (img.preview === preview ? { ...img, status: 'pending' } : img)));
      return;
    }

    (async () => {
      try {
        const fileExt = MIME_TO_EXT[file.type] || 'jpg';
        const uniqueSuffix =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
        const filePath = `${userId}/${uniqueSuffix}.${fileExt}`;

        await withRetry(async () => {
          const { error: uploadError } = await supabase.storage
            .from('user-photos')
            .upload(filePath, file, { contentType: file.type, cacheControl: '3600', upsert: false });
          if (uploadError) throw uploadError;
        });
        // Small copy for grids/cards (best-effort, doesn't block).
        void uploadPhotoThumbnail(filePath, file);

        const {
          data: { publicUrl },
        } = supabase.storage.from('user-photos').getPublicUrl(filePath);

        const insertedRow = await withRetry(async () => {
          const { data, error: dbError } = await supabase
            .from('user_images')
            .insert({ user_id: userId, image_url: publicUrl, image_order: order })
            .select('id')
            .single();
          if (!dbError) return data;
          // A prior attempt's insert may have landed server-side even though the
          // response never made it back; the unique(user_id, image_order)
          // constraint then reports a conflict - treat that as success.
          if (dbError.code === '23505') {
            const { data: existing, error: fetchError } = await supabase
              .from('user_images')
              .select('id')
              .eq('user_id', userId)
              .eq('image_order', order)
              .single();
            if (!fetchError && existing) return existing;
          }
          throw dbError;
        });

        const imageBase64 = await fileToBase64(file);
        const modDecision = await invokeImageModeration(insertedRow.id, imageBase64);

        // A pre-filled email photo the person never chose: if moderation turns
        // it down, it just quietly steps aside (row + file cleaned up) rather
        // than greeting them with a "needs replacing" error for it.
        if (modDecision.status === 'rejected' && opts.suggested) {
          setImages((prev) => prev.filter((img) => img.preview !== preview));
          if (preview.startsWith('blob:')) URL.revokeObjectURL(preview);
          supabase
            .from('user_images')
            .delete()
            .eq('id', insertedRow.id)
            .then(({ error }) => {
              if (error) console.error('Failed to remove declined suggested photo row:', error);
            });
          supabase.storage
            .from('user-photos')
            .remove(withThumbnailPaths([filePath]))
            .then(({ error }) => {
              if (error) console.error('Failed to remove declined suggested photo file:', error);
            });
          return;
        }

        setImages((prev) =>
          prev.map((img) =>
            img.preview === preview
              ? {
                  ...img,
                  status: modDecision.status === 'rejected' ? 'rejected' : 'approved',
                  imageId: insertedRow.id,
                  filePath,
                  moderationMessage: modDecision.message,
                }
              : img,
          ),
        );

        if (modDecision.status === 'rejected') {
          toast({
            title: 'Photo needs replacing',
            description: modDecision.message || "This photo breaks our photo rules. Please choose another.",
            variant: 'destructive',
          });
        }
      } catch (err) {
        console.error('Live moderation failed for a photo:', err);
        // Fall back to deferred behaviour - final submit uploads + moderates it
        // for real since it has no imageId.
        setImages((prev) => prev.map((img) => (img.preview === preview ? { ...img, status: 'pending' } : img)));
      }
    })();
  };

  /** Type/size checks + compression (RAW/HEIC converted first) + hash - the
   *  one path every photo takes, whether picked or pre-filled. `silent` skips
   *  the error toasts (for a pre-filled photo the person never picked). */
  const prepareFile = async (file: File, silent = false): Promise<{ compressedFile: File; fileHash: string } | null> => {
    if (!isSupportedImageFile(file)) {
      if (!silent) {
        toast({
          title: t('profileCompletion.invalidFileType'),
          description: t('profileCompletion.notAnImageFile', { filename: file.name }),
          variant: 'destructive',
        });
      }
      return null;
    }

    if (file.size > MAX_SOURCE_PHOTO_BYTES) {
      if (!silent) {
        toast({
          title: t('profileCompletion.fileTooLarge'),
          description: `${file.name} is over 80MB. Please pick a smaller photo.`,
          variant: 'destructive',
        });
      }
      return null;
    }

    // Compress (typically to JPEG); RAW/HEIC photos are converted here first.
    let compressedFile: File;
    try {
      compressedFile = await compressImage(file);
    } catch (error) {
      console.error('Could not read photo:', error);
      if (!silent) {
        toast({
          title: "Couldn't read this photo",
          description: `We couldn't open ${file.name}. Try saving it as a JPG, then add it again.`,
          variant: 'destructive',
        });
      }
      return null;
    }

    // Hash AFTER compression for accurate duplicate detection.
    const fileHash = await getFileHash(compressedFile);
    return { compressedFile, fileHash };
  };

  const handleFiles = async (fileList: FileList | File[] | null) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    if (images.length + files.length > maxPhotos) {
      toast({
        title: 'Too many photos',
        description: `You can add up to ${maxPhotos} photos.`,
        variant: 'destructive',
      });
      return;
    }

    // `images` is a snapshot from when this handler started - it never reflects
    // the setImages() calls made later in this same loop. These locals are
    // mutated synchronously so in-batch duplicates and photo ordering stay
    // correct (otherwise every file in one selection got the same order and
    // violated unique(user_id, image_order)).
    const seenHashesThisBatch = new Set(images.map((img) => img.hash).filter(Boolean));
    let orderCounter = images.length;

    for (const file of files) {
      const prepared = await prepareFile(file);
      if (!prepared) continue;
      const { compressedFile, fileHash } = prepared;

      if (seenHashesThisBatch.has(fileHash)) {
        toast({
          title: t('profileCompletion.duplicateImage'),
          description: t('profileCompletion.imageAlreadyUploaded'),
          variant: 'destructive',
        });
        continue;
      }
      seenHashesThisBatch.add(fileHash);

      const preview = URL.createObjectURL(compressedFile);
      const newImage: ImageUpload = { file: compressedFile, preview, status: 'moderating', hash: fileHash };

      setImages((prev) => [...prev, newImage]);
      orderCounter++;
      uploadAndModerateImage(compressedFile, preview, orderCounter);
    }
  };

  const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    if (event.target.files?.length) userTouchedRef.current = true;
    await handleFiles(event.target.files);
    event.target.value = '';
  };

  /**
   * Puts the person's email profile picture into slot 1 - exactly as if they
   * had picked that file (same compression, upload and moderation). Only when
   * the grid is still empty and untouched, re-checked after compression so a
   * photo picked meanwhile is never pushed aside. Offered once.
   */
  const applySuggestion = useCallback(
    async (suggestion: PhotoSuggestion) => {
      const canApply = () =>
        shouldApplySuggestion({
          imageCount: imagesRef.current.length,
          userTouchedPhotos: userTouchedRef.current,
          alreadyOffered: suggestionOfferedRef.current,
        });
      if (!canApply()) return;
      suggestionOfferedRef.current = true;

      const prepared = await prepareFile(suggestion.file, true);
      // (offered is already set, so check the rest by hand)
      if (!prepared || imagesRef.current.length > 0 || userTouchedRef.current) return;

      const { compressedFile, fileHash } = prepared;
      const preview = URL.createObjectURL(compressedFile);
      const newImage: ImageUpload = {
        file: compressedFile,
        preview,
        status: 'moderating',
        hash: fileHash,
        suggestedFrom: suggestion.source,
      };
      imagesRef.current = [newImage];
      setImages((prev) => (prev.length === 0 ? [newImage] : prev));
      uploadAndModerateImage(compressedFile, preview, 1, { suggested: true });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [userId],
  );

  /** Swap one photo for a newly picked file, keeping its place (used by
   *  "Change" on the pre-filled email photo, so the new pick stays the main one). */
  const replaceImage = async (preview: string, file: File | null | undefined) => {
    if (!file) return;
    userTouchedRef.current = true;
    const prepared = await prepareFile(file);
    if (!prepared) return;
    const { compressedFile, fileHash } = prepared;

    const current = imagesRef.current;
    const index = current.findIndex((img) => img.preview === preview);
    if (index === -1) return handleFiles([file]);
    if (current.some((img, i) => i !== index && img.hash === fileHash)) {
      toast({
        title: t('profileCompletion.duplicateImage'),
        description: t('profileCompletion.imageAlreadyUploaded'),
        variant: 'destructive',
      });
      return;
    }

    const original = current[index];
    const newPreview = URL.createObjectURL(compressedFile);
    setImages((prev) =>
      prev.map((img) =>
        img.preview === preview
          ? { file: compressedFile, preview: newPreview, status: 'moderating', hash: fileHash }
          : img,
      ),
    );
    if (preview.startsWith('blob:')) URL.revokeObjectURL(preview);

    // Clear the old row first so the new one can take its image_order.
    if (original.imageId) {
      const { error } = await supabase.from('user_images').delete().eq('id', original.imageId);
      if (error) console.error('Failed to remove replaced photo row:', error);
    }
    if (original.filePath) {
      supabase.storage
        .from('user-photos')
        .remove(withThumbnailPaths([original.filePath]))
        .then(({ error }) => {
          if (error) console.error('Failed to remove replaced photo file:', error);
        });
    }
    uploadAndModerateImage(compressedFile, newPreview, index + 1);
  };

  const removeImage = (preview: string) => {
    userTouchedRef.current = true;
    const removed = images.find((img) => img.preview === preview);
    setImages((prev) => prev.filter((img) => img.preview !== preview));
    if (preview.startsWith('blob:')) URL.revokeObjectURL(preview);
    if (removed?.sourcePreview && removed.sourcePreview !== preview && removed.sourcePreview.startsWith('blob:')) {
      URL.revokeObjectURL(removed.sourcePreview);
    }

    // Already live-checked (a real row exists) - clean both up now instead of
    // leaving an orphaned row/file behind.
    if (removed?.imageId) {
      supabase
        .from('user_images')
        .delete()
        .eq('id', removed.imageId)
        .then(({ error }) => {
          if (error) console.error('Failed to remove photo row:', error);
        });
    }
    if (removed?.filePath) {
      supabase.storage
        .from('user-photos')
        .remove(withThumbnailPaths([removed.filePath]))
        .then(({ error }) => {
          if (error) console.error('Failed to remove photo file:', error);
        });
    }
  };

  const handleCroppedImage = ({ blob, previewUrl, originalUrl }: { blob: Blob; previewUrl: string; originalUrl: string }) => {
    const original = images.find((img) => img.preview === originalUrl);
    const croppedFile = new File([blob], original?.file?.name || 'cropped.jpg', { type: 'image/jpeg' });
    const order = images.findIndex((img) => img.preview === originalUrl) + 1;

    setImages((prev) =>
      prev.map((img) => {
        if (img.preview !== originalUrl) return img;
        // Keep the photo as first picked (for re-editing); only an earlier crop's preview is let go.
        const sourcePreview = img.sourcePreview ?? img.preview;
        if (img.preview !== sourcePreview && img.preview.startsWith('blob:')) URL.revokeObjectURL(img.preview);
        return {
          ...img,
          sourcePreview,
          file: croppedFile,
          preview: previewUrl,
          status: 'moderating',
          imageId: undefined,
          filePath: undefined,
          moderationMessage: undefined,
        };
      }),
    );
    setCroppingImage(null);

    // The crop changed the pixels, so the old row/file points at stale content.
    if (original?.imageId) {
      supabase
        .from('user_images')
        .delete()
        .eq('id', original.imageId)
        .then(({ error }) => {
          if (error) console.error('Failed to remove pre-crop photo row:', error);
        });
    }
    if (original?.filePath) {
      supabase.storage
        .from('user-photos')
        .remove(withThumbnailPaths([original.filePath]))
        .then(({ error }) => {
          if (error) console.error('Failed to remove pre-crop photo file:', error);
        });
    }
    uploadAndModerateImage(croppedFile, previewUrl, order > 0 ? order : images.length + 1);
  };

  return {
    images,
    setImages,
    croppingImage,
    setCroppingImage,
    handleImageUpload,
    applySuggestion,
    replaceImage,
    removeImage,
    handleCroppedImage,
    restoreFromDatabase,
  };
}
