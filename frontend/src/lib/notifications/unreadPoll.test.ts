import { describe, it, expect, vi, beforeEach } from 'vitest';

const created = vi.hoisted(() => ({ starts: 0, stops: 0 }));
vi.mock('$lib/utils/backgroundPausableInterval', () => ({
  createPausableInterval: () => {
    created.starts += 1;
    return () => {
      created.stops += 1;
    };
  },
}));
vi.mock('$lib/stores/postNotifStore.svelte', () => ({ postNotifStore: { load: vi.fn() } }));

import { acquireUnreadPoll } from './unreadPoll';

beforeEach(() => {
  created.starts = 0;
  created.stops = 0;
});

describe('acquireUnreadPoll', () => {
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
