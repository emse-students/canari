// @vitest-environment happy-dom
// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import type { IMlsService } from '$lib/mls-client';
import type { IStorage } from '$lib/db';
import type { ChatSessionCallbacks, SessionContext } from './sessionTypes';

/**
 * A SIGN-OUT DURING A LOGIN IN PROGRESS STOPS THAT LOGIN - run over the real `loginImpl`, the real
 * `clearAuth` and the real `endSessionImpl` wired as the app shell wires it (`setSignOutHandler`).
 *
 * Before the fix, a sign-out in the ~12 s native decrypt of a Mi 9T found no live session
 * (`isLoggedIn` still false), so `endSessionImpl` stopped nothing, and the login completed afterwards:
 * `isLoggedIn` true for a signed-out user, its gateway socket open. Stand-ins: the platform client
 * (whose steps the test resolves by hand - deferred promises, no clock), the token, the stores, the
 * PIN derivations and the tab lock.
 */

vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  getToken: vi.fn(async () => 'access-token'),
}));

// Every store call answers empty: the login's restore and outbox passes read it.
const storage = new Proxy({} as Record<string | symbol, unknown>, {
  get: (target, key) => (key === 'then' ? undefined : (target[key] ??= vi.fn(async () => []))),
}) as unknown as IStorage;
vi.mock('$lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/db')>()),
  getStorage: vi.fn(async () => storage),
}));

vi.mock('$lib/utils/hex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/hex')>()),
  loadMlsState: vi.fn(async () => undefined),
  mlsStateSize: vi.fn(async () => 0),
  removeMlsState: vi.fn(async () => {}),
}));

/** The factory reset at the end of a revocation wipe - made to fail by one case. */
const wipeDeviceToFactory = vi.fn(async (): Promise<string[]> => []);
vi.mock('$lib/utils/deviceReset', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/deviceReset')>()),
  wipeDeviceToFactory: () => wipeDeviceToFactory(),
}));

// The PIN path's two PBKDF2 runs: the outcome under test is the server's answer, not the derivation.
vi.mock('$lib/utils/chat/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/auth')>()),
  computePinVerifier: vi.fn(async () => 'verifier'),
}));
vi.mock('$lib/crypto/deviceKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/crypto/deviceKey')>()),
  deriveDeviceKeyB64: vi.fn(async () => btoa('p'.repeat(32))),
}));

/** What forgets the "Rester connecte" slot - a sign-out keeps it. */
const clearDeviceKey = vi.fn();
vi.mock('$lib/utils/deviceKeyVault', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/deviceKeyVault')>()),
  clearDeviceKey: (...args: unknown[]) => clearDeviceKey(...args),
  saveDeviceKey: vi.fn(async () => {}),
}));

// The election, as the load fact reads it (`stateAuthority.ts`): undecided unless a case says so.
const leadership = vi.hoisted(() => ({ role: 'undecided' as 'leader' | 'follower' | 'undecided' }));
vi.mock('$lib/mls-client/tabLeader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/mls-client/tabLeader')>()),
  getTabLeadership: () => leadership.role,
}));

/** A step the test holds; `resolve` lets it go. */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}
let gatewayHeld: ReturnType<typeof deferred<boolean>> | null = null;
let gatewayReached = deferred();
const syncConnectionAfterWsOpen = vi.fn(async () => undefined);
vi.mock('$lib/utils/chat/connection', async (importOriginal) => {
  const real = await importOriginal<typeof import('$lib/utils/chat/connection')>();
  return {
    ...real,
    initTabLeadershipAsync: vi.fn(async () => true),
    getIsTabLeader: () => true,
    // What the real one does on a leader tab, minus the token import: the socket opens beside the load.
    startGatewayHandshake: (deps: { mlsService: IMlsService }) =>
      deps.mlsService.connect('access-token', deps.mlsService.socketFence()).then(
        () => null,
        (e: unknown) => e as Error
      ),
    openGatewayConnection: vi.fn(async () => {
      gatewayReached.resolve();
      return gatewayHeld ? gatewayHeld.promise : true;
    }),
    syncConnectionAfterWsOpen,
    setupMessageHandler: vi.fn(),
  };
});

const { clearAuth, setSignOutHandler } = await import('$lib/stores/auth');
const { loginImpl, endSessionImpl, endLostSessionImpl, recoverPinImpl } =
  await import('./sessionAuth');
const { loadMlsState } = await import('$lib/utils/hex');
const { LoginStoppedBySignOutError, loginErrorCode } = await import('./loginErrors');
const { m } = await import('$lib/paraglide/messages');
const { createMlsHolder } = await import('./mlsHolder');
const { createBootPhase } = await import('./bootPhase');
const { initTabLeadershipAsync } = await import('$lib/utils/chat/connection');
const { resetStateAuthorityForTests } = await import('$lib/mls-client/stateAuthority');
const { notificationPreferences } = await import('$lib/stores/notificationPreferences.svelte');
const { ACCOUNT_KEY } = await import('$lib/utils/accountLocalKeys');

type Held = { promise: Promise<void> } | null;

/** The platform client: steps the test may hold, a socket open between connect and pause. */
function fakeClient(held: { init?: Held; resolveDeviceId?: Held } = {}) {
  const initReached = deferred();
  const resolveReached = deferred();
  const state = { socketOpen: false };
  const known = {
    init: vi.fn(async () => {
      initReached.resolve();
      if (held.init) await held.init.promise;
    }),
    connect: vi.fn(async () => {
      state.socketOpen = true;
    }),
    gatewaySocketSettled: vi.fn(async () => {}),
    socketFence: () => 0,
    pauseSocket: vi.fn(() => {
      state.socketOpen = false;
    }),
    destroy: vi.fn(),
    resolveDeviceId: vi.fn(async () => {
      resolveReached.resolve();
      if (held.resolveDeviceId) await held.resolveDeviceId.promise;
      return 'device-1';
    }),
    isDeviceRevoked: vi.fn(async () => false),
    getDeviceId: () => 'device-1',
    getLocalGroups: () => [],
    hydrateDistributionGroups: vi.fn(async () => {}),
    markInboundReady: vi.fn(async () => {}),
  };
  // Every other method is a no-op: the login registers a dozen handlers on the client.
  const client = new Proxy(known as Record<string | symbol, unknown>, {
    get: (target, key) => (key in target ? target[key] : (target[key] = vi.fn())),
  }) as unknown as IMlsService;
  return { client, known, state, initReached, resolveReached };
}

/**
 * A session context over a real MLS holder that builds `clients` in order, recording every
 * `isLoggedIn` it is given. `pin` empty means a vault login; set, the PIN path.
 */
function session(clients: IMlsService[], pin = '') {
  let loggedIn = false;
  let inProgress = false;
  let userId = 'alice';
  let held: IStorage | null = null;
  let built = 0;
  // THE BOOT PHASE, as the app's session composable holds it (`bootPhase.ts`), and the restore
  // generation a login captures at `localReady`: retired by id, as `useConversations` does.
  const phase = createBootPhase();
  let generation = 0;
  const retiredGenerations: number[] = [];
  /** Whether the store was still open at each write of `signed-out` (design 2.2, teardown and wipe). */
  const storeOpenAtDrop: boolean[] = [];
  // The one helper that ends the native MLS session (`endNativeMlsSession`), as the app wires it.
  const endNative = vi.fn(async (_reason: string) => {});
  const holder = createMlsHolder(() => clients[built++], endNative);
  const known: Partial<SessionContext> = {
    getUserId: () => userId,
    setUserId: (v) => (userId = v),
    getPin: () => pin,
    setPin: (v) => (pin = v),
    getDeviceKey: () => (pin ? '' : btoa('k'.repeat(32))),
    isLoggedIn: () => loggedIn,
    setIsLoggedIn: vi.fn((v: boolean) => {
      loggedIn = v;
      if (v) phase.goLive();
      else {
        storeOpenAtDrop.push(held !== null);
        phase.dropAll();
      }
    }),
    getBootPhase: () => phase.phase(),
    isLocalReady: () => phase.phase() !== 'signed-out',
    enterLocalReady: (loginId: number) => phase.enterLocalReady(loginId),
    ownsBootPhase: (loginId: number) => phase.owns(loginId),
    dropLocalReadyOf: (loginId: number) => phase.dropLocalReadyOf(loginId),
    dropBootPhase: () => {
      storeOpenAtDrop.push(held !== null);
      phase.dropAll();
    },
    isReconnecting: () => false,
    getIsLoginInProgress: () => inProgress,
    setIsLoginInProgress: (v) => (inProgress = v),
    isWipingRevokedDevice: () => false,
    isMlsRetiring: () => holder.isRetiring(),
    whenMlsRetired: () => holder.whenRetired(),
    ensureMls: () => holder.ensure(),
    resetMls: (only) => holder.reset(only),
    retireMls: (w, why) => holder.retire(w, why),
    getStorage: () => held,
    setStorage: (v) => (held = v),
    getHistoryBaseUrl: () => '',
    getMyDeviceId: () => 'device-1',
    setLoginError: vi.fn(),
    timers: { reconnect: null, health: null, syncWatchdog: null, connectionWatchdog: null },
  };
  const ctx = new Proxy(known as Record<string | symbol, unknown>, {
    get: (target, key) => (key in target ? target[key] : (target[key] = vi.fn())),
  }) as unknown as SessionContext;
  const restore = deferred();
  const conversations = new Map<string, unknown>();
  let localStarts = 0;
  const cb = {
    log: vi.fn(),
    conversations,
    invalidateRestores: vi.fn((only?: number) => {
      if (only !== undefined && only !== generation) return;
      retiredGenerations.push(generation);
      generation++;
    }),
    restoreGenerationId: () => generation,
    // The local half writes each login's own rows, which is what a drop must take back.
    startLocalConversations: vi.fn(() => {
      conversations.set(`stored-row-${++localStarts}`, { id: 'stored' });
    }),
    forgetUnconfirmedSalonDraws: vi.fn(),
    setSelectedContact: vi.fn(),
    beginConversationSource: vi.fn(),
    endConversationSource: vi.fn(),
    loadAndRestoreConversations: vi.fn(async () => {}),
    saveConversation: vi.fn(async () => {}),
    onLoginFailed: vi.fn(),
    onSessionExpired: vi.fn(),
  } as unknown as ChatSessionCallbacks;
  // As the app shell wires it: every sign-out reaches the session.
  setSignOutHandler(() => endSessionImpl(ctx, cb));
  return {
    ctx,
    cb,
    holder,
    endNative,
    restore,
    phase,
    conversations,
    retiredGenerations,
    storeOpenAtDrop,
    wentLive: () => known.setIsLoggedIn as ReturnType<typeof vi.fn>,
    shownErrors: () =>
      (known.setLoginError as ReturnType<typeof vi.fn>).mock.calls.filter(([msg]) => msg !== ''),
  };
}

const logs = (cb: ChatSessionCallbacks) =>
  (cb.log as ReturnType<typeof vi.fn>).mock.calls.flat().join('\n');

/**
 * The server: `pin-salt` answers, `pin-check` answers 401 (the session the sign-out revoked) - or,
 * with `pinCheckHangs`, never answers and rejects only when its request is aborted.
 */
let pinCheckHangs = false;
/** `pin-check` answers that this device was revoked. */
let pinCheckRevoked = false;
/** `pin-check` answers that the account has no PIN. */
let pinCheckNotSet = false;
/** `pin-check` answers `registered` (a PIN from before salts, re-registered under its salt). */
let pinCheckRegistered = false;
/** `pin-salt` answers 409: the row changed while its salt was minted. */
let pinSaltConflict = false;
let pinCheckReached = deferred();
function server() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('pin-salt') && pinSaltConflict) return new Response('', { status: 409 });
      if (u.includes('pin-salt')) return Response.json({ salt: 'salt' });
      if (u.includes('pin-check') && pinCheckRegistered) {
        return Response.json({ status: 'registered', resetRequired: false });
      }
      if (u.includes('pin-check') && pinCheckHangs) {
        pinCheckReached.resolve();
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        );
      }
      if (u.includes('pin-check') && pinCheckNotSet) {
        return Response.json({ status: 'not-set', resetRequired: false });
      }
      if (u.includes('pin-check') && pinCheckRevoked) {
        return Response.json({ status: 'ok', resetRequired: true });
      }
      if (u.includes('pin-check')) return new Response('', { status: 401 });
      return new Response('', { status: 200 });
    })
  );
}

beforeEach(() => {
  pinCheckHangs = false;
  pinCheckRevoked = false;
  pinCheckNotSet = false;
  pinCheckRegistered = false;
  pinSaltConflict = false;
  pinCheckReached = deferred();
  server();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  gatewayHeld = null;
  gatewayReached = deferred();
  syncConnectionAfterWsOpen.mockClear();
  clearDeviceKey.mockClear();
  wipeDeviceToFactory.mockClear();
  leadership.role = 'undecided';
  resetStateAuthorityForTests();
});

afterEach(() => {
  setSignOutHandler(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Nothing a failed login does: no callback, no error shown, the vault slot kept. */
function expectQuietStop(s: ReturnType<typeof session>) {
  expect(s.cb.onSessionExpired).not.toHaveBeenCalled();
  expect(s.cb.onLoginFailed).not.toHaveBeenCalled();
  expect(s.shownErrors()).toEqual([]);
  expect(clearDeviceKey, 'the sign-out keeps the "Rester connecte" slot').not.toHaveBeenCalled();
  expect(logs(s.cb)).toContain('[INIT] Login stopped - the account signed out during it');
}

describe('a sign-out during a login in progress', () => {
  it('stops it: no isLoggedIn, no socket left open, its client destroyed, no second sign-out', async () => {
    const initHeld = deferred();
    const a = fakeClient({ init: initHeld });
    const s = session([a.client]);

    const login = loginImpl(s.ctx, s.cb);
    await a.initReached.promise;
    // The instant a phone reading lays the unlock lines against, in the in-app log.
    expect(logs(s.cb)).toMatch(/\[BOOT\] login-start \d+ ms after the page began/);
    // The handshake started beside the state load, as on a device.
    expect(a.state.socketOpen).toBe(true);

    // The user signs out during the decrypt.
    await clearAuth('chosen');

    initHeld.resolve();
    await login;
    await s.holder.whenRetired();

    expect(s.wentLive()).not.toHaveBeenCalledWith(true);
    expect(s.ctx.isLoggedIn()).toBe(false);
    expect(a.state.socketOpen, 'the stopped login left its gateway socket open').toBe(false);
    expect(a.known.destroy).toHaveBeenCalledTimes(1);
    // The stopped login's native MLS session ends too, before the next sign-in is released.
    expect(s.endNative).toHaveBeenCalled();
    expect(s.ctx.getIsLoginInProgress()).toBe(false);
    expectQuietStop(s);
    expect(logs(s.cb)).toContain('after mls-init-and-storage');
  });

  // THE DEVICE COPY OF THE NOTIFICATION SETTINGS LEAVES WITH ITS ACCOUNT ON EVERY SIGN-OUT PATH: the
  // login bound the store before its first frame could land, and a sign-out that finds no live
  // session reached no `reset` - the copy, and the binding, outlived it (review of #4207).
  it('unbinds the notification settings and erases every device copy of them', async () => {
    const copy = JSON.stringify({ disabled: [], enabled: [], groupLevels: {}, groupCalls: {} });
    localStorage.setItem(ACCOUNT_KEY.notificationPreferences('alice'), copy);
    localStorage.setItem(ACCOUNT_KEY.notificationPreferences('bob'), copy);
    const initHeld = deferred();
    const a = fakeClient({ init: initHeld });
    const s = session([a.client]);

    const login = loginImpl(s.ctx, s.cb);
    await a.initReached.promise;
    expect(notificationPreferences.account).toBe('alice');

    await clearAuth('chosen');
    expect(notificationPreferences.account).toBeNull();
    expect(notificationPreferences.source).toBe('default');
    expect(localStorage.getItem(ACCOUNT_KEY.notificationPreferences('alice'))).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.notificationPreferences('bob'))).toBeNull();

    initHeld.resolve();
    await login;
    await s.holder.whenRetired();
  });

  it('erases the device copies on a sign-out with no live session (the PIN gate after a cold start)', async () => {
    const copy = JSON.stringify({ disabled: [], enabled: [], groupLevels: {}, groupCalls: {} });
    localStorage.setItem(ACCOUNT_KEY.notificationPreferences('alice'), copy);
    const s = session([fakeClient().client]);
    expect(s.ctx.isLoggedIn()).toBe(false);
    await clearAuth('chosen');
    expect(notificationPreferences.account).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.notificationPreferences('alice'))).toBeNull();
    expect(logs(s.cb)).toContain('Signed out with no live session');
  });

  it('releases the socket again once a reopen queued by a rotation during init has settled', async () => {
    // The init rotated the device id and queued a reopen; the sign-out lands while it is in flight.
    // Released at the handshake alone, the socket that reopen opens would outlive the login.
    const initHeld = deferred();
    const a = fakeClient({ init: initHeld });
    const reopen = deferred();
    a.known.gatewaySocketSettled.mockImplementation(() => reopen.promise);
    const s = session([a.client]);

    const login = loginImpl(s.ctx, s.cb);
    await a.initReached.promise;
    await clearAuth('chosen');
    initHeld.resolve();
    await login;
    await s.holder.whenRetired();
    expect(a.state.socketOpen).toBe(false);

    // The reopen lands after the release, its socket open on the stopped login's client...
    a.state.socketOpen = true;
    const pausesBefore = a.known.pauseSocket.mock.calls.length;
    reopen.resolve();
    await new Promise((r) => setTimeout(r, 0));

    // ...and is released by the wait on the settle, not left open.
    expect(a.known.pauseSocket.mock.calls.length).toBeGreaterThan(pausesBefore);
    expect(a.state.socketOpen, 'a reopen outlived the stopped login').toBe(false);
  });

  it('after the session went live: the sign-out ends it and the login opens nothing further', async () => {
    gatewayHeld = deferred<boolean>();
    const a = fakeClient();
    const s = session([a.client]);

    const login = loginImpl(s.ctx, s.cb);
    await gatewayReached.promise;
    expect(s.ctx.isLoggedIn()).toBe(true);

    // The sign-out finds a live session and ends it: socket paused, client retired.
    await clearAuth('chosen');
    expect(s.ctx.isLoggedIn()).toBe(false);
    expect(a.known.pauseSocket).toHaveBeenCalled();

    // The gateway answers late, its socket open again on the retired client.
    a.state.socketOpen = true;
    gatewayHeld.resolve(true);
    await login;
    await s.holder.whenRetired();

    expect(s.ctx.isLoggedIn()).toBe(false);
    expect(a.state.socketOpen, 'the stopped login left its gateway socket open').toBe(false);
    expect(syncConnectionAfterWsOpen).not.toHaveBeenCalled();
    expect(s.ctx.getIsLoginInProgress()).toBe(false);
    expectQuietStop(s);
    expect(logs(s.cb)).toContain('after open-gateway');
  });

  it('an await that REJECTS after the sign-out is the sign-out, not a failed login', async () => {
    const a = fakeClient();
    const s = session([a.client]);
    const restoreHeld = deferred();
    const restoreReached = deferred();
    (s.cb.loadAndRestoreConversations as ReturnType<typeof vi.fn>).mockImplementation(() => {
      restoreReached.resolve();
      return restoreHeld.promise;
    });

    const login = loginImpl(s.ctx, s.cb);
    await restoreReached.promise;
    await clearAuth('chosen');
    // The teardown closed the store the restore was reading.
    restoreHeld.reject(new TypeError("Cannot read properties of null (reading 'getAll')"));
    await login;

    expect(s.ctx.isLoggedIn()).toBe(false);
    expectQuietStop(s);
    expect(logs(s.cb)).toContain('TypeError thrown after the sign-out');
  });

  it('the PIN check meeting the session the sign-out revoked (401) shows no PIN error', async () => {
    const resolveHeld = deferred();
    const a = fakeClient({ resolveDeviceId: resolveHeld });
    const s = session([a.client], '1234');

    const login = loginImpl(s.ctx, s.cb);
    await a.resolveReached.promise;
    await clearAuth('chosen');
    // pin-check now meets the revoked session and answers 401.
    resolveHeld.resolve();
    await login;

    expect(s.wentLive()).not.toHaveBeenCalledWith(true);
    expectQuietStop(s);
  });

  it('a sign-in started beside the stopped login gets its own client, and keeps its flag and socket', async () => {
    const aInit = deferred();
    const bInit = deferred();
    const a = fakeClient({ init: aInit });
    const b = fakeClient({ init: bInit });
    const s = session([a.client, b.client]);

    const loginA = loginImpl(s.ctx, s.cb);
    await a.initReached.promise;
    await clearAuth('chosen');

    // The PIN gate clears the flag to start a sign-in while A still decrypts (`handlePinSubmit`).
    s.ctx.setIsLoginInProgress(false);
    const loginB = loginImpl(s.ctx, s.cb);
    // B waits for A's client to be released before it touches MLS.
    expect(b.known.init).not.toHaveBeenCalled();

    aInit.resolve();
    await loginA;
    await b.initReached.promise;

    expect(a.known.destroy).toHaveBeenCalledTimes(1);
    expect(b.known.destroy, "A's release destroyed B's client").not.toHaveBeenCalled();
    expect(b.state.socketOpen, "A's release closed B's socket").toBe(true);
    expect(s.ctx.getIsLoginInProgress(), "A's exit released B's flag").toBe(true);

    bInit.resolve();
    await loginB;
    expect(s.ctx.isLoggedIn()).toBe(true);
    expect(s.ctx.ensureMls()).toBe(b.client);
  });
  it('a request that never answers does not hold the next sign-in: the sign-out cancels it', async () => {
    pinCheckHangs = true;
    const a = fakeClient();
    const b = fakeClient();
    const s = session([a.client, b.client], '1234');

    const loginA = loginImpl(s.ctx, s.cb);
    await pinCheckReached.promise;
    // The user signs out while pin-check hangs; A ends because its request is cancelled.
    await clearAuth('chosen');
    await loginA;
    expect(logs(s.cb)).toContain('after pin-check (cancelled)');

    // The next sign-in (the vault this time) is not held behind the hung request.
    s.ctx.setPin('');
    await loginImpl(s.ctx, s.cb);
    expect(b.known.init).toHaveBeenCalled();
    expect(s.ctx.isLoggedIn()).toBe(true);
    expect(s.wentLive()).toHaveBeenCalledTimes(1);
    expectQuietStop(s);
  });
  it('a login that FAILS after it went live leaves no session flag and no armed reconnect behind', async () => {
    // The login's handshake reopen failed and armed the ladder (`openGatewayConnection`); then a
    // later step of the same login threw. Left armed over `isLoggedIn` true, the rung would build a
    // fresh, uninitialised client from the holder and connect it.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = fakeClient();
    const s = session([a.client]);
    const rung = vi.fn();
    (s.cb.loadAndRestoreConversations as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      // Zero delay: cleared, it never runs; left armed, the flush below runs it.
      s.ctx.timers.reconnect = setTimeout(rung, 0) as unknown as typeof s.ctx.timers.reconnect;
      throw new Error('restore failed');
    });

    await loginImpl(s.ctx, s.cb);

    expect(s.wentLive()).toHaveBeenCalledWith(true);
    expect(s.cb.onLoginFailed).toHaveBeenCalled();
    expect(s.ctx.isLoggedIn(), 'a failed login left the session flag up').toBe(false);
    expect(s.ctx.timers.reconnect, 'a failed login left a reconnect rung armed').toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(rung, 'the rung armed by the failed login still ran').not.toHaveBeenCalled();
    // Nor a native MLS session: the failed login's manager and key do not wait for the next one.
    expect(s.endNative).toHaveBeenCalledWith('client reset');
  });
  it('a revocation wipe that fails after its own sign-out is accused, not filed as a stopped login', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    wipeDeviceToFactory.mockRejectedValueOnce(new Error('IndexedDB delete blocked'));
    const a = fakeClient();
    a.known.isDeviceRevoked.mockResolvedValue(true);
    const s = session([a.client]);

    await loginImpl(s.ctx, s.cb);

    expect(s.ctx.isLoggedIn()).toBe(false);
    expect(logs(s.cb)).toContain('[SECURITY] The revoked-device wipe FAILED');
    expect(errors.mock.calls.flat().join(' ')).toContain('revoked-device wipe failed');
  });
  it('a revoked device on the PIN path ends as device_revoked: its own wipe does not cancel it', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    pinCheckRevoked = true;
    const a = fakeClient();
    const s = session([a.client], '1234');

    await loginImpl(s.ctx, s.cb);

    expect(wipeDeviceToFactory).toHaveBeenCalled();
    expect(s.cb.onLoginFailed).toHaveBeenCalledWith(
      expect.any(String),
      'device_revoked',
      undefined
    );
    expect(logs(s.cb)).not.toContain('[INIT] Login stopped');
    expect(logs(s.cb)).not.toContain('wipe FAILED');
    expect(errors.mock.calls.flat().join(' ')).not.toContain('wipe failed');
  });
});

/**
 * A SIGN-OUT DURING THE PIN GATE'S RECOVERY STOPS IT. The recovery opens the state and installs a
 * native manager while no session is live, and it was not tracked as a flow in flight: a sign-out
 * found "nothing to stop", the native session ended at once, and the recovery then went on to open
 * the state - installing a manager nothing would end.
 */
describe('a sign-out during the PIN recovery', () => {
  it('stops it before it touches the state, and retires on its end', async () => {
    pinCheckHangs = true;
    vi.mocked(loadMlsState).mockResolvedValueOnce(new Uint8Array([1]));
    const a = fakeClient();
    const s = session([a.client]);

    const recovery = recoverPinImpl(s.ctx, s.cb, '1111', '2222').then(
      () => null,
      (e: unknown) => e
    );
    await pinCheckReached.promise;

    // The gate's exit, during the new PIN's check.
    await clearAuth('chosen');
    const stopped = await recovery;
    await s.holder.whenRetired();

    expect(stopped).toBeInstanceOf(LoginStoppedBySignOutError);
    // No client was built for the stopped recovery, so nothing opened the state.
    expect(a.known.init).not.toHaveBeenCalled();
    expect(Object.keys(a.known)).not.toContain('openLocalStateWithKey');
    expect(logs(s.cb)).toContain('[LOGOUT] Signed out during a login');
    expect(logs(s.cb)).toContain('[PIN_RECOVER] Stopped (sign-out) before the new PIN check');
    expect(s.endNative).toHaveBeenCalledWith('sign-out');
  });
});

/**
 * AN ACCOUNT WITH NO PIN HAS NOTHING TO RECOVER TO. `pin-check` answering `not-set` to the recovery's
 * new PIN is not "that new PIN is wrong": it is typed `pin_not_set`, which the gate turns into a first
 * setup (review of #3909).
 */
describe('the PIN recovery on an account with no PIN', () => {
  it('ends as pin_not_set, never as an incorrect new PIN', async () => {
    pinCheckNotSet = true;
    vi.mocked(loadMlsState).mockResolvedValueOnce(new Uint8Array([1]));
    const s = session([fakeClient().client]);

    const failure = await recoverPinImpl(s.ctx, s.cb, '1111', '2222').then(
      () => null,
      (e: unknown) => e
    );

    expect(loginErrorCode(failure)).toBe('pin_not_set');
    expect((failure as Error).message).toBe(m.auth_pin_not_set());
    expect(logs(s.cb)).toContain('[PIN_RECOVER] The account has no PIN (not-set)');
  });

  it('a new PIN the check REGISTERED (a PIN from before salts) is a success, not an incorrect PIN', async () => {
    pinCheckRegistered = true;
    vi.mocked(loadMlsState).mockResolvedValueOnce(new Uint8Array([1]));
    const s = session([fakeClient().client]);

    const failure = await recoverPinImpl(s.ctx, s.cb, '1111', '2222').then(
      () => null,
      (e: unknown) => e
    );

    // Whatever the recovery meets after the check, it is past it: never "the new PIN is incorrect".
    expect((failure as Error | null)?.message).not.toBe(m.auth_pin_new_incorrect());
  });

  it('a 409 from pin-salt is its own typed answer, never "unreachable"', async () => {
    pinSaltConflict = true;
    vi.mocked(loadMlsState).mockResolvedValueOnce(new Uint8Array([1]));
    const s = session([fakeClient().client]);

    const failure = await recoverPinImpl(s.ctx, s.cb, '1111', '2222').then(
      () => null,
      (e: unknown) => e
    );

    expect(loginErrorCode(failure)).toBe('pin_salt_changed');
    expect((failure as Error).message).toBe(m.auth_pin_salt_changed());
  });
});

/**
 * A LOST MLS SESSION DURING A LOGIN STOPS THAT LOGIN. A rotation failing in the connection sync
 * reports the loss with `isLoggedIn` already raised; no sign-out runs, so the sign-out generation does
 * not move. Left running, the login went on to group discovery and built a stray client in the holder
 * the loss had retired, beside the PIN gate's next unlock.
 */
describe('a lost MLS session during a login', () => {
  it('stops it after the connection sync: no stray client, retired on its end, the native session ended', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const untouched = Object.keys(b.known);
    const s = session([a.client, b.client]);
    // The shell's reaction to the loss reported inside the sync (`reopenAtPinGate`).
    syncConnectionAfterWsOpen.mockImplementationOnce(async () => {
      endLostSessionImpl(s.ctx, s.cb);
      return undefined;
    });

    await loginImpl(s.ctx, s.cb);
    await s.holder.whenRetired();

    expect(syncConnectionAfterWsOpen).toHaveBeenCalledTimes(1);
    expect(logs(s.cb)).toContain(
      '[INIT] Login stopped - its MLS session was lost during it (after connection-sync)'
    );
    expect(s.ctx.isLoggedIn()).toBe(false);
    // Nothing built a second client: the stopped login never reached group discovery.
    expect(Object.keys(b.known)).toEqual(untouched);
    expect(a.known.destroy).toHaveBeenCalledTimes(1);
    expect(s.endNative).toHaveBeenCalledWith('lost session');
    // Nothing of a sign-out: no error shown, no expired session.
    expect(s.cb.onSessionExpired).not.toHaveBeenCalled();
    expect(s.shownErrors()).toEqual([]);
  });
});

/**
 * Round 5 of the review of #2919, option (a), pinned at the LOGIN level: a login whose native sign-in
 * was refused - here because another sign-in's manager is still loaded or loading in the process -
 * ENDS the process's native session once it has failed, unclaimed (`mlsHolder` `client reset`). That
 * is deliberate: it is what clears a manager an orphaned sign-in of a reloaded page installed, so the
 * next attempt can take the slot; a sign-in whose session it ends writes nothing into the slot
 * (`a_sign_in_ended_while_it_loaded_writes_nothing_into_the_slot`, `commands/mls.rs`). The SERVICE
 * itself ends nothing after a failed attempt (`TauriMlsService.initQueue.test.ts`).
 */
describe('a login whose native sign-in is refused', () => {
  it('ends the native session once the login has failed - the one end that clears an orphan', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = fakeClient();
    a.known.init.mockImplementation(async () => {
      throw new Error('a foreground MLS session is still open');
    });
    const s = session([a.client]);

    await loginImpl(s.ctx, s.cb);
    await s.holder.whenRetired();

    expect(s.cb.onLoginFailed).toHaveBeenCalled();
    expect(s.ctx.isLoggedIn()).toBe(false);
    expect(s.endNative).toHaveBeenCalledWith('client reset');
  });
});

/**
 * A FOLLOWER PROMOTED DURING ITS OWN LOGIN - after it loaded the state as a follower, before it went
 * live. The promotion handler reloads only a live session, so the login reads the fact itself right
 * before going live and reloads instead (round 2 of the review of #3160): no pull, no ACK, no key
 * package on the copy it loaded as a follower.
 */
describe('a tab promoted to leader during its login', () => {
  it('never goes live on its follower copy: it reloads, through the promotion path', async () => {
    const initHeld = deferred();
    const a = fakeClient({ init: initHeld });
    const s = session([a.client]);
    // The election answers "follower": the state is read as a follower's copy.
    vi.mocked(initTabLeadershipAsync).mockResolvedValueOnce(false);
    leadership.role = 'follower';

    const login = loginImpl(s.ctx, s.cb);
    await a.initReached.promise;
    // The leader tab closes during the decrypt: this one is promoted in place.
    leadership.role = 'leader';
    initHeld.resolve();
    await login;

    expect(s.wentLive()).not.toHaveBeenCalledWith(true);
    expect(s.ctx.isLoggedIn()).toBe(false);
    expect(s.ctx.reloadForPromotion).toHaveBeenCalledTimes(1);
    expect(s.cb.onLoginFailed).not.toHaveBeenCalled();
    expect(s.shownErrors()).toEqual([]);
    expect(logs(s.cb)).toContain('reloading before going live');
  });

  it('a follower NOT promoted goes live as the follower it loaded as, with no reload', async () => {
    const a = fakeClient();
    const s = session([a.client]);
    vi.mocked(initTabLeadershipAsync).mockResolvedValueOnce(false);
    leadership.role = 'follower';

    await loginImpl(s.ctx, s.cb);

    expect(s.wentLive()).toHaveBeenCalledWith(true);
    expect(s.ctx.reloadForPromotion).not.toHaveBeenCalled();
  });
});

describe('a PIN unlock that meets a dead PASSING session (review of #4438)', () => {
  // `loginImpl`'s catch forgets the user (`clearUserLocally`) BEFORE `onSessionExpired`, so the
  // sign-out that follows finds no saved user and owes nothing at its root. The leave must come
  // from the reset the expiry reaction runs - driven here over the REAL `loginImpl`, its catch, and
  // `endExpiredSessionAndLeave`, the reaction ChatBackgroundService's `handleSessionExpired` runs.
  const ISSUER = 'https://auth.example/application/o/canari/';
  const ID_TOKEN = `h.${btoa(JSON.stringify({ iss: ISSUER, sub: 'alice' })).replace(/=+$/, '')}.s`;

  afterEach(async () => {
    const { forgetVisitorAccount } = await import('$lib/stores/visitorSession');
    forgetVisitorAccount('alice');
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllEnvs();
  });

  it('the refresh found dead during the unlock: the user forgotten first, and the leave owed and sent all the same', async () => {
    const auth = await import('$lib/stores/auth');
    const { saveUserLocally, getSavedUserId } = await import('$lib/stores/user');
    const { adoptVisitorAnswer } = await import('$lib/stores/visitorSession');
    const { endExpiredSessionAndLeave } = await import('./endExpiredSession');
    const { settleSessionEndByRevocationImpl } = await import('./sessionAuth');
    const { currentUserId } = await import('$lib/stores/user');
    const { PASSING_LEAVE_KEY, startNewPageForTests } = await import('$lib/stores/passingLeave');
    vi.stubEnv('VITE_AUTHENTIK_URL', 'https://auth.example');
    startNewPageForTests();
    const navigations: string[] = [];
    vi.stubGlobal('location', {
      origin: 'https://canari.example',
      href: 'https://canari.example/chat',
      pathname: '/chat',
      search: '',
      hash: '',
      assign: (url: string) => navigations.push(url),
    });
    // A passing sign-in of alice: a credential of its own (no verdict of an earlier case latched),
    // already expired so the next request refreshes, the saved user, the passing mark, the id_token.
    const exp = Math.floor(Date.now() / 1000) - 60;
    auth.setToken(`h.${btoa(JSON.stringify({ sub: 'alice', exp })).replace(/=+$/, '')}.s`);
    saveUserLocally({ id: 'alice' });
    // A device of its own: an earlier case's reset of `alice:<device>` is remembered as done.
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), 'passing-device');
    adoptVisitorAnswer('alice', true);
    localStorage.setItem('canari_oidc_id_token', ID_TOKEN);
    // The session is dead on the server: the passing binding's refresh (`sessionScopedHeaders`) is
    // answered 401 by core-service - the failure that reaches the login's OUTER catch
    // (sessionAuth.ts, `_e instanceof SessionExpiredError`).
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url).includes('/api/auth/refresh')
        ? Response.json({ statusCode: 401 }, { status: 401 })
        : answer(url, init)
    );

    const a = fakeClient();
    const s = session([a.client]);
    expect(getSavedUserId()).toBe('alice');
    let savedAtExpiry: string | null = 'unread';
    let revocationWipeRanBeforeExpiry: boolean | null = null;
    let reaction: Promise<unknown> = Promise.resolve();
    (s.cb as { onSessionExpired: () => void }).onSessionExpired = () => {
      savedAtExpiry = getSavedUserId();
      // The only other `clearUserLocally` on this path is the revocation wipe's
      // (`wipeRevokedDevice`), which also clears the device id: not run yet means the OUTER
      // `SessionExpiredError` catch is what forgot the user.
      revocationWipeRanBeforeExpiry = vi
        .mocked(s.ctx.setMyDeviceId)
        .mock.calls.some(([id]) => id === '');
      reaction = endExpiredSessionAndLeave({
        settleRevocation: () =>
          settleSessionEndByRevocationImpl(s.ctx, s.cb, s.ctx.getUserId() || currentUserId() || ''),
        signOut: auth.clearAuth,
        loginPath: '/login',
        log: () => {},
        leavePassing: () => auth.leaveAfterPassingEnding(),
        goToLogin: () => navigations.push('/login'),
      });
    };

    await loginImpl(s.ctx, s.cb);
    await reaction;

    // The OUTER catch forgot the user before the reaction ran, not the revocation wipe...
    expect(savedAtExpiry).toBeNull();
    expect(revocationWipeRanBeforeExpiry).toBe(false);
    // ...and the passing reset owed the leave anyway: MiConnect's end-session, never /login.
    expect(localStorage.getItem(PASSING_LEAVE_KEY)).not.toBeNull();
    expect(navigations).toHaveLength(1);
    const url = new URL(navigations[0]!);
    expect(url.pathname).toBe('/application/o/canari/end-session/');
    expect(url.searchParams.get('id_token_hint')).toBe(ID_TOKEN);
  });
});

/**
 * THE BOOT PHASE AND EVERY EXIT OF `localReady` (design
 * docs/wiki/frontend/local-ready-boot-design.md, 2.2 and the tests of section 7): a login that reached
 * `localReady` drew rows from the store, so every way out must, in this order, drop the phase, empty
 * the conversation map and retire the restore generation - and a login's OWN exit touches only what
 * that login owns (test 0). Run over the real `loginImpl`, `clearAuth` and `endSessionImpl`.
 */
describe('the boot phase: every exit of localReady', () => {
  /** A login parked right after `localReady`, at the distribution-group hydration. */
  async function parkedAtLocalReady() {
    const held = deferred();
    const reached = deferred();
    const a = fakeClient();
    a.known.hydrateDistributionGroups.mockImplementationOnce(async () => {
      reached.resolve();
      await held.promise;
    });
    const s = session([a.client]);
    const login = loginImpl(s.ctx, s.cb);
    await reached.promise;
    expect(s.phase.phase(), 'the login parked after localReady').toBe('localReady');
    expect(s.cb.startLocalConversations).toHaveBeenCalledTimes(1);
    expect([...s.conversations.keys()]).toEqual(['stored-row-1']);
    return { a, s, held, login };
  }
  const expectDropped = (s: ReturnType<typeof session>) => {
    expect(s.phase.phase()).toBe('signed-out');
    expect([...s.conversations.keys()]).toEqual([]);
    expect(s.retiredGenerations).toEqual([0]);
  };

  it('a sign-out during the login drops the phase AT ONCE, and the login that stops later retires nothing again', async () => {
    const { s, held, login } = await parkedAtLocalReady();
    await clearAuth('chosen');
    // BEFORE the login resumes: the sign-out itself wrote the four steps (`endSessionImpl`).
    expectDropped(s);
    held.resolve();
    await login;
    await s.holder.whenRetired();
    expectDropped(s);
  });

  it('a login that fails before going live drops the phase, the map and its generation (the catch)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { s, held, login } = await parkedAtLocalReady();
    held.reject(new Error('distribution groups failed'));
    await login;
    expect(s.cb.onLoginFailed).toHaveBeenCalled();
    expectDropped(s);
  });

  it('a failed login withdraws the landing preview even when it drew none itself (a rail row)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { s, held, login } = await parkedAtLocalReady();
    const discard = vi.fn();
    s.cb.discardLandingPreview = discard;
    held.reject(new Error('distribution groups failed'));
    await login;
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('a login that fails AFTER going live lowers the phase, the map and its generation', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = fakeClient();
    const s = session([a.client]);
    (s.cb.loadAndRestoreConversations as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      expect(s.phase.phase()).toBe('mlsReady');
      throw new Error('restore failed');
    });
    await loginImpl(s.ctx, s.cb);
    expect(s.wentLive()).toHaveBeenCalledWith(true);
    expectDropped(s);
  });

  it('a promotion reload before going live drops the phase (the early return of the catch)', async () => {
    const initHeld = deferred();
    const a = fakeClient({ init: initHeld });
    const s = session([a.client]);
    vi.mocked(initTabLeadershipAsync).mockResolvedValueOnce(false);
    leadership.role = 'follower';
    const login = loginImpl(s.ctx, s.cb);
    await a.initReached.promise;
    leadership.role = 'leader';
    initHeld.resolve();
    await login;
    expect(s.ctx.reloadForPromotion).toHaveBeenCalledTimes(1);
    expectDropped(s);
  });

  it('a lost session during the login drops the phase before the holder retires', async () => {
    const { s, held, login } = await parkedAtLocalReady();
    endLostSessionImpl(s.ctx, s.cb);
    expectDropped(s);
    held.resolve();
    await login;
    await s.holder.whenRetired();
    expectDropped(s);
  });

  it('a sign-out during auth-token-final leaves an empty map', async () => {
    const held = deferred();
    const reached = deferred();
    const a = fakeClient();
    const s = session([a.client]);
    const { getToken } = await import('$lib/stores/auth');
    vi.mocked(getToken).mockImplementation(async () => {
      if (s.phase.phase() === 'localReady') {
        reached.resolve();
        await held.promise;
      }
      return 'access-token';
    });
    const login = loginImpl(s.ctx, s.cb);
    await reached.promise;
    expect([...s.conversations.keys()]).toEqual(['stored-row-1']);
    await clearAuth('chosen');
    expectDropped(s);
    held.resolve();
    await login;
    await s.holder.whenRetired();
    expectDropped(s);
    vi.mocked(getToken).mockImplementation(async () => 'access-token');
  });

  it('the teardown of a live session writes signed-out with the store still open', async () => {
    gatewayHeld = deferred<boolean>();
    const a = fakeClient();
    const s = session([a.client]);
    const login = loginImpl(s.ctx, s.cb);
    await gatewayReached.promise;
    expect(s.phase.phase()).toBe('mlsReady');
    // The store is open: the real login set it after init.
    expect(s.ctx.getStorage()).not.toBeNull();
    await clearAuth('chosen');
    expectDropped(s);
    expect(s.storeOpenAtDrop.at(-1), 'the store was closed before the phase was written').toBe(
      true
    );
    gatewayHeld.resolve(true);
    await login;
    await s.holder.whenRetired();
  });

  it('a direct account reset writes signed-out above the store close and the erase', async () => {
    const { s, held, login } = await parkedAtLocalReady();
    const seenAtClose: string[] = [];
    s.ctx.setStorage({
      close: vi.fn(async () => {
        seenAtClose.push(s.phase.phase());
      }),
    } as unknown as IStorage);
    // `resetDeviceAsFreshImpl` ends the account session locally: erase, close, resetMls.
    const { resetDeviceAsFreshImpl } = await import('./sessionAuth');
    await resetDeviceAsFreshImpl(s.ctx, 'alice', s.cb);
    expect(seenAtClose, 'the phase was still up when the store closed').toEqual(['signed-out']);
    expectDropped(s);
    held.resolve();
    await login;
    await s.holder.whenRetired();
  });

  // TEST 0 - TWO OVERLAPPING LOGINS: `handlePinSubmit` clears the flag and starts a second login
  // beside a running one. The first stopping AFTER the second reached `localReady` must leave the
  // second's rows, phase and generation alone.
  it('a sign-out drops the phase of an OLDER login than the newest one in flight (blocker 1)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const heldA = deferred();
    const reachedA = deferred();
    const heldInitB = deferred();
    const a = fakeClient();
    a.known.hydrateDistributionGroups.mockImplementationOnce(async () => {
      reachedA.resolve();
      await heldA.promise;
    });
    // The holder hands B the client A built: B's own init is the second call, held before localReady.
    const reachedB = deferred();
    let inits = 0;
    a.known.init.mockImplementation(async () => {
      if (++inits === 2) {
        reachedB.resolve();
        await heldInitB.promise;
      }
    });
    const s = session([a.client]);
    const loginA = loginImpl(s.ctx, s.cb);
    await reachedA.promise;
    expect(s.phase.phase()).toBe('localReady');
    // The PIN gate starts login B beside A, which has not reached localReady (its client init waits).
    s.ctx.setIsLoginInProgress(false);
    const loginB = loginImpl(s.ctx, s.cb);
    await reachedB.promise;
    expect(s.phase.owner(), 'the phase belongs to A, not to the newest login').not.toBeNull();

    await clearAuth('chosen');
    // The sign-out is a GLOBAL exit: A's rows must not outlive it, whoever owns the phase.
    expect(s.phase.phase()).toBe('signed-out');
    expect([...s.conversations.keys()], "A's rows survived the sign-out").toEqual([]);
    expect(s.retiredGenerations, "A's generation was not retired").toEqual([0]);

    heldA.resolve();
    heldInitB.resolve();
    await Promise.allSettled([loginA, loginB]);
  });

  it('a stale login stopping after a newer one reached localReady leaves its rows alone', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const heldA = deferred();
    const heldB = deferred();
    const reachedA = deferred();
    const reachedB = deferred();
    const a = fakeClient();
    let hydrations = 0;
    a.known.hydrateDistributionGroups.mockImplementation(async () => {
      const mine = ++hydrations;
      if (mine === 1) {
        reachedA.resolve();
        await heldA.promise;
      } else {
        reachedB.resolve();
        await heldB.promise;
      }
    });
    const s = session([a.client]);
    const loginA = loginImpl(s.ctx, s.cb);
    await reachedA.promise;
    // The PIN gate clears the flag to start a sign-in while A still runs (`handlePinSubmit`).
    s.ctx.setIsLoginInProgress(false);
    const loginB = loginImpl(s.ctx, s.cb);
    await reachedB.promise;
    expect(s.phase.phase()).toBe('localReady');
    expect([...s.conversations.keys()]).toEqual(['stored-row-1', 'stored-row-2']);

    heldA.reject(new Error('A stops'));
    await loginA;

    // B's phase, rows and generation survive A's exit.
    expect(s.phase.phase(), "A's exit dropped B's phase").toBe('localReady');
    expect(s.conversations.has('stored-row-2'), "A's exit cleared B's rows").toBe(true);
    expect(s.retiredGenerations, "A's exit retired B's generation").toEqual([]);

    heldB.resolve();
    await loginB;
  });
});
