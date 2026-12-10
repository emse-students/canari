import { describe, it, expect } from 'vitest';
import { railVisibleCount } from './railFit';

const base = { itemHeight: 48, gap: 6 };

describe('railVisibleCount', () => {
  it('draws everything when it all fits, with no More button', () => {
    // 6 * 48 + 5 * 6 = 318
    expect(railVisibleCount({ ...base, total: 6, available: 318 })).toBe(6);
    expect(railVisibleCount({ ...base, total: 6, available: 900 })).toBe(6);
  });

  it('keeps room for the More button once something overflows', () => {
    // One pixel short of all six: five places + More = 6 buttons + 5 gaps = 318 > 317, so 4.
    expect(railVisibleCount({ ...base, total: 6, available: 317 })).toBe(4);
    // Exactly 4 places + More: 5 * 48 + 4 * 6 = 264.
    expect(railVisibleCount({ ...base, total: 6, available: 264 })).toBe(4);
    expect(railVisibleCount({ ...base, total: 6, available: 263 })).toBe(3);
  });

  it('never hides every place for a negative count, and never reaches total when overflowing', () => {
    expect(railVisibleCount({ ...base, total: 6, available: 10 })).toBe(0);
    expect(railVisibleCount({ ...base, total: 2, available: 102 })).toBe(2);
  });

  it('draws everything while nothing is measured', () => {
    expect(railVisibleCount({ total: 5, available: null, itemHeight: 48, gap: 6 })).toBe(5);
    expect(railVisibleCount({ total: 5, available: 100, itemHeight: 0, gap: 6 })).toBe(5);
    expect(railVisibleCount({ total: 0, available: 100, itemHeight: 48, gap: 6 })).toBe(0);
  });
});

describe('railVisibleCount with no room', () => {
  it('draws nothing but More when the measured room is 0', () => {
    expect(railVisibleCount({ ...base, total: 6, available: 0 })).toBe(0);
  });

  it('draws nothing but More when the room is less than one button', () => {
    expect(railVisibleCount({ ...base, total: 6, available: 30 })).toBe(0);
    expect(railVisibleCount({ ...base, total: 1, available: 30 })).toBe(0);
  });

  it('keeps drawing everything until a first measure exists (null)', () => {
    expect(railVisibleCount({ ...base, total: 6, available: null })).toBe(6);
  });
});
