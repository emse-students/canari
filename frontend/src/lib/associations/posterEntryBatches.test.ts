/**
 * A MAP WITH MORE ASSOCIATIONS THAN ONE REQUEST MAY CARRY IS WRITTEN IN BATCHES, NOT REFUSED.
 *
 * The server caps `entries` at POSTER_ENTRIES_MAX (the WAF's 1000-leaf ceiling, 3 leaves a row), so
 * "leave them off" on 400 new associations must become two requests. Pinned: the batcher itself and
 * the real `setPosterEntries` (the one function every call site of the carte editor goes through).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ socialUrl: () => '' }));
vi.mock('$lib/utils/appVersion', () => ({ withClientVersionHeader: (h = {}) => h }));

import { POSTER_ENTRIES_MAX, posterEntryBatches } from './posterEntryBatches';
import { setPosterEntries } from './api';

const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ associationId: `a${i}`, enabled: false }));

beforeEach(() => apiFetch.mockReset());

describe('posterEntryBatches', () => {
  it('keeps order and never exceeds the cap', () => {
    const batches = posterEntryBatches(rows(POSTER_ENTRIES_MAX * 2 + 5));
    expect(batches.map((b) => b.length)).toEqual([POSTER_ENTRIES_MAX, POSTER_ENTRIES_MAX, 5]);
    expect(batches.flat().map((r) => r.associationId)).toEqual(
      rows(POSTER_ENTRIES_MAX * 2 + 5).map((r) => r.associationId)
    );
  });

  it('sends exactly the cap in one batch and nothing for an empty list', () => {
    expect(posterEntryBatches(rows(POSTER_ENTRIES_MAX))).toHaveLength(1);
    expect(posterEntryBatches([])).toEqual([]);
  });

  it('refuses a non-positive size rather than looping forever', () => {
    expect(() => posterEntryBatches(rows(3), 0)).toThrow(RangeError);
  });
});

describe('setPosterEntries', () => {
  it('sends 400 rows as two requests, each under the cap, and returns every written row', async () => {
    const sizes: number[] = [];
    apiFetch.mockImplementation(async (url: string, init?: { body: string }) => {
      if (!url?.endsWith('/entries') || !init) return new Response('{}', { status: 200 });
      const sent = JSON.parse(init.body).entries as { associationId: string }[];
      sizes.push(sent.length);
      return new Response(JSON.stringify(sent), { status: 200 });
    });
    const written = await setPosterEntries('p1', rows(400));
    expect(sizes).toEqual([POSTER_ENTRIES_MAX, 400 - POSTER_ENTRIES_MAX]);
    expect(written).toHaveLength(400);
  });

  it('stops at the first refused batch', async () => {
    apiFetch.mockResolvedValue(new Response('{"message":"no"}', { status: 400 }));
    await expect(setPosterEntries('p1', rows(400))).rejects.toBeInstanceOf(Error);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
