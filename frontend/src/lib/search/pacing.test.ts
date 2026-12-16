import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SERVER_PACE_MS, createLatest, createPacer } from './pacing';

describe('createPacer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires only the last scheduled run once typing pauses', () => {
    const pacer = createPacer();
    const runs: string[] = [];
    pacer.schedule(() => runs.push('a'));
    vi.advanceTimersByTime(SERVER_PACE_MS - 1);
    pacer.schedule(() => runs.push('ab'));
    vi.advanceTimersByTime(SERVER_PACE_MS - 1);
    expect(runs).toEqual([]);
    expect(pacer.pending).toBe(true);
    vi.advanceTimersByTime(1);
    expect(runs).toEqual(['ab']);
    expect(pacer.pending).toBe(false);
  });

  it('now() runs at once and cancels the pause', () => {
    const pacer = createPacer();
    const runs: string[] = [];
    pacer.schedule(() => runs.push('paced'));
    pacer.now(() => runs.push('submit'));
    vi.advanceTimersByTime(SERVER_PACE_MS * 3);
    expect(runs).toEqual(['submit']);
  });

  it('cancel() drops the waiting run', () => {
    const pacer = createPacer();
    const run = vi.fn();
    pacer.schedule(run);
    pacer.cancel();
    vi.advanceTimersByTime(SERVER_PACE_MS * 3);
    expect(run).not.toHaveBeenCalled();
    expect(pacer.pending).toBe(false);
  });
});

describe('createLatest', () => {
  it('only the newest ticket is current, whatever order answers arrive in', () => {
    const latest = createLatest();
    const first = latest.next();
    const second = latest.next();
    expect(latest.isCurrent(first)).toBe(false);
    expect(latest.isCurrent(second)).toBe(true);
  });
});
