import { describe, it, expect, vi, beforeEach } from 'vitest';

const loadAndInitWasm = vi.hoisted(() => vi.fn());
const wasmClientDecryptPage = vi.hoisted(() => vi.fn());

vi.mock('$lib/mls-client/mlsWasmLoader', () => ({ loadAndInitWasm }));
vi.mock('$lib/mls-client/mlsBatchDecrypt', () => ({ wasmClientDecryptPage }));
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: vi.fn() }));

import { createInlineWorker, inlinePageWorkers } from './mlsInlineWorkers';
import { createMlsCryptoWorkerSession } from './mlsCryptoWorkerSession';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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
