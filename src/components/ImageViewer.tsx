
import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { X } from 'lucide-react';
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, CarouselApi } from '@/components/ui/carousel';

interface ImageViewerProps {
  isOpen: boolean;
  onClose: () => void;
  images: string[];
  initialIndex?: number;
}

const ImageViewer = ({ isOpen, onClose, images, initialIndex = 0 }: ImageViewerProps) => {
  const [api, setApi] = useState<CarouselApi>();
  const [current, setCurrent] = useState(initialIndex);

  useEffect(() => {
    if (!api) return;

    setCurrent(initialIndex);
    // jump (no slide): opening on photo 3 must not scroll there from photo 1 while the dialog is still arriving
    api.scrollTo(initialIndex, true);
  }, [api, initialIndex, isOpen]);

  useEffect(() => {
    if (!api) return;

    api.on("select", () => {
      setCurrent(api.selectedScrollSnap());
    });
  }, [api]);

  if (!images || images.length === 0) return null;

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogTitle className="sr-only">Image Viewer</DialogTitle>
      <DialogDescription className="sr-only">View and navigate through user photos</DialogDescription>
      {/* dvh (not vh) throughout so mobile browser chrome collapsing/
          expanding can't make this taller than what's actually visible - vh
          is computed against the largest possible viewport, dvh against the
          current one. overflow-hidden is a hard backstop: whatever the photo's
          own aspect ratio, it can never push content past the screen edge. */}
      <DialogContent className="max-w-4xl max-h-[90dvh] p-0 bg-black/95 overflow-hidden">
        <div className="relative w-full h-full overflow-hidden">
          {/* Close button */}
          <Button variant="quiet" size="sm" className="text-white absolute top-4 right-4 z-50"
            onClick={onClose}
          >
            <X className="w-5 h-5" />
          </Button>

          {/* Image counter */}
          {images.length > 1 && (
            <div className="absolute top-4 left-4 z-50 bg-black/50 text-white px-3 py-1 rounded-full text-sm">
              {current + 1} / {images.length}
            </div>
          )}

          <Carousel setApi={setApi} opts={{ startIndex: initialIndex }} className="w-full h-[80dvh]">
            <CarouselContent>
              {images.map((image, index) => (
                <CarouselItem key={index}>
                  <div className="flex items-center justify-center h-[80dvh] p-4">
                    {/* data-fade: the photo fades in when it has loaded (motion.css) instead of popping in */}
                    <img loading="lazy" decoding="async" data-fade
                      src={image}
                      alt={`Image ${index + 1}`}
                      className="max-w-full max-h-full w-auto h-auto object-contain rounded-lg"
                    />
                  </div>
                </CarouselItem>
              ))}
            </CarouselContent>
            
            {images.length > 1 && (
              <>
                <CarouselPrevious className="left-4 bg-black/50 border-white/20 text-white hover:bg-black/70" />
                <CarouselNext className="right-4 bg-black/50 border-white/20 text-white hover:bg-black/70" />
              </>
            )}
          </Carousel>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default ImageViewer;
