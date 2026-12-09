import { describe, expect, it, vi } from 'vitest';
import { MailError } from './mailErrors';
import {
  collectAllIds,
  goesInBatches,
  runInBatches,
  WHOLE_BATCH_SIZE,
  WHOLE_PAGE_SIZE,
} from './mailWholeSelection';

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
    expect(outcome).toEqual({ done: ids, failed: [], stopped: null, notAttempted: [] });
  });

  it('a TRANSIENT failed batch is reported and the rest CONTINUE', async () => {
    const boom = new MailError('transport', 'socket');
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
    expect(outcome.stopped).toBeNull();
  });

  it.each(['relay_cap', 'try_again', 'maintenance'] as const)(
    'a "wait" failure (%s) STOPS the run too: no more batches into a cap',
    async (kind) => {
      const run = vi.fn(async (batch: string[]) => {
        if (batch.includes('3')) throw new MailError(kind, 'wait');
      });
      const outcome = await runInBatches(ids, run, undefined, 2);
      expect(run).toHaveBeenCalledTimes(2);
      expect(outcome.stopped).toBe(kind);
      expect(outcome.notAttempted).toEqual(['5']);
    }
  );

  it('a NON-transient failure (auth, a refusal) STOPS the run: the rest is never sent', async () => {
    const run = vi.fn(async (batch: string[]) => {
      if (batch.includes('3')) throw new MailError('session_expired', 'auth');
    });
    const outcome = await runInBatches(ids, run, undefined, 2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(outcome.done).toEqual(['1', '2']);
    expect(outcome.failed.map((f) => f.ids)).toEqual([['3', '4']]);
    expect(outcome.stopped).toBe('session_expired');
    expect(outcome.notAttempted).toEqual(['5']);
  });

  it('no id, no batch', async () => {
    const run = vi.fn();
    expect(await runInBatches([], run)).toEqual({
      done: [],
      failed: [],
      stopped: null,
      notAttempted: [],
    });
    expect(run).not.toHaveBeenCalled();
  });
});

describe('goesInBatches', () => {
  it('SIZE decides: more than one batch goes in batches even outside the whole mode (a retry)', () => {
    expect(goesInBatches(450, false)).toBe(true);
    expect(goesInBatches(WHOLE_BATCH_SIZE + 1, false)).toBe(true);
  });

  it('a small selection goes out as one request, unless it is the whole-folder mode', () => {
    expect(goesInBatches(WHOLE_BATCH_SIZE, false)).toBe(false);
    expect(goesInBatches(3, false)).toBe(false);
    expect(goesInBatches(3, true)).toBe(true);
  });
});
