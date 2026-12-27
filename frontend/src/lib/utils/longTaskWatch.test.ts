import { describe, expect, it, vi } from 'vitest';

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock('$lib/utils/Log', () => ({ Log: { d: () => {}, i: info, w: () => {} } }));

import {
  LONG_TASK_REPORT_MS,
  describeFramePhases,
  watchLongTasks,
  type LongTaskEntry,
} from './longTaskWatch';

describe('watchLongTasks', () => {
  it('says a stall at or over the threshold with its start, and stays quiet under it', () => {
    let feed: (e: LongTaskEntry[]) => void = () => {};
    watchLongTasks(
      (cb) => {
        feed = cb;
        return () => {};
      },
      () => null
    );
    info.mockClear();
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
    const stop = watchLongTasks(
      () => null,
      () => null
    );
    expect(() => stop()).not.toThrow();
  });
});

/** Feeds one frame entry through the watcher and returns the line it logged. */
function frameLine(scripts: NonNullable<LongTaskEntry['scripts']>): string {
  let feed: (e: LongTaskEntry[]) => void = () => {};
  watchLongTasks(
    () => null,
    (cb) => {
      feed = cb;
      return () => {};
    }
  );
  info.mockClear();
  feed([{ startTime: 1, duration: 900, scripts }]);
  return info.mock.calls[0][1] as string;
}

describe('slow frames name their scripts', () => {
  it('lists the longest scripts first, capped, with file and function', () => {
    const text = frameLine([
      { duration: 10, sourceURL: 'https://x.test/a/app.js?v=1', sourceFunctionName: 'small' },
      { duration: 900, sourceURL: 'https://x.test/a/boot.js', sourceFunctionName: 'seedRows' },
      { duration: 400, invoker: 'IMG.onload' },
      { duration: 50, sourceFunctionName: 'fourth' },
    ]);
    expect(text).toBe(
      'slow frame 900 ms, from 1 ms: seedRows in boot.js 900 ms; IMG.onload in inline 400 ms; fourth in inline 50 ms'
    );
  });

  it('says when no script is attributed, and logs a frame over the threshold with its culprit', () => {
    expect(frameLine([])).toContain('no script attributed');
    let feed: (e: LongTaskEntry[]) => void = () => {};
    watchLongTasks(
      () => null,
      (cb) => {
        feed = cb;
        return () => {};
      }
    );
    info.mockClear();
    feed([
      {
        startTime: 5000,
        duration: 2600,
        scripts: [
          { duration: 2500, sourceURL: 'https://x.test/boot.js', sourceFunctionName: 'seed' },
        ],
      },
      { startTime: 1, duration: 10 },
    ]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][1]).toBe('slow frame 2600 ms, from 5000 ms: seed in boot.js 2500 ms');
  });
});

describe('one line per stall', () => {
  it('with both observers available only the slow-frame line is logged and the task observer never starts', () => {
    const observeTasks = vi.fn(() => () => {});
    let feedFrames: (e: LongTaskEntry[]) => void = () => {};
    watchLongTasks(observeTasks, (cb) => {
      feedFrames = cb;
      return () => {};
    });
    info.mockClear();
    feedFrames([{ startTime: 1, duration: 900, scripts: [] }]);
    expect(observeTasks).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][1]).toContain('slow frame 900 ms');
  });

  it('without frames the long-task line is still logged', () => {
    let feed: (e: LongTaskEntry[]) => void = () => {};
    watchLongTasks(
      (cb) => {
        feed = cb;
        return () => {};
      },
      () => null
    );
    info.mockClear();
    feed([{ startTime: 1, duration: 900 }]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0][1]).toContain('main thread busy 900 ms');
  });
});

describe('a slow frame is split by phase', () => {
  it('states scripts, render and style-and-layout time from the entry marks', () => {
    expect(
      describeFramePhases({
        startTime: 1000,
        duration: 1000,
        renderStart: 1600,
        styleAndLayoutStart: 1800,
        scripts: [{ duration: 500 }, { duration: 100 }],
      })
    ).toBe(' [scripts 600 ms, render 200 ms, style and layout 200 ms]');
  });

  it('states nothing it was not given', () => {
    expect(describeFramePhases({ startTime: 1, duration: 900 })).toBe('');
    expect(
      describeFramePhases({ startTime: 1, duration: 900, renderStart: 0, styleAndLayoutStart: 0 })
    ).toBe('');
  });

  it('adds the phase split to the logged line and the char position of a script', () => {
    let feed: (e: LongTaskEntry[]) => void = () => {};
    watchLongTasks(
      () => null,
      (cb) => {
        feed = cb;
        return () => {};
      }
    );
    info.mockClear();
    feed([
      {
        startTime: 10,
        duration: 400,
        renderStart: 300,
        styleAndLayoutStart: 350,
        scripts: [{ duration: 280, sourceURL: 'https://x.test/app.js', sourceCharPosition: 4242 }],
      },
    ]);
    expect(info.mock.calls[0][1]).toBe(
      'slow frame 400 ms, from 10 ms: anonymous in app.js:4242 280 ms [scripts 280 ms, render 50 ms, style and layout 60 ms]'
    );
  });
});
