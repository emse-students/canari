import { describe, it, expect } from 'vitest';
import { advanceBaseline, badgeFor } from './placeSeenState';

describe('badgeFor', () => {
  it('is nothing when nothing is unread, visited or not', () => {
    expect(badgeFor(0, null).kind).toBe('none');
    expect(badgeFor(0, 3).kind).toBe('none');
  });

  it('is red with the whole total for a tab never visited', () => {
    expect(badgeFor(5, null)).toEqual({ kind: 'new', count: 5 });
  });

  it('is yellow when unread remain and nothing is new since the visit', () => {
    expect(badgeFor(5, 5)).toEqual({ kind: 'seen', count: 5 });
    expect(badgeFor(2, 5)).toEqual({ kind: 'seen', count: 2 });
  });

  it('is red with ONLY the new count once something arrived after the visit', () => {
    expect(badgeFor(7, 5)).toEqual({ kind: 'new', count: 2 });
  });
});

describe('advanceBaseline: the transitions', () => {
  it('visit: the baseline becomes the total, then arrivals while on the tab do not count', () => {
    let b = advanceBaseline(null, 5, true, true);
    expect(b).toBe(5);
    b = advanceBaseline(b, 6, true, true);
    expect(b).toBe(6);
    expect(badgeFor(6, b).kind).toBe('seen' as const);
  });

  it('away: a new item raises the total over the baseline, which stays', () => {
    const b = advanceBaseline(5, 6, false, true);
    expect(b).toBe(5);
    expect(badgeFor(6, b)).toEqual({ kind: 'new', count: 1 });
  });

  it('away: reading lowers the baseline, so the next arrival counts as one', () => {
    let b = advanceBaseline(5, 3, false, true);
    expect(b).toBe(3);
    b = advanceBaseline(b, 4, false, true);
    expect(badgeFor(4, b)).toEqual({ kind: 'new', count: 1 });
  });

  it('visit again: yellow if unread remain, nothing if all read', () => {
    const b = advanceBaseline(3, 7, true, true);
    expect(badgeFor(7, b).kind).toBe('seen');
    expect(badgeFor(0, advanceBaseline(b, 0, true, true)).kind).toBe('none');
  });

  it('a never-visited tab stays never visited while away', () => {
    expect(advanceBaseline(null, 4, false, true)).toBeNull();
  });

  it('an unknown total (list not loaded) changes nothing: a cold start never wipes the baseline', () => {
    expect(advanceBaseline(5, 0, false, false)).toBe(5);
    expect(advanceBaseline(5, 0, true, false)).toBe(5);
    expect(advanceBaseline(null, 0, true, false)).toBeNull();
  });
});
