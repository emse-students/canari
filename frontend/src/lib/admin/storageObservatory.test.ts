import { describe, it, expect } from 'vitest';
import { barPercents, kindColor, monthLabel, KIND_SLOT } from './storageObservatory';

describe('barPercents', () => {
  it('scales to the tallest and keeps a positive value visible', () => {
    expect(barPercents([1000, 1, 0])).toEqual([100, 2, 0]);
  });
  it('is all zero when nothing is positive', () => {
    expect(barPercents([0, 0])).toEqual([0, 0]);
    expect(barPercents([])).toEqual([]);
  });
});

describe('kindColor', () => {
  it('gives each kind its own categorical slot, by entity and never by rank', () => {
    const slots = Object.values(KIND_SLOT);
    expect(new Set(slots).size).toBe(slots.length);
    expect(Math.max(...slots)).toBeLessThanOrEqual(8);
    expect(kindColor('reel')).toBe('var(--chart-series-2)');
  });
});

describe('monthLabel', () => {
  it('names the month without drifting across a timezone', () => {
    expect(monthLabel('2026-12', 'en')).toContain('Dec');
    expect(monthLabel('2026-01', 'en')).toContain('Jan');
  });
});
