import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ExternalLink, Music2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useBackClose } from '@/utils/backStack';
import { usePopupBusy } from '@/popups/hooks';
import { getMusicProvider, isOpenableLink, linkHostLabel, resolvePlayableMusic } from '@/utils/musicLink';
import { openExternalLink } from '@/utils/openExternalLink';
import EqualizerBars from '@/components/discover/EqualizerBars';
import { MusicEmbedView } from './MusicEmbedView';
import { brandStyle } from './brand';
import { pressHandlers } from './press';
import { useSheetDrag } from './sheetDrag';
import { useOverlayOpen } from './useOverlayOpen';
import './music.css';

export interface MusicPlayerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The share link (https). A link the player cannot play shows an honest "Open link" instead. */
  link: string;
  /** What to call it ("Burna Boy - Last Last"). */
  label?: string;
}

// The sheet portals to <body> but stays in the React tree of the card it was opened from, and React bubbles the
// events of a portal to its React parents: a drag on the sheet would also drag the swipe deck behind it (the swipe hook
// listens with React pointer props on the card), and a tap on the scrim would turn the photo underneath.
//
// So React must stop delivering these events to the card - but NOT through event.stopPropagation(): React also calls the
// native stopPropagation, which would hide the pointer events from the document-level listeners that must still see them
// (Radix's "tap outside closes" on the scrim, PopupHost's touch tracking). Marking the synthetic event as stopped ends
// React's own delivery and leaves the native event alone.
const stopReactBubbling = (e: React.SyntheticEvent): void => {
  (e as unknown as { isPropagationStopped: () => boolean }).isPropagationStopped = () => true;
};
const ISOLATE = {
  onPointerDown: stopReactBubbling,
  onPointerMove: stopReactBubbling,
  onPointerUp: stopReactBubbling,
  onPointerCancel: stopReactBubbling,
  onMouseDown: stopReactBubbling,
  onMouseUp: stopReactBubbling,
  onTouchStart: stopReactBubbling,
  onTouchMove: stopReactBubbling,
  onTouchEnd: stopReactBubbling,
  onTouchCancel: stopReactBubbling,
  onClick: stopReactBubbling,
  onDoubleClick: stopReactBubbling,
  onKeyDown: stopReactBubbling,
  onKeyUp: stopReactBubbling,
} as const;

// One player at a time: opening a second one closes the first (two chips on one screen, a chip and the info card).
let activeClose: (() => void) | null = null;
const useExclusivePlayer = (open: boolean, close: () => void): void => {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (!open) return undefined;
    const mine = () => closeRef.current();
    const previous = activeClose;
    activeClose = mine;
    if (previous && previous !== mine) previous();
    return () => {
      if (activeClose === mine) activeClose = null;
    };
  }, [open]);
};

interface SheetBodyProps {
  open: boolean;
  link: string;
  label?: string;
  requestClose: () => void;
  getSheet: () => HTMLElement | null;
  getScrim: () => HTMLElement | null;
  closeRef: React.RefObject<HTMLButtonElement>;
}

/** Everything inside the sheet. It lives exactly as long as the sheet is on screen (including its exit animation). */
const SheetBody: React.FC<SheetBodyProps> = ({ open, link, label, requestClose, getSheet, getScrim, closeRef }) => {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(false);
  // A "couldn't load" message carries its own "Open in ..." button: the quiet footer link would just repeat it.
  const [messageShowing, setMessageShowing] = useState(false);
  // The page learns an overlay is up (floating controls hide) until the sheet has fully left, not just until it is asked to.
  useOverlayOpen(true);

  const playable = useMemo(() => resolvePlayableMusic(link), [link]);
  const provider = playable?.provider ?? getMusicProvider(link);
  const onDragStart = useSheetDrag({ getSheet, getScrim, onDismiss: requestClose });

  const openable = isOpenableLink(link);
  const externalLabel = provider
    ? t('music.openIn', { defaultValue: 'Open in {{provider}}', provider: provider.name })
    : t('music.openLink', 'Open link');
  const openExternal = useCallback(() => {
    if (!openable) return;
    void openExternalLink(link);
    // leaving for another app: the player must not keep playing behind it
    requestClose();
  }, [link, openable, requestClose]);

  return (
    <>
      <div className="dl-music-grab" onPointerDown={onDragStart} aria-hidden="true" />
      <div className="dl-music-head" onPointerDown={onDragStart}>
        <span className="dl-music-mark" style={brandStyle(provider?.brand ?? '#f9a8d4')} aria-hidden="true">
          <Music2 />
        </span>
        <div className="dl-music-head__text">
          <div className="dl-music-eyebrow">{provider?.name ?? t('music.music', 'Music')}</div>
          <Dialog.Title className="dl-music-title">{t('music.theyLove', 'Music they love')}</Dialog.Title>
        </div>
        <Dialog.Close asChild>
          <button
            ref={closeRef}
            type="button"
            className="dl-music-close"
            aria-label={t('music.close', 'Close player')}
            {...pressHandlers}
          >
            <span>
              <X aria-hidden="true" />
            </span>
          </button>
        </Dialog.Close>
      </div>

      <div className="dl-music-body">
        {label ? (
          <div className="dl-music-now">
            {playable ? (
              <span className="dl-music-now__eq">
                <EqualizerBars animate={playing} />
              </span>
            ) : null}
            <span className="dl-music-now__text">{label}</span>
          </div>
        ) : null}

        {!playable ? (
          // a link the player cannot play: an honest way out, never an empty player
          <div className="dl-music-state dl-music-state--card">
            <span className="dl-music-state__icon" aria-hidden="true">
              <ExternalLink />
            </span>
            <div className="dl-music-state__title">{t('music.cantPlay', "This link can't play inside the app")}</div>
            <div className="dl-music-state__hint" dir="auto">
              {linkHostLabel(link) || t('music.cantPlayHint', 'Open it in your browser or its own app.')}
            </div>
            {openable ? (
              <div className="dl-music-state__actions">
                <button type="button" className="dl-music-btn" data-primary="" onClick={openExternal} {...pressHandlers}>
                  <ExternalLink aria-hidden="true" />
                  {externalLabel}
                </button>
              </div>
            ) : null}
          </div>
        ) : open ? (
          <MusicEmbedView
            playable={playable}
            onPlayingChange={setPlaying}
            onOpenExternal={openExternal}
            externalLabel={externalLabel}
            onMessageChange={setMessageShowing}
          />
        ) : (
          // Closing: the player is already gone (audio stopped); keep its footprint so the sheet does not jump while it leaves.
          <div className="dl-music-embed" style={{ height: 152 }} />
        )}
      </div>

      {playable && openable && !messageShowing ? (
        <div className="dl-music-foot">
          <button type="button" onClick={openExternal}>
            {externalLabel}
            <ExternalLink aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </>
  );
};

/**
 * The one music player for every surface (caption chip, details row, the music info card, the chat profile): a bottom
 * sheet over the app. Slides up (shared pop-up motion tokens), closes on the X, a tap on the scrim, Escape, Android back
 * or a swipe down. Closing destroys the player, so audio always stops.
 */
export const MusicPlayerSheet: React.FC<MusicPlayerSheetProps> = ({ open, onOpenChange, link, label }) => {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  // Whatever had keyboard focus when the sheet opened (the chip): focus goes back to it on close. Radix would only do that
  // for a <Dialog.Trigger>, and this sheet is opened by a control that lives elsewhere in the tree.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  // Escape is Radix's (it knows which layer is on top when a profile dialog is under us); Android back is ours.
  useBackClose(open, close, { escape: false });
  useExclusivePlayer(open, close);
  // Calm popups (promos, nudges) wait while someone is listening.
  usePopupBusy('music-player', open);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay ref={scrimRef} className="dl-overlay dl-overlay-sheet dl-music-scrim" {...ISOLATE} />
        <Dialog.Content
          ref={sheetRef}
          className="dl-sheet dl-sheet-bottom dl-music-sheet"
          aria-modal="true"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            // The X first: a keyboard / screen-reader user lands on the way out, and Enter on the chip does not start the player.
            e.preventDefault();
            const active = document.activeElement;
            returnFocusRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
            closeRef.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const back = returnFocusRef.current;
            returnFocusRef.current = null;
            if (back && back.isConnected) back.focus({ preventScroll: true });
          }}
          {...ISOLATE}
        >
          <SheetBody
            open={open}
            link={link}
            label={label}
            requestClose={close}
            getSheet={() => sheetRef.current}
            getScrim={() => scrimRef.current}
            closeRef={closeRef}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

export default MusicPlayerSheet;
