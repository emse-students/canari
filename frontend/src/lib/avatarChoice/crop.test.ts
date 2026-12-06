import { describe, expect, it } from 'vitest';
import { defaultSquare, legalSquare, minSidePx, squareIsLegal, squarePx } from './crop';

const W = 1600;
const H = 1200;
const FACE = { x: 0.6, y: 0.2, w: 0.1, h: 0.15 };

describe('the square a member cuts', () => {
  it('starts centred on the face and holds it', () => {
    const sq = defaultSquare(FACE, W, H);
    expect(squareIsLegal(sq, FACE, W, H)).toBe(true);
    const { left, side } = squarePx(sq, W, H);
    expect(left + side / 2).toBeGreaterThan(FACE.x * W);
  });

  it('can never be dragged off the face: the legal square always holds it', () => {
    // Asking for a square far to the left of a face on the right.
    const sq = legalSquare({ leftPx: 0, topPx: 0, sidePx: 300 }, FACE, W, H);
    expect(squareIsLegal(sq, FACE, W, H)).toBe(true);
    const { left, side } = squarePx(sq, W, H);
    expect(left + side).toBeGreaterThanOrEqual((FACE.x + FACE.w) * W - 1);
  });

  it('can never be smaller than the face, nor larger than the photo', () => {
    const tiny = legalSquare({ leftPx: 900, topPx: 250, sidePx: 5 }, FACE, W, H);
    expect(squarePx(tiny, W, H).side).toBeGreaterThanOrEqual(minSidePx(FACE, W, H) - 1);
    const huge = legalSquare({ leftPx: -50, topPx: -50, sidePx: 9999 }, FACE, W, H);
    expect(squarePx(huge, W, H).side).toBeLessThanOrEqual(Math.min(W, H));
    expect(squareIsLegal(huge, FACE, W, H)).toBe(true);
  });

  it('stays inside the photo at every corner, whatever is asked', () => {
    for (const [l, t] of [
      [-500, -500],
      [5000, 5000],
      [-500, 5000],
      [5000, -500],
    ]) {
      const sq = legalSquare({ leftPx: l, topPx: t, sidePx: 700 }, FACE, W, H);
      expect(squareIsLegal(sq, FACE, W, H)).toBe(true);
    }
  });

  it('is idempotent: a legal square asked again is the same square', () => {
    const sq = defaultSquare(FACE, W, H);
    const { left, top, side } = squarePx(sq, W, H);
    const again = legalSquare({ leftPx: left, topPx: top, sidePx: side }, FACE, W, H);
    expect(again.s).toBe(sq.s);
    expect(Math.abs(again.x - sq.x)).toBeLessThanOrEqual(1);
  });

  it('refuses a square that misses the face', () => {
    expect(squareIsLegal({ x: 0, y: 0, s: 300 }, FACE, W, H)).toBe(false);
  });
});
