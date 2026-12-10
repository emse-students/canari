import { describe, expect, it } from 'vitest';
import { adoptServerOrder } from './communityOrder';

const rows = (...ids: string[]) => ids.map((id) => ({ id }));

describe('adoptServerOrder', () => {
  it('moves the rail to the order another device wrote', () => {
    const current = rows('a', 'b', 'c');
    expect(adoptServerOrder(current, ['c', 'a', 'b']).map((r) => r.id)).toEqual(['c', 'a', 'b']);
  });

  it('puts a community the answer does not name at the end, in its relative place', () => {
    const current = rows('x', 'a', 'y', 'b');
    expect(adoptServerOrder(current, ['b', 'a']).map((r) => r.id)).toEqual(['b', 'a', 'x', 'y']);
  });

  it('ignores a stale id naming nothing on screen', () => {
    const current = rows('a', 'b');
    expect(adoptServerOrder(current, ['gone', 'b', 'a']).map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('returns the very same list when nothing moves', () => {
    const current = rows('a', 'b');
    expect(adoptServerOrder(current, ['a', 'b'])).toBe(current);
  });
});
