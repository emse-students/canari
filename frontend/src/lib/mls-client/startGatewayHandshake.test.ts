/**
 * THE HANDSHAKE STARTED AHEAD OF THE CODE THAT WILL USE IT.
 *
 * `startGatewayHandshake` exists so the socket and the MLS state load stop queuing behind one
 * another - 182 ms of a 1308 ms cold start, measured on production 2026-09-16. Its whole contract is
 * that it can be created 200 ms before anything awaits it, which puts two obligations on it that a
 * synchronous connect never had:
 *
 *  - it must NEVER reject, because a rejection with nobody listening is an unhandled rejection, and
 *    on this path it is also a `SessionExpiredError` reported to nobody, and
 *  - `openGatewayConnection` must treat the result EXACTLY as it treats a connect it made itself -
 *    same state, same re-throw, same return value - or the boot and the reconnect have quietly
 *    become two different code paths.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const defaultTicket = vi.hoisted(() => ({ ticket: 't-default', deviceId: 'd1' }));
const getTokenMock = vi.hoisted(() => vi.fn(() => Promise.resolve('jwt-access-token')));
const getIsTabLeaderMock = vi.hoisted(() => vi.fn(() => true));

// The types the gateway path stops on, by TYPE: stand-in classes, as the store's own would pull the
// whole app graph into this test. The revocation's is a SUBCLASS with a name of its own, as in the
// store - the shape a name compare let through (DEV-3, 2026-10-25).
const { SessionExpiredError, SessionEndedByDeviceRevocationError, SignOutInProgressError } =
  vi.hoisted(() => {
    class SessionExpiredError extends Error {
      constructor(message = 'session expired') {
        super(message);
        this.name = 'SessionExpiredError';
      }
    }
    class SessionEndedByDeviceRevocationError extends SessionExpiredError {
      constructor() {
        super('A device was revoked by its owner - this session has ended');
        this.name = 'SessionEndedByDeviceRevocationError';
      }
    }
    class SignOutInProgressError extends Error {
      constructor() {
        super('refresh request dropped - a sign-out is in progress');
        this.name = 'SignOutInProgressError';
      }
    }
    return { SessionExpiredError, SessionEndedByDeviceRevocationError, SignOutInProgressError };
  });

// The suspension probe makes a real authenticated read after a refused gateway open: not under test here.
vi.mock('$lib/utils/suspensionProbe', () => ({
  probeSuspensionOnce: vi.fn(async () => undefined),
  rearmSuspensionProbe: vi.fn(),
}));
vi.mock('$lib/stores/auth', () => ({
  getToken: () => getTokenMock(),
  signOutGeneration: () => 0,
  SessionExpiredError,
  SignOutInProgressError,
}));

// The ticket mint is a network call of its own (`socketTicket.test.ts`); here only what is handed to
// `connect` matters.
const mintTicketMock = vi.hoisted(() => vi.fn());
vi.mock('$lib/mls-client/socketTicket', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  mintSocketTicketFor: (...args: unknown[]) => mintTicketMock(...args),
}));

vi.mock('$lib/mls-client/tabLeader', () => ({
  getIsTabLeader: () => getIsTabLeaderMock(),
  initTabLeadershipAsync: vi.fn(),
  resetTabLeaderStateForTests: vi.fn(),
  getTabLeaderElectionIdForTests: vi.fn(() => 'test-id'),
}));

import { startGatewayHandshake, openGatewayConnection } from './initializeConnection';
import type { ConnectionDeps } from './initializeConnection';
import type { IMlsService } from './IMlsService';
import { GatewayOpenAbandonedError } from './gatewaySocketOpen';

/** Only the seams these two functions touch; everything else would be scenery. */
const makeDeps = (connect: ReturnType<typeof vi.fn>) => {
  const setIsWsConnected = vi.fn();
  const setReconnectAttempts = vi.fn();
  const mlsService = {
    connect,
    gatewaySocketSettled: vi.fn().mockResolvedValue(undefined),
    socketFence: () => 0,
    onDisconnect: vi.fn(),
    isDestroyed: () => false,
    fetchPendingMessages: vi.fn().mockResolvedValue(undefined),
    sendDisconnect: vi.fn(),
  } as unknown as IMlsService;
  const deps = {
    mlsService,
    userId: 'u1',
    deviceKeyB64: 'k',
    scheduleReconnect: vi.fn(),
    setIsWsConnected,
    onCaughtUp: vi.fn(),
    setReconnectAttempts,
    processDeviceInvitationsLocally: vi.fn().mockResolvedValue(undefined),
    log: vi.fn(),
    onGroupMissing: vi.fn().mockResolvedValue(undefined),
    onStrandedSeat: vi.fn().mockResolvedValue(undefined),
  } as unknown as ConnectionDeps;
  return { deps, mlsService, setIsWsConnected, setReconnectAttempts };
};

describe('a handshake started before anything awaits it', () => {
  beforeEach(() => {
    getTokenMock.mockClear();
    getTokenMock.mockResolvedValue('jwt-access-token');
    getIsTabLeaderMock.mockReturnValue(true);
    mintTicketMock.mockReset().mockResolvedValue(defaultTicket);
  });

  it('hands the minted ticket to connect beside the token', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps(connect);
    const ticket = { ticket: 't-1', deviceId: 'd1' };
    mintTicketMock.mockResolvedValueOnce(ticket);

    await startGatewayHandshake(deps);
    expect(mintTicketMock).toHaveBeenCalledWith(deps.mlsService, 'jwt-access-token');
    expect(connect).toHaveBeenLastCalledWith('jwt-access-token', 0, ticket);
  });

  it('opens NO socket when the ticket mint fails: the failure is the settled error, the token is never a fallback', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps(connect);
    const failure = new Error('socket ticket mint failed');
    mintTicketMock.mockRejectedValueOnce(failure);

    await expect(startGatewayHandshake(deps)).resolves.toBe(failure);

    expect(connect).not.toHaveBeenCalled();
  });

  it('schedules exactly ONE reconnect when the login handshake cannot mint, and the next attempt mints again', async () => {
    const { SocketTicketMintError } = await import('$lib/mls-client/socketTicket');
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps(connect);
    mintTicketMock.mockRejectedValueOnce(new SocketTicketMintError('status', 'WS', 503));

    const started = startGatewayHandshake(deps);
    await expect(openGatewayConnection(deps, started)).resolves.toBe(false);

    // No socket, no token fallback, and the ladder (not the watchdog) owns the retry.
    expect(connect).not.toHaveBeenCalled();
    expect(deps.scheduleReconnect).toHaveBeenCalledOnce();

    // The reconnect path is `openGatewayConnection` with no handshake: it mints a fresh ticket.
    mintTicketMock.mockClear();
    await expect(openGatewayConnection(deps)).resolves.toBe(true);
    expect(mintTicketMock).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledWith('jwt-access-token', 0, defaultTicket);
    expect(deps.scheduleReconnect).toHaveBeenCalledOnce();
  });

  it('opens the socket without being awaited', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps(connect);

    const started = startGatewayHandshake(deps);

    await expect(started).resolves.toBeNull();
    expect(connect).toHaveBeenCalledWith('jwt-access-token', 0, defaultTicket);
  });

  it('settles to the error instead of rejecting, because nobody is listening yet', async () => {
    // THE WHOLE REASON THE RETURN TYPE IS `Error | null`. This promise lives unattended for the
    // length of an MLS state load; a rejecting one would be an unhandled rejection every time the
    // gateway is unreachable, which is the ordinary case on a train.
    const connect = vi.fn().mockRejectedValue(new Error('gateway down'));
    const { deps } = makeDeps(connect);

    await expect(startGatewayHandshake(deps)).resolves.toBeInstanceOf(Error);
  });

  it('opens no socket on a follower tab, and says which tab it was', async () => {
    getIsTabLeaderMock.mockReturnValue(false);
    const connect = vi.fn();
    const { deps } = makeDeps(connect);

    expect(startGatewayHandshake(deps)).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('openGatewayConnection handed a handshake already in flight', () => {
  beforeEach(() => {
    mintTicketMock.mockReset().mockResolvedValue(defaultTicket);
    getTokenMock.mockClear();
    getTokenMock.mockResolvedValue('jwt-access-token');
    getIsTabLeaderMock.mockReturnValue(true);
  });

  it('adopts it rather than opening a second socket', async () => {
    // A SECOND `connect` WOULD BE A SECOND SOCKET, and the gateway would deliver to whichever it
    // decided was current. The started handshake is the connection, not a warm-up for one.
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps, setIsWsConnected, setReconnectAttempts } = makeDeps(connect);
    const started = startGatewayHandshake(deps);

    await expect(openGatewayConnection(deps, started)).resolves.toBe(true);

    expect(connect).toHaveBeenCalledOnce();
    expect(setIsWsConnected).toHaveBeenCalledWith(true);
    expect(setReconnectAttempts).toHaveBeenCalledWith(0);
  });

  it('reports a failed handshake exactly as it reports one it made itself', async () => {
    const connect = vi.fn().mockRejectedValue(new Error('gateway down'));
    const { deps, setIsWsConnected } = makeDeps(connect);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const started = startGatewayHandshake(deps);

    await expect(openGatewayConnection(deps, started)).resolves.toBe(false);

    expect(setIsWsConnected).toHaveBeenCalledWith(false);
  });

  it('still re-throws a session expiry, so the caller stops retrying', async () => {
    // THE ONE ERROR THAT IS NOT A TRANSPORT FAILURE. It travelled through a rejection before and
    // travels through a resolved value now; what must not change is that it reaches the caller as
    // a throw, because backoff against an expired session is an infinite loop.
    const expired = new SessionExpiredError();
    const connect = vi.fn().mockRejectedValue(expired);
    const { deps } = makeDeps(connect);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const started = startGatewayHandshake(deps);

    await expect(openGatewayConnection(deps, started)).rejects.toThrow('session expired');
  });

  it('re-throws a session a device revocation ended - no gateway failure, nothing scheduled', async () => {
    // DEV-3 (2026-10-25): the revocation's error is a SUBCLASS with a name of its own, so the name
    // compare that stood here missed it - "Gateway inaccessible", a `console.error`, `false`, and a
    // backoff ladder knocking with a credential the server had already refused for good.
    const ended = new SessionEndedByDeviceRevocationError();
    getTokenMock.mockRejectedValue(ended);
    const connect = vi.fn();
    const { deps, setIsWsConnected } = makeDeps(connect);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleError.mockClear();

    await expect(openGatewayConnection(deps)).rejects.toBe(ended);

    expect(setIsWsConnected).toHaveBeenCalledWith(false);
    expect(deps.scheduleReconnect).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
    const logged = (deps.log as ReturnType<typeof vi.fn>).mock.calls.flat().join(' | ');
    // The gateway-failure line, in BOTH its spellings (the link-down one goes through `log`).
    expect(logged).not.toContain('Gateway connection failed');
    expect(logged).toContain('the session has ended');
  });

  it('re-throws a sign-out in progress without logging a gateway failure', async () => {
    // Not a backoff case either (a reconnect into a session being ended), and not an error: the
    // user chose it, so neither the log nor the console accuses anything.
    const stopped = new SignOutInProgressError();
    getTokenMock.mockRejectedValue(stopped);
    const connect = vi.fn();
    const { deps, setIsWsConnected } = makeDeps(connect);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleError.mockClear();

    await expect(openGatewayConnection(deps)).rejects.toBe(stopped);

    expect(connect).not.toHaveBeenCalled();
    expect(setIsWsConnected).toHaveBeenCalledWith(false);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('runs nothing after the open until the socket a rotation reopened has settled', async () => {
    // THE HANDSHAKE RUNS BESIDE A STATE LOAD THAT CAN ROTATE THE DEVICE ID, and the rotation reopens
    // the socket under the new id. The pending fetch and the KeyPackage round must run on that
    // socket, never on the one carrying the abandoned id - and a failed reopen fails this connection.
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps, mlsService, setIsWsConnected } = makeDeps(connect);
    let release!: () => void;
    (mlsService as unknown as { gatewaySocketSettled: () => Promise<void> }).gatewaySocketSettled =
      vi.fn(() => new Promise<void>((r) => (release = r)));
    const started = startGatewayHandshake(deps);

    const opened = openGatewayConnection(deps, started);
    await new Promise((r) => setTimeout(r, 0));
    expect(mlsService.fetchPendingMessages).not.toHaveBeenCalled();
    expect(setIsWsConnected).not.toHaveBeenCalled();

    release();
    await expect(opened).resolves.toBe(true);
    expect(mlsService.fetchPendingMessages).toHaveBeenCalledOnce();
  });

  it('fails the connection when the reopen after a rotation failed', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps, mlsService, setIsWsConnected } = makeDeps(connect);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (mlsService as unknown as { gatewaySocketSettled: () => Promise<void> }).gatewaySocketSettled =
      vi.fn().mockRejectedValue(new Error('reopen refused'));

    await expect(openGatewayConnection(deps, startGatewayHandshake(deps))).resolves.toBe(false);
    expect(setIsWsConnected).toHaveBeenCalledWith(false);
    expect(mlsService.fetchPendingMessages).not.toHaveBeenCalled();
    // No disconnect handler heard it (it is registered after the settle) and the login has no ladder
    // of its own: the reconnect is scheduled here, not left to the watchdog.
    expect(deps.scheduleReconnect).toHaveBeenCalledOnce();
  });

  it('schedules nothing for a reopen failure on the reconnect path - its own ladder retries', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps, mlsService } = makeDeps(connect);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (mlsService as unknown as { gatewaySocketSettled: () => Promise<void> }).gatewaySocketSettled =
      vi.fn().mockRejectedValue(new Error('reopen refused'));

    await expect(openGatewayConnection(deps)).resolves.toBe(false);
    expect(deps.scheduleReconnect).not.toHaveBeenCalled();
  });

  it('treats an open a pause abandoned as no failure: nothing accused, nothing scheduled', async () => {
    const connect = vi.fn().mockRejectedValue(new GatewayOpenAbandonedError('paused'));
    const { deps, setIsWsConnected } = makeDeps(connect);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    consoleError.mockClear();

    await expect(openGatewayConnection(deps, startGatewayHandshake(deps))).resolves.toBe(false);
    expect(setIsWsConnected).toHaveBeenCalledWith(false);
    expect(deps.scheduleReconnect).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('reads the socket fence BEFORE the token fetch on the reconnect path', async () => {
    // A backgrounded phone parks this await; the pause that lands in it moves the fence, and the
    // connect handed the OLD fence opens nothing (`BaseMlsService.socketRotation.test.ts`).
    let generation = 4;
    let releaseToken!: (t: string) => void;
    getTokenMock.mockReturnValueOnce(new Promise<string>((r) => (releaseToken = r)));
    const connect = vi
      .fn()
      .mockRejectedValue(new GatewayOpenAbandonedError('paused during its token fetch'));
    const { deps, mlsService } = makeDeps(connect);
    (mlsService as unknown as { socketFence: () => number }).socketFence = () => generation;

    const opened = openGatewayConnection(deps);
    await new Promise((r) => setTimeout(r, 0));
    generation = 5;
    releaseToken('jwt-late');

    await expect(opened).resolves.toBe(false);
    expect(connect).toHaveBeenCalledWith('jwt-late', 4, defaultTicket);
    expect(deps.scheduleReconnect).not.toHaveBeenCalled();
  });

  it('opens one itself when handed nothing, which is what the reconnect path does', async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    const { deps } = makeDeps(connect);

    await expect(openGatewayConnection(deps)).resolves.toBe(true);

    expect(connect).toHaveBeenCalledWith('jwt-access-token', 0, defaultTicket);
  });
});
