// @vitest-environment happy-dom
/**
 * SALON WRITES OWED TO THE RECONNECT (WP-OFF-3, WP-OFF-4): the reconnect is the only trigger, a later
 * write under the same key replaces the owed one, and a write delivered once is never delivered twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ChannelApiError } from '$lib/services/ChannelService';
import { GraineSealUnavailableError } from '$lib/utils/graine/sealUnavailable';
import { RequestDeadlineError } from '$lib/utils/requestDeadline';
import {
  deliverSalonWrite,
  isSalonWriteOwed,
  nothingLeftTheDevice,
  oweSalonWrite,
  resetOwedSalonWrites,
  type SalonWriteOutcome,
} from './salonOwed';

beforeEach(() => {
  connectivity.reset();
  resetOwedSalonWrites();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  connectivity.reset();
  vi.restoreAllMocks();
});

describe('the owed salon writes', () => {
  it('runs nothing until the reconnect, then each write once', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    connectivity.notifyServerUnreachable('test');
    oweSalonWrite('pin:m1', write);
    expect(write).not.toHaveBeenCalled();

    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));

    // A second reconnect finds nothing left to send.
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1);
    expect(isSalonWriteOwed('pin:m1')).toBe(false);
  });

  it('a later write under the same key replaces the owed one', async () => {
    const first = vi.fn().mockResolvedValue(undefined);
    const later = vi.fn().mockResolvedValue(undefined);
    connectivity.notifyServerUnreachable('test');
    oweSalonWrite('vote:p1', first);
    oweSalonWrite('vote:p1', later);

    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(later).toHaveBeenCalledTimes(1));
    expect(first).not.toHaveBeenCalled();
  });

  it('one write throwing never stops the others', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = vi.fn().mockRejectedValue(new Error('bug'));
    const fine = vi.fn().mockResolvedValue(undefined);
    connectivity.notifyServerUnreachable('test');
    oweSalonWrite('a', broken);
    oweSalonWrite('b', fine);

    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(fine).toHaveBeenCalledTimes(1));
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('owed write a threw'),
      expect.any(Error)
    );
  });
});

describe('deliverSalonWrite', () => {
  const run = async (attempt: () => Promise<void>) => {
    const outcomes: SalonWriteOutcome['kind'][] = [];
    await deliverSalonWrite('k', attempt, (o) => outcomes.push(o.kind));
    return outcomes;
  };

  it('does not even try while offline, and settles once delivered on the reconnect', async () => {
    connectivity.notifyServerUnreachable('test');
    const attempt = vi.fn().mockResolvedValue(undefined);
    const outcomes: SalonWriteOutcome['kind'][] = [];
    await deliverSalonWrite('k', attempt, (o) => outcomes.push(o.kind));
    expect(attempt).not.toHaveBeenCalled();
    expect(outcomes).toEqual(['owed']);

    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(outcomes).toEqual(['owed', 'sent']));
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('owes a write whose failure took the link down, and fails one that left it up', async () => {
    expect(
      await run(() => {
        connectivity.notifyServerUnreachable('test');
        return Promise.reject(new TransportFailureError(new TypeError('Failed to fetch')));
      })
    ).toEqual(['owed']);
    connectivity.reset();
    expect(
      await run(() => Promise.reject(new TransportFailureError(new TypeError('Failed to fetch'))))
    ).toEqual(['failed']);
  });
});

describe('nothingLeftTheDevice', () => {
  it('is true only where nothing can have been stored', () => {
    expect(nothingLeftTheDevice(new ChannelApiError(403, null, 'no'))).toBe(true);
    expect(nothingLeftTheDevice(new GraineSealUnavailableError('no seal', 'no-session'))).toBe(
      true
    );
    // A 5xx may come from a proxy AFTER the write was stored; an untyped throw proves nothing.
    expect(nothingLeftTheDevice(new ChannelApiError(502, null, 'gateway'))).toBe(false);
    expect(nothingLeftTheDevice(new Error('who knows'))).toBe(false);
  });

  it('is false for no answer with the link up: the outcome is unknown, the server may hold it', () => {
    expect(nothingLeftTheDevice(new TransportFailureError(new TypeError('Failed to fetch')))).toBe(
      false
    );
    expect(nothingLeftTheDevice(new RequestDeadlineError('api' as never, 1, 'POST', '/x', 0))).toBe(
      false
    );
  });
});

describe('a salon write owed DURABLY (an edit, a reaction)', () => {
  const USER = 'durable-user';
  const spec = {
    kind: 'salon-edit',
    target: 'm1',
    clientId: 'row-1',
    payload: { channelId: 'channel_c', messageId: 'm1', text: 'x', editedAt: 5 },
  };

  beforeEach(() => localStorage.clear());

  it('offline: kept on the device under its client id, told as owed, and nothing attempted', async () => {
    const { listOwedWrites, resetOwedWritesForTest } = await import('./owedWrites');
    resetOwedWritesForTest();
    connectivity.notifyServerUnreachable('test');
    const attempt = vi.fn().mockResolvedValue(undefined);
    const outcomes: SalonWriteOutcome[] = [];
    await deliverSalonWrite('edit:m1', attempt, (o) => outcomes.push(o), { userId: USER, spec });
    expect(attempt).not.toHaveBeenCalled();
    expect(outcomes).toEqual([{ kind: 'owed' }]);
    // The memory map holds nothing: the durable base is the only owner, so a reconnect cannot send it twice.
    expect(isSalonWriteOwed('edit:m1')).toBe(false);
    expect(listOwedWrites(USER)).toMatchObject([{ key: 'salon-edit:m1', clientId: 'row-1' }]);
  });

  it('a later gesture that goes straight through supersedes the owed one', async () => {
    const { listOwedWrites, oweWrite, resetOwedWritesForTest } = await import('./owedWrites');
    resetOwedWritesForTest();
    oweWrite(USER, spec);
    await deliverSalonWrite('edit:m1', vi.fn().mockResolvedValue(undefined), () => {}, {
      userId: USER,
      spec: { ...spec, clientId: 'row-2' },
    });
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('a pin or a vote (no durable argument) stays in memory only', async () => {
    const { listOwedWrites } = await import('./owedWrites');
    connectivity.notifyServerUnreachable('test');
    await deliverSalonWrite('pin:m1', vi.fn(), () => {});
    expect(isSalonWriteOwed('pin:m1')).toBe(true);
    expect(listOwedWrites(USER)).toEqual([]);
    expect(localStorage.length).toBe(0);
  });
});
