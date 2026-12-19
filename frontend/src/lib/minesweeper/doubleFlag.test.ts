import { describe, expect, it } from 'vitest';
import { DOUBLE_FLAG_WINDOW_MS, isDoubleFlag } from './doubleFlag';

describe('isDoubleFlag', () => {
  it('lets the first flag through', () => {
    expect(isDoubleFlag(null, 3, 1000)).toBe(false);
  });
  it('ignores a second toggle of the same cell inside the window', () => {
    expect(isDoubleFlag({ cell: 3, at: 1000 }, 3, 1000 + DOUBLE_FLAG_WINDOW_MS - 1)).toBe(true);
  });
  it('lets a toggle of the same cell through once the window has passed', () => {
    expect(isDoubleFlag({ cell: 3, at: 1000 }, 3, 1000 + DOUBLE_FLAG_WINDOW_MS)).toBe(false);
  });
  it('never blocks another cell', () => {
    expect(isDoubleFlag({ cell: 3, at: 1000 }, 4, 1010)).toBe(false);
  });
});
