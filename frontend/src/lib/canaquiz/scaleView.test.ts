import { describe, expect, it } from 'vitest';
import { averageText, scaleBars } from './scaleView';

describe('scaleBars', () => {
  it('names each bar by its value from the lowest and scales to the tallest', () => {
    expect(scaleBars([1, 0, 4], 1)).toEqual([
      { value: 1, count: 1, pct: 25 },
      { value: 2, count: 0, pct: 0 },
      { value: 3, count: 4, pct: 100 },
    ]);
  });

  it('draws flat bars when nobody answered', () => {
    expect(scaleBars([0, 0, 0], 0).map((b) => b.pct)).toEqual([0, 0, 0]);
  });
});

describe('averageText', () => {
  it('always shows one decimal, in the page language', () => {
    expect(averageText(4, 'en')).toBe('4.0');
    expect(averageText(3.8, 'fr')).toBe('3,8');
  });
});
