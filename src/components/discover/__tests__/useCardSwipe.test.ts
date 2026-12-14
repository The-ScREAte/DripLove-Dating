import { describe, it, expect } from 'vitest';
import { decideRelease, decideSwipe, dragTransform, exitTransform, minSwipeDistance, stampLook, swipeUiPatch, type SwipeDir } from '../useCardSwipe';

describe('gesture page updates', () => {
  it('does not redraw the page as a same-direction drag crosses distance thresholds', () => {
    let previous: SwipeDir | null = null;
    const updates = [];
    for (let distance = 1; distance <= 200; distance++) {
      const patch = swipeUiPatch(previous, 'right', distance);
      if (patch) {
        updates.push(patch);
        previous = 'right';
      }
    }
    expect(updates).toEqual([{ swipeDirection: 'right', swipeDistance: 1 }]);
  });

  it('still publishes a direction reversal, then suppresses further distance-only updates', () => {
    expect(swipeUiPatch('right', 'left', 45)).toEqual({ swipeDirection: 'left', swipeDistance: 45 });
    expect(swipeUiPatch('left', 'left', 100)).toBeNull();
  });
});

describe('minSwipeDistance', () => {
  it('uses 30% of the viewport on touch, between 100 and 140px', () => {
    expect(minSwipeDistance(320, 'touch')).toBe(100);
    expect(minSwipeDistance(390, 'touch')).toBeCloseTo(117);
    expect(minSwipeDistance(1280, 'touch')).toBe(140);
  });
  it('is a fixed 100px for the mouse', () => {
    expect(minSwipeDistance(1280, 'mouse')).toBe(100);
  });
});

describe('decideSwipe', () => {
  const base = { vx: 0, viewportWidth: 390, source: 'touch' as const };
  it('snaps back for a short, slow drag', () => {
    expect(decideSwipe({ ...base, deltaX: 60 })).toBeNull();
    expect(decideSwipe({ ...base, deltaX: -110 })).toBeNull();
  });
  it('commits past the distance threshold in the dragged direction', () => {
    expect(decideSwipe({ ...base, deltaX: 120 })).toBe('right');
    expect(decideSwipe({ ...base, deltaX: -120 })).toBe('left');
  });
  it('commits a quick flick only when it also travelled a real distance', () => {
    expect(decideSwipe({ ...base, deltaX: 80, vx: 0.9 })).toBe('right');
    expect(decideSwipe({ ...base, deltaX: -80, vx: -0.9 })).toBe('left');
  });
  it('ignores a small nudge, even a fast one, and a flick against the drag', () => {
    expect(decideSwipe({ ...base, deltaX: 40, vx: 1.5 })).toBeNull();
    expect(decideSwipe({ ...base, deltaX: 60, vx: 1.5 })).toBeNull();
    expect(decideSwipe({ ...base, deltaX: 80, vx: -0.9 })).toBeNull();
  });
  it('ignores mostly-vertical drags however far they go sideways', () => {
    expect(decideSwipe({ ...base, deltaX: 130, deltaY: 160 })).toBeNull();
    expect(decideSwipe({ ...base, deltaX: 130, deltaY: 40 })).toBe('right');
  });
  it('uses the mouse threshold for desktop drags', () => {
    expect(decideSwipe({ deltaX: 105, vx: 0, viewportWidth: 1280, source: 'mouse' })).toBe('right');
    expect(decideSwipe({ deltaX: 105, vx: 0, viewportWidth: 1280, source: 'touch' })).toBeNull();
  });
});

describe('decideRelease (what the armed cue promised is what happens)', () => {
  const base = { vx: 0, viewportWidth: 390, source: 'touch' as const };
  const line = minSwipeDistance(390, 'touch'); // 117
  it('behaves exactly like decideSwipe when the cue was never shown', () => {
    expect(decideRelease({ ...base, deltaX: line + 3, armed: false })).toBe('right');
    expect(decideRelease({ ...base, deltaX: line - 3, armed: false })).toBeNull();
    expect(decideRelease({ ...base, deltaX: -(line + 3), armed: false })).toBe('left');
  });
  it('commits a release that still shows the armed look, even a few pixels short of the line', () => {
    // dragged past the line (armed), then eased back inside the hysteresis band and let go
    expect(decideRelease({ ...base, deltaX: line - 8, armed: true })).toBe('right');
    expect(decideRelease({ ...base, deltaX: -(line - 8), armed: true })).toBe('left');
  });
  it('does not commit once the finger has come back far enough for the cue to have gone', () => {
    expect(decideRelease({ ...base, deltaX: line - 40, armed: true })).toBeNull();
  });
  it('never commits a mostly-vertical release, armed or not', () => {
    expect(decideRelease({ ...base, deltaX: line - 5, deltaY: line + 60, armed: true })).toBeNull();
  });
  it('keeps the flick rule: a quick short flick with the drag still commits', () => {
    expect(decideRelease({ ...base, deltaX: 80, vx: 0.9, armed: false })).toBe('right');
  });
  it('works for the mouse line too', () => {
    const mouse = minSwipeDistance(1280, 'mouse'); // 100
    expect(decideRelease({ vx: 0, viewportWidth: 1280, source: 'mouse', deltaX: mouse - 6, armed: true })).toBe('right');
    expect(decideRelease({ vx: 0, viewportWidth: 1280, source: 'mouse', deltaX: mouse - 6, armed: false })).toBeNull();
  });
});

describe('transforms', () => {
  it('drag transform follows both axes and tilts with x', () => {
    expect(dragTransform(100, 20)).toBe('translate3d(100px, 20px, 0) rotate(6deg) scale(1)');
  });
  it('the tilt depends on where the card was grabbed: top leans with the travel, bottom swings against it', () => {
    expect(dragTransform(100, 0, -0.9)).toContain('rotate(6deg)');
    const bottom = /rotate\((-?[\d.]+)deg\)/.exec(dragTransform(100, 0, 0.9));
    expect(Number(bottom?.[1])).toBeLessThan(0);
  });
  it('the tilt is capped however far it is dragged', () => {
    expect(dragTransform(5000, 0)).toContain('rotate(26deg)');
    expect(dragTransform(-5000, 0)).toContain('rotate(-26deg)');
  });
  it('exit flies off the correct side', () => {
    expect(exitTransform('right', 400, 800)).toContain('translate3d(340px, 1000px, 0) rotate(32deg) scale(0.96)');
    expect(exitTransform('left', 400, 800)).toContain('translate3d(-340px, 1000px, 0) rotate(-32deg)');
  });
  it('reduced-motion exit is a plain slide without tilt or shrink', () => {
    expect(exitTransform('right', 400, 800, true)).toBe('translate3d(600px, 0, 0) rotate(0deg) scale(1)');
  });
});

describe('stampLook', () => {
  const COMMIT = 117; // 30% of a 390px phone

  it('shows nothing in the dead zone, then grows steadily to full strength at the commit line', () => {
    expect(stampLook(10, 'right', COMMIT).opacity).toBe(0);
    const a = stampLook(40, 'right', COMMIT);
    const b = stampLook(80, 'right', COMMIT);
    const c = stampLook(COMMIT, 'right', COMMIT);
    expect(a.opacity).toBeGreaterThan(0);
    expect(b.opacity).toBeGreaterThan(a.opacity);
    expect(c.opacity).toBeCloseTo(1, 6);
  });

  it('is not already at full strength well before the line where letting go commits', () => {
    // it used to be at 100% by 45px while the commit distance is ~117px, so nothing told you when it was decided
    expect(stampLook(45, 'right', COMMIT).opacity).toBeLessThan(0.7);
  });

  it('grows in size with progress and locks bigger once armed', () => {
    const scaleOf = (s: { transform: string }) => Number(/scale\(([\d.]+)\)/.exec(s.transform)?.[1]);
    expect(scaleOf(stampLook(80, 'right', COMMIT))).toBeGreaterThan(scaleOf(stampLook(30, 'right', COMMIT)));
    const armed = stampLook(COMMIT + 10, 'right', COMMIT, true);
    expect(armed.opacity).toBe(1);
    expect(armed.transform).toContain('scale(1.22)');
    expect(scaleOf(armed)).toBeGreaterThan(scaleOf(stampLook(COMMIT, 'right', COMMIT)));
  });

  it('mirrors rotation for the pass stamp', () => {
    expect(stampLook(100, 'right', COMMIT).transform).toContain('rotate(8deg)');
    expect(stampLook(100, 'left', COMMIT).transform).toContain('rotate(-8deg)');
    expect(stampLook(COMMIT + 10, 'left', COMMIT, true).transform).toContain('rotate(-9deg)');
  });
});
