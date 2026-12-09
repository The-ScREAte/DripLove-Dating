import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Press feedback that starts at the moment of touch-down, on any WebView.
 *
 * `:active` (what `.dl-press` uses) is the browser's call: some WebViews apply it late (they wait for their tap-down
 * gesture, so a quick tap can finish before anything moved) and, on an element that is not natively clickable, an iOS
 * WebView may not apply it at all. A pointer-down handler has no such wait: the pressed look is on the very frame the
 * finger lands, and it eases back out through the same `transition: transform` that `.dl-press` already provides.
 *
 * Nothing here touches React state: it writes the element's own transform, so pressing a row never re-renders the list.
 * It is a pure addition to `.dl-press`; both paint the same scale, so they never disagree. Reduced motion: no scale.
 */

const PRESS_SCALE = 0.97;
/** Rows inside a scrolling list wait this long, so a finger that lands and immediately starts a scroll does not flash. */
export const LIST_PRESS_DELAY_MS = 50;

const pending = new WeakMap<HTMLElement, number>();

function motionReduced(): boolean {
  try {
    if (document.documentElement.dataset.motion === 'reduced') return true;
    return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function clearPending(el: HTMLElement): void {
  const id = pending.get(el);
  if (id !== undefined) {
    window.clearTimeout(id);
    pending.delete(el);
  }
}

function press(el: HTMLElement): void {
  if (!motionReduced()) el.style.transform = `scale(${PRESS_SCALE})`;
}

/** pointerdown: look pressed now (`delayMs` 0) or after a short intent delay (rows in a scroll view). */
export function pressDown(e: ReactPointerEvent<HTMLElement>, delayMs = 0): void {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const el = e.currentTarget;
  clearPending(el);
  if (delayMs <= 0) {
    press(el);
    return;
  }
  pending.set(
    el,
    window.setTimeout(() => {
      pending.delete(el);
      press(el);
    }, delayMs)
  );
}

/** pointerup / pointercancel / pointerleave: let go (a scroll takes the touch away as a pointercancel). */
export function pressUp(e: ReactPointerEvent<HTMLElement>): void {
  const el = e.currentTarget;
  clearPending(el);
  el.style.transform = '';
}

/** Ready-made handler sets, so a call site is one spread. */
export const buttonPress = {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => pressDown(e, 0),
  onPointerUp: pressUp,
  onPointerCancel: pressUp,
  onPointerLeave: pressUp,
};

export const listRowPress = {
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => pressDown(e, LIST_PRESS_DELAY_MS),
  onPointerUp: pressUp,
  onPointerCancel: pressUp,
  onPointerLeave: pressUp,
};
