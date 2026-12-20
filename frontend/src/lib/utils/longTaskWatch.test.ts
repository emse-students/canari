import { describe, expect, it, vi } from 'vitest';

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: info, w: () => {} } }));

import { LONG_TASK_REPORT_MS, watchLongTasks, type LongTaskEntry } from './longTaskWatch';

describe('watchLongTasks', () => {
  it('says a stall at or over the threshold with its start, and stays quiet under it', () => {
    let feed: (e: LongTaskEntry[]) => void = () => {};
    watchLongTasks((cb) => {
      feed = cb;
      return () => {};
    });
    feed([
      { startTime: 1000, duration: LONG_TASK_REPORT_MS - 1 },
      { startTime: 12345.6, duration: 2512.4 },
    ]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][1]).toBe(
      'main thread busy 2512 ms, from 12346 ms after the page began'
    );
  });

  it('where the API is missing it watches nothing and still returns a stopper', () => {
    const stop = watchLongTasks(() => null);
    expect(() => stop()).not.toThrow();
  });
});
