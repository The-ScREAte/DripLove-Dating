import { describe, expect, it } from 'vitest';
import { OVERLAY_ATTRIBUTE, acquireOverlay, openOverlayCount } from '../useOverlayOpen';

// A stand-in for <html>: the hook only needs set/removeAttribute.
const fakeRoot = () => {
  const attrs = new Map<string, string>();
  return {
    attrs,
    el: {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      removeAttribute: (k: string) => void attrs.delete(k),
    } as unknown as HTMLElement,
  };
};

describe('acquireOverlay (ref-counted data-overlay-open)', () => {
  it('sets the attribute on the first overlay and clears it on the last', () => {
    const { attrs, el } = fakeRoot();
    const a = acquireOverlay(el);
    expect(attrs.has(OVERLAY_ATTRIBUTE)).toBe(true);
    const b = acquireOverlay(el);
    expect(openOverlayCount()).toBe(2);
    a();
    expect(attrs.has(OVERLAY_ATTRIBUTE)).toBe(true); // b is still open
    b();
    expect(attrs.has(OVERLAY_ATTRIBUTE)).toBe(false);
    expect(openOverlayCount()).toBe(0);
  });

  it('releasing twice never under-counts (so a later overlay still works)', () => {
    const { attrs, el } = fakeRoot();
    const a = acquireOverlay(el);
    a();
    a();
    expect(openOverlayCount()).toBe(0);
    const b = acquireOverlay(el);
    expect(attrs.has(OVERLAY_ATTRIBUTE)).toBe(true);
    b();
    expect(attrs.has(OVERLAY_ATTRIBUTE)).toBe(false);
  });

  it('is safe without a document (server / tests)', () => {
    const release = acquireOverlay(undefined);
    expect(() => release()).not.toThrow();
    expect(openOverlayCount()).toBe(0);
  });

  it('does not use the attribute PopupHost owns', () => {
    expect(OVERLAY_ATTRIBUTE).not.toBe('data-popup-blocking');
  });
});
