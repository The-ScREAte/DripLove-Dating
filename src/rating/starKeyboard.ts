/** Keyboard movement for the star control (kept out of the component file so that file only exports a component). */

export const STAR_COUNT = 5;

/** Which star an arrow / Home / End key moves to (0-based), or null for any other key. Arrows flip in right-to-left layouts. */
export const starKeyTarget = (key: string, index: number, rtl = false): number | null => {
  const forward = rtl ? 'ArrowLeft' : 'ArrowRight';
  const back = rtl ? 'ArrowRight' : 'ArrowLeft';
  if (key === forward || key === 'ArrowUp') return Math.min(STAR_COUNT - 1, index + 1);
  if (key === back || key === 'ArrowDown') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return STAR_COUNT - 1;
  return null;
};
