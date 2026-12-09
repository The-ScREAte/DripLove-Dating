import { useEffect } from 'react';

/**
 * Tells the page "a modal overlay is open" by setting `data-overlay-open` on <html>, so floating controls that
 * sit above page content with very high z-indexes (.dl-under-popup: Discover's top bar, slide dots, report and
 * undo buttons) hide themselves while it is up (see src/popups/popups.css).
 *
 * Deliberately NOT `data-popup-blocking`: PopupHost owns that attribute and rewrites it whenever its own queue
 * changes, which would fight an overlay that is not part of that queue. This one is ref-counted instead, so two
 * overlays opening and closing in any order never leave the attribute stuck or clear it too early.
 */
export const OVERLAY_ATTRIBUTE = 'data-overlay-open';

let openCount = 0;

/** Marks one overlay open; returns the function that marks it closed again (safe to call twice). */
export const acquireOverlay = (root: HTMLElement | undefined = typeof document !== 'undefined' ? document.documentElement : undefined): (() => void) => {
  openCount += 1;
  if (openCount === 1) root?.setAttribute(OVERLAY_ATTRIBUTE, '');
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openCount = Math.max(0, openCount - 1);
    if (openCount === 0) root?.removeAttribute(OVERLAY_ATTRIBUTE);
  };
};

/** How many overlays currently hold the attribute (tests). */
export const openOverlayCount = (): number => openCount;

/** While `active`, the page knows an overlay is open. */
export const useOverlayOpen = (active: boolean): void => {
  useEffect(() => {
    if (!active) return undefined;
    return acquireOverlay();
  }, [active]);
};
