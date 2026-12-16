import { describe, it, expect, vi, beforeEach } from 'vitest';

const loadAndInitWasm = vi.hoisted(() => vi.fn());
const wasmClientDecryptPage = vi.hoisted(() => vi.fn());

vi.mock('$lib/mls-client/mlsWasmLoader', () => ({ loadAndInitWasm }));
vi.mock('$lib/mls-client/mlsBatchDecrypt', () => ({ wasmClientDecryptPage }));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));

import { createInlineWorker, inlinePageWorkers } from './mlsInlineWorkers';
import { createMlsCryptoWorkerSession } from './mlsCryptoWorkerSession';

/**
 * One macrotask, resolved from a MessageChannel delivery with no clock involved: the handler these
 * tests wait for is itself delivered by a MessageChannel, and a timer's order against one is not
 * guaranteed.
 */
const flush = (): Promise<void> =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });

describe('createInlineWorker', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('handles a request on a later turn, never re-entrantly inside postMessage', async () => {
    const handled: string[] = [];
    const worker = createInlineWorker<string, string>('t', () => async (m) => {
      handled.push(m);
    });
    worker.postMessage('a');
    expect(handled).toEqual([]);
    await flush();
    expect(handled).toEqual(['a']);
  });

  it('delivers replies asynchronously, in order, as message events', async () => {
    const worker = createInlineWorker<string, string>('t', (post) => async (m) => {
      post(`${m}1`);
      post(`${m}2`);
    });
    const seen: string[] = [];
    worker.addEventListener('message', ((e: MessageEvent) => seen.push(e.data)) as never);
    worker.postMessage('x');
    await flush();
    expect(seen).toEqual(['x1', 'x2']);
  });

  it('stops handling and delivering after terminate()', async () => {
    const handled: string[] = [];
    const seen: string[] = [];
    const worker = createInlineWorker<string, string>('t', (post) => async (m) => {
      handled.push(m);
      post(m);
    });
    worker.addEventListener('message', ((e: MessageEvent) => seen.push(e.data)) as never);
    worker.postMessage('queued');
    worker.terminate();
    worker.postMessage('after');
    await flush();
    expect(handled).toEqual([]);
    expect(seen).toEqual([]);
  });

  it('removeEventListener detaches a listener', async () => {
    const worker = createInlineWorker<string, string>('t', (post) => async (m) => post(m));
    const seen: string[] = [];
    const listener = ((e: MessageEvent) => seen.push(e.data)) as never;
    worker.addEventListener('message', listener);
    worker.removeEventListener('message', listener);
    worker.postMessage('x');
    await flush();
    expect(seen).toEqual([]);
  });

  it('answers a handler that throws as an error event, never swallowed', async () => {
    const worker = createInlineWorker<string, string>('t', () => async () => {
      throw new Error('boom');
    });
    const errors: ErrorEvent[] = [];
    worker.addEventListener('error', ((e: ErrorEvent) => errors.push(e)) as never);
    worker.postMessage('x');
    await flush();
    expect(errors).toHaveLength(1);
    expect(String(errors[0].message)).toContain('boom');
    expect(console.error).toHaveBeenCalled();
  });
});

describe('inlinePageWorkers - the real crypto session over an inline worker', () => {
  beforeEach(() => {
    loadAndInitWasm.mockReset();
    wasmClientDecryptPage.mockReset();
  });

  it('runs init, decryptPage and finalize through the session with no real Worker', async () => {
    const client = { save_state: vi.fn(() => new Uint8Array([9, 9])) };
    loadAndInitWasm.mockResolvedValue(client);
    wasmClientDecryptPage.mockReturnValue([
      { ok: true, plaintext: new Uint8Array([1, 2]), sender: 's' },
      { ok: false, error: 'nope' },
    ]);
    const session = await createMlsCryptoWorkerSession(
      { userId: 'u', deviceId: 'd', groupId: 'g', state: new Uint8Array([7]) },
      inlinePageWorkers().crypto
    );
    expect(loadAndInitWasm).toHaveBeenCalledTimes(1);
    const results = await session.decryptPage([new Uint8Array([5])]);
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[1]).toEqual({ ok: false, error: 'nope' });
    const state = await session.finalize();
    expect(Array.from(state)).toEqual([9, 9]);
  });

  it('rejects the session when init fails, like a dedicated worker would', async () => {
    loadAndInitWasm.mockRejectedValue(new Error('wasm broke'));
    await expect(
      createMlsCryptoWorkerSession(
        { userId: 'u', deviceId: 'd', groupId: 'g', state: new Uint8Array([7]) },
        inlinePageWorkers().crypto
      )
    ).rejects.toThrow(/wasm broke/);
  });
});

describe('an inline worker shares its thread with the other ports (gate 4)', () => {
  function dated(i: number) {
    return { public: new Uint8Array([i]), notAfterSecs: 1, free: vi.fn() };
  }
  /** A client whose every call is counted, so a test can see WHEN each mint step runs. */
  function steppedClient(onMint: (n: number) => void) {
    return {
      save_state: vi.fn(() => new Uint8Array([1])),
      existing_last_resort_key_package: vi.fn(() => undefined),
      generate_last_resort_key_package: vi.fn(() => dated(250)),
      generate_key_packages: vi.fn((n: number) => {
        onMint(n);
        return Array.from({ length: n }, (_, i) => dated(i));
      }),
    };
  }
  const request = {
    type: 'generateKeyPackage',
    payload: { userId: 'u', deviceId: 'd', deviceKeyB64: 'k', needed: 50, state: undefined },
  };
  /** Another port of the shared worker: it re-queues itself, so each delivery is a macrotask. */
  function otherPortTicks(): { count: () => number; stop: () => void } {
    let n = 0;
    let open = true;
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      n++;
      if (open) channel.port2.postMessage(null);
    };
    channel.port2.postMessage(null);
    return {
      count: () => n,
      stop: () => {
        open = false;
        channel.port1.close();
      },
    };
  }

  it('a 50-package mint lets another port be served before it finishes', async () => {
    const mintedAt: number[] = [];
    const ticks = otherPortTicks();
    loadAndInitWasm.mockResolvedValue(steppedClient(() => mintedAt.push(ticks.count())));
    const worker = inlinePageWorkers().keyPackage();
    const done = new Promise<void>((resolve) =>
      worker.addEventListener('message', (() => resolve()) as never)
    );
    worker.postMessage(request as never);
    await done;
    ticks.stop();
    // ten steps of five; the other port's task ran between them, not only after the last one.
    expect(mintedAt).toHaveLength(10);
    expect(mintedAt[9]).toBeGreaterThan(mintedAt[0]);
  });

  it('terminate() during a mint stops it: no further step runs and nothing is posted', async () => {
    let minted = 0;
    let worker: Worker;
    let terminated!: () => void;
    const terminatedAt = new Promise<void>((resolve) => (terminated = resolve));
    loadAndInitWasm.mockResolvedValue(
      steppedClient((n) => {
        minted += n;
        if (minted === 10) {
          worker.terminate();
          terminated();
        }
      })
    );
    worker = inlinePageWorkers().keyPackage();
    const seen: unknown[] = [];
    worker.addEventListener('message', ((e: MessageEvent) => seen.push(e.data)) as never);
    worker.postMessage(request as never);
    await terminatedAt;
    // Give a mint that ignored the cancel every chance to run its remaining steps.
    for (let i = 0; i < 8; i++) await flush();
    expect(minted).toBe(10);
    expect(seen).toEqual([]);
  });

  it('a request is handled on a macrotask, so a port message queued before it runs first', async () => {
    const order: string[] = [];
    let handled!: () => void;
    const handledAt = new Promise<void>((resolve) => (handled = resolve));
    const worker = createInlineWorker<string, string>('t', () => async () => {
      order.push('handler');
      handled();
    });
    const channel = new MessageChannel();
    channel.port1.onmessage = () => order.push('other port');
    channel.port2.postMessage(null);
    worker.postMessage('x');
    await handledAt;
    channel.port1.close();
    expect(order).toEqual(['other port', 'handler']);
  });
});
