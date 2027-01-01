import { describe, expect, it } from 'vitest';
import { formatHllRange, hllRange } from './usageDashboard';

describe('hllRange', () => {
  it('spans about two standard errors, rounded', () => {
    expect(hllRange(670)).toEqual({ low: 659, high: 681 });
  });
  it('may exceed the accounts that exist: deleted accounts are counted too', () => {
    expect(hllRange(670).high).toBeGreaterThan(665);
  });
  it('is zero for zero and for garbage', () => {
    expect(hllRange(0)).toEqual({ low: 0, high: 0 });
    expect(hllRange(Number.NaN)).toEqual({ low: 0, high: 0 });
  });
  it('collapses to the count for a small N', () => {
    expect(hllRange(5)).toEqual({ low: 5, high: 5 });
  });
});

describe('formatHllRange', () => {
  it('uses a plain hyphen', () => {
    expect(formatHllRange(670)).toBe('659 - 681');
  });
  it('shows one number when the bounds meet', () => {
    expect(formatHllRange(5)).toBe('5');
  });
});
