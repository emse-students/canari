import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchResendingStuckRead } from './trackedFetchCore';
import { HeadLedger, originOf, wasResent } from './stuckReadResend';

/** A fetch whose calls are scripted: `hang` never answers (until aborted), `ok` answers at once. */
function scriptedFetch(script: Array<'hang' | 'ok' | 'edge'>) {
  const calls: Array<{ url: string; method: string }> = [];
  const impl = ((url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET' });
    const step = script.shift() ?? 'ok';
    if (step === 'ok')
      return Promise.resolve(
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      );
    if (step === 'edge') return Promise.resolve(new Response('<html></html>', { status: 200 }));
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () =>
        reject(init.signal?.reason ?? new Error('abort'))
      );
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

const yes = () => true;
const inWindow = () => true;
const outsideWindow = () => false;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function read(
  f: typeof fetch,
  path: string,
  ledger: HeadLedger,
  opts: { win?: () => boolean; may?: (() => boolean) | undefined; init?: RequestInit } = {}
) {
  return fetchResendingStuckRead(
    f,
    `https://api.test${path}`,
    opts.init ?? { method: 'GET' },
    'read',
    20_000,
    'may' in opts ? opts.may : yes,
    ledger,
    opts.win ?? inWindow
  );
}

describe('a stuck idempotent read of the resume window is re-sent once a later request answers', () => {
  it('re-sends a GET as soon as a request sent after it gets its head, and logs the countable tag', async () => {
    const ledger = new HeadLedger();
    const a = scriptedFetch(['hang', 'ok']);
    const stuck = read(a.impl, '/a', ledger);
    await read(scriptedFetch(['ok']).impl, '/b', ledger);
    expect((await stuck).status).toBe(200);
    expect(a.calls).toHaveLength(2);
    expect(vi.mocked(console.warn).mock.calls.join('\n')).toContain('[STUCK_READ] condemned');
    // The pair that tells a dead socket from a slow read: how long the re-send took to answer.
    expect(vi.mocked(console.debug).mock.calls.join('\n')).toMatch(
      /answered 200 \d+ ms after its re-send \(condemned after \d+ ms\)/
    );
  });

  it('leaves a lone slow GET untouched: no later answer, no re-send', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['hang']);
    const p = read(f.impl, '/a', ledger);
    p.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(21_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(f.calls).toHaveLength(1);
  });

  it('never re-sends a slow-but-alive endpoint beside fast ones OUTSIDE a resume window', async () => {
    const ledger = new HeadLedger();
    const heavy = scriptedFetch(['hang']);
    const p = read(heavy.impl, '/heavy', ledger, { win: outsideWindow });
    p.catch(() => undefined);
    for (const path of ['/b', '/c', '/d']) {
      await vi.advanceTimersByTimeAsync(1_000);
      await read(scriptedFetch(['ok']).impl, path, ledger, { win: outsideWindow });
    }
    expect(heavy.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(heavy.calls).toHaveLength(1);
  });

  it('is not condemned by a head that is not our gateway (captive portal HTML, edge page)', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['hang']);
    const p = read(f.impl, '/a', ledger);
    p.catch(() => undefined);
    await read(scriptedFetch(['edge']).impl, '/b', ledger);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(21_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(f.calls).toHaveLength(1);
  });

  it('does not watch a caller that did not opt in, nor one the store says is offline', async () => {
    for (const may of [undefined, () => false]) {
      const ledger = new HeadLedger();
      const f = scriptedFetch(['hang']);
      const p = read(f.impl, '/a', ledger, { may });
      p.catch(() => undefined);
      await read(scriptedFetch(['ok']).impl, '/b', ledger);
      expect(f.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(21_000);
      await expect(p).rejects.toBeTruthy();
    }
  });

  it('is not condemned by an answer on another origin, nor by a request sent BEFORE it', async () => {
    const ledger = new HeadLedger();
    const earlier = read(scriptedFetch(['ok']).impl, '/early', ledger);
    const f = scriptedFetch(['hang']);
    const p = read(f.impl, '/a', ledger);
    p.catch(() => undefined);
    await earlier;
    await fetchResendingStuckRead(
      scriptedFetch(['ok']).impl,
      'https://other.test/x',
      { method: 'GET' },
      'read',
      20_000,
      yes,
      ledger,
      inWindow
    );
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(21_000);
    await expect(p).rejects.toBeTruthy();
  });

  it('never re-sends a POST, however long it waits behind answers', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['hang']);
    const p = fetchResendingStuckRead(
      f.impl,
      'https://api.test/a',
      { method: 'POST', body: 'x' },
      'write',
      30_000,
      yes,
      ledger,
      inWindow
    );
    p.catch(() => undefined);
    await read(scriptedFetch(['ok']).impl, '/b', ledger);
    expect(f.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(p).rejects.toMatchObject({ name: 'RequestDeadlineError' });
    expect(f.calls).toHaveLength(1);
  });

  it('re-sends once only: a second hang is the ordinary deadline, marked as already re-sent', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['hang', 'hang']);
    const p = read(f.impl, '/a', ledger);
    p.catch(() => undefined);
    await read(scriptedFetch(['ok']).impl, '/b', ledger);
    await read(scriptedFetch(['ok']).impl, '/c', ledger);
    await vi.advanceTimersByTimeAsync(21_000);
    const err = await p.catch((e: unknown) => e);
    expect(err).toMatchObject({ name: 'RequestDeadlineError' });
    expect(wasResent(err)).toBe(true);
    expect(f.calls).toHaveLength(2);
  });

  it('a read whose head already arrived is not condemned (synchronous head flag)', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['ok']);
    const res = await read(f.impl, '/a', ledger);
    await read(scriptedFetch(['ok']).impl, '/b', ledger);
    expect(res.status).toBe(200);
    expect(f.calls).toHaveLength(1);
  });

  it('a caller abort is not a stall and is not re-sent', async () => {
    const ledger = new HeadLedger();
    const f = scriptedFetch(['hang']);
    const ctrl = new AbortController();
    const p = read(f.impl, '/a', ledger, { init: { signal: ctrl.signal } });
    ctrl.abort(new Error('mine'));
    await expect(p).rejects.toThrow('mine');
    expect(f.calls).toHaveLength(1);
  });

  it('originOf resolves relative and absolute URLs', () => {
    expect(originOf('https://a.test/x?y=1')).toBe('https://a.test');
    expect(originOf('/api/x')).toBe(originOf('/api/y'));
  });
});
