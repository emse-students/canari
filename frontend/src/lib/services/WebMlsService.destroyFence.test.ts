// @vitest-environment happy-dom
/**
 * The browser half of `TauriMlsService.destroyFence.test.ts`: a destroyed client holds no gateway
 * socket, and none lands on it later. Before the fence the web destroy did not close its socket at
 * all - the browser kept answering the gateway's pings for a client nothing held any more.
 */
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));

import { WebMlsService } from './WebMlsService';
import { GatewayOpenAbandonedError } from '$lib/mls-client/gatewaySocketOpen';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/** The browser socket: records what it was sent; opens only when told. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onmessage: (() => void) | null = null;
  closed = false;
  sent: string[] = [];
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

function makeService(): WebMlsService {
  const svc = new WebMlsService(testServiceEnvironment());
  (svc as unknown as { deviceId: string }).deviceId = 'web-u-dev';
  return svc;
}

describe('WebMlsService - the gateway socket of a destroyed client', () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('an open socket is closed with its departure signal at the destroy', async () => {
    const svc = makeService();
    const opened = svc.connect('token', svc.socketFence());
    FakeSocket.all[0].open();
    await opened;

    svc.destroy();
    expect(FakeSocket.all[0].sent).toContain(JSON.stringify({ type: 'disconnect' }));
    expect(FakeSocket.all[0].closed).toBe(true);
    expect(svc.isWsOpen()).toBe(false);
  });

  it('a socket still opening at the destroy is abandoned and closed, never kept', async () => {
    const svc = makeService();
    const opening = svc.connect('token', svc.socketFence());
    expect(FakeSocket.all).toHaveLength(1);

    svc.destroy();
    await expect(opening).rejects.toBeInstanceOf(GatewayOpenAbandonedError);
    // The handshake completing afterwards changes nothing.
    FakeSocket.all[0].open();
    expect(FakeSocket.all[0].closed).toBe(true);
    expect(svc.isWsOpen()).toBe(false);
  });

  describe('disconnect is said once per socket', () => {
    const DISCONNECT = JSON.stringify({ type: 'disconnect' });
    const disconnectsOn = (s: FakeSocket) => s.sent.filter((f) => f === DISCONNECT).length;

    async function openSocket(svc: WebMlsService): Promise<FakeSocket> {
      const opened = svc.connect('token', svc.socketFence());
      const socket = FakeSocket.all[FakeSocket.all.length - 1];
      socket.open();
      await opened;
      return socket;
    }

    it('the departure then the pause that follows it: one frame, the socket still closed', async () => {
      // An unload fires `pagehide` (the departure says `disconnect`) and then `visibilitychange`
      // (the screen's pause says it again): the gateway read the second as a client that stayed.
      const svc = makeService();
      const socket = await openSocket(svc);

      svc.sendDisconnect();
      svc.pauseSocket();
      expect(disconnectsOn(socket)).toBe(1);
      expect(socket.closed).toBe(true);
    });

    it('the pause then the departure: one frame - the paused socket is gone', async () => {
      const svc = makeService();
      const socket = await openSocket(svc);

      svc.pauseSocket();
      svc.sendDisconnect();
      expect(disconnectsOn(socket)).toBe(1);
    });

    it('a socket opened after the pause says its own departure again', async () => {
      const svc = makeService();
      const first = await openSocket(svc);
      svc.pauseSocket();

      const second = await openSocket(svc);
      expect(second).not.toBe(first);
      svc.sendDisconnect();
      expect(disconnectsOn(first)).toBe(1);
      expect(disconnectsOn(second)).toBe(1);
    });

    it('a send the browser refused leaves the socket free for the next sender', async () => {
      const svc = makeService();
      const socket = await openSocket(svc);
      const send = socket.send.bind(socket);
      let refuse = true;
      socket.send = (data: string) => {
        if (refuse) {
          refuse = false;
          throw new Error('InvalidStateError');
        }
        send(data);
      };

      svc.sendDisconnect();
      svc.sendDisconnect();
      expect(disconnectsOn(socket)).toBe(1);
    });
  });

  it('no connect opens a socket on a destroyed client', async () => {
    const svc = makeService();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    svc.destroy();
    await expect(svc.connect('token', svc.socketFence())).rejects.toBeInstanceOf(
      GatewayOpenAbandonedError
    );
    expect(FakeSocket.all).toHaveLength(0);
  });
});
