/** The floors' own rules: the hash, the join, the cap and the one reason a floor is answered. */
import { describe, expect, it } from 'vitest';
import {
  LINK_FLOOR,
  MAX_FLOORS,
  capFloors,
  floorsAhead,
  floorsOf,
  hashKey,
  isHash,
  joinFloors,
  linkIdOfKey,
  linkRemoved,
  refuses,
} from './personalFloors';

describe('the key hash', () => {
  it('is 16 lowercase hex characters, stable, and different for different keys', () => {
    const h = hashKey('n:l1|u1|');
    expect(isHash(h)).toBe(true);
    expect(hashKey('n:l1|u1|')).toBe(h);
    expect(hashKey('n:l1|u2|')).not.toBe(h);
    expect(hashKey('')).toBe('cbf29ce484222325'); // FNV-1a 64 of the empty string: the pinned offset basis
  });

  it('does not collide on a few thousand realistic keys (the accepted residual is a 64-bit collision)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 5000; i++) seen.add(hashKey(`n:l1|uid-${i}|2026-12-19T08:00:00.000Z`));
    expect(seen.size).toBe(5000);
  });
});

describe('floors as data', () => {
  it('joins by the higher counter and says which hashes rose', () => {
    const a = { aaaaaaaaaaaaaaaa: 2 };
    const out = joinFloors(a, { aaaaaaaaaaaaaaaa: 1, bbbbbbbbbbbbbbbb: 3 });
    expect(out.floors).toEqual({ aaaaaaaaaaaaaaaa: 2, bbbbbbbbbbbbbbbb: 3 });
    expect(out.raised).toEqual(['bbbbbbbbbbbbbbbb']);
    expect(joinFloors(a, { aaaaaaaaaaaaaaaa: 2 }).floors).toBe(a);
  });

  it('reads only well-formed floors and counts the rest', () => {
    const out = floorsOf(
      { aaaaaaaaaaaaaaaa: 3, bad: 2, bbbbbbbbbbbbbbbb: 0, cccccccccccccccc: 1.5 },
      100
    );
    expect(out.floors).toEqual({ aaaaaaaaaaaaaaaa: 3 });
    expect(out.dropped).toBe(3);
    expect(floorsOf([1, 2], 100).floors).toEqual({});
  });

  it('holds to the cap by keeping the highest counters, and says how many left', () => {
    const f = { aaaaaaaaaaaaaaaa: 1, bbbbbbbbbbbbbbbb: 5, cccccccccccccccc: 3 };
    expect(capFloors(f, 3)).toEqual({ floors: f, dropped: 0 });
    expect(capFloors(f, 2)).toEqual({
      floors: { bbbbbbbbbbbbbbbb: 5, cccccccccccccccc: 3 },
      dropped: 1,
    });
  });

  it('is 5000 floors of about 24 characters: the cap sits inside the size it was computed for', () => {
    const f: Record<string, number> = {};
    for (let i = 0; i < MAX_FLOORS; i++) f[i.toString(16).padStart(16, '0')] = 1000 + i;
    const size = JSON.stringify(f).length;
    expect(size).toBeGreaterThan(100_000);
    expect(size).toBeLessThan(130_000);
  });

  it('answers a floor only to a peer that lacks it or holds it lower', () => {
    expect(floorsAhead({ aaaaaaaaaaaaaaaa: 2 }, {})).toBe(true);
    expect(floorsAhead({ aaaaaaaaaaaaaaaa: 2 }, { aaaaaaaaaaaaaaaa: 1 })).toBe(true);
    expect(floorsAhead({ aaaaaaaaaaaaaaaa: 2 }, { aaaaaaaaaaaaaaaa: 2, bbbbbbbbbbbbbbbb: 9 })).toBe(
      false
    );
    expect(floorsAhead({}, { aaaaaaaaaaaaaaaa: 2 })).toBe(false);
  });

  it('refuses a note at or below its floor, and a hide or note of a removed link at any counter', () => {
    const floors = { [hashKey('n:l1|u|o')]: 3, [hashKey('L:l2')]: LINK_FLOOR };
    expect(refuses(floors, 'n:l1|u|o', 3)).toBe(true);
    expect(refuses(floors, 'n:l1|u|o', 4)).toBe(false);
    expect(refuses(floors, 'h:l2|u|o', 500)).toBe(true);
    expect(refuses(floors, 's:own1', 1)).toBe(false);
    expect(linkRemoved(floors, 'n:l2|x|y')).toBe(true);
    expect(linkIdOfKey('c:subject')).toBeNull();
  });
});
