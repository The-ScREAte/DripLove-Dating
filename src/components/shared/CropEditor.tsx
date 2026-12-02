import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Cropper, { Area } from 'react-easy-crop';
import { Minus, Plus } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Slider } from '@/components/ui/slider';
import { Button } from '@/components/ui/button';

export interface CropEditorProps {
  /** The picture to crop (the untouched original where there is one). */
  imageUrl: string;
  /** Frame shape, width / height (3/4 for profile photos). */
  aspect: number;
  title?: string;
  description?: string;
  confirmLabel?: string;
  busyLabel?: string;
  /** Saving / processing: buttons disabled, the dialog can't be dismissed. */
  busy?: boolean;
  onCancel: () => void;
  /** The chosen rect in the picture's pixels. It can reach past the picture's edges (zoomed out to fit). */
  onConfirm: (pixels: Area) => void;
}

/**
 * The one crop editor used everywhere in the app (profile photos in sign-up, complete profile, Profile, the
 * profile preview and the admin tools, and ad images). The frame fills the editor; drag to move, pinch / wheel
 * / slider / buttons to zoom. "Fill frame" covers the frame (the usual crop); "Fit whole photo" zooms out
 * until the entire picture fits, and cropImage.ts fills the space around it with a soft blurred copy.
 */
const CropEditor: React.FC<CropEditorProps> = ({
  imageUrl,
  aspect,
  title = 'Adjust photo',
  description = 'Drag to move. Pinch or slide to zoom. This is exactly how it will show.',
  confirmLabel = 'Done',
  busyLabel = 'Saving...',
  busy = false,
  onCancel,
  onConfirm,
}) => {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  // The frame fills the editor (the given shape, as large as fits). Two zooms matter for it:
  //   fill = the photo covers the whole frame (the usual crop)
  //   fit  = the WHOLE photo fits inside the frame; the space around it is filled with a soft blurred copy of
  //          the photo when saved (see cropImage.ts)
  // A callback ref: the dialog mounts its content a moment after this component, so the box is measured when
  // it actually appears (and again whenever it changes size).
  const [boxEl, setBoxEl] = useState<HTMLDivElement | null>(null);
  // The cropper measures its box once, when it starts. The dialog opens with a short zoom-in (scaled to 95% for
  // 200ms), so starting it straight away made it measure a box 5% too small - the saved picture then didn't
  // match what was on screen. It starts once the dialog has finished opening.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSettled(true), 240);
    return () => window.clearTimeout(id);
  }, []);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [media, setMedia] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = boxEl;
    if (!el) return;
    const measure = () => {
      const pad = 20;
      let h = el.clientHeight - pad * 2;
      let w = h * aspect;
      if (w > el.clientWidth - pad * 2) { w = el.clientWidth - pad * 2; h = w / aspect; }
      if (w > 40 && h > 40) setFrame({ width: Math.round(w), height: Math.round(h) });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [boxEl, aspect]);
  const fillZoom = frame && media ? Math.max(frame.width / media.width, frame.height / media.height) : 1;
  const fitZoom = frame && media ? Math.min(frame.width / media.width, frame.height / media.height) : 1;
  const lastFillRef = useRef<number | null>(null);
  useEffect(() => {
    // Start on "fill" (and re-fill if the editor resizes before anything was moved).
    if (!frame || !media) return;
    if (lastFillRef.current === null || Math.abs(zoom - lastFillRef.current) < 0.001) {
      setZoom(fillZoom);
      setCrop({ x: 0, y: 0 });
    }
    lastFillRef.current = fillZoom;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillZoom]);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null);

  const onCropComplete = useCallback((_area: Area, pixels: Area) => {
    setCroppedAreaPixels(pixels);
  }, []);

  // The photo's real on-screen size at zoom 1: the image element's layout size (zoom is a transform, which
  // layout size ignores). Read from the page - the size the cropper reports can differ by a few percent, which
  // made "fit whole photo" overshoot the frame.
  const measureMedia = useCallback(() => {
    const img = boxEl?.querySelector('img');
    if (img && img.offsetWidth > 0 && img.offsetHeight > 0) {
      const w = img.offsetWidth;
      const h = img.offsetHeight;
      setMedia((prev) => (prev && Math.abs(prev.width - w) < 0.5 && Math.abs(prev.height - h) < 0.5 ? prev : { width: w, height: h }));
    }
  }, [boxEl]);
  const onMediaLoaded = useCallback(() => {
    requestAnimationFrame(measureMedia);
  }, [measureMedia]);
  useEffect(() => {
    if (frame) requestAnimationFrame(measureMedia);
  }, [frame, measureMedia]);

  const maxZoom = fillZoom * 4;
  const canFit = fitZoom < fillZoom * 0.995;
  const isFit = canFit && Math.abs(zoom - fitZoom) < 0.005 * fillZoom;
  const isFill = Math.abs(zoom - fillZoom) < 0.005 * fillZoom;
  const setZoomClamped = (z: number) => setZoom(Math.min(maxZoom, Math.max(fitZoom, z)));
  const fitWhole = () => { setZoom(fitZoom); setCrop({ x: 0, y: 0 }); };
  const fillFrame = () => { setZoom(fillZoom); setCrop({ x: 0, y: 0 }); };
  const zoomStep = fillZoom * 0.2;

  const chip = (active: boolean) =>
    `h-8 min-h-0 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${
      active ? 'bg-white text-black' : 'bg-white/[0.08] text-white/85 active:bg-white/15'
    }`;

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onCancel()}>
      <DialogContent className="sm:max-w-md bg-black border border-pink-500/30 text-white p-4 gap-3">
        <DialogHeader>
          <DialogTitle className="text-white">{title}</DialogTitle>
          <DialogDescription className="text-xs text-white/60">{description}</DialogDescription>
        </DialogHeader>

        {/* The frame is the shape the picture is shown in. Zooming out below "fill" lets the whole picture
            fit; position is only kept inside the picture while it fills the frame. */}
        <div ref={setBoxEl} className="relative w-full overflow-hidden rounded-xl bg-neutral-900" style={{ height: 'clamp(240px, calc(90vh - 300px), 460px)' }}>
          {frame && settled && (
          <Cropper
            image={imageUrl}
            crop={crop}
            zoom={zoom}
            minZoom={fitZoom}
            maxZoom={maxZoom}
            zoomSpeed={0.6}
            aspect={aspect}
            cropSize={frame}
            restrictPosition={zoom >= fillZoom - 0.001}
            onCropChange={setCrop}
            onZoomChange={setZoomClamped}
            onCropComplete={onCropComplete}
            onMediaLoaded={onMediaLoaded}
            // Same CORS mode as getCroppedImageBlob's own load, so "Done/Save" reuses the photo already downloaded
            // for the editor instead of fetching the full image again (seconds on a slow connection).
            mediaProps={{ crossOrigin: 'anonymous' }}
            showGrid
            cropShape="rect"
            style={{ cropAreaStyle: { border: '2px solid rgba(255,255,255,0.9)', borderRadius: 12, boxShadow: '0 0 0 9999em rgba(0,0,0,0.55)' } }}
          />
          )}
        </div>

        <div className="flex items-center gap-2">
          {canFit && (
            <button type="button" className={chip(isFit)} onClick={fitWhole} aria-pressed={isFit}>
              Fit whole photo
            </button>
          )}
          <button type="button" className={chip(isFill)} onClick={fillFrame} aria-pressed={isFill}>
            Fill frame
          </button>
        </div>

        <div className="flex items-center gap-3">
          <button type="button" aria-label="Zoom out" onClick={() => setZoomClamped(zoom - zoomStep)}
            className="flex h-9 w-9 min-h-0 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-white/85 active:bg-white/15">
            <Minus className="h-4 w-4" />
          </button>
          <Slider
            value={[zoom]}
            onValueChange={(v) => setZoomClamped(v[0])}
            min={fitZoom}
            max={maxZoom}
            step={0.005}
            aria-label="Zoom"
            className="w-full"
          />
          <button type="button" aria-label="Zoom in" onClick={() => setZoomClamped(zoom + zoomStep)}
            className="flex h-9 w-9 min-h-0 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-white/85 active:bg-white/15">
            <Plus className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-1 grid grid-cols-2 gap-2">
          <Button type="button" variant="line" size="md" className="text-white" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" variant="primary" size="md" onClick={() => croppedAreaPixels && onConfirm(croppedAreaPixels)} disabled={busy || !croppedAreaPixels}>
            {busy ? busyLabel : confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default CropEditor;
