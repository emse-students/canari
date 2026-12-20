/** The floors' own rules: the hash, the join, the retired memory, the acknowledgements and the release. */
import { describe, expect, it } from 'vitest';
import {
  MAX_RETIRED,
  covers,
  floorOwedTo,
  floorsOf,
  hashKey,
  isHash,
  joinFloors,
  recordFloorAcks,
  registerDevices,
  releasable,
  retire,
  type SenderCover,
} from './personalFloors';

const none: SenderCover = { floors: {}, liveNotes: new Map() };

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
      10,
      100
    );
    expect(out.floors).toEqual({ aaaaaaaaaaaaaaaa: 3 });
    expect(out.dropped).toBe(3);
    expect(floorsOf([1, 2], 10, 100).floors).toEqual({});
  });

  it('retires first in first out past its cap and never forgets a counter it holds', () => {
    const batch: Record<string, number> = {};
    for (let i = 0; i < MAX_RETIRED + 5; i++) batch[i.toString(16).padStart(16, '0')] = 1;
    const retired = retire({}, batch);
    expect(Object.keys(retired)).toHaveLength(MAX_RETIRED);
    expect(retired['0000000000000000']).toBeUndefined();
    expect(retire({ aaaaaaaaaaaaaaaa: 5 }, { aaaaaaaaaaaaaaaa: 2 }).aaaaaaaaaaaaaaaa).toBe(5);
  });
});

describe('acknowledging and releasing', () => {
  const H = 'aaaaaaaaaaaaaaaa';
  const held = { [H]: 2 };

  it('a sender acknowledges a floor by carrying it, or by writing the note past it', () => {
    expect(covers({ floors: { [H]: 2 }, liveNotes: new Map() }, H, 2)).toBe(true);
    expect(covers({ floors: { [H]: 1 }, liveNotes: new Map() }, H, 2)).toBe(false);
    expect(covers({ floors: {}, liveNotes: new Map([[H, 3]]) }, H, 2)).toBe(true);
    expect(covers({ floors: {}, liveNotes: new Map([[H, 2]]) }, H, 2)).toBe(false); // a live copy AT the floor is the stale one
  });

  it('records an ack once, registers the sender, and forgets acks of a floor no longer held', () => {
    const first = recordFloorAcks({}, [], held, { floors: held, liveNotes: new Map() }, 'devB');
    expect(first.known).toEqual(['devB']);
    expect(first.acks[H]).toEqual([0]);
    const again = recordFloorAcks(
      first.acks,
      first.known,
      held,
      { floors: held, liveNotes: new Map() },
      'devB'
    );
    expect(again.acks).toBe(first.acks);
    const pruned = recordFloorAcks(first.acks, first.known, {}, none, 'devB');
    expect(pruned.acks).toEqual({});
  });

  it('releases only when every known device but this one acknowledged, and never with the tree unread', () => {
    const known = ['devA', 'devB', 'devC'];
    expect(releasable(held, { [H]: [1] }, known, 'devA', true)).toEqual([]);
    expect(releasable(held, { [H]: [1, 2] }, known, 'devA', true)).toEqual([H]);
    expect(releasable(held, { [H]: [1, 2] }, known, 'devA', false)).toEqual([]);
    // A blanked slot (a device proven gone) no longer holds it back.
    expect(releasable(held, { [H]: [1] }, ['devA', 'devB', ''], 'devA', true)).toEqual([H]);
  });

  it('owes a floor to a sender that never acknowledged it, and to nobody that did', () => {
    const known = registerDevices([], ['devA', 'devB']);
    expect(floorOwedTo(held, {}, known, 'devB')).toBe(true);
    expect(floorOwedTo(held, { [H]: [1] }, known, 'devB')).toBe(false);
    expect(floorOwedTo({}, {}, known, 'devB')).toBe(false);
  });
});
