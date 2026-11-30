// @vitest-environment happy-dom
/**
 * THE DURABLE OWED-WRITES BASE: an owed write is on the device before its first attempt, latest wins
 * per `kind:target`, a kill (the page's memory gone, the storage kept) loses nothing, and what a
 * handler answers - delivered, not ready, no answer, refused - decides what stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  flushOwedWrites,
  forgetOwedWrite,
  isWriteOwed,
  listOwedWrites,
  OwedWriteNotReadyError,
  oweWrite,
  registerOwedHandler,
  resetOwedWritesForTest,
  startOwedWrites,
} from './owedWrites';

const USER = 'User-A';

beforeEach(() => {
  localStorage.clear();
  connectivity.reset();
  resetOwedWritesForTest({ handlers: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  resetOwedWritesForTest({ handlers: true });
  connectivity.reset();
  vi.restoreAllMocks();
});

describe('the durable owed writes', () => {
  it('writes the entry to the device BEFORE any attempt, under the account key', () => {
    oweWrite(USER, { kind: 'k', target: 't1', payload: { a: 1 }, clientId: 'cid-1' });
    const raw = JSON.parse(localStorage.getItem(ACCOUNT_KEY.owedWrites(USER)) ?? 'null');
    expect(raw).toEqual([
      { key: 'k:t1', kind: 'k', target: 't1', clientId: 'cid-1', payload: { a: 1 } },
    ]);
  });

  it('a later write under the same key replaces the owed one and keeps one entry', () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: 1, clientId: 'first' });
    oweWrite(USER, { kind: 'k', target: 't', payload: 2, clientId: 'later' });
    expect(listOwedWrites(USER)).toHaveLength(1);
    expect(listOwedWrites(USER)[0]).toMatchObject({ payload: 2, clientId: 'later' });
  });

  it('survives a kill: the memory is gone, the next page life delivers it under the SAME client id', async () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: { v: 7 }, clientId: 'cid-kill' });
    // THE KILL: every page-life fact is lost, the storage is not.
    resetOwedWritesForTest();
    const handler = vi.fn().mockResolvedValue(undefined);
    registerOwedHandler('k', handler);

    await flushOwedWrites(USER, 'session start');

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toMatchObject({ clientId: 'cid-kill', payload: { v: 7 } });
    expect(isWriteOwed(USER, 'k', 't')).toBe(false);
    expect(localStorage.getItem(ACCOUNT_KEY.owedWrites(USER))).toBeNull();
  });

  it('keeps an entry the handler is not ready for, and one that got no answer', async () => {
    oweWrite(USER, { kind: 'wait', target: 'a', payload: null });
    oweWrite(USER, { kind: 'net', target: 'b', payload: null });
    registerOwedHandler('wait', () => Promise.reject(new OwedWriteNotReadyError('salon loading')));
    registerOwedHandler('net', () => Promise.reject(new TransportFailureError('offline')));
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER).map((e) => e.key)).toEqual(['wait:a', 'net:b']);
  });

  it('DROPS, loudly, an entry the server refused, and tells the page that owed it', async () => {
    const live = vi.fn();
    oweWrite(USER, { kind: 'k', target: 't', payload: null }, live);
    const refusal = new Error('403');
    registerOwedHandler('k', () => Promise.reject(refusal));
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toEqual([]);
    expect(live).toHaveBeenCalledWith({ kind: 'dropped', error: refusal });
    expect(console.error).toHaveBeenCalled();
  });

  it('tells the live page a write went', async () => {
    const live = vi.fn();
    oweWrite(USER, { kind: 'k', target: 't', payload: null }, live);
    registerOwedHandler('k', () => Promise.resolve());
    await flushOwedWrites(USER, 'test');
    expect(live).toHaveBeenCalledWith({ kind: 'sent' });
  });

  it('keeps an entry of a kind this build has no handler for, and says so', async () => {
    oweWrite(USER, { kind: 'future', target: 't', payload: null });
    await flushOwedWrites(USER, 'test');
    expect(isWriteOwed(USER, 'future', 't')).toBe(true);
    expect(console.warn).toHaveBeenCalled();
  });

  it('a write replaced while its older one is in flight is NOT removed by the older answer', async () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: 'old', clientId: 'old' });
    let release!: () => void;
    registerOwedHandler(
      'k',
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    const flushing = flushOwedWrites(USER, 'test');
    oweWrite(USER, { kind: 'k', target: 't', payload: 'new', clientId: 'new' });
    release();
    await flushing;
    expect(listOwedWrites(USER)[0]).toMatchObject({ clientId: 'new' });
  });

  it('never sends one entry twice from one page while it is in flight', async () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: null });
    let release!: () => void;
    const handler = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    registerOwedHandler('k', handler);
    const first = flushOwedWrites(USER, 'a');
    await flushOwedWrites(USER, 'b');
    release();
    await first;
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('forgets a write its author gave up', () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: null });
    forgetOwedWrite(USER, 'k', 't');
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('one account never reads another ledger', () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: null });
    expect(listOwedWrites('someone-else')).toEqual([]);
  });

  it('flushes at session start, at every reconnect and on return to the foreground', async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    registerOwedHandler('k', handler);
    oweWrite(USER, { kind: 'k', target: 'start', payload: null });
    const stop = startOwedWrites(USER);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));

    connectivity.notifyServerUnreachable('test');
    oweWrite(USER, { kind: 'k', target: 'reconnect', payload: null });
    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(2));

    oweWrite(USER, { kind: 'k', target: 'foreground', payload: null });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(3));
    stop();
  });
});
