import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Press feedback that starts at the moment of touch-down (not when the WebView gets around to :active): the pointer
 * handlers only flip a `data-pressed` attribute and music.css scales the control, so it never writes the element's
 * own `transform` (nothing else on the control is clobbered) and never re-renders anything. Reduced motion: CSS drops
 * the scale.
 */
const press = (e: ReactPointerEvent<HTMLElement>): void => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.currentTarget.setAttribute('data-pressed', '');
};

const release = (e: ReactPointerEvent<HTMLElement>): void => {
  e.currentTarget.removeAttribute('data-pressed');
};

export const pressHandlers = {
  onPointerDown: press,
  onPointerUp: release,
  onPointerCancel: release,
  onPointerLeave: release,
} as const;
