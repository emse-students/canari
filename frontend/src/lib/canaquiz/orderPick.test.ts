import { describe, expect, it } from 'vitest';
import { isComplete, pickPosition, undoPick } from './orderPick';

describe('picking an order on the phone', () => {
  it('appends each tapped position, first rank first', () => {
    let picked: number[] = [];
    picked = pickPosition(picked, 2, 3);
    picked = pickPosition(picked, 0, 3);
    expect(picked).toEqual([2, 0]);
    expect(isComplete(picked, 3)).toBe(false);
    picked = pickPosition(picked, 1, 3);
    expect(picked).toEqual([2, 0, 1]);
    expect(isComplete(picked, 3)).toBe(true);
  });

  it('ignores a position already taken, out of range, or a tap once complete', () => {
    expect(pickPosition([1], 1, 3)).toEqual([1]);
    expect(pickPosition([1], 3, 3)).toEqual([1]);
    expect(pickPosition([1], -1, 3)).toEqual([1]);
    expect(pickPosition([1], 1.5, 3)).toEqual([1]);
    expect(pickPosition([0, 1, 2], 0, 3)).toEqual([0, 1, 2]);
  });

  it('undoes the last pick only, and nothing when empty', () => {
    expect(undoPick([2, 0, 1])).toEqual([2, 0]);
    expect(undoPick([])).toEqual([]);
    expect(isComplete([], 0)).toBe(false);
  });
});
