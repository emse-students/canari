// @vitest-environment happy-dom
/**
 * GATE 1 OF THE BROWSER-WIDE MLS WORKER (docs/wiki/frontend/mls-shared-worker.md): the worker
 * aliases `window` to its own global for the WASM glue, so a detector that asks `typeof window`
 * believes it is in a page. Here the scope is exactly that: a `window` and NO `document`.
 *
 * Mutation: restoring `typeof window !== 'undefined'` at the lifecycle registration of
 * `WebMlsService.connect` makes the first test fail (the page handlers land on a scope that has no
 * such event).
 */
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));
vi.mock('$lib/mls-client/mlsWasmLoader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAndInitWasm: vi.fn().mockResolvedValue({ tag: 'wasm-client' }),
}));

import { WebMlsService } from './WebMlsService';
import { resetPageLeavingForTests } from '$lib/utils/pageUnload';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

class FakeSocket {
  static last: FakeSocket | null = null;
  static readonly OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(): void {}
  close(): void {}
}

describe('WebMlsService in a worker scope (a window alias, no document)', () => {
  beforeEach(() => {
    resetPageLeavingForTests();
    FakeSocket.last = null;
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('installs no page lifecycle handler on a scope that has no document', async () => {
    const added: string[] = [];
    const realAdd = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, ...rest: unknown[]) => {
      added.push(type);
      return (realAdd as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof window.addEventListener);
    vi.stubGlobal('document', undefined);

    const service = new WebMlsService(testServiceEnvironment());
    const promise = service.connect('token', service.socketFence());
    FakeSocket.last!.onopen!();
    await promise;

    expect(added).not.toContain('pagehide');
    expect(added).not.toContain('pageshow');
    service.destroy();
  });

  it('still installs them in a page (a window and a document)', async () => {
    const added: string[] = [];
    const realAdd = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, ...rest: unknown[]) => {
      added.push(type);
      return (realAdd as (...a: unknown[]) => void)(type, ...rest);
    }) as typeof window.addEventListener);

    const service = new WebMlsService(testServiceEnvironment());
    const promise = service.connect('token', service.socketFence());
    FakeSocket.last!.onopen!();
    await promise;

    expect(added).toContain('pagehide');
    expect(added).toContain('pageshow');
    service.destroy();
  });
});
