import { Logger } from '@nestjs/common';
import {
  ObservatoryAccumulator,
  kindOfClass,
  parisMonthOf,
  percentileNearestRank,
  MIN_OWNER_COHORT,
} from './media-observatory';

beforeAll(() => Logger.overrideLogger(false));

const DAY = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

function obj(extra: Partial<Parameters<ObservatoryAccumulator['add']>[0]> = {}) {
  return {
    kind: 'ephemeral' as const,
    bytes: 100,
    ownerId: 'owner-a',
    createdAt: NOW - DAY,
    dueAt: null,
    now: NOW,
    ...extra,
  };
}

describe('percentileNearestRank', () => {
  it('returns the smallest value with at least p percent at or below it', () => {
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(percentileNearestRank(ten, 50)).toBe(5);
    expect(percentileNearestRank(ten, 90)).toBe(9);
    expect(percentileNearestRank(ten, 99)).toBe(10);
    expect(percentileNearestRank(ten, 100)).toBe(10);
  });

  it('is null for nothing to rank, never zero', () => {
    expect(percentileNearestRank([], 50)).toBeNull();
  });

  it('is the value itself for a single owner', () => {
    expect(percentileNearestRank([7], 1)).toBe(7);
    expect(percentileNearestRank([7], 99)).toBe(7);
  });
});

describe('kindOfClass', () => {
  it('maps every class to one kind, a public asset first', () => {
    expect(kindOfClass('ephemeral', false)).toBe('ephemeral');
    expect(kindOfClass('reel', false)).toBe('reel');
    expect(kindOfClass('chat-reel', false)).toBe('reel');
    expect(kindOfClass('reel-pending', false)).toBe('reel');
    expect(kindOfClass('archive', false)).toBe('archive');
    expect(kindOfClass('association', false)).toBe('association');
    expect(kindOfClass('form-file', false)).toBe('other');
    expect(kindOfClass(undefined, false)).toBe('unclassified');
    expect(kindOfClass('ephemeral', true)).toBe('public');
  });
});

describe('parisMonthOf', () => {
  it('reads the month in Paris time, not UTC', () => {
    // 23:30 UTC on 30 November is already 1 December in Paris (UTC+1).
    expect(parisMonthOf(Date.UTC(2026, 10, 30, 23, 30))).toBe('2026-12');
    expect(parisMonthOf(Date.UTC(2026, 10, 30, 12, 0))).toBe('2026-11');
  });
});

describe('ObservatoryAccumulator', () => {
  it('computes owner percentiles and a histogram from per-owner sums', () => {
    const acc = new ObservatoryAccumulator();
    // 10 owners holding 1..10 MB in total (an owner with two objects is summed).
    for (let i = 1; i <= 10; i += 1) {
      acc.add(obj({ ownerId: `o${i}`, bytes: i * MB - 10 }));
      acc.add(obj({ ownerId: `o${i}`, bytes: 10 }));
    }
    const { owners } = acc.finish();
    expect(owners.count).toBe(10);
    expect(owners.percentiles).toEqual({ p50: 5 * MB, p90: 9 * MB, p99: 10 * MB, max: 10 * MB });
    // 1 MB is not under the 1 MB bound: nobody is in the first bucket.
    expect(owners.histogram.map((b) => b.owners)).toEqual([0, 9, 1, 0, 0]);
    expect(owners.histogram[4].upToBytes).toBeNull();
  });

  it('withholds percentiles below the minimum cohort: one account total is a person', () => {
    for (const owners of [1, 2, MIN_OWNER_COHORT - 1]) {
      const acc = new ObservatoryAccumulator();
      for (let i = 0; i < owners; i += 1) acc.add(obj({ ownerId: `o${i}`, bytes: 123 + i }));
      const out = acc.finish().owners;
      expect(out.count).toBe(owners);
      expect(out.percentiles).toBeNull();
      expect(out.minCohort).toBe(MIN_OWNER_COHORT);
    }
    const acc = new ObservatoryAccumulator();
    for (let i = 0; i < MIN_OWNER_COHORT; i += 1) acc.add(obj({ ownerId: `o${i}`, bytes: 10 }));
    expect(acc.finish().owners.percentiles).not.toBeNull();
  });

  it('counts a sweepable object with no usable timestamp as unknown, never as later', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ dueAt: Number.NaN, bytes: 9 }));
    const { expiry } = acc.finish();
    expect(expiry.find((e) => e.bucket === 'unknown')).toEqual({
      bucket: 'unknown',
      count: 1,
      bytes: 9,
    });
    expect(expiry.find((e) => e.bucket === 'later')?.count).toBe(0);
  });

  it('counts objects with no owner apart, and reports no percentile for no owner', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ ownerId: undefined, bytes: 40 }));
    const out = acc.finish();
    expect(out.owners.count).toBe(0);
    expect(out.owners.percentiles).toBeNull();
    expect(out.owners.unattributedCount).toBe(1);
    expect(out.owners.unattributedBytes).toBe(40);
  });

  it('NEVER lets an owner id out of the aggregates', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ ownerId: 'user-4242-secret-id' }));
    acc.add(obj({ ownerId: 'someone@example.org' }));
    const json = JSON.stringify(acc.finish());
    expect(json).not.toContain('user-4242-secret-id');
    expect(json).not.toContain('someone@example.org');
    expect(json).not.toContain('ownerId');
  });

  it('fills quiet months with measured zeros, oldest first, in Paris months', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ createdAt: Date.UTC(2026, 8, 10), bytes: 5 }));
    acc.add(obj({ createdAt: Date.UTC(2026, 10, 10), bytes: 7 }));
    acc.add(obj({ createdAt: Date.UTC(2026, 10, 11), bytes: 3 }));
    expect(acc.finish().monthly).toEqual([
      { month: '2026-09', count: 1, bytes: 5 },
      { month: '2026-10', count: 0, bytes: 0 },
      { month: '2026-11', count: 2, bytes: 10 },
    ]);
  });

  it('spans a year change without skipping a month', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ createdAt: Date.UTC(2025, 10, 15) }));
    acc.add(obj({ createdAt: Date.UTC(2026, 1, 15) }));
    expect(acc.finish().monthly.map((m) => m.month)).toEqual([
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
  });

  it('buckets what expires when, by time left, and skips exempt objects', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ dueAt: NOW - 1, bytes: 1 }));
    acc.add(obj({ dueAt: NOW + DAY / 2, bytes: 2 }));
    acc.add(obj({ dueAt: NOW + 2 * DAY, bytes: 4 }));
    acc.add(obj({ dueAt: NOW + 5 * DAY, bytes: 8 }));
    acc.add(obj({ dueAt: NOW + 10 * DAY, bytes: 16 }));
    acc.add(obj({ dueAt: NOW + 40 * DAY, bytes: 32 }));
    acc.add(obj({ dueAt: null, bytes: 1000 }));
    const { expiry } = acc.finish();
    expect(expiry.map((e) => [e.bucket, e.bytes])).toEqual([
      ['overdue', 1],
      ['day1', 2],
      ['day3', 4],
      ['week1', 8],
      ['week2', 16],
      ['later', 32],
      ['unknown', 0],
    ]);
  });

  it('leaves an object with no creation date out of the months instead of throwing', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ createdAt: Number.NaN, bytes: 5 }));
    const out = acc.finish();
    expect(out.monthly).toEqual([]);
    expect(out.byKind[0].bytes).toBe(5);
  });

  it('splits bytes by kind, largest first', () => {
    const acc = new ObservatoryAccumulator();
    acc.add(obj({ kind: 'reel', bytes: 900 }));
    acc.add(obj({ kind: 'archive', bytes: 50 }));
    acc.add(obj({ kind: 'archive', bytes: 50 }));
    expect(acc.finish().byKind).toEqual([
      { kind: 'reel', count: 1, bytes: 900 },
      { kind: 'archive', count: 2, bytes: 100 },
    ]);
  });
});
