import { describe, expect, it } from 'vitest';
import { sliderBars, sliderStart } from './sliderView';

describe('sliderBars', () => {
  it('marks the bars holding a value inside the margin, scaled to the tallest', () => {
    // range 0..99 in 10 bars of 10 values; right value 50 +- 5 -> values 45..55 -> bars 4 and 5
    const bars = sliderBars([0, 0, 1, 0, 4, 2, 0, 0, 0, 0], 0, 99, 50, 5);
    expect(bars.map((b) => b.good)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(bars[4].pct).toBe(100);
    expect(bars[5].pct).toBe(50);
    expect(bars[2].pct).toBe(25);
  });

  it('keeps the margin inside the range and handles a narrow range (one bar per value)', () => {
    const bars = sliderBars([1, 0, 2], 5, 7, 5, 10);
    expect(bars.map((b) => b.good)).toEqual([true, true, true]);
    const exact = sliderBars([1, 0, 2], 5, 7, 6, 0);
    expect(exact.map((b) => b.good)).toEqual([false, true, false]);
  });

  it('does not divide by zero when nobody answered', () => {
    expect(sliderBars([0, 0], 0, 1, 0, 0).map((b) => b.pct)).toEqual([0, 0]);
  });
});

describe('sliderStart', () => {
  it('starts in the middle', () => {
    expect(sliderStart(0, 100)).toBe(50);
    expect(sliderStart(1, 4)).toBe(2);
    expect(sliderStart(-10, 10)).toBe(0);
  });
});
