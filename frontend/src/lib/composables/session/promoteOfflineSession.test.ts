import { SessionExpiredError, SignOutInProgressError } from '$lib/stores/auth';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { sessionPushAuth } from '$lib/services/sessionPushAuth';

const getToken = vi.hoisted(() => vi.fn());
const initializeConnection = vi.hoisted(() => vi.fn());
const flushOutbox = vi.hoisted(() => vi.fn());
const applyOutboxPendingStatuses = vi.hoisted(() => vi.fn(async () => {}));
const startPushService = vi.hoisted(() => vi.fn(async () => {}));
const runGroupDiscoveryImpl = vi.hoisted(() => vi.fn());
const startConnectionWatchdogImpl = vi.hoisted(() => vi.fn());
const startSyncWatchdogImpl = vi.hoisted(() => vi.fn());
const bindCurrentSessionDevice = vi.hoisted(() => vi.fn(async () => {}));
const ensureRestoreKey = vi.hoisted(() => vi.fn(async () => {}));

// A promotion loads the account's notification preferences; that read is its own seam.
vi.mock('$lib/notifications/preferencesApi', () => ({
  fetchNotificationPreferences: async () => ({ disabled: [], groupLevels: {}, groupCalls: {} }),
}));

vi.mock('$lib/stores/auth', async (orig) => ({
  ...(await orig<typeof import('$lib/stores/auth')>()),
  getToken,
}));
vi.mock('$lib/utils/chat/connection', () => ({
  initializeConnection,
  getIsTabLeader: () => true,
}));
vi.mock('$lib/utils/chat/outbox', () => ({ flushOutbox, applyOutboxPendingStatuses }));
vi.mock('$lib/services/PushNotificationService', () => ({ startPushService }));
vi.mock('$lib/utils/openExternal', () => ({ isTauriRuntime: () => true }));
vi.mock('./sessionConnection', () => ({ runGroupDiscoveryImpl, startConnectionWatchdogImpl }));
vi.mock('./sessionWatchdogs', () => ({ startSyncWatchdogImpl }));
// NOT OPTIONAL ISOLATION. The promotion fires this at the real module, `void`-ed and caught, so an
// unmocked run reached PRODUCTION - five live `PUT /api/auth/sessions/current/device` per suite run,
// each dragging a token refresh behind it, and all of it invisible because the caller swallows the
// rejection. A test that talks to prod is not a test: it depends on reachability, it writes against
// a real deployment if a cookie ever exists here, and its console noise is what the next real
// warning would hide behind.
vi.mock('$lib/services/authSessions', async (orig) => ({
  // The typed refusal is the real class: the promotion reads it with `instanceof`.
  DeviceBindingRefusedError: (await orig<typeof import('$lib/services/authSessions')>())
    .DeviceBindingRefusedError,
  bindCurrentSessionDevice,
}));
// The same isolation for the restore key's registration (WP-RESTORE-1), which calls the server too.
vi.mock('$lib/services/restoreCredential', () => ({ ensureRestoreKey }));

const { promoteOfflineSession, registerOfflinePromotion, unregisterOfflinePromotion } =
  await import('./promoteOfflineSession');
const { DeviceBindingRefusedError } = await import('$lib/services/authSessions');
const { adoptVisitorAnswer, forgetVisitorAccount } = await import('$lib/stores/visitorSession');

/** Minimal SessionContext covering only what the promotion reads or writes. */
function makeCtx(over: { loggedIn?: boolean; offline?: boolean } = {}) {
  const state = {
    authToken: '',
    offlineSession: over.offline ?? true,
    loggedIn: over.loggedIn ?? true,
  };
  return {
    state,
    ctx: {
      isLoggedIn: () => state.loggedIn,
      isOfflineSession: () => state.offlineSession,
      setIsOfflineSession: (v: boolean) => {
        state.offlineSession = v;
      },
      setAuthToken: (v: string) => {
        state.authToken = v;
      },
      getHistoryBaseUrl: () => 'https://example.test',
      getMyDeviceId: () => 'device-1',
      getUserId: () => 'user-1',
      ensureMls: () => ({}),
    } as any,
  };
}

function makeCb() {
  return {
    log: vi.fn(),
    onSessionExpired: vi.fn(),
  } as any;
}

const makeDeps = () => ({}) as any;

describe('promoteOfflineSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    connectivity.reset();
    unregisterOfflinePromotion();
    getToken.mockResolvedValue('fresh-token');
    initializeConnection.mockResolvedValue(undefined);
  });

  it('acquires a token, reconnects, and clears the offline flag', async () => {
    const { ctx, state } = makeCtx();
    const cb = makeCb();

    await promoteOfflineSession(ctx, cb, makeDeps);

    expect(state.authToken).toBe('fresh-token');
    expect(state.offlineSession).toBe(false);
    expect(initializeConnection).toHaveBeenCalledTimes(1);
    expect(flushOutbox).toHaveBeenCalledTimes(1);
    // Nothing here reconciles history: `initializeConnection` ends with a reconciliation pass over
    // every local group, so a promotion that re-opens the socket has already asked.
    // The token source, never the token: each registration attempt reads the current one.
    expect(startPushService).toHaveBeenCalledWith(
      'https://example.test',
      sessionPushAuth,
      'device-1'
    );
    // A promotion is the first moment an offline session can name its own device, so the binding
    // belongs here and nowhere else - and it is asserted rather than merely silenced.
    expect(bindCurrentSessionDevice).toHaveBeenCalledWith('device-1');
    // And the restore key, skipped at an offline login for the same reason (no token).
    expect(ensureRestoreKey).toHaveBeenCalledWith('user-1');
  });

  it('a passing session whose binding is REFUSED stays offline and names the typed reason (review of #4427)', async () => {
    adoptVisitorAnswer('user-1', true);
    bindCurrentSessionDevice.mockRejectedValueOnce(
      new DeviceBindingRefusedError('device-retiring')
    );
    const { ctx } = makeCtx();
    const cb = makeCb();
    try {
      await promoteOfflineSession(ctx, cb, makeDeps);
    } finally {
      forgetVisitorAccount('user-1');
    }

    // Nothing is published past a refused binding: no socket, no key package.
    expect(initializeConnection).not.toHaveBeenCalled();
    const lines = cb.log.mock.calls.map(([l]: [string]) => l);
    expect(lines.some((l: string) => l.includes('binding refused (device-retiring)'))).toBe(true);
  });

  it('flushes the outbox only AFTER the connection is open', async () => {
    const order: string[] = [];
    initializeConnection.mockImplementation(async () => {
      order.push('connect');
    });
    flushOutbox.mockImplementation(() => {
      order.push('flush');
    });
    const { ctx } = makeCtx();

    await promoteOfflineSession(ctx, makeCb(), makeDeps);

    // A flush before the socket is up sends into a session that cannot deliver, burning one
    // attempt and one backoff step per queued message.
    expect(order).toEqual(['connect', 'flush']);
  });

  it('starts the watchdogs only once a real token exists', async () => {
    const { ctx } = makeCtx();
    await promoteOfflineSession(ctx, makeCb(), makeDeps);

    expect(startConnectionWatchdogImpl).toHaveBeenCalledTimes(1);
    expect(startSyncWatchdogImpl).toHaveBeenCalledTimes(1);
    expect(runGroupDiscoveryImpl).toHaveBeenCalledTimes(1);
  });

  it('signs the user out when the server answers that the session is dead', async () => {
    getToken.mockRejectedValue(new SessionExpiredError());
    const { ctx, state } = makeCtx();
    const cb = makeCb();

    await promoteOfflineSession(ctx, cb, makeDeps);

    expect(cb.onSessionExpired).toHaveBeenCalledTimes(1);
    expect(state.authToken).toBe('');
    // Still offline: nothing was promoted, and no socket was opened for a dead session.
    expect(state.offlineSession).toBe(true);
    expect(initializeConnection).not.toHaveBeenCalled();
    expect(flushOutbox).not.toHaveBeenCalled();
    // And no session is stamped with a device when there is no session left to stamp.
    expect(bindCurrentSessionDevice).not.toHaveBeenCalled();
    expect(ensureRestoreKey).not.toHaveBeenCalled();
  });

  it('stops quietly when a sign-out is in progress - no second sign-out, no "unreachable"', async () => {
    getToken.mockRejectedValue(new SignOutInProgressError('request'));
    const notifyUnreachable = vi.spyOn(connectivity, 'notifyServerUnreachable');
    const { ctx, state } = makeCtx();
    const cb = makeCb();

    await promoteOfflineSession(ctx, cb, makeDeps);

    expect(cb.onSessionExpired).not.toHaveBeenCalled();
    expect(notifyUnreachable).not.toHaveBeenCalled();
    expect(initializeConnection).not.toHaveBeenCalled();
    expect(state.offlineSession).toBe(true);
    notifyUnreachable.mockRestore();
  });

  it('stays offline, without signing out, when the network is still down', async () => {
    getToken.mockRejectedValue(new TypeError('fetch failed'));
    const { ctx, state } = makeCtx();
    const cb = makeCb();

    await promoteOfflineSession(ctx, cb, makeDeps);

    // A transport failure is not an answer about the session - logging the user out here would
    // sign them out for a dropped packet.
    expect(cb.onSessionExpired).not.toHaveBeenCalled();
    expect(state.offlineSession).toBe(true);
    expect(connectivity.isOffline).toBe(true);
    expect(initializeConnection).not.toHaveBeenCalled();
  });

  it('is a no-op on a session that already holds a token', async () => {
    const { ctx } = makeCtx({ offline: false });

    await promoteOfflineSession(ctx, makeCb(), makeDeps);

    expect(getToken).not.toHaveBeenCalled();
    expect(initializeConnection).not.toHaveBeenCalled();
  });

  it('is a no-op when nobody is logged in', async () => {
    const { ctx } = makeCtx({ loggedIn: false });

    await promoteOfflineSession(ctx, makeCb(), makeDeps);

    expect(getToken).not.toHaveBeenCalled();
  });

  it('coalesces concurrent promotions into a single run', async () => {
    let release: (v: string) => void = () => {};
    getToken.mockReturnValue(
      new Promise<string>((resolve) => {
        release = resolve;
      })
    );
    const { ctx } = makeCtx();
    const cb = makeCb();

    const a = promoteOfflineSession(ctx, cb, makeDeps);
    const b = promoteOfflineSession(ctx, cb, makeDeps);
    release('fresh-token');
    await Promise.all([a, b]);

    // A flapping link fires `online` repeatedly; each extra run would open its own WebSocket.
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(initializeConnection).toHaveBeenCalledTimes(1);
  });

  it('promotes when the connectivity store reports a reconnection', async () => {
    const { ctx, state } = makeCtx();
    registerOfflinePromotion(ctx, makeCb(), makeDeps);

    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    await vi.waitFor(() => expect(state.offlineSession).toBe(false));

    expect(initializeConnection).toHaveBeenCalledTimes(1);
  });

  it('does not promote a session that has been logged out', async () => {
    const { ctx } = makeCtx();
    registerOfflinePromotion(ctx, makeCb(), makeDeps);
    unregisterOfflinePromotion();

    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();

    expect(getToken).not.toHaveBeenCalled();
  });
});
