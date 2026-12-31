/**
 * The shared segment window of a live (live-scaling F3, second half): keyed by `nextIndex`, so its
 * freshness is the row's own and no clock is asserted anywhere below.
 */
import { LiveTailCache } from './live-tail-cache';

const LIVE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

/** A loader that counts its calls and answers the window it was built for. */
const loader = (window: number[]) => {
  const load = jest.fn(async () => window);
  return load;
};

describe('LiveTailCache', () => {
  it('loads once per nextIndex, whoever asks and however often', async () => {
    const cache = new LiveTailCache<number>();
    const load = loader([1, 2]);
    const answers = await Promise.all([
      cache.window(LIVE, 5, load),
      cache.window(LIVE, 5, load),
      cache.window(LIVE, 5, load),
    ]);
    expect(answers).toEqual([
      [1, 2],
      [1, 2],
      [1, 2],
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reloads when nextIndex moves, and keeps one entry per live', async () => {
    const cache = new LiveTailCache<number>();
    await cache.window(LIVE, 5, loader([5]));
    const next = loader([5, 6]);
    await expect(cache.window(LIVE, 6, next)).resolves.toEqual([5, 6]);
    await cache.window(LIVE, 6, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(cache.size).toBe(1);
  });

  it('answers a poll that read an OLDER nextIndex without replacing the newer entry', async () => {
    const cache = new LiveTailCache<number>();
    const newer = loader([9]);
    await cache.window(LIVE, 9, newer);
    const older = loader([7]);
    await expect(cache.window(LIVE, 7, older)).resolves.toEqual([7]);
    expect(older).toHaveBeenCalledTimes(1);
    await expect(cache.window(LIVE, 9, newer)).resolves.toEqual([9]);
    expect(newer).toHaveBeenCalledTimes(1);
  });

  it('forgets a failed load, so the next poll asks again, and shares nothing of it', async () => {
    const cache = new LiveTailCache<number>();
    const failing = jest.fn(async () => {
      throw new Error('pool exhausted');
    });
    await expect(cache.window(LIVE, 3, failing)).rejects.toThrow('pool exhausted');
    // The rejection handler runs on a later tick; let it.
    await new Promise((r) => setImmediate(r));
    const ok = loader([3]);
    await expect(cache.window(LIVE, 3, ok)).resolves.toEqual([3]);
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('is bounded by lives, oldest first, and forgets a purged live', async () => {
    const cache = new LiveTailCache<number>(2);
    const a = loader([1]);
    await cache.window('a', 1, a);
    await cache.window('b', 1, loader([1]));
    await cache.window('c', 1, loader([1]));
    expect(cache.size).toBe(2);
    await cache.window('a', 1, a); // evicted: loads again
    expect(a).toHaveBeenCalledTimes(2);
    cache.forget('a');
    cache.forget('a');
    expect(cache.size).toBe(1);
    await cache.window(OTHER, 1, loader([1]));
    expect(cache.size).toBe(2);
  });
});
