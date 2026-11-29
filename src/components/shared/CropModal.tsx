import React, { useState } from 'react';
import type { Area } from 'react-easy-crop';
import CropEditor from '@/components/shared/CropEditor';
import { getCroppedImageBlob } from '@/utils/cropImage';

interface CropModalProps {
  imageUrl: string;
  /** width / height, e.g. 3/4 for a tall portrait frame. */
  aspect: number;
  title?: string;
  helperText?: string;
  onCancel: () => void;
  onCropped: (blob: Blob) => void | Promise<void>;
}

/**
 * Generic crop step (ad images in the admin panel and the Advertisement section) - the same editor as
 * profile photos (CropEditor: fill / fit whole picture, drag, pinch, slider), with no table/bucket coupling:
 * it just hands back the cropped JPEG.
 */
const CropModal: React.FC<CropModalProps> = ({
  imageUrl,
  aspect,
  title = 'Adjust image',
  helperText = 'Drag to move. Pinch or slide to zoom.',
  onCancel,
  onCropped,
}) => {
  const [isProcessing, setIsProcessing] = useState(false);

  const handleConfirm = async (pixels: Area) => {
    if (isProcessing) return;
    setIsProcessing(true);
    try {
      const blob = await getCroppedImageBlob(imageUrl, pixels);
      await onCropped(blob);
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <CropEditor
      imageUrl={imageUrl}
      aspect={aspect}
      title={title}
      description={helperText}
      busy={isProcessing}
      confirmLabel="Done"
      busyLabel="Processing..."
      onCancel={onCancel}
      onConfirm={handleConfirm}
    />
  );
};

export default CropModal;
