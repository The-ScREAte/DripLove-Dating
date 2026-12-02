/**
 * Looping CSS animations stay on the compositor - unless something listens for `animationiteration`.
 *
 * Chrome (and so the Android WebView) wakes the main thread at every loop boundary of every running CSS animation,
 * even a transform/opacity-only one, as long as anything in the document listens for `animationiteration`. React 18
 * registers that listener on its root and on every portal container (for its onAnimationIteration prop), so every
 * looping decoration - the drifting empty-state icons, the icebreaker shimmer, the Circle "live" dot, the Boost seal,
 * loaders - cost ~25 main-thread restyles a second for as long as it was on screen (measured on a 6x-throttled CPU:
 * the empty-state icon backdrop alone went from ~27 restyles/s to 0).
 *
 * Nothing in the app uses onAnimationIteration, so those registrations are skipped. onAnimationStart /
 * onAnimationEnd are untouched (they do not have this cost). If a component ever needs to know when a loop restarts,
 * use element.getAnimations() or a WAAPI animation instead of onAnimationIteration.
 */
const PATCHED = Symbol.for('driplove.skipsAnimationIteration');

type Proto = { addEventListener: EventTarget['addEventListener'] } & { [PATCHED]?: true };

export function skipAnimationIterationListeners(proto: Proto = Element.prototype as unknown as Proto): void {
  if (proto[PATCHED]) return;
  const original = proto.addEventListener;
  proto.addEventListener = function (
    this: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type === 'animationiteration') return;
    return original.call(this, type, listener, options);
  };
  proto[PATCHED] = true;
}
