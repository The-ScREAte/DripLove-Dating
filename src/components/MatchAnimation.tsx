import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Heart, MessageCircleHeart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { getDetailImageUrl } from '@/utils/imageOptimizer';
import { supabase } from '@/integrations/supabase/client';
import { useBackClose } from '@/utils/backStack';
import { haptic, playSfx } from '@/lib/feel';
import './matchAnimation.css';

interface MatchAnimationProps {
  currentUserName: string;
  currentUserImage?: string;
  currentUserId?: string;
  matchedUserName: string;
  matchedUserImage?: string;
  matchedUserId?: string;
  onClose: () => void;
  onStartChat: (userId: string) => void;
  /** The match was just made by replying to a hello, so the person is already in the chat: the button says so. */
  afterReply?: boolean;
}

const EXIT_MS = 260;
// The match is the peak of the app, so it WAITS for the person: no countdown, no auto-dismiss. "Say hello", "Keep swiping", a
// tap outside, Escape or Android back close it. This long safety net only exists so an abandoned phone never stays stuck on it.
const SAFETY_CLOSE_MS = 60_000;
// The beat: the instant the heart pops. This ONE number is both the heart's CSS animation-delay (written to --mx-beat-at on the
// root, read by matchAnimation.css) and the timer that fires the heartbeat touch + the match sound, so what you see, feel and
// hear cannot drift apart.
const BEAT_AT_MS = 560;
const ROOT_STYLE = { '--mx-beat-at': `${BEAT_AT_MS}ms` } as React.CSSProperties;

const safeImage = (url?: string): string | undefined => {
  if (!url) return undefined;
  try {
    return getDetailImageUrl(url);
  } catch {
    return url;
  }
};

/**
 * The REAL main photo of a person: the one handed in, or - if none was handed in - their first approved
 * photo looked up here. Returns undefined while unknown (the monogram shows meanwhile).
 */
const useMainPhoto = (userId: string | undefined, given: string | undefined): string | undefined => {
  const [found, setFound] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (given || !userId) return undefined;
    let alive = true;
    void (async () => {
      try {
        const { data } = await supabase
          .from('user_images')
          .select('image_url')
          .eq('user_id', userId)
          .eq('is_approved', true)
          .neq('image_order', -1)
          .order('image_order', { ascending: true })
          .limit(1);
        const url = data?.[0]?.image_url;
        if (alive && url) setFound(url);
      } catch {
        /* the monogram is a fine fallback */
      }
    })();
    return () => {
      alive = false;
    };
  }, [userId, given]);
  return given || found;
};

/** One round photo with a gradient ring: a monogram underneath, the real photo fades in over it. */
const Face: React.FC<{ name: string; src?: string; side: 'left' | 'right' }> = ({ name, src, side }) => {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className={`mx-face mx-face-${side}`}>
      <div className="mx-ring">
        <span className="mx-mono" aria-hidden="true">
          {(name || '?').trim().charAt(0).toUpperCase()}
        </span>
        {src && !failed && (
          <img src={src} alt="" className="mx-img" data-loaded={loaded ? 'true' : undefined} decoding="async" onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
        )}
      </div>
    </div>
  );
};

/**
 * "It's a match!" - a full-screen celebration that waits for the person: both photos slide together, a heart pops
 * between them (you feel it and hear it on the same beat), a script headline, one clear action. Opacity/transform
 * animations only (reduced-motion aware via src/motion.css tiers), safe-area aware, works from 320px up.
 */
const MatchAnimation = ({ currentUserName, currentUserImage, currentUserId, matchedUserName, matchedUserImage, matchedUserId, onClose, onStartChat, afterReply }: MatchAnimationProps) => {
  const { t } = useTranslation();
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const chatBtn = useRef<HTMLButtonElement | null>(null);
  const beatTimer = useRef<number | undefined>(undefined);
  const beatFired = useRef(false);
  const shownAt = useRef(0);

  const close = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    window.clearTimeout(beatTimer.current); // a screen that is already leaving should not thump
    setClosing(true);
    window.setTimeout(onClose, EXIT_MS);
  };
  // The 60s safety timer outlives many renders: always call the latest close (and so the latest onClose).
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });

  // A stray second tap on "like" (people mash it) must not skip the peak: tapping outside only dismisses once the heart has
  // landed. Escape, Android back and the two buttons always work at once.
  const closeFromBackdrop = () => {
    if (performance.now() - shownAt.current < BEAT_AT_MS) return;
    close();
  };

  // Android back closes the celebration first; Escape on the web.
  useBackClose(true, close);

  useEffect(() => {
    shownAt.current = performance.now();
    chatBtn.current?.focus({ preventScroll: true });
    // The beat: as the heart pops you feel it (lub-dub) and hear it, in the same instant. Whether either one actually plays is
    // the person's call (Profile > Account > Sounds / Touch feedback) and the feel library's - reduced motion only concerns the
    // visuals, so nothing is gated on it here. Timers are cleared on unmount; the flag keeps it to one beat per match.
    beatTimer.current = window.setTimeout(() => {
      if (beatFired.current) return;
      beatFired.current = true;
      haptic('heartbeat');
      playSfx('match');
    }, BEAT_AT_MS);
    const safety = window.setTimeout(() => closeRef.current(), SAFETY_CLOSE_MS);
    return () => {
      window.clearTimeout(beatTimer.current);
      window.clearTimeout(safety);
    };
  }, []);

  const startChat = () => {
    if (matchedUserId) onStartChat(matchedUserId);
  };

  // A few small hearts/sparkles rising from behind the photos into the empty space above them (never across
  // the text). Positions are fixed per mount - no re-randomising on render.
  const confetti = useMemo(
    () =>
      Array.from({ length: 10 }, (_, i) => ({
        left: 12 + ((i * 37) % 72),
        delay: (i % 5) * 0.35,
        dur: 3.6 + ((i * 13) % 17) / 10,
        size: 11 + ((i * 7) % 10),
        glyph: i % 3 === 0 ? '\u2726' : '\u2665',
      })),
    []
  );

  const me = safeImage(useMainPhoto(currentUserId, currentUserImage));
  const them = safeImage(useMainPhoto(matchedUserId, matchedUserImage));

  return (
    <div className={`mx-root ${closing ? 'mx-closing' : ''}`} style={ROOT_STYLE} role="dialog" aria-modal="true" aria-labelledby="mx-title" aria-live="polite">
      <div className="mx-backdrop" onClick={closeFromBackdrop} />

      <div className="mx-confetti" aria-hidden="true">
        {confetti.map((c, i) => (
          <span key={i} className="mx-bit" style={{ left: `${c.left}%`, animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s`, fontSize: c.size }}>
            {c.glyph}
          </span>
        ))}
      </div>

      <div className="mx-stage">
        <div className="mx-faces">
          <Face key={me || 'me'} name={currentUserName} src={me} side="left" />
          <Face key={them || 'them'} name={matchedUserName} src={them} side="right" />
          <div className="mx-heart" aria-hidden="true">
            <span className="mx-pulse" />
            <Heart className="mx-heart-ico" />
          </div>
        </div>

        <div className="mx-head">
          <h1 id="mx-title" className="mx-title">
            {t('match.itsAMatch', "It's a match!")}
          </h1>
        </div>
        <p className="mx-sub" dir="auto">
          {t('match.youAndLikedEachOther', { name: matchedUserName, defaultValue: 'You and {{name}} liked each other!' })}
        </p>

        <div className="mx-actions">
          <Button ref={chatBtn} variant="primary" size="lg" className="w-full mx-cta" onClick={startChat}>
            <MessageCircleHeart className="h-5 w-5" aria-hidden="true" />
            <span>{afterReply ? t('match.keepChatting', 'Keep chatting') : t('match.startChatting', 'Say hello')}</span>
          </Button>
          <button type="button" className="mx-later dl-focus" onClick={close}>
            {t('match.keepSwiping', 'Keep swiping')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default MatchAnimation;
