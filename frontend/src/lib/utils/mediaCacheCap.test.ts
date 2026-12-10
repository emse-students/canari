// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MEDIA_CACHE_CAP_BYTES,
  MEDIA_CACHE_CAP_CHOICES,
  planEviction,
  readMediaCacheCap,
  writeMediaCacheCap,
  type LedgerRecord,
} from './mediaCacheCap';

const MB = 1024 * 1024;
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

/** A copy last used `usedDaysAgo` days ago (null: no record ever described it). */
function copy(mb: number, usedDaysAgo: number | null): LedgerRecord {
  return { bytes: mb * MB, lastUsed: usedDaysAgo === null ? 0 : NOW - usedDaysAgo * DAY };
}

describe('planEviction', () => {
  it('plans nothing under the cap, and nothing when the cap is unlimited', () => {
    const records = new Map([['a', copy(100, 1)]]);
    expect(planEviction(records, 500 * MB).evict).toEqual([]);
    expect(planEviction(records, null).evict).toEqual([]);
  });

  it('fills the cap and evicts least recently used first, only as many as needed', () => {
    const records = new Map([
      ['newest', copy(200, 1)],
      ['oldest', copy(200, 20)],
      ['middle', copy(200, 10)],
    ]);
    // 600 MB in a 500 MB cap: the oldest alone frees enough.
    expect(planEviction(records, 500 * MB).evict).toEqual(['oldest']);
    // 600 MB in a 250 MB cap: two go, oldest then middle.
    const plan = planEviction(records, 250 * MB);
    expect(plan.evict).toEqual(['oldest', 'middle']);
    expect(plan.totalBytes).toBe(600 * MB);
  });

  /**
   * THE RULE OF 2026-12-10: the local copy follows the cap. Before it, a copy the server was not
   * known to hold was never evicted, and a device whose such copies outweighed the cap stayed above
   * it for ever (owner: ~900 MB shown against a smaller limit).
   */
  it('evicts every copy, however old and whatever the server holds, until under the cap', () => {
    const records = new Map([
      ['sole-a', copy(300, 90)],
      ['sole-b', copy(300, 80)],
      ['recent', copy(100, 5)],
    ]);
    const plan = planEviction(records, 250 * MB);
    expect(plan.evict).toEqual(['sole-a', 'sole-b']);
    expect(plan.totalBytes - 600 * MB).toBe(100 * MB);
  });

  it('puts a copy no record ever described (lastUsed 0) first in line', () => {
    const records = new Map([
      ['seen', copy(200, 400)],
      ['unledgered', copy(200, null)],
    ]);
    expect(planEviction(records, 250 * MB).evict).toEqual(['unledgered']);
  });
});

describe('the member cap', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('is 500 MB until the member chooses, and offers 250 MB, 500 MB, 1 GB and unlimited', () => {
    expect(readMediaCacheCap()).toBe(DEFAULT_MEDIA_CACHE_CAP_BYTES);
    expect(DEFAULT_MEDIA_CACHE_CAP_BYTES).toBe(500 * MB);
    expect(MEDIA_CACHE_CAP_CHOICES).toEqual([250 * MB, 500 * MB, 1024 * MB, null]);
  });

  it('round-trips every choice, unlimited included', () => {
    for (const choice of MEDIA_CACHE_CAP_CHOICES) {
      writeMediaCacheCap(choice);
      expect(readMediaCacheCap()).toBe(choice);
    }
  });

  it('ignores a stored value that is not an offered choice, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.setItem('canari-media-cache-cap', '12345');
    expect(readMediaCacheCap()).toBe(DEFAULT_MEDIA_CACHE_CAP_BYTES);
    expect(warn).toHaveBeenCalled();
  });
});
