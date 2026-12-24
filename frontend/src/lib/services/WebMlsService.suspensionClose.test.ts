// @vitest-environment happy-dom
/**
 * THE GATEWAY CLOSES A SUSPENDED ACCOUNT'S SOCKET WITH 4403 (docs/wiki/services/account-suspension.md).
 * The client takes the code as the answer: the suspension path runs at once and no reconnect is
 * dialled just to be refused with a 403; any other code is still a lost connection.
 */
vi.mock('../workers/mlsKeyPackage.worker?worker', () => ({ default: class {} }));
vi.mock('$lib/mls-client/mlsWasmLoader', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loadAndInitWasm: vi.fn().mockResolvedValue({ tag: 'wasm-client' }),
}));

const probe = vi.hoisted(() => ({ probeSuspensionOnce: vi.fn() }));

import { WebMlsService } from './WebMlsService';
import { resetPageLeavingForTests } from '$lib/utils/pageUnload';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';
import {
  ACCOUNT_SUSPENDED_CLOSE_CODE,
  clearAccountSuspension,
  isAccountSuspended,
} from '$lib/stores/accountSuspension';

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

async function connected() {
  const environment = testServiceEnvironment();
  environment.accountSuspendedByGateway = probe.probeSuspensionOnce;
  const service = new WebMlsService(environment);
  const reconnect = vi.fn();
  service.onDisconnect(reconnect);
  const promise = service.connect('token', service.socketFence());
  FakeSocket.last!.onopen!();
  await promise;
  return { reconnect, socket: FakeSocket.last! };
}

describe('WebMlsService and the suspension close code', () => {
  beforeEach(() => {
    resetPageLeavingForTests();
    clearAccountSuspension();
    FakeSocket.last = null;
    probe.probeSuspensionOnce.mockClear();
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    clearAccountSuspension();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('notes the suspension at once on 4403 and dials no reconnect', async () => {
    const { reconnect, socket } = await connected();
    expect(isAccountSuspended()).toBe(false);

    socket.readyState = 3;
    socket.onclose!({ code: ACCOUNT_SUSPENDED_CLOSE_CODE, reason: 'ACCOUNT_SUSPENDED' });

    expect(isAccountSuspended()).toBe(true);
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('triggers the suspension probe, so the overlay gets the date and the reason a bare note lacks', async () => {
    const { socket } = await connected();

    socket.readyState = 3;
    socket.onclose!({ code: ACCOUNT_SUSPENDED_CLOSE_CODE, reason: 'ACCOUNT_SUSPENDED' });

    expect(probe.probeSuspensionOnce).toHaveBeenCalledTimes(1);
  });

  it('keeps any other close a lost connection, with no suspension noted', async () => {
    const { reconnect, socket } = await connected();

    socket.readyState = 3;
    socket.onclose!({ code: 1006, reason: '' });

    expect(isAccountSuspended()).toBe(false);
    expect(probe.probeSuspensionOnce).not.toHaveBeenCalled();
    expect(reconnect).toHaveBeenCalledTimes(1);
  });
});
