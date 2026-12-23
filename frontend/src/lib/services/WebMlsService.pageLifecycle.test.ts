// @vitest-environment happy-dom
/**
 * A SOCKET THE BROWSER TORE DOWN BECAUSE THE PAGE IS LEAVING IS NOT A CONNECTION THAT WAS LOST.
 *
 * Both arrive at `onclose` as code 1006 with no reason, so until the flag below existed the handler
 * could not tell them apart and did the same thing for both: warn, and schedule a reconnect. On a
 * reload that reconnect is for a document that no longer exists.
 *
 * It was read on the user's own Firefox export of 2026-09-15, where `[WS] Disconnected. Code: 1006`
 * and `Connection lost. Retrying in 1s...` are the FIRST TWO LINES of the new page's console - and
 * are attributable at all only because the source column names the PREVIOUS page's bundle.
 *
 * **THE FIRST VERSION OF THIS TEST PROVED THE GUARD AND NOT THE ORDERING, AND THAT IS WHY THE
 * SYMPTOM SURVIVED IT.** It dispatched `pagehide` and then closed the socket, which is the one order
 * in which the guard cannot fail. The 2026-09-16 export - taken on `0.18.8`, with this guard shipped
 * since `v0.18.4` - still opens both of its reloads with those two lines, so the real browser
 * delivers the close FIRST. A test may not choose the order that suits it: the case below where the
 * close arrives before `pagehide` is the one the field actually produces.
 *
 * The four cases are the four states the page can be in when a close arrives. The bfcache one is the
 * reason this is a pair of events rather than one: a restore brings the same document back with a
 * socket that really is gone, and that reconnect must happen.
 */
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));
vi.mock('$lib/mls-client/mlsWasmLoader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAndInitWasm: vi.fn().mockResolvedValue({ tag: 'wasm-client' }),
}));

import { WebMlsService } from './WebMlsService';
import { resetPageLeavingForTests } from '$lib/utils/pageUnload';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/**
 * The browser socket, replaced by a handle the test can close by hand.
 *
 * Nothing here simulates a network: the only thing under test is which branch `onclose` takes, and
 * that is decided by an event the page dispatches, never by anything the socket does.
 */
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

/** Opens a connected service whose reconnect callback is observable. */
async function connected() {
  const service = new WebMlsService(testServiceEnvironment());
  const reconnect = vi.fn();
  service.onDisconnect(reconnect);

  const promise = service.connect('token', service.socketFence());
  FakeSocket.last!.onopen!();
  await promise;

  return { service, reconnect, socket: FakeSocket.last! };
}

describe('WebMlsService page lifecycle', () => {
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

  it('treats a close with the page still there as a lost connection', async () => {
    const { reconnect, socket } = await connected();

    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });

    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('[WS] Disconnected'));
  });

  it('says nothing and reconnects nothing for a close that follows pagehide', async () => {
    const { reconnect, socket } = await connected();

    window.dispatchEvent(new Event('pagehide'));
    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });

    expect(reconnect).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('says nothing for a close that beats pagehide, which is the order the browser uses', async () => {
    const { reconnect, socket } = await connected();

    // THE ORDER THE FIELD PRODUCES. `beforeunload` is the decision to navigate; the socket teardown
    // follows it, and `pagehide` may not have run yet when the close lands.
    window.dispatchEvent(new Event('beforeunload'));
    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });

    expect(reconnect).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('reconnects when the same document comes back from the back/forward cache', async () => {
    const { reconnect, socket } = await connected();

    window.dispatchEvent(new Event('pagehide'));
    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });
    expect(reconnect).not.toHaveBeenCalled();

    // The document is restored: the socket really is gone now, and nobody else will notice.
    window.dispatchEvent(new Event('pageshow'));

    expect(reconnect).toHaveBeenCalledTimes(1);
  });

  it('reconnects a socket that closed after a beforeunload the page stayed after, at the proof it stayed', async () => {
    const { reconnect, socket } = await connected();

    // A prompt answered "Stay", a `mailto:` link: the page may be leaving, and a close is held...
    window.dispatchEvent(new Event('beforeunload'));
    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });
    expect(reconnect).not.toHaveBeenCalled();

    // ...until the member acts on the page: it stayed, and the socket it lost is asked back, once.
    // THE DEFECT: a flag only a `pageshow` cleared kept every later close silent for good.
    window.dispatchEvent(new Event('pointerdown'));
    expect(reconnect).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('pageshow'));
    expect(reconnect).toHaveBeenCalledTimes(1);

    // And a later real drop is a lost connection again.
    const next = await connected();
    next.socket.readyState = 3;
    next.socket.onclose!({ code: 1006, reason: '' });
    expect(next.reconnect).toHaveBeenCalledTimes(1);
  });

  it('asks once when the proof it stayed is the page becoming visible - the visibility hook does not ask again', async () => {
    const { reconnect, socket } = await connected();
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});

    window.dispatchEvent(new Event('beforeunload'));
    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });

    // `visible` is both the departure model's proof and the service's own reconnect trigger.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reconnect).toHaveBeenCalledTimes(1);
    debug.mockRestore();
  });
});
