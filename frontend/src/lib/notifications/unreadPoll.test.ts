import { describe, it, expect, vi, beforeEach } from 'vitest';

const created = vi.hoisted(() => ({
  starts: 0,
  stops: 0,
  fn: null as null | (() => void),
  ms: 0,
}));
const load = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/backgroundPausableInterval', () => ({
  createPausableInterval: (fn: () => void, ms: number) => {
    created.starts += 1;
    created.fn = fn;
    created.ms = ms;
    return () => {
      created.stops += 1;
    };
  },
}));
vi.mock('$lib/stores/postNotifStore.svelte', () => ({ postNotifStore: { load } }));

import { acquireUnreadPoll } from './unreadPoll';

beforeEach(() => {
  created.starts = 0;
  created.stops = 0;
  created.fn = null;
  created.ms = 0;
  load.mockClear();
});

describe('acquireUnreadPoll', () => {
  it('polls postNotifStore.load every 60 seconds', () => {
    const release = acquireUnreadPoll();
    expect(created.ms).toBe(60_000);
    expect(load).not.toHaveBeenCalled();
    created.fn!();
    expect(load).toHaveBeenCalledTimes(1);
    release();
  });

  it('runs ONE interval for the rail and the bell mounted together', () => {
    const rail = acquireUnreadPoll();
    const bell = acquireUnreadPoll();
    expect(created.starts).toBe(1);
    rail();
    expect(created.stops).toBe(0);
    bell();
    expect(created.stops).toBe(1);
  });

  it('a double release does not stop a poll another bar still holds', () => {
    const a = acquireUnreadPoll();
    const b = acquireUnreadPoll();
    a();
    a();
    expect(created.stops).toBe(0);
    b();
    expect(created.stops).toBe(1);
  });

  it('restarts after everyone released', () => {
    acquireUnreadPoll()();
    acquireUnreadPoll()();
    expect(created.starts).toBe(2);
  });
});
