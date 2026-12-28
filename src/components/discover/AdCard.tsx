import React, { useState, useRef, useEffect } from 'react';
import { ExternalLink, Volume2, VolumeX, Megaphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getDetailImageUrl } from '@/utils/imageOptimizer';
import { supabase } from '@/integrations/supabase/client';

const ADVERTISE_EMAIL = 'driploveinfo@gmail.com';
// Roughly what fits on 2 lines of the card's "about" text at its normal
// width - same threshold the old line-clamp-2 approach targeted.
const ABOUT_TRUNCATE_LENGTH = 80;

interface AdCardProps {
  ad: {
    id: string;
    image_url: string;
    video_url?: string | null;
    media_type?: string;
    name: string;
    about: string;
    link: string | null;
    link_as: string | null;
  };
  onSwipe?: () => void;
  // Routes into Profile's own "Advertisement" section instead of the mailto
  // fallback. Left undefined in contexts where that navigation makes no
  // sense (e.g. the admin panel's preview dialog), where the mailto link
  // still works as a safe default.
  onAdvertiseClick?: () => void;
  // Only true for the real Discover swipe deck - the admin preview dialog
  // and the advertiser's own "Preview ad" both render this same component,
  // and neither of those should count as a real impression/click.
  trackAnalytics?: boolean;
  // True in the Discover deck, where the floating For You / Sign Match / filter bar sits over the top of the card: the
  // Sponsored label and the Advertise pill then start below that bar instead of underneath it (at 320px wide they used
  // to collide with its tabs). The preview dialogs have no such bar.
  clearTopBar?: boolean;
}

const AdCard: React.FC<AdCardProps> = ({ ad, onSwipe, onAdvertiseClick, trackAnalytics, clearTopBar }) => {
  const [isMuted, setIsMuted] = useState(true);
  const [showFullAbout, setShowFullAbout] = useState(false);
  // The picture or video could not load (404, offline, bad URL): a failed video falls back to the ad's picture, a failed
  // picture to the branded backdrop - never a broken-image icon.
  const [videoFailed, setVideoFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const isVideo = ad.media_type === 'video' && !!ad.video_url && !videoFailed;
  // An ad may have no picture at all (image_url is required in the table but can be blank), and a video ad's poster is its image.
  const hasImage = Boolean(ad.image_url && ad.image_url.trim());
  const posterUrl = hasImage ? getDetailImageUrl(ad.image_url) : undefined;
  const showBackdrop = !isVideo && (!hasImage || imageFailed);
  const chipTop = clearTopBar ? 'top-14' : 'top-3';
  const impressionTrackedRef = useRef<string | null>(null);
  const isAboutLong = Boolean(ad.about && ad.about.length > ABOUT_TRUNCATE_LENGTH);
  // Cut at a word boundary so the truncated text doesn't end mid-word right
  // before the "...".
  const truncatedAbout = isAboutLong
    ? ad.about.slice(0, ABOUT_TRUNCATE_LENGTH).replace(/\s+\S*$/, '')
    : ad.about;

  useEffect(() => {
    // Auto-play video when card is displayed
    if (isVideo && videoRef.current) {
      videoRef.current.play().catch(() => {
        // Ignore autoplay errors
      });
    }
  }, [isVideo]);

  useEffect(() => {
    if (!trackAnalytics || !ad.id) return;
    if (impressionTrackedRef.current === ad.id) return; // don't double-count the same card re-rendering
    impressionTrackedRef.current = ad.id;
    supabase.rpc('increment_ad_impression', { ad_id: ad.id }).then(({ error }) => {
      if (error) console.error('Error tracking ad impression:', error);
    });
  }, [trackAnalytics, ad.id]);

  const handleLinkClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (trackAnalytics && ad.id) {
      supabase.rpc('increment_ad_click', { ad_id: ad.id }).then(({ error }) => {
        if (error) console.error('Error tracking ad click:', error);
      });
    }
    if (ad.link) {
      // advertiser-supplied URL: only ever open http(s) (blocks javascript:/data: links)
      try {
        const u = new URL(ad.link, window.location.origin);
        if (u.protocol === 'https:' || u.protocol === 'http:') window.open(u.href, '_blank', 'noopener,noreferrer');
      } catch { /* invalid link: ignore */ }
    }
  };

  const toggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsMuted(!isMuted);
  };

  const toggleAbout = (e: React.MouseEvent) => {
    e.stopPropagation();
    setShowFullAbout((prev) => !prev);
  };

  const handleAdvertiseClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (onAdvertiseClick) {
      onAdvertiseClick();
      return;
    }
    window.open(`mailto:${ADVERTISE_EMAIL}?subject=${encodeURIComponent('Advertising on DripLove')}`, '_blank');
  };

  return (
    <div className="w-full h-full flex flex-col bg-black">
      {/* Full-page Ad Media */}
      <div className="flex-1 relative overflow-hidden">
        {showBackdrop ? (
          <div
            className="w-full h-full flex items-center justify-center bg-gradient-to-br from-pink-600 via-fuchsia-700 to-indigo-900"
            aria-hidden="true"
          >
            <Megaphone className="w-20 h-20 text-white/25" strokeWidth={1.5} />
          </div>
        ) : isVideo ? (
          <>
            <video
              ref={videoRef}
              src={ad.video_url!}
              // The ad's picture shows until the first video frame arrives (no black flash).
              poster={posterUrl}
              muted={isMuted}
              loop
              playsInline
              autoPlay
              onError={() => setVideoFailed(true)}
              className="w-full h-full object-cover"
            />
            {/* Mute/Unmute Button - sits below the Advertise button (same
                top-right corner) so the two never overlap. A 44px touch
                target around a 32px round button (the global 44px button
                min-height used to stretch it into a tall oval). */}
            <button
              onClick={toggleMute}
              className={`absolute end-1.5 ${clearTopBar ? 'top-[5.75rem]' : 'top-12'} z-10 w-11 h-11 min-h-0 flex items-center justify-center`}
              aria-label={isMuted ? 'Unmute' : 'Mute'}
            >
              <span className="w-8 h-8 rounded-full bg-black/50 text-white flex items-center justify-center">
                {isMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </span>
            </button>
          </>
        ) : (
          <img
            // Eager, not lazy: this only ever renders once the ad is
            // already the front card the user is looking at (never
            // off-screen), so "lazy" only added a needless deferral -
            // real preloading now happens ahead of time in
            // useDiscoverAds.ts, well before this card is ever mounted.
            loading="eager"
            decoding="async"
            src={posterUrl}
            alt={ad.name}
            onError={() => setImageFailed(true)}
            className="w-full h-full object-cover"
            // Without this, the browser's native HTML5 image-drag-and-drop
            // takes over the gesture partway through (a plain <img> is
            // draggable="true" by default) - it hijacks mousemove after the
            // first frame or two, which is exactly why the ad card visually
            // froze a few pixels into a drag and never advanced no matter
            // how far the swipe continued. SlideRenderer's own <img> (real
            // profile cards) already sets this for the same reason.
            draggable={false}
          />
        )}
        {/* Feathers up from fully solid black at the very bottom edge - matching
            the opaque black info panel right below it with no visible seam -
            fading out to transparent higher up in the photo/video. */}
        <div className="absolute inset-x-0 bottom-0 h-1/4 bg-gradient-to-t from-black via-black/50 to-transparent pointer-events-none" />

        {/* Sponsored label: always visible text (an icon alone does not tell a member this is an ad). */}
        <div
          className={`absolute ${chipTop} start-3 h-8 bg-black/60 text-white text-[11px] font-semibold ps-2 pe-2.5 rounded-full flex items-center gap-1`}
          aria-label="Sponsored"
        >
          <Megaphone className="w-3.5 h-3.5 text-pink-300" />
          Sponsored
        </div>

        {/* Advertise - far right, same row as the Sponsored label. 32px pill with a 44px touch area (the global 44px
            button min-height used to make the pill itself a fat 44px bar around 10px text). */}
        <button
          onClick={handleAdvertiseClick}
          className={`absolute ${chipTop} end-3 h-8 min-h-0 bg-black/45 text-white/90 border border-white/25 text-[11px] font-semibold px-3 rounded-full before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']`}
        >
          Advertise
        </button>
      </div>

      {/* Ad Info - overlaps the media box above by a hair (negative margin,
          not just touching it) as insurance against subpixel rounding
          between flex children, which otherwise shows as a thin gap/line
          right where the feathered gradient above is supposed to already
          be fully solid black - same fix used for this exact seam in
          Discover's and the profile preview's own expanded info panels. */}
      {/* Capped at 55% of the card and scrollable, so a very long name / full "about" can never squeeze the picture away on
          a small phone. */}
      <div className="px-4 pt-2 pb-5 bg-black relative max-h-[55%] overflow-y-auto shrink-0" style={{ marginTop: '-2px' }}>
        <h2 dir="auto" className="text-lg font-bold mb-1.5 text-white line-clamp-2 break-words">{ad.name}</h2>
        <div className="mb-4">
          {/* "See more"/"See less" render as part of the paragraph's own text
              flow (not absolutely positioned over it) so they always land
              right after the "..." on the same line, wrapping naturally with
              the text instead of relying on a CSS line-clamp height that
              doesn't reliably match where an absolutely-positioned button
              would sit. */}
          {isAboutLong && !showFullAbout ? (
            <p dir="auto" className="text-sm text-gray-300 break-words">
              {truncatedAbout}...{' '}
              <button
                onClick={toggleAbout}
                // Global mobile CSS forces every <button> to a 44px
                // touch-target min-height (src/index.css) - fine for real
                // buttons, but this is an inline text link inside a
                // paragraph, and that forced height was blowing out the
                // line box and leaving a big gap below the text. min-h-0
                // (a Tailwind utility, so it beats the plain-CSS base rule
                // regardless of source order) lets it size to its own text.
                className="text-xs font-semibold text-pink-400 whitespace-nowrap min-h-0 inline"
              >
                See more
              </button>
            </p>
          ) : (
            <p dir="auto" className="text-sm text-gray-300 break-words">
              {ad.about}
              {isAboutLong && (
                <>
                  {' '}
                  <button
                    onClick={toggleAbout}
                    // Global mobile CSS forces every <button> to a 44px
                // touch-target min-height (src/index.css) - fine for real
                // buttons, but this is an inline text link inside a
                // paragraph, and that forced height was blowing out the
                // line box and leaving a big gap below the text. min-h-0
                // (a Tailwind utility, so it beats the plain-CSS base rule
                // regardless of source order) lets it size to its own text.
                className="text-xs font-semibold text-pink-400 whitespace-nowrap min-h-0 inline"
                  >
                    See less
                  </button>
                </>
              )}
            </p>
          )}
        </div>

        {ad.link && (
          <Button variant="primary" size="md" className="w-full h-auto"
            onClick={handleLinkClick}
            // No fixed h-* here - letting the smaller py-2 padding set the
            // height (instead of fighting the base Button's own h-10) is
            // what actually shrinks it; rounded-full makes it a proper pill
            // instead of the default rounded-md rectangle.
          >
            <ExternalLink className="w-3.5 h-3.5 me-1.5 shrink-0" />
            <span className="truncate min-w-0">{ad.link_as || 'Learn more'}</span>
          </Button>
        )}
      </div>
    </div>
  );
};

export default AdCard;
