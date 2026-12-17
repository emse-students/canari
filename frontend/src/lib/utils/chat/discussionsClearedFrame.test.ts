import { describe, expect, it } from 'vitest';
import {
  clearedMarksOf,
  parseClearedMarks,
  withSeedRaisedTo,
} from '$lib/utils/chat/discussionsClearedFrame';
import type { Conversation } from '$lib/types';

const row = (over: Partial<Conversation> = {}): Conversation =>
  ({
    id: 'g1',
    unreadCount: 2,
    messages: [
      { id: 'm1', senderId: 'peer', timestamp: new Date(1000), serverTimestamp: 1000 },
      { id: 'm2', senderId: 'peer', timestamp: new Date(2000), serverTimestamp: 2000 },
    ],
    ...over,
  }) as unknown as Conversation;

describe('discussions_cleared frame data', () => {
  it('carries the group id and the seed of each cleared row, and skips a row with no seed', () => {
    expect(
      clearedMarksOf([
        { id: 'a', localReadSeed: 2000 },
        { id: 'b', localReadSeed: null },
        { id: 'c', localReadSeed: 0 },
      ])
    ).toEqual([{ c: 'a', upTo: 2000 }]);
  });

  it('drops an unreadable entry and counts it, keeps the rest', () => {
    expect(
      parseClearedMarks({ marks: [{ c: 'a', upTo: 5 }, { c: 'b' }, 'x', { c: '', upTo: 3 }] })
    ).toEqual({ marks: [{ c: 'a', upTo: 5 }], dropped: 3 });
    expect(parseClearedMarks({}).dropped).toBe(1);
    expect(parseClearedMarks(null).marks).toEqual([]);
  });
});

describe('withSeedRaisedTo', () => {
  it('covers the rows up to the seed and keeps newer ones counted', () => {
    const next = withSeedRaisedTo(row(), 'me', 1000, 9999);
    expect(next.localReadSeed).toBe(1000);
    expect(next.unreadCount).toBe(1);
  });

  it('is bounded by the frame server time: a seed from the future covers nothing more', () => {
    const next = withSeedRaisedTo(row(), 'me', 9_000_000, 1000);
    expect(next.localReadSeed).toBe(1000);
    expect(next.unreadCount).toBe(1);
  });

  it('a stale or repeated frame returns the same row', () => {
    const held = row({ localReadSeed: 2000, unreadCount: 0 });
    expect(withSeedRaisedTo(held, 'me', 1500, 9999)).toBe(held);
    expect(withSeedRaisedTo(held, 'me', 2000, 9999)).toBe(held);
  });

  it('moves no read mark: the watermarks are untouched (no receipt)', () => {
    const next = withSeedRaisedTo(row({ readWatermarks: { peer: 5 } }), 'me', 2000, 9999);
    expect(next.readWatermarks).toEqual({ peer: 5 });
    expect(next.serverReadWatermarks).toBeUndefined();
    expect(next.unreadCount).toBe(0);
  });
});
