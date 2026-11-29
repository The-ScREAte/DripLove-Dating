// Canvas-based crop: takes a source image URL and a pixel crop rect (as returned by react-easy-crop's
// onCropComplete) and produces a JPEG of exactly that rect, at a fixed output width so every cropped photo
// is a consistent, predictable size.
//
// The rect may reach PAST the photo's edges: the editor lets people zoom out until the whole photo fits in
// the portrait frame. Whatever the photo doesn't cover is filled with a soft, blurred, darkened copy of the
// same photo (no black bars), and the photo itself is drawn sharp on top.
export interface PixelCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

const loadImage = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });

/** Where the whole source image lands on the output canvas for a given crop rect (pure; unit-tested). */
export const cropDrawRect = (pixelCrop: PixelCrop, imageWidth: number, imageHeight: number, outputWidth: number) => {
  const scale = outputWidth / pixelCrop.width;
  return {
    outputWidth,
    outputHeight: Math.round(pixelCrop.height * scale),
    dx: -pixelCrop.x * scale,
    dy: -pixelCrop.y * scale,
    dw: imageWidth * scale,
    dh: imageHeight * scale,
  };
};

/** True when the crop rect reaches past the photo, i.e. part of the frame needs filling. */
export const cropLeavesGaps = (pixelCrop: PixelCrop, imageWidth: number, imageHeight: number): boolean =>
  pixelCrop.x < -0.5 || pixelCrop.y < -0.5 ||
  pixelCrop.x + pixelCrop.width > imageWidth + 0.5 || pixelCrop.y + pixelCrop.height > imageHeight + 0.5;

export const getCroppedImageBlob = async (
  imageSrc: string,
  pixelCrop: PixelCrop,
  outputWidth = 1000
): Promise<Blob> => {
  const image = await loadImage(imageSrc);
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  const r = cropDrawRect(pixelCrop, iw, ih, outputWidth);

  const canvas = document.createElement('canvas');
  canvas.width = r.outputWidth;
  canvas.height = r.outputHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not get canvas context');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (cropLeavesGaps(pixelCrop, iw, ih)) {
    // Backdrop: the photo scaled to cover the frame, blurred by drawing it tiny and scaling it back up (works
    // on every WebView, unlike ctx.filter), then darkened a little so the sharp photo stands out.
    const tiny = document.createElement('canvas');
    tiny.width = 24;
    tiny.height = Math.max(1, Math.round(24 * (r.outputHeight / r.outputWidth)));
    const tctx = tiny.getContext('2d');
    if (tctx) {
      const cover = Math.max(tiny.width / iw, tiny.height / ih);
      const cw = iw * cover;
      const ch = ih * cover;
      tctx.drawImage(image, (tiny.width - cw) / 2, (tiny.height - ch) / 2, cw, ch);
      ctx.drawImage(tiny, 0, 0, r.outputWidth, r.outputHeight);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
      ctx.fillRect(0, 0, r.outputWidth, r.outputHeight);
    } else {
      ctx.fillStyle = '#0b0b10';
      ctx.fillRect(0, 0, r.outputWidth, r.outputHeight);
    }
  }

  ctx.drawImage(image, 0, 0, iw, ih, r.dx, r.dy, r.dw, r.dh);

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas is empty'));
      },
      'image/jpeg',
      0.9
    );
  });
};
