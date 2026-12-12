import { describe, expect, it } from 'vitest';
import { neighbourId, rangeBetween } from './mailSelection';

const LIST = ['a', 'b', 'c', 'd', 'e'];

describe('rangeBetween', () => {
  it('runs from one row to the other, both included, in either direction', () => {
    expect(rangeBetween(LIST, 'b', 'd')).toEqual(['b', 'c', 'd']);
    expect(rangeBetween(LIST, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(rangeBetween(LIST, 'c', 'c')).toEqual(['c']);
  });

  it('is empty when either end is not listed', () => {
    expect(rangeBetween(LIST, 'x', 'c')).toEqual([]);
    expect(rangeBetween(LIST, 'c', 'x')).toEqual([]);
  });
});

describe('neighbourId', () => {
  it('steps down and up, and stops at the ends', () => {
    expect(neighbourId(LIST, 'b', 1)).toBe('c');
    expect(neighbourId(LIST, 'b', -1)).toBe('a');
    expect(neighbourId(LIST, 'e', 1)).toBe('e');
    expect(neighbourId(LIST, 'a', -1)).toBe('a');
  });

  it('takes the first row when none is open (or the open one left the list)', () => {
    expect(neighbourId(LIST, null, 1)).toBe('a');
    expect(neighbourId(LIST, 'x', -1)).toBe('a');
    expect(neighbourId([], null, 1)).toBeNull();
  });
});
