import { describe, expect, it } from 'vitest';
import {
  EXTRA_SWIPE_FLICK,
  EXTRA_SWIPE_LEFT_PX,
  EXTRA_SWIPE_START_PX,
  EXTRA_SWIPE_UP_PX,
  extraSwipeAxis,
  extraSwipeDismisses,
} from '../toastSwipe';

describe('toast swipe directions Radix does not handle', () => {
  it('waits until the touch has travelled, then calls a leftward or upward drag', () => {
    expect(extraSwipeAxis(0, 0)).toBe('pending');
    expect(extraSwipeAxis(-(EXTRA_SWIPE_START_PX - 1), 3)).toBe('pending');
    expect(extraSwipeAxis(-30, 4)).toBe('left');
    expect(extraSwipeAxis(3, -30)).toBe('up');
  });

  it('leaves a rightward swipe to Radix, ignores downward, and an even diagonal is nothing', () => {
    expect(extraSwipeAxis(40, 3)).toBe('none');
    expect(extraSwipeAxis(3, 40)).toBe('none');
    expect(extraSwipeAxis(-25, -25)).toBe('none');
  });

  it('puts the toast away past the distance, or at half of it with a flick', () => {
    expect(extraSwipeDismisses('left', -EXTRA_SWIPE_LEFT_PX, 0, 0)).toBe(true);
    expect(extraSwipeDismisses('left', -(EXTRA_SWIPE_LEFT_PX - 1), 0, 0)).toBe(false);
    expect(extraSwipeDismisses('left', -EXTRA_SWIPE_LEFT_PX / 2, 0, EXTRA_SWIPE_FLICK)).toBe(true);
    expect(extraSwipeDismisses('left', -EXTRA_SWIPE_LEFT_PX / 2, 0, EXTRA_SWIPE_FLICK - 0.1)).toBe(false);
    expect(extraSwipeDismisses('up', 0, -EXTRA_SWIPE_UP_PX, 0)).toBe(true);
    expect(extraSwipeDismisses('up', 0, -(EXTRA_SWIPE_UP_PX - 1), 0)).toBe(false);
  });

  it('a drag back the other way never dismisses', () => {
    expect(extraSwipeDismisses('left', 50, 0, 2)).toBe(false);
    expect(extraSwipeDismisses('up', 0, 50, 2)).toBe(false);
  });
});
