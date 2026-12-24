// @vitest-environment happy-dom
/**
 * MARKING BELL ROWS READ IS OWED (offline audit row 44): a batch names the rows seen, so two batches
 * never replace each other and the same batch is one entry; replayed after a kill it sends the SAME
 * rows however many triggers fire; a verdict ends it, any other failure keeps it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ markIds: vi.fn(), markPost: vi.fn() }));
vi.mock('$lib/posts/api', () => ({
  markPostNotificationsReadByIds: h.markIds,
  markPostNotificationsReadForPost: h.markPost,
}));

import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  flushOwedWrites,
  listOwedWrites,
  registerOwedHandler,
  resetOwedWritesForTest,
} from '$lib/utils/chat/owedWrites';
import {
  bellRowsTarget,
  deliverBellRead,
  OWED_BELL_READ,
  tapBellPostRead,
  tapBellRead,
} from './bellReadWritesOwed';

const ME = 'me';
const unreachable = () => new TransportFailureError(new TypeError('Failed to fetch'));

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedHandler(OWED_BELL_READ, (entry, userId) => deliverBellRead(entry, userId));
  Object.values(h).forEach((f) => f.mockReset());
  for (const level of ['log', 'warn', 'error', 'debug', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});
afterEach(() => {
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

describe('bell rows read with no network', () => {
  it('goes at once online', async () => {
    h.markIds.mockResolvedValue({ ok: true });
    expect(await tapBellRead(ME, ['b', 'a'])).toBe('sent');
    expect(h.markIds).toHaveBeenCalledWith(['a', 'b'], undefined);
    expect(listOwedWrites(ME)).toHaveLength(0);
  });

  it('is kept offline and sent once at the reconnect, however many triggers fire', async () => {
    h.markIds.mockRejectedValueOnce(unreachable());
    expect(await tapBellRead(ME, ['a', 'b'])).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);
    h.markIds.mockResolvedValue({ ok: true });
    await Promise.all([flushOwedWrites(ME, 'reconnect'), flushOwedWrites(ME, 'foreground')]);
    await flushOwedWrites(ME, 'foreground');
    expect(h.markIds).toHaveBeenCalledTimes(2);
    expect(listOwedWrites(ME)).toHaveLength(0);
  });

  it('two batches are two entries: the older rows are never dropped by the newer tap', async () => {
    h.markIds.mockRejectedValue(unreachable());
    await tapBellRead(ME, ['a']);
    await tapBellRead(ME, ['b', 'c']);
    expect(listOwedWrites(ME)).toHaveLength(2);
    h.markIds.mockReset();
    h.markIds.mockResolvedValue({ ok: true });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.markIds.mock.calls.map((c) => c[0]).sort()).toEqual([['a'], ['b', 'c']]);
  });

  it('the same rows in any order are one batch', async () => {
    expect(bellRowsTarget(['x', 'y'])).toBe(bellRowsTarget(['y', 'x', 'x']));
    expect(bellRowsTarget(['x', 'y'])).not.toBe(bellRowsTarget(['x']));
    h.markIds.mockRejectedValue(unreachable());
    await tapBellRead(ME, ['x', 'y']);
    await tapBellRead(ME, ['y', 'x']);
    expect(listOwedWrites(ME)).toHaveLength(1);
  });

  it('a list opened carries the newest row seen, so rows past the page leave the unread state too', async () => {
    h.markIds.mockRejectedValueOnce(unreachable());
    await tapBellRead(ME, ['a', 'b'], '2026-12-01T10:00:00.123Z');
    h.markIds.mockResolvedValue({ ok: true });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.markIds).toHaveBeenLastCalledWith(['a', 'b'], '2026-12-01T10:00:00.123Z');
    // The same rows with another bound are another write: a bound is part of what is owed.
    expect(bellRowsTarget(['a'], 'x')).not.toBe(bellRowsTarget(['a']));
  });

  it('owes nothing for an empty batch', async () => {
    expect(await tapBellRead(ME, [])).toBe('empty');
    expect(listOwedWrites(ME)).toHaveLength(0);
  });

  it('the rows of a post are one entry per post, latest wins', async () => {
    h.markPost.mockRejectedValue(unreachable());
    await tapBellPostRead(ME, 'p1');
    await tapBellPostRead(ME, 'p1');
    await tapBellPostRead(ME, 'p2');
    expect(listOwedWrites(ME)).toHaveLength(2);
    h.markPost.mockReset();
    h.markPost.mockResolvedValue({ ok: true });
    await flushOwedWrites(ME, 'reconnect');
    expect(h.markPost.mock.calls.map((c) => c[0]).sort()).toEqual(['p1', 'p2']);
  });

  it('a verdict ends the entry, a 5xx keeps it', async () => {
    h.markIds.mockRejectedValueOnce(new ApiRefusalError(400, null, 'bad ids (400)'));
    expect(await tapBellRead(ME, ['a'])).toBe('dropped');
    expect(listOwedWrites(ME)).toHaveLength(0);
    h.markIds.mockRejectedValueOnce(new ApiRefusalError(503, null, 'down (503)'));
    expect(await tapBellRead(ME, ['b'])).toBe('pending');
    expect(listOwedWrites(ME)).toHaveLength(1);
  });
});
