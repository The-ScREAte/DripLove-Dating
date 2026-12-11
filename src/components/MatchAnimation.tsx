import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Heart, MessageCircleHeart } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { getDetailImageUrl } from '@/utils/imageOptimizer';
import { supabase } from '@/integrations/supabase/client';
import { useBackClose } from '@/utils/backStack';
import { haptic, playSfx } from '@/lib/feel';
import { matchKey, openerText, pickOpeners } from '@/components/matchOpeners';
import { sendMatchOpener } from '@/components/matchOpenerSend';
import { setChatPrefill } from '@/utils/chatPrefill';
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
  /** Open one exact conversation (used after a one-tap opener was sent in it). Without it the chat tab opens as for "Say hello". */
  onOpenChat?: (matchId: string) => void;
  /** The match was just made by replying to a hello, so the person is already in the chat: the button says so. */
  afterReply?: boolean;
}

const EXIT_MS = 260;
/** After a one-tap opener is sent: how long "Sent" stays readable before the chat opens (never skipped, never long). */
const SENT_HOLD_MS = 750;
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
const MatchAnimation = ({ currentUserName, currentUserImage, currentUserId, matchedUserName, matchedUserImage, matchedUserId, onClose, onStartChat, onOpenChat, afterReply }: MatchAnimationProps) => {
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

  // ---- one-tap openers: three easy first lines; ONE tap sends one of them, nothing else ever does ----
  // Not shown when the person is already in the chat (afterReply) or when either person is unknown.
  const openers = useMemo(() => {
    if (afterReply || !currentUserId || !matchedUserId) return [];
    const tr = (key: string, fallback: string, options?: Record<string, unknown>) => t(key, { defaultValue: fallback, ...(options || {}) }) as string;
    return pickOpeners(matchKey(currentUserId, matchedUserId)).map((o) => ({ id: o.id, text: openerText(o, matchedUserName, tr) }));
  }, [afterReply, currentUserId, matchedUserId, matchedUserName, t]);
  // `width` keeps the tapped chip exactly as wide as it was, so "Sent" replaces the words without the row shifting.
  const [sendState, setSendState] = useState<{ id: string; phase: 'sending' | 'sent'; width: number } | null>(null);
  const sentChip = useRef<HTMLButtonElement | null>(null);
  // A synchronous guard (state is too late for a fast double tap): once a line is on its way, no other can start.
  const sendingRef = useRef(false);

  // The confirmation is always fully on screen, even if the row had been scrolled.
  useEffect(() => {
    if (sendState?.phase === 'sent') sentChip.current?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  }, [sendState?.phase]);

  const sendOpener = async (id: string, text: string, width: number) => {
    if (sendingRef.current || closingRef.current || !currentUserId || !matchedUserId) return;
    sendingRef.current = true;
    setSendState({ id, phase: 'sending', width });
    haptic('light');
    const result = await sendMatchOpener({ currentUserId, currentUserName, matchedUserId, text });
    if (result.status === 'sent') {
      playSfx('send');
      haptic('success');
      setSendState({ id, phase: 'sent', width });
      // "Sent" stays readable for a moment, then the conversation opens. If the person left meanwhile, they just stay put.
      window.setTimeout(() => {
        if (closingRef.current) return;
        if (onOpenChat) onOpenChat(result.matchId);
        else startChat();
      }, SENT_HOLD_MS);
      return;
    }
    if (result.status === 'blocked') {
      toast({ title: t('chat.cannotSend', "Can't send this message"), description: t('chat.cannotMessagePerson', "You can't message this person."), variant: 'destructive' });
      setSendState({ id, phase: 'sending', width }); // stays disabled: there is nobody to write to
      return;
    }
    // Not sent. The chat opens with the line already typed, so nothing is lost and nothing was sent twice.
    setChatPrefill(result.matchId ?? matchedUserId, text);
    toast({
      title: t('match.openers.notSentTitle', "Couldn't send that"),
      description: t('match.openers.notSentBody', 'Your message is ready in the chat.'),
      variant: 'destructive',
    });
    if (closingRef.current) return;
    if (result.matchId && onOpenChat) onOpenChat(result.matchId);
    else startChat();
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

        {openers.length > 0 && (
          <div className="mx-openers" role="group" aria-label={t('match.openers.label', 'Or open with one tap')}>
            <p className="mx-openers-label">{t('match.openers.label', 'Or open with one tap')}</p>
            <div className="mx-openers-rail">
              {openers.map((o) => {
                const phase = sendState?.id === o.id ? sendState.phase : undefined;
                return (
                  <button
                    key={o.id}
                    type="button"
                    className="mx-opener dl-focus"
                    ref={phase ? sentChip : undefined}
                    data-phase={phase}
                    disabled={!!sendState}
                    style={phase && sendState ? { width: sendState.width } : undefined}
                    onClick={(e) => void sendOpener(o.id, o.text, e.currentTarget.getBoundingClientRect().width)}
                    aria-label={phase === 'sent' ? t('match.openers.sent', 'Sent') : t('match.openers.send', 'Send: {{text}}', { text: o.text })}
                    dir="auto"
                  >
                    {phase === 'sent' ? (
                      <>
                        <Check className="mx-opener-check" aria-hidden="true" />
                        <span>{t('match.openers.sent', 'Sent')}</span>
                      </>
                    ) : (
                      <span className="mx-opener-text">{o.text}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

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
