// @vitest-environment happy-dom
/**
 * THE DURABLE OWED-WRITES BASE: an owed write is on the device before its first attempt, latest wins
 * per `kind:target`, a kill (the page's memory gone, the storage kept) loses nothing, and what a
 * handler answers - delivered, not ready, no answer, refused - decides what stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { TransportFailureError, TransientAnswerError } from '$lib/utils/transportFailure';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { SessionExpiredError } from '$lib/stores/auth';
import { IdentitySplitError } from '$lib/stores/tokenIdentity.svelte';
import { playAppSound } from '$lib/utils/appSound';
import {
  flushOwedWrites,
  oweAndSend,
  forgetOwedWrite,
  forgetOwedWritesFor,
  isWriteOwed,
  listOwedWrites,
  OwedWriteNotReadyError,
  oweWrite,
  registerOwedHandler,
  resetOwedWritesForTest,
  startOwedWrites,
} from './owedWrites';

vi.mock('$lib/utils/appSound', () => ({ playAppSound: vi.fn() }));

const USER = 'User-A';

beforeEach(() => {
  vi.mocked(playAppSound).mockClear();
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
    const refusal = new ApiRefusalError(403, null, 'forbidden');
    registerOwedHandler('k', () => Promise.reject(refusal));
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toEqual([]);
    expect(live).toHaveBeenCalledWith({ kind: 'dropped', error: refusal });
    expect(console.error).toHaveBeenCalled();
  });

  it.each([
    ['a 500', () => new ApiRefusalError(500, null, 'boom')],
    ['a 503 maintenance', () => new ApiRefusalError(503, 'MAINTENANCE', 'down')],
    ['a 408', () => new ApiRefusalError(408, null, 'timeout')],
    ['a 429', () => new ApiRefusalError(429, null, 'slow down')],
    ['a 401', () => new ApiRefusalError(401, null, 'who')],
    ['an expired session', () => new SessionExpiredError()],
    ['a split identity', () => new IdentitySplitError({ tokenSub: 'a', localId: 'b' } as never)],
    ['a local TypeError', () => new TypeError('x is undefined')],
  ])('KEEPS the entry on %s: it is not a verdict', async (_name, make) => {
    oweWrite(USER, { kind: 'k', target: 't', payload: null });
    registerOwedHandler('k', () => Promise.reject(make()));
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toHaveLength(1);
  });

  it('sounds "delivered" only for a write that was kept first, once, and never for one sent at once', async () => {
    oweWrite(USER, { kind: 'now', target: 'a', payload: null });
    registerOwedHandler('now', () => Promise.resolve());
    await flushOwedWrites(USER, 'first try');
    expect(playAppSound).not.toHaveBeenCalled();

    oweWrite(USER, { kind: 'late', target: 'b', payload: null });
    let up = false;
    registerOwedHandler('late', () =>
      up ? Promise.resolve() : Promise.reject(new TransportFailureError('offline'))
    );
    await flushOwedWrites(USER, 'no answer');
    expect(playAppSound).not.toHaveBeenCalled();
    up = true;
    await flushOwedWrites(USER, 'back');
    expect(playAppSound).toHaveBeenCalledTimes(1);
    expect(playAppSound).toHaveBeenCalledWith('delivered');
  });

  it('sounds "delivered" ONCE for a sweep that delivers several kept writes', async () => {
    let up = false;
    registerOwedHandler('late', () =>
      up ? Promise.resolve() : Promise.reject(new TransportFailureError('offline'))
    );
    for (const t of ['x', 'y', 'z']) oweWrite(USER, { kind: 'late', target: t, payload: null });
    await flushOwedWrites(USER, 'no answer');
    up = true;
    await flushOwedWrites(USER, 'back');
    expect(playAppSound).toHaveBeenCalledTimes(1);
  });

  it('does not sound "delivered" for a write the server dropped after keeping it', async () => {
    oweWrite(USER, { kind: 'late', target: 'c', payload: null });
    let refuse = false;
    registerOwedHandler('late', () =>
      refuse
        ? Promise.reject(new ApiRefusalError(403, null, 'forbidden'))
        : Promise.reject(new TransportFailureError('offline'))
    );
    await flushOwedWrites(USER, 'no answer');
    refuse = true;
    await flushOwedWrites(USER, 'refused');
    expect(playAppSound).not.toHaveBeenCalled();
  });

  it('a transient refresh answer is kept too', async () => {
    oweWrite(USER, { kind: 'k', target: 't', payload: null });
    registerOwedHandler('k', () => Promise.reject(new TransientAnswerError(503 as never)));
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toHaveLength(1);
  });

  it('the outcome of a replaced write never reaches the write that replaced it', async () => {
    const liveOld = vi.fn();
    const liveNew = vi.fn();
    oweWrite(USER, { kind: 'k', target: 't', payload: 'old', clientId: 'old' }, liveOld);
    let release!: (e: unknown) => void;
    registerOwedHandler('k', (entry) =>
      entry.clientId === 'old'
        ? new Promise<void>((_, reject) => {
            release = reject;
          })
        : Promise.resolve()
    );
    const flushing = flushOwedWrites(USER, 'test');
    oweWrite(USER, { kind: 'k', target: 't', payload: 'new', clientId: 'new' }, liveNew);
    // The OLD one is refused for good: that must not be told to the NEW one's listener.
    release(new ApiRefusalError(403, null, 'forbidden'));
    await flushing;
    expect(liveNew).not.toHaveBeenCalledWith({ kind: 'dropped', error: expect.anything() });
    expect(liveOld).not.toHaveBeenCalled();
    // ...and the replacement went out at once, without waiting for another trigger.
    await vi.waitFor(() => expect(liveNew).toHaveBeenCalledWith({ kind: 'sent' }));
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('flushes nothing while the device is offline', async () => {
    const handler = vi.fn().mockResolvedValue(undefined);
    registerOwedHandler('k', handler);
    oweWrite(USER, { kind: 'k', target: 't', payload: null });
    connectivity.notifyServerUnreachable('test');
    await flushOwedWrites(USER, 'foreground');
    expect(handler).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('forgets what was owed for a thing by target prefix', () => {
    oweWrite(USER, { kind: 'r', target: 'm1:a', payload: null });
    oweWrite(USER, { kind: 'r', target: 'm1:b', payload: null });
    oweWrite(USER, { kind: 'r', target: 'm2:a', payload: null });
    forgetOwedWritesFor(USER, 'r', 'm1:');
    expect(listOwedWrites(USER).map((e) => e.target)).toEqual(['m2:a']);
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

describe('one sender per account across tabs', () => {
  it('sends under the account lock, and skips an entry another tab replaced while it waited', async () => {
    const grants: (() => void)[] = [];
    const names: string[] = [];
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (name: string, work: () => Promise<unknown>) =>
          new Promise((resolve) => {
            names.push(name);
            // The lock is granted later, as when another tab still holds it.
            grants.push(() => resolve(work()));
          }),
      },
    });
    try {
      const sent: string[] = [];
      registerOwedHandler('lock-kind', async (entry) => {
        sent.push(String((entry.payload as { v: string }).v));
      });
      oweWrite('lock-user', { kind: 'lock-kind', target: 't', payload: { v: 'older' } });
      const flushing = flushOwedWrites('lock-user', 'reconnect');
      await vi.waitFor(() => expect(grants).toHaveLength(1));
      // Another tab owes a newer write under the same key before this tab is granted the lock.
      oweWrite('lock-user', { kind: 'lock-kind', target: 't', payload: { v: 'newer' } });
      grants[0]();
      await flushing;
      expect(names[0]).toBe('canari-owed-writes:lock-user:lock-kind:t');
      expect(sent).not.toContain('older');
    } finally {
      Reflect.deleteProperty(navigator, 'locks');
    }
  });
});

/** A FIFO lock double per name: a request waits while an earlier one on the same name runs. */
function installFifoLocks(): { requested: string[] } {
  const tails = new Map<string, Promise<unknown>>();
  const requested: string[] = [];
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (name: string, work: () => Promise<unknown>) => {
        requested.push(name);
        const run = (tails.get(name) ?? Promise.resolve()).then(work, work);
        tails.set(
          name,
          run.catch(() => {})
        );
        return run;
      },
    },
  });
  return { requested };
}

describe('nothing waits while holding a lock', () => {
  afterEach(() => Reflect.deleteProperty(navigator, 'locks'));

  it('a salon that never becomes sendable does not delay a block, and takes no lock while it waits', async () => {
    const { requested } = installFifoLocks();
    const never = new Promise<void>(() => {});
    registerOwedHandler('salon-like', vi.fn().mockResolvedValue(undefined), () => never);
    const block = vi.fn().mockResolvedValue(undefined);
    registerOwedHandler('block-like', block);
    oweWrite('lk-user', { kind: 'salon-like', target: 's1', payload: null });
    oweWrite('lk-user', { kind: 'block-like', target: 'u1', payload: null });

    void flushOwedWrites('lk-user', 'reconnect');
    await vi.waitFor(() => expect(block).toHaveBeenCalledTimes(1));
    // A tap of a block in the same tab is answered while the salon still waits.
    const result = await oweAndSend('lk-user', { kind: 'block-like', target: 'u2', payload: null });
    expect(result).toBe('sent');
    // The waiting salon holds no lock at all: another tab's sender of the same account is free.
    expect(requested.some((n) => n.includes('salon-like'))).toBe(false);
    expect(listOwedWrites('lk-user').map((e) => e.key)).toEqual(['salon-like:s1']);
  });
});

describe('a tap whose entry another tab took', () => {
  afterEach(() => Reflect.deleteProperty(navigator, 'locks'));

  async function tapWhileOtherTabTakes(refused: boolean): Promise<string> {
    const grants: (() => void)[] = [];
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: (_n: string, work: () => Promise<unknown>) =>
          new Promise((resolve) => grants.push(() => resolve(work()))),
      },
    });
    const handler = vi.fn().mockResolvedValue(undefined);
    registerOwedHandler('xt', handler);
    const tap = oweAndSend('xt-user', { kind: 'xt', target: 't', payload: null, clientId: 'mine' });
    await vi.waitFor(() => expect(grants).toHaveLength(1));
    // THE OTHER TAB: it sent the entry, so it left the ledger; a refusal is also recorded.
    localStorage.removeItem(ACCOUNT_KEY.owedWrites('xt-user'));
    if (refused) {
      localStorage.setItem(
        `${ACCOUNT_KEY.owedWrites('xt-user')}:refused`,
        JSON.stringify(['mine'])
      );
    }
    grants[0]();
    const result = await tap;
    expect(handler).not.toHaveBeenCalled();
    return result;
  }

  it('is told DROPPED when the other tab got a refusal, so it rolls back', async () => {
    expect(await tapWhileOtherTabTakes(true)).toBe('dropped');
  });

  it('is told sent when the other tab delivered it', async () => {
    expect(await tapWhileOtherTabTakes(false)).toBe('sent');
  });

  it('a refusal in THIS tab is recorded for the other tabs', async () => {
    registerOwedHandler('xr', () => Promise.reject(new ApiRefusalError(409, 'X', 'no')));
    expect(
      await oweAndSend('xr-user', { kind: 'xr', target: 't', payload: null, clientId: 'c9' })
    ).toBe('dropped');
    expect(
      JSON.parse(localStorage.getItem(`${ACCOUNT_KEY.owedWrites('xr-user')}:refused`) ?? '[]')
    ).toEqual(['c9']);
  });
});
