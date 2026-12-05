import { describe, expect, it } from 'vitest';
import { isWithinBand } from './pathScroll';

describe('isWithinBand', () => {
  it('is true for a target wholly inside the band: the page must not move', () => {
    expect(isWithinBand({ top: 500, bottom: 560 }, 100, 700)).toBe(true);
  });
  it('is true on the exact edges', () => {
    expect(isWithinBand({ top: 100, bottom: 700 }, 100, 700)).toBe(true);
  });
  it('is false for a target under the pinned sheet', () => {
    expect(isWithinBand({ top: 650, bottom: 720 }, 100, 700)).toBe(false);
  });
  it('is false for a target above the band', () => {
    expect(isWithinBand({ top: 80, bottom: 140 }, 100, 700)).toBe(false);
  });
});
