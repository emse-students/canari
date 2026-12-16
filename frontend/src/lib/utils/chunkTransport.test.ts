import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CHUNK_RETRY_KEY_PREFIX,
  chunkUrlOf,
  decideChunkRecovery,
  matchChunkFailure,
  peekChunkFailure,
  probeChunk,
  recordChunkFailure,
  recoverFromChunkFailure,
  resetChunkFailure,
  type ChunkFailure,
  type ChunkProbe,
} from './chunkTransport';

const URL_48 = 'https://canari.test/_app/immutable/nodes/48.abc.js';
const same = Promise.resolve({ kind: 'same-build' });

function storage(): Storage & { raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (k: string) => raw.get(k) ?? null,
    setItem: (k: string, v: string) => void raw.set(k, v),
    removeItem: (k: string) => void raw.delete(k),
    clear: () => raw.clear(),
    key: () => null,
    length: 0,
  } as unknown as Storage & { raw: Map<string, string> };
}

const answer = (status: number) =>
  vi.fn(async () => new Response('', { status })) as unknown as typeof fetch;
const thrown = () =>
  vi.fn(async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;

function failure(url: string | null = URL_48): ChunkFailure {
  return {
    error: new Error('e'),
    url,
    build: 'b1',
    probe: Promise.resolve({ kind: 'transport' }),
    abort: () => {},
    matched: true,
  };
}
const transport: ChunkProbe = { kind: 'transport' };

function quiet() {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  return {
    warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
    error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  };
}

afterEach(() => {
  resetChunkFailure();
  vi.restoreAllMocks();
});

describe('classification at the throw, by identity', () => {
  it('matches the reported error by identity, never by its text', () => {
    quiet();
    const err = new Error('something else entirely');
    recordChunkFailure(err, 'b1', answer(200), same);
    expect(matchChunkFailure(new Error('something else entirely'))).toBeNull();
    expect(peekChunkFailure()).toBeNull();
    recordChunkFailure(err, 'b1', answer(200), same);
    expect(matchChunkFailure(err)).toMatchObject({ build: 'b1', matched: true });
  });

  it('drops a stale record when another error is reported', () => {
    quiet();
    recordChunkFailure(new Error('pdf'), 'b1', answer(200), same);
    expect(matchChunkFailure(new Error('render crash'))).toBeNull();
    expect(peekChunkFailure()).toBeNull();
  });

  it('reads the chunk address, and only that, from the payload', () => {
    expect(
      chunkUrlOf(new TypeError(`Failed to fetch dynamically imported module: ${URL_48}`))
    ).toBe(URL_48);
    expect(chunkUrlOf(new Error('no address here'))).toBeNull();
    expect(chunkUrlOf(undefined)).toBeNull();
  });
});

describe('a new failure replaces the record', () => {
  it('aborts the previous record probe', async () => {
    quiet();
    const hang = vi.fn(
      (_u: string, init: RequestInit) =>
        new Promise((_r, rej) =>
          init.signal!.addEventListener('abort', () => rej(new Error('aborted')))
        )
    ) as unknown as typeof fetch;
    const first = recordChunkFailure(new TypeError(`x: ${URL_48}`), 'b1', hang, same);
    await Promise.resolve();
    recordChunkFailure(new Error('second'), 'b1', answer(200), same);
    expect(await first.probe).toEqual({ kind: 'aborted' });
  });
});

describe('ownership: only a same-build verdict is ours', () => {
  it('probes on same-build', async () => {
    quiet();
    const f = answer(200);
    const rec = recordChunkFailure(new TypeError(`x: ${URL_48}`), 'b1', f, same);
    expect(await rec.probe).toEqual({ kind: 'served', status: 200 });
    expect(f).toHaveBeenCalledWith(URL_48, expect.objectContaining({ cache: 'no-store' }));
  });

  it.each(['offer-reload', 'already-reloaded', 'unknown'])(
    'does not probe or retry on %s',
    async (kind) => {
      quiet();
      const f = answer(200);
      const retry = vi.fn();
      const rec = recordChunkFailure(
        new TypeError(`x: ${URL_48}`),
        'b1',
        f,
        Promise.resolve({ kind })
      );
      matchChunkFailure(rec.error);
      expect(await recoverFromChunkFailure(storage(), retry)).toBe('show');
      expect(f).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
    }
  );
});

describe('the probe: a status is an answer, a throw is transport', () => {
  it('200 served, 404 refused, thrown transport, aborted aborted', async () => {
    quiet();
    expect(await probeChunk(answer(200), URL_48)).toEqual({ kind: 'served', status: 200 });
    expect(await probeChunk(answer(404), URL_48)).toEqual({ kind: 'refused', status: 404 });
    expect(await probeChunk(thrown(), URL_48)).toEqual({ kind: 'transport' });
    const c = new AbortController();
    c.abort();
    expect(await probeChunk(thrown(), URL_48, c.signal)).toEqual({ kind: 'aborted' });
  });
});

describe('the recovery decision', () => {
  it('retries a served chunk, WARN naming the address, key written', () => {
    const { warn } = quiet();
    const s = storage();
    expect(decideChunkRecovery(failure(), { kind: 'served', status: 200 }, s)).toBe('retry');
    expect(warn).toHaveBeenCalledWith(`[chunkLoad] transport failure on ${URL_48}, retried once`);
    expect(s.raw.has(`${CHUNK_RETRY_KEY_PREFIX}b1:${URL_48}`)).toBe(true);
  });

  it('retries when the probe itself failed on transport', () => {
    quiet();
    expect(decideChunkRecovery(failure(), transport, storage())).toBe('retry');
  });

  it('never retries a 404, ERROR, nothing written', () => {
    const { error } = quiet();
    const s = storage();
    expect(decideChunkRecovery(failure(), { kind: 'refused', status: 404 }, s)).toBe('show');
    expect(error).toHaveBeenCalled();
    expect(s.raw.size).toBe(0);
  });

  it('retries once per (build, address); the second failure is the ERROR', () => {
    const { error } = quiet();
    const s = storage();
    const f = failure();
    expect(decideChunkRecovery(f, transport, s)).toBe('retry');
    expect(decideChunkRecovery(f, transport, s)).toBe('show');
    expect(error).toHaveBeenCalledTimes(1);
    expect(decideChunkRecovery({ ...f, build: 'b2' }, transport, s)).toBe('retry');
    expect(decideChunkRecovery({ ...f, url: `${URL_48}x` }, transport, s)).toBe('retry');
  });

  it('does not retry with no storage, WARN', () => {
    const { warn } = quiet();
    expect(decideChunkRecovery(failure(), transport, null)).toBe('show');
    expect(warn).toHaveBeenCalled();
  });

  it('does not retry when storage throws', () => {
    quiet();
    const denied = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    } as unknown as Storage;
    expect(decideChunkRecovery(failure(), transport, denied)).toBe('show');
  });

  it('does not retry when setItem silently persists nothing', () => {
    const { warn } = quiet();
    const silent = { getItem: () => null, setItem: () => {} } as unknown as Storage;
    expect(decideChunkRecovery(failure(), transport, silent)).toBe('show');
    expect(warn).toHaveBeenCalledWith(
      '[chunkLoad] sessionStorage does not persist: no automatic retry'
    );
  });
});

describe('recoverFromChunkFailure', () => {
  it('does nothing without a record, or with one the crash report did not match', async () => {
    quiet();
    const retry = vi.fn();
    expect(await recoverFromChunkFailure(storage(), retry)).toBe('none');
    recordChunkFailure(new Error('pdf'), 'b1', thrown(), same);
    expect(await recoverFromChunkFailure(storage(), retry)).toBe('none');
    expect(retry).not.toHaveBeenCalled();
  });

  it('takes a matched record, awaits the probe and retries once', async () => {
    quiet();
    const err = new TypeError(`x: ${URL_48}`);
    recordChunkFailure(err, 'b1', thrown(), same);
    matchChunkFailure(err);
    const retry = vi.fn();
    expect(await recoverFromChunkFailure(storage(), retry)).toBe('retry');
    expect(retry).toHaveBeenCalledTimes(1);
    expect(peekChunkFailure()).toBeNull();
  });

  it('aborts the probe and does not retry when the page unmounts', async () => {
    quiet();
    const err = new TypeError(`x: ${URL_48}`);
    const hang = vi.fn(
      (_u: string, init: RequestInit) =>
        new Promise((_r, rej) =>
          init.signal!.addEventListener('abort', () => rej(new Error('aborted')))
        )
    ) as unknown as typeof fetch;
    recordChunkFailure(err, 'b1', hang, same);
    matchChunkFailure(err);
    const c = new AbortController();
    const retry = vi.fn();
    const done = recoverFromChunkFailure(storage(), retry, c.signal);
    await Promise.resolve();
    c.abort();
    expect(await done).toBe('show');
    expect(retry).not.toHaveBeenCalled();
  });
});
