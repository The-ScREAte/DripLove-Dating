/**
 * Where the floating bottom navigation sits above the bottom of the screen.
 *
 * The inset (env(safe-area-inset-bottom)) is how much of the screen's bottom the system covers. Two very different things
 * report it:
 *  - a phone's slim gesture / home-indicator bar (about 16-34px): the pill hangs low, 14px INTO it, because that bar is a thin
 *    line that sits happily under the pill's gap (as it always has);
 *  - a solid 3-button navigation bar or a tablet's taskbar (about 48-56px): it is opaque, with icons, so the pill must sit
 *    fully ABOVE it. Subtracting 14px there pushed the bottom 14px of the pill underneath the system icons.
 * Past 34px the pill therefore lifts by up to 20px (a hard step in CSS: a large multiplier clamped to 20px), which leaves a
 * 6px gap above the bar. Insets of 34px or less are exactly as before.
 */
export const NAV_BOTTOM_MARGIN =
  'max(clamp(6px, 2vw, 12px), calc(env(safe-area-inset-bottom, 0px) - 14px + clamp(0px, (env(safe-area-inset-bottom, 0px) - 34px) * 100, 20px)))';

/** The same rule in plain numbers (px), for tests and for reasoning about a given device. */
export const navBottomMarginPx = (insetPx: number, viewportWidthPx = 400): number => {
  const gap = Math.min(12, Math.max(6, viewportWidthPx * 0.02));
  const lift = Math.min(20, Math.max(0, (insetPx - 34) * 100));
  return Math.max(gap, insetPx - 14 + lift);
};
