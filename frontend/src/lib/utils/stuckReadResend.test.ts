import { describe, expect, it, vi } from 'vitest';
import { fetchResendingStuckRead } from './trackedFetchCore';
import { HeadLedger, STUCK_MIN_WAIT_MS, originOf } from './stuckReadResend';

/** A fetch whose calls are scripted: `hang` never answers (until aborted), `ok` answers at once. */
function scriptedFetch(script: Array<'hang' | 'ok'>) {
  const calls: Array<{ url: string; method: string }> = [];
  const impl = ((url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET' });
    const step = script.shift() ?? 'ok';
    if (step === 'ok') return Promise.resolve(new Response('{}', { status: 200 }));
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason ?? new Error('abort'))
      );
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe('a stuck idempotent read is re-sent once a later request answers', () => {
  it('re-sends a GET as soon as a request sent after it gets its head', async () => {
    const c = clock();
    vi.useFakeTimers({ now: c.now() });
    const ledger = new HeadLedger(() => Date.now());
    const fetchA = scriptedFetch(['hang', 'ok']);
    const stuck = fetchResendingStuckRead(
      fetchA.impl,
      'https://api.test/a',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    vi.advanceTimersByTime(STUCK_MIN_WAIT_MS + 100);
    // A later request (another route, same origin) answers.
    const other = scriptedFetch(['ok']);
    await fetchResendingStuckRead(
      other.impl,
      'https://api.test/b',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    const res = await stuck;
    expect(res.status).toBe(200);
    expect(fetchA.calls).toHaveLength(2);
    vi.useRealTimers();
  });

  it('leaves a lone slow GET untouched: no later answer, no re-send', async () => {
    vi.useFakeTimers();
    const ledger = new HeadLedger(() => Date.now());
    const f = scriptedFetch(['hang']);
    const p = fetchResendingStuckRead(
      f.impl,
      'https://api.test/a',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    p.catch(() => undefined);
    vi.advanceTimersByTime(19_000);
    expect(f.calls).toHaveLength(1);
    vi.advanceTimersByTime(2_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(f.calls).toHaveLength(1);
    vi.useRealTimers();
  });

  it('does not condemn a read younger than the floor, nor one on another origin', async () => {
    vi.useFakeTimers();
    const ledger = new HeadLedger(() => Date.now());
    const f = scriptedFetch(['hang']);
    const p = fetchResendingStuckRead(
      f.impl,
      'https://api.test/a',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    p.catch(() => undefined);
    const young = scriptedFetch(['ok']);
    await fetchResendingStuckRead(
      young.impl,
      'https://api.test/b',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    vi.advanceTimersByTime(STUCK_MIN_WAIT_MS + 100);
    const foreign = scriptedFetch(['ok']);
    await fetchResendingStuckRead(
      foreign.impl,
      'https://other.test/b',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    expect(f.calls).toHaveLength(1);
    vi.useRealTimers();
  });

  it('never re-sends a POST, however long it waits behind answers', async () => {
    vi.useFakeTimers();
    const ledger = new HeadLedger(() => Date.now());
    const f = scriptedFetch(['hang']);
    const p = fetchResendingStuckRead(
      f.impl,
      'https://api.test/a',
      { method: 'POST', body: 'x' },
      'write',
      30_000,
      ledger
    );
    p.catch(() => undefined);
    vi.advanceTimersByTime(STUCK_MIN_WAIT_MS + 100);
    const other = scriptedFetch(['ok']);
    await fetchResendingStuckRead(
      other.impl,
      'https://api.test/b',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    expect(f.calls).toHaveLength(1);
    vi.advanceTimersByTime(31_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(f.calls).toHaveLength(1);
    vi.useRealTimers();
  });

  it('re-sends once only: a second hang is the ordinary deadline', async () => {
    vi.useFakeTimers();
    const ledger = new HeadLedger(() => Date.now());
    const f = scriptedFetch(['hang', 'hang']);
    const p = fetchResendingStuckRead(
      f.impl,
      'https://api.test/a',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    p.catch(() => undefined);
    vi.advanceTimersByTime(STUCK_MIN_WAIT_MS + 100);
    const o = scriptedFetch(['ok']);
    await fetchResendingStuckRead(
      o.impl,
      'https://api.test/b',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    await fetchResendingStuckRead(
      o.impl,
      'https://api.test/c',
      { method: 'GET' },
      'read',
      20_000,
      ledger
    );
    vi.advanceTimersByTime(21_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(f.calls).toHaveLength(2);
    vi.useRealTimers();
  });

  it('a caller abort is not a stall and is not re-sent', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['hang']);
    const ctrl = new AbortController();
    const p = fetchResendingStuckRead(
      f.impl,
      'https://api.test/a',
      { signal: ctrl.signal },
      'read',
      20_000,
      ledger
    );
    ctrl.abort(new Error('mine'));
    await expect(p).rejects.toThrow('mine');
    expect(f.calls).toHaveLength(1);
  });

  it('originOf resolves relative and absolute URLs', () => {
    expect(originOf('https://a.test/x?y=1')).toBe('https://a.test');
    expect(originOf('/api/x')).toBe(originOf('/api/y'));
  });
});
