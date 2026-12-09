import { describe, expect, it, vi } from 'vitest';
import { collectAllIds, runInBatches, WHOLE_PAGE_SIZE } from './mailWholeSelection';

describe('collectAllIds', () => {
  it('walks every page until the server says there is no more, each id kept once', async () => {
    const pages = [
      { ids: ['a', 'b'], hasMore: true },
      { ids: ['b', 'c'], hasMore: true },
      { ids: ['d'], hasMore: false },
    ];
    const fetchPage = vi.fn(async (_offset: number, _limit: number) => pages.shift()!);
    const progress: number[] = [];
    const ids = await collectAllIds(fetchPage, (n) => progress.push(n));
    expect(ids).toEqual(['a', 'b', 'c', 'd']);
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([0, 2, 4]);
    expect(fetchPage.mock.calls[0]![1]).toBe(WHOLE_PAGE_SIZE);
    expect(progress).toEqual([2, 3, 4]);
  });

  it('stops on an empty page even when the server still claims more', async () => {
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ ids: ['a'], hasMore: true })
      .mockResolvedValueOnce({ ids: [], hasMore: true });
    expect(await collectAllIds(fetchPage)).toEqual(['a']);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it('lets a failed page reject: nothing is half selected', async () => {
    const fetchPage = vi.fn().mockRejectedValue(new Error('boom'));
    await expect(collectAllIds(fetchPage)).rejects.toThrow('boom');
  });
});

describe('runInBatches', () => {
  const ids = ['1', '2', '3', '4', '5'];

  it('runs the batches in order, one at a time, and reports progress after each', async () => {
    const seen: string[][] = [];
    const progress: [number, number][] = [];
    const outcome = await runInBatches(
      ids,
      async (batch) => void seen.push(batch),
      (h, t) => progress.push([h, t]),
      2
    );
    expect(seen).toEqual([['1', '2'], ['3', '4'], ['5']]);
    expect(progress).toEqual([
      [2, 5],
      [4, 5],
      [5, 5],
    ]);
    expect(outcome).toEqual({ done: ids, failed: [] });
  });

  it('a failed batch is reported and the rest CONTINUE', async () => {
    const boom = new Error('batch 2');
    const outcome = await runInBatches(
      ids,
      async (batch) => {
        if (batch.includes('3')) throw boom;
      },
      undefined,
      2
    );
    expect(outcome.done).toEqual(['1', '2', '5']);
    expect(outcome.failed).toEqual([{ ids: ['3', '4'], error: boom }]);
  });

  it('no id, no batch', async () => {
    const run = vi.fn();
    expect(await runInBatches([], run)).toEqual({ done: [], failed: [] });
    expect(run).not.toHaveBeenCalled();
  });
});
