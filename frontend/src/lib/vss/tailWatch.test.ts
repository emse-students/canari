import { describe, expect, it } from 'vitest';
import { judgeTail, tailStart } from './tailWatch';

describe('the tail watch', () => {
  const held = ['a', 'b', 'c'];

  it('reads again from the last entry held', () => {
    expect(tailStart([])).toBe(0);
    expect(tailStart(held)).toBe(2);
  });

  it('never flags a fresh device with no memory', () => {
    expect(judgeTail([], { length: 0, entries: [] })).toBe('fine');
    expect(judgeTail([], { length: 3, entries: held })).toBe('fine');
  });

  it('does not flag a normal append or an unchanged log', () => {
    expect(judgeTail(held, { length: 3, entries: ['c'] })).toBe('fine');
    expect(judgeTail(held, { length: 5, entries: ['c', 'd', 'e'] })).toBe('fine');
  });

  it('flags a truncated tail', () => {
    expect(judgeTail(held, { length: 2, entries: [] })).toBe('shorter');
    expect(judgeTail(held, { length: 2, entries: ['c'] })).toBe('shorter');
    // A length announced and never served is a cut as well.
    expect(judgeTail(held, { length: 4, entries: [] })).toBe('shorter');
  });

  it('flags a forked head', () => {
    expect(judgeTail(held, { length: 3, entries: ['x'] })).toBe('forked');
    expect(judgeTail(held, { length: 4, entries: ['x', 'd'] })).toBe('forked');
  });
});
