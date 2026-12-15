import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CHUNK_RETRY_KEY_PREFIX,
  chunkUrlOf,
  decideChunkRecovery,
  peekChunkFailure,
  probeChunk,
  recordChunkFailure,
  recoverFromChunkFailure,
  resetChunkFailure,
  takeChunkFailure,
  type ChunkFailure,
} from './chunkTransport';

const URL_48 = 'https://canari.test/_app/immutable/nodes/48.abc.js';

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

function failure(probe: ChunkFailure['probe'], url: string | null = URL_48): ChunkFailure {
  return { url, build: 'b1', probe };
}

afterEach(() => {
  resetChunkFailure();
  vi.restoreAllMocks();
});

describe('classification at the throw', () => {
  it('a recorded failure is what tells a route-import failure apart, whatever the error says', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(peekChunkFailure()).toBeNull();
    // The payload text is irrelevant to the classification: only the typed event records.
    recordChunkFailure(new Error('something else entirely'), 'b1', answer(200));
    expect(peekChunkFailure()).toMatchObject({ build: 'b1', url: null });
    expect(takeChunkFailure()).not.toBeNull();
    expect(peekChunkFailure()).toBeNull();
  });

  it('reads the chunk address, and only that, from the payload', () => {
    expect(
      chunkUrlOf(new TypeError(`Failed to fetch dynamically imported module: ${URL_48}`))
    ).toBe(URL_48);
    expect(chunkUrlOf(new Error('no address here'))).toBeNull();
    expect(chunkUrlOf(undefined)).toBeNull();
  });

  it('starts the probe of the recorded address at once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const f = answer(200);
    const rec = recordChunkFailure(new TypeError(`x: ${URL_48}`), 'b1', f);
    expect(await rec.probe).toEqual({ kind: 'served', status: 200 });
    expect(f).toHaveBeenCalledWith(URL_48, { cache: 'no-store' });
  });
});

describe('the probe: a status is an answer, a throw is transport', () => {
  it('200 is served', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await probeChunk(answer(200), URL_48)).toEqual({ kind: 'served', status: 200 });
  });
  it('404 is refused, with its status', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await probeChunk(answer(404), URL_48)).toEqual({ kind: 'refused', status: 404 });
  });
  it('a thrown fetch is transport', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await probeChunk(thrown(), URL_48)).toEqual({ kind: 'transport' });
  });
});

describe('the recovery decision', () => {
  it('retries a served chunk, WARN naming the address', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const s = storage();
    expect(
      decideChunkRecovery(
        failure(Promise.resolve({ kind: 'transport' })),
        { kind: 'served', status: 200 },
        s
      )
    ).toBe('retry');
    expect(warn).toHaveBeenCalledWith(`[chunkLoad] transport failure on ${URL_48}, retried once`);
    expect(s.raw.has(`${CHUNK_RETRY_KEY_PREFIX}b1:${URL_48}`)).toBe(true);
  });

  it('retries when the probe itself failed on transport', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      decideChunkRecovery(
        failure(Promise.resolve({ kind: 'transport' })),
        { kind: 'transport' },
        storage()
      )
    ).toBe('retry');
  });

  it('never retries a 404: a missing chunk is a defect, logged at ERROR', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = storage();
    expect(
      decideChunkRecovery(
        failure(Promise.resolve({ kind: 'transport' })),
        { kind: 'refused', status: 404 },
        s
      )
    ).toBe('show');
    expect(error).toHaveBeenCalled();
    expect(s.raw.size).toBe(0);
  });

  it('retries once per (build, address): the second failure shows the page at ERROR', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = storage();
    const f = failure(Promise.resolve({ kind: 'transport' }));
    expect(decideChunkRecovery(f, { kind: 'transport' }, s)).toBe('retry');
    expect(decideChunkRecovery(f, { kind: 'transport' }, s)).toBe('show');
    expect(error).toHaveBeenCalledTimes(1);
    // Another build, or another chunk, is a different key and is retried.
    expect(decideChunkRecovery({ ...f, build: 'b2' }, { kind: 'transport' }, s)).toBe('retry');
    expect(decideChunkRecovery({ ...f, url: `${URL_48}x` }, { kind: 'transport' }, s)).toBe(
      'retry'
    );
  });

  it('shows the page when sessionStorage is denied, since a retry could loop', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const denied = {
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    } as unknown as Storage;
    expect(
      decideChunkRecovery(
        failure(Promise.resolve({ kind: 'transport' })),
        { kind: 'transport' },
        denied
      )
    ).toBe('show');
  });
});

describe('recoverFromChunkFailure', () => {
  it('does nothing without a record (a render crash)', async () => {
    const retry = vi.fn();
    expect(await recoverFromChunkFailure(storage(), retry)).toBe('none');
    expect(retry).not.toHaveBeenCalled();
  });

  it('takes the record, awaits the probe and retries once', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    recordChunkFailure(new TypeError(`x: ${URL_48}`), 'b1', thrown());
    const retry = vi.fn();
    const s = storage();
    expect(await recoverFromChunkFailure(s, retry)).toBe('retry');
    expect(retry).toHaveBeenCalledTimes(1);
    expect(peekChunkFailure()).toBeNull();
  });
});
