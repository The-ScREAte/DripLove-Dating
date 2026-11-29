import { describe, expect, it } from 'vitest';
import { cropDrawRect, cropLeavesGaps } from '../cropImage';

describe('photo crop math', () => {
  it('a frame inside the photo draws exactly that part', () => {
    // 3:4 frame of a 2000x1500 photo, starting at (500,0), 1125 wide
    const r = cropDrawRect({ x: 500, y: 0, width: 1125, height: 1500 }, 2000, 1500, 1000);
    expect(r.outputWidth).toBe(1000);
    expect(r.outputHeight).toBe(1333);
    expect(r.dx).toBeCloseTo(-444.44, 1);
    expect(r.dy).toBeCloseTo(0);
    expect(r.dw).toBeCloseTo(1777.78, 1);
    expect(cropLeavesGaps({ x: 500, y: 0, width: 1125, height: 1500 }, 2000, 1500)).toBe(false);
  });

  it('"fit whole photo" keeps the whole wide photo, centred, with room above and below', () => {
    // wide 2000x1000 photo fitted in a 3:4 frame: frame = 2000 wide, 2667 tall, starting 833 above the photo
    const crop = { x: 0, y: -833.5, width: 2000, height: 2667 };
    const r = cropDrawRect(crop, 2000, 1000, 1000);
    expect(r.dx).toBeCloseTo(0);
    expect(r.dw).toBeCloseTo(1000); // the full width of the photo is in the picture
    expect(r.dy).toBeGreaterThan(0); // starts below the top edge...
    expect(r.dy + r.dh).toBeLessThan(r.outputHeight); // ...and ends above the bottom: nothing cut off
    expect(cropLeavesGaps(crop, 2000, 1000)).toBe(true);
  });

  it('a tall photo fitted in the frame keeps its full height', () => {
    const crop = { x: -250, y: 0, width: 1500, height: 2000 };
    const r = cropDrawRect(crop, 1000, 2000, 1000);
    expect(r.dy).toBeCloseTo(0);
    expect(r.dh).toBeCloseTo(r.outputHeight, 0);
    expect(r.dx).toBeGreaterThan(0);
    expect(r.dx + r.dw).toBeLessThan(r.outputWidth);
  });
});
