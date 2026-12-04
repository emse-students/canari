// @vitest-environment happy-dom
// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import type { IStorage } from '$lib/db';
import type { ChatSessionCallbacks, SessionContext } from './sessionTypes';

/**
 * A DEVICE ITS OWNER REVOKED ENDS IN ONE RESET, WHATEVER TELLS IT FIRST (DEV-2 / DEV-3, 2026-10-25).
 *
 * The revocation ends the device's session server-side. Measured on the rig: the `device_revoked`
 * frame arrived, the frame's own check met the dead session (401, renewal refused), read it as
 * "unreachable - NOT revoked", logged "the server disagrees", and the device left only through the
 * generic expiry sign-out - which keeps every local store. Offline during the revocation (DEV-3), it
 * got no frame at all and the same sign-out.
 *
 * Run over the REAL auth store (`refresh`, its latches and its announcement), the REAL delivery API's
 * revocation check, the REAL frame answer and session-end reaction, and the REAL wipe - stand-ins only
 * for the network, the stores the wipe deletes, and the platform client. No clock: the wipe is held
 * by a deferred promise where an ordering is under test.
 */

const currentUserId = vi.fn<() => string | null>(() => 'alice');
vi.mock('$lib/stores/user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/user')>()),
  currentUserId: () => currentUserId(),
  clearUserLocally: vi.fn(),
  saveUserLocally: vi.fn(),
}));

const storage = new Proxy({} as Record<string | symbol, unknown>, {
  get: (target, key) => (key === 'then' ? undefined : (target[key] ??= vi.fn(async () => []))),
}) as unknown as IStorage;
vi.mock('$lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/db')>()),
  getStorage: vi.fn(async () => storage),
}));

const removeMlsState = vi.fn(async (_userId: string) => {});
vi.mock('$lib/utils/hex', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/hex')>()),
  removeMlsState: (userId: string) => removeMlsState(userId),
}));

/** The factory reset - the last erasing step of the wipe, and what this file counts. */
let factoryHeld: Promise<void> | null = null;
const wipeDeviceToFactory = vi.fn(async (): Promise<string[]> => {
  if (factoryHeld) await factoryHeld;
  return [];
});
/**
 * Whose data the wipe may erase: the REAL answer, read from the browser's recorded device identities
 * (review of #4427), unless a case forces one.
 */
let wipeScope: 'install' | 'account' | null = null;
let realWipeScope: ((userId: string) => Promise<'install' | 'account'>) | null = null;
const revokedWipeScope = vi.fn(async (userId: string) => wipeScope ?? realWipeScope!(userId));
const wipeAccountOfRevokedDevice = vi.fn(async (_userId: string): Promise<string[]> => []);
vi.mock('$lib/utils/deviceReset', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/deviceReset')>();
  realWipeScope = actual.revokedWipeScope;
  return {
    ...actual,
    wipeDeviceToFactory: () => wipeDeviceToFactory(),
    revokedWipeScope: (userId: string) => revokedWipeScope(userId),
    wipeAccountOfRevokedDevice: (userId: string) => wipeAccountOfRevokedDevice(userId),
  };
});

const {
  refresh,
  getToken,
  setToken,
  setSessionExpiredHandler,
  clearAuth,
  clearAuthLocally,
  leaveSignedOut,
  handleOidcCallback,
  signOutByChoice,
  setVisitorSignOutHandler,
  leaveAfterPassingEnding,
} = await import('$lib/stores/auth');
const { endExpiredSession, leaveEndedSession } = await import('./endExpiredSession');
const { ACCOUNT_KEY } = await import('$lib/utils/accountLocalKeys');
const { MlsDeliveryApi } = await import('$lib/mls-client/mlsDeliveryApi');
const {
  answerDeviceRevokedFrame,
  settleSessionEndByRevocationImpl,
  endVisitorSessionImpl,
  resetRefusedDeviceImpl,
  refuseDurablyHeldBindingImpl,
} = await import('./sessionAuth');
const { loginErrorCode } = await import('./loginErrors');
const { PASSING_LEAVE_KEY, PASSING_NOTICE_KEY, passingLeaveEntriesToKeep, startNewPageForTests } =
  await import('$lib/stores/passingLeave');
const { m } = await import('$lib/paraglide/messages');
const { adoptVisitorAnswer, forgetVisitorAccount, isVisitorAccount } =
  await import('$lib/stores/visitorSession');

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function liveToken(): string {
  const claims = btoa(JSON.stringify({ sub: 'alice', exp: Math.floor(Date.now() / 1000) + 3600 }));
  return `h.${claims}.s`;
}

/** What the server answers: the refresh, the revocation check, everything else. */
let refreshAnswer: () => Promise<Response>;
const fetchMock = vi.fn(async (url: string | URL | Request) => {
  const u = String(url);
  if (u.includes('/api/auth/refresh')) return refreshAnswer();
  // The revocation check, asked with the access token the revocation killed.
  if (u.includes('/revoked')) return Response.json({ statusCode: 401 }, { status: 401 });
  return new Response('', { status: 200 });
});
/**
 * This install's device id. A new one per case: a COMPLETED reset is remembered per device for the
 * module's life (that is the property one case pins), so each case revokes a device of its own.
 */
let localDevice = '';
let deviceSeq = 0;

/** core-service's refusal, naming the revoked device and its account (this one unless overridden). */
const refusalNaming =
  (userId = 'alice', deviceId?: string) =>
  () =>
    Promise.resolve(
      Response.json(
        {
          statusCode: 401,
          code: 'DEVICE_REVOKED_BY_OWNER',
          message: 'revoked',
          userId,
          deviceId: deviceId ?? localDevice,
        },
        { status: 401 }
      )
    );
const revokedRefusal = () => refusalNaming()();
const expiredRefusal = () => Promise.resolve(Response.json({ statusCode: 401 }, { status: 401 }));

/** A session context whose account starts as `userId` (empty: a cold start, no login yet). */
function session(userId = 'alice') {
  let account = userId;
  let wiping = false;
  const known: Partial<SessionContext> = {
    getUserId: () => account,
    setUserId: (v) => (account = v),
    isWipingRevokedDevice: () => wiping,
    setWipingRevokedDevice: (v) => (wiping = v),
    whenMlsRetired: async () => {},
    getStorage: () => null,
    getHistoryBaseUrl: () => 'https://example.test',
    timers: { reconnect: null, health: null, syncWatchdog: null, connectionWatchdog: null },
  };
  const ctx = new Proxy(known as Record<string | symbol, unknown>, {
    get: (target, key) => (key in target ? target[key] : (target[key] = vi.fn())),
  }) as unknown as SessionContext;
  // Every other callback is a no-op: the teardown before the wipe calls a dozen of them.
  const cb = new Proxy(
    { log: vi.fn(), conversations: new Map(), onSessionExpired: vi.fn() } as Record<
      string | symbol,
      unknown
    >,
    { get: (target, key) => (key in target ? target[key] : (target[key] = vi.fn())) }
  ) as unknown as ChatSessionCallbacks;
  // The delivery API as production builds it: the 401 rule renews through the auth store.
  const api = new MlsDeliveryApi({
    historyUrl: 'https://example.test',
    getToken: () => getToken(),
    refreshToken: () => refresh(),
    fetchImpl: fetchMock as unknown as typeof fetch,
  });
  const mls = {
    resolveDeviceId: async () => localDevice,
    isDeviceRevoked: (u: string, d: string) => api.isDeviceRevoked(u, d),
  };
  // As the app shell wires it: the session-expired reaction settles a revocation first, reading the
  // account the refused credential belonged to (the saved user when no login has named one).
  let settled: Promise<boolean> = Promise.resolve(false);
  setSessionExpiredHandler(() => {
    settled = settleSessionEndByRevocationImpl(ctx, cb, ctx.getUserId() || currentUserId() || '');
  });
  return {
    ctx,
    cb,
    mls,
    settled: () => settled,
    logs: () => (cb.log as ReturnType<typeof vi.fn>).mock.calls.flat().join('\n'),
  };
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  wipeDeviceToFactory.mockClear();
  removeMlsState.mockClear();
  removeMlsState.mockImplementation(async () => {});
  revokedWipeScope.mockClear();
  wipeAccountOfRevokedDevice.mockClear();
  wipeScope = null;
  factoryHeld = null;
  currentUserId.mockReturnValue('alice');
  localDevice = `device-${++deviceSeq}`;
  localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), localDevice);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  // A live credential, so no verdict of a previous case is latched.
  setToken(liveToken());
});

afterEach(() => {
  setSessionExpiredHandler(null);
});

describe('a device revoked by its owner while online', () => {
  it('frame first: the check meets the dead session, the refusal says why, ONE reset runs', async () => {
    refreshAnswer = revokedRefusal;
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await expect(s.settled()).resolves.toBe(true);

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(s.logs()).not.toContain('server disagrees');
    expect(s.logs()).toContain(
      '[SECURITY] This device was revoked by its owner - signing out and resetting.'
    );
    expect(s.logs()).toContain('Revoked-device reset already running - joined');
    // Then the user is handed to the session-expired seam, after the reset.
    expect(s.cb.onSessionExpired).toHaveBeenCalledTimes(1);
    // ...and says the reset already signed out, so the handler redirects without a second logout.
    expect(s.cb.onSessionExpired).toHaveBeenCalledWith({ alreadySignedOut: true });
  });

  it('refusal first: a request meets the dead session, then the frame arrives - the same ONE reset', async () => {
    refreshAnswer = revokedRefusal;
    const held = deferred();
    factoryHeld = held.promise;
    const s = session();

    // Any request: its renewal is refused, and the reaction starts the reset.
    await refresh().catch(() => {});
    // The frame, while that reset is still running.
    const frame = answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    held.resolve();
    await frame;
    await expect(s.settled()).resolves.toBe(true);

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(s.logs()).not.toContain('server disagrees');
    // The frame's check was answered from the latched refusal, without asking the server again.
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/revoked'))).toHaveLength(0);
  });
});

describe('a device revoked by its owner while offline (DEV-3)', () => {
  it('its first request after the return resets it, on a cold start no login has named', async () => {
    refreshAnswer = revokedRefusal;
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    // The account reset is the refused credential's - never an empty one.
    expect(revokedWipeScope).toHaveBeenCalledWith('alice');
  });
});

/**
 * Round 6 of the review of #2919: account B removing "this phone" from another device must not cost
 * account A, who still uses it - the whole-install wipe runs only when no other account lives here.
 */
describe('a revoked device another account still uses', () => {
  it('wipes the revoked account alone - never the whole install', async () => {
    wipeScope = 'account';
    refreshAnswer = revokedRefusal;
    const s = session();
    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);

    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledWith('alice');
    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
  });

  it('with nobody else here, the whole install goes - the account wipe is not run', async () => {
    refreshAnswer = revokedRefusal;
    const s = session();
    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(wipeAccountOfRevokedDevice).not.toHaveBeenCalled();
  });
});

/**
 * WHAT A REVOKED DEVICE STOPS BEFORE IT DELETES ANYTHING, observed rather than read from the source
 * (round 6 of the review of #2919 replaced a source-order assertion): the live session - its
 * watchdog, its conversation map - is stopped before the first store is erased. Measured on prod
 * 2026-08-28: a watchdog still ticking 1.25 s after a wipe rebuilt the MLS database it had deleted.
 */
describe('what a revoked device stops before it deletes anything', () => {
  it('stops the live session before the first erasure', async () => {
    refreshAnswer = revokedRefusal;
    const s = session();
    const order: string[] = [];
    const watchdog = setInterval(() => {}, 60_000);
    s.ctx.timers.syncWatchdog = watchdog;
    const conversations = s.cb.conversations as Map<string, unknown>;
    conversations.set('peer', {});
    const clear = conversations.clear.bind(conversations);
    conversations.clear = () => {
      order.push(`stop (watchdog ${s.ctx.timers.syncWatchdog === null ? 'off' : 'on'})`);
      clear();
    };
    const storageClear = (storage as unknown as { clear: ReturnType<typeof vi.fn> }).clear;
    storageClear.mockImplementationOnce(async () => {
      order.push('erase: the message store');
    });
    wipeDeviceToFactory.mockImplementationOnce(async () => {
      order.push('erase: the factory wipe');
      return [];
    });

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);
    clearInterval(watchdog);

    expect(order).toEqual([
      'stop (watchdog off)',
      'erase: the message store',
      'erase: the factory wipe',
    ]);
  });
});

describe('a reset that already ran', () => {
  it('a discoverer arriving after it completed erases nothing again', async () => {
    refreshAnswer = revokedRefusal;
    const s = session();
    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);

    // The wipe removed the stored id; a late frame of the same revocation names the same device.
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), localDevice);
    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    // And the verdict replayed to a handler registered late.
    await settleSessionEndByRevocationImpl(s.ctx, s.cb, 'alice');

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(s.logs()).toContain('Revoked-device reset already done for this device');
  });
});

describe('a revocation that is not THIS device', () => {
  it('a session bound to an id this install rotated away from - signs out, resets nothing', async () => {
    // The session was opened as device D1; the install has rotated to its current id since.
    refreshAnswer = refusalNaming('alice', 'device-rotated-away');
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await expect(s.settled()).resolves.toBe(false);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(s.logs()).toContain('not this device');
    // The frame's own check is told the truth: the device asked about is not revoked.
    expect(s.logs()).toContain('server disagrees');
  });

  it("another account's device - signs out, resets nothing", async () => {
    refreshAnswer = refusalNaming('bob');
    const s = session();

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(false);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(removeMlsState).not.toHaveBeenCalled();
    expect(s.logs()).toContain('not this device');
  });
});

describe('what never resets anything', () => {
  it('a transport failure - the frame is not believed and the session is not judged', async () => {
    refreshAnswer = () => Promise.reject(new TypeError('Failed to fetch'));
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError('Failed to fetch');
    });
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await refresh().catch(() => {});

    await expect(s.settled()).resolves.toBe(false);
    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
  });

  it('a session that died any other way - it signs out and keeps its stores', async () => {
    refreshAnswer = expiredRefusal;
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await expect(s.settled()).resolves.toBe(false);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(s.logs()).toContain('server disagrees');
  });
});

/**
 * A REVOKED DEVICE SIGNS OUT EXACTLY ONCE - counted on the wire, through the real decision.
 *
 * The count is `POST /api/auth/logout` requests: the reset's own `clearAuth` is the sign-out, and
 * `endExpiredSession` (the session-expired handler's decision) adds none when the reset has run. The
 * handler is wired as the app shell wires it, and every discoverer's promise is awaited.
 */
describe('the sign-out count of a session that died', () => {
  const logouts = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/auth/logout'));

  /** The app shell's wiring: the notifier and the callback seam both reach `endExpiredSession`. */
  function app() {
    const s = session();
    const running: Promise<unknown>[] = [];
    const handle = (outcome?: { alreadySignedOut?: boolean }) => {
      running.push(
        endExpiredSession({
          outcome,
          settleRevocation: () =>
            settleSessionEndByRevocationImpl(s.ctx, s.cb, s.ctx.getUserId() || 'alice'),
          signOut: clearAuth,
          loginPath: '/login',
          log: (m) => (s.cb.log as (m: string) => void)(m),
        })
      );
    };
    setSessionExpiredHandler(() => handle());
    (s.cb as unknown as { onSessionExpired: typeof handle }).onSessionExpired = handle;
    return { ...s, settleAll: () => Promise.all(running) };
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('frame first: one logout', async () => {
    refreshAnswer = revokedRefusal;
    const a = app();
    await answerDeviceRevokedFrame(a.ctx, a.cb, a.mls);
    await a.settleAll();
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(logouts()).toHaveLength(1);
  });

  it('refusal first: one logout', async () => {
    refreshAnswer = revokedRefusal;
    const a = app();
    await refresh().catch(() => {});
    await answerDeviceRevokedFrame(a.ctx, a.cb, a.mls);
    await a.settleAll();
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(logouts()).toHaveLength(1);
  });

  it('a rotated device id (not this device): one logout, nothing reset', async () => {
    refreshAnswer = refusalNaming('alice', 'device-rotated-away');
    const a = app();
    await refresh().catch(() => {});
    await a.settleAll();
    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(logouts()).toHaveLength(1);
  });

  it("another account's device (not this device): one logout, nothing reset", async () => {
    refreshAnswer = refusalNaming('bob');
    const a = app();
    await refresh().catch(() => {});
    await a.settleAll();
    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(logouts()).toHaveLength(1);
  });

  it('a plain expiry: one logout', async () => {
    refreshAnswer = expiredRefusal;
    const a = app();
    await refresh().catch(() => {});
    await a.settleAll();
    expect(logouts()).toHaveLength(1);
  });

  it("the PIN reset's refusable removal cannot stop it: one logout, the wipe runs, device_revoked", async () => {
    // Round 6 of the review of #2919: `removeMlsState` became the PIN reset's account-scoped commit,
    // which can REFUSE - and the revoked path called it first, with no catch, so a refusal skipped
    // `clearAuth` and the wipe: the phone stayed signed in and every PIN check ran the reset again.
    refreshAnswer = revokedRefusal;
    removeMlsState.mockRejectedValue(new Error('the slot holds a state of unproven owner'));
    const a = app();
    await refresh().catch(() => {});
    await a.settleAll();
    expect(logouts()).toHaveLength(1);
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(removeMlsState).not.toHaveBeenCalled();
    // Recorded as done: a later discoverer of the same revocation erases nothing again.
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), localDevice);
    await settleSessionEndByRevocationImpl(a.ctx, a.cb, 'alice');
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(a.logs()).toContain('Revoked-device reset already done for this device');
  });

  it('a reset that throws AFTER its clearAuth: TWO logouts - the accepted case, a harmless write on a gone session', async () => {
    refreshAnswer = revokedRefusal;
    wipeDeviceToFactory.mockRejectedValueOnce(new Error('factory reset failed'));
    const a = app();
    await refresh().catch(() => {});
    await a.settleAll();
    expect(logouts()).toHaveLength(2);
  });

  it('a refusal reaching the handler MID-WIPE joins it: no false "not this device", no second logout', async () => {
    refreshAnswer = revokedRefusal;
    const held = deferred();
    factoryHeld = held.promise;
    const a = app();
    // The first discoverer starts the wipe, which parks on the held factory reset.
    await refresh().catch(() => {});
    await vi.waitFor(() => expect(localStorage.getItem(ACCOUNT_KEY.deviceId('alice'))).toBeNull());
    // The wipe has deleted the key the identity comparison reads; a second refusal arrives now.
    const second = settleSessionEndByRevocationImpl(a.ctx, a.cb, 'alice');
    held.resolve();
    await expect(second).resolves.toBe(true);
    await a.settleAll();
    expect(a.logs()).not.toContain('not this device');
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(logouts()).toHaveLength(1);
  });
});

describe('a passing-computer session that ends (owner decision of 2026-12-03)', () => {
  const logouts = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/auth/logout'));

  afterEach(() => {
    forgetVisitorAccount('alice');
    forgetVisitorAccount('bob');
    localStorage.removeItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'));
  });

  it('an ordinary refusal of a PASSING session runs the ONE reset, scoped to the account, then forgets the mark', async () => {
    // The browser was closed: its session cookie is gone, the refresh is refused as any dead session.
    refreshAnswer = expiredRefusal;
    adoptVisitorAnswer('alice', true);
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);

    // Alone in this browser: it returns to a fresh one (the two-account case below keeps the owner's).
    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(isVisitorAccount('alice')).toBe(false);
    expect(s.logs()).toContain('[VISITOR] The passing-computer session of alice has ended');
    expect(s.logs()).toContain('[VISITOR] Passing-computer reset starting');
    expect(s.logs()).not.toContain('Revoked-device reset starting');
  });

  it("TWO ACCOUNTS: the passing one is erased, the computer owner's durable account keeps everything", async () => {
    // The computer's owner keeps their own account here: the browser's records say so.
    localStorage.setItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'), 'web-owner-1');
    refreshAnswer = expiredRefusal;
    adoptVisitorAnswer('alice', true);
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);

    expect(revokedWipeScope).toHaveBeenCalledWith('alice');
    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledTimes(1);
    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledWith('alice');
    expect(localStorage.getItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'))).toBe('web-owner-1');
  });

  it('a second passing sign-out finds the reset done and STILL ends the session on the server (review of #4427)', async () => {
    // Beside another account, so the account-scoped reset runs and the guard records this device.
    localStorage.setItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'), 'web-owner-1');
    adoptVisitorAnswer('alice', true);
    const s = session('alice');

    await endVisitorSessionImpl(s.ctx, s.cb, 'alice');
    expect(logouts()).toHaveLength(1);
    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledTimes(1);

    // Signed in again as a passing session at the PIN gate, then signed out before any new device:
    // the reset is recorded as done for this device, so it erases nothing again - but the session the
    // second sign-in opened must end all the same.
    setToken(liveToken());
    adoptVisitorAnswer('alice', true);
    await endVisitorSessionImpl(s.ctx, s.cb, 'alice');

    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledTimes(1);
    expect(logouts()).toHaveLength(2);
    expect(s.logs()).toContain('[VISITOR] The reset did not end the session of alice');
  });

  it('a device_revoked FRAME on a passing account beside another account erases the passing one alone (review of #4427)', async () => {
    // (a) a second tab hears the frame after the first tab ended the passing session and removed its
    // mark: the scope is read from the browser's records, never from that mark.
    localStorage.setItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'), 'web-owner-1');
    refreshAnswer = revokedRefusal;
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await s.settled();

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledWith('alice');
    expect(localStorage.getItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'))).toBe('web-owner-1');
  });

  it('a passing device its OWNER removed, beside another account, erases the passing one alone (review of #4427)', async () => {
    // (c) the refusal says the session died by its owner revoking this device.
    localStorage.setItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'), 'web-owner-1');
    adoptVisitorAnswer('alice', true);
    refreshAnswer = revokedRefusal;
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(wipeAccountOfRevokedDevice).toHaveBeenCalledWith('alice');
    expect(localStorage.getItem(ACCOUNT_KEY.deviceId('owner-of-the-computer'))).toBe('web-owner-1');
  });

  it('the same refusal of an ORDINARY session resets nothing - its stores are kept', async () => {
    refreshAnswer = expiredRefusal;
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(false);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(wipeAccountOfRevokedDevice).not.toHaveBeenCalled();
  });

  it("a passing mark of ANOTHER account never erases this one's stores", async () => {
    refreshAnswer = expiredRefusal;
    adoptVisitorAnswer('bob', true);
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(false);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(wipeAccountOfRevokedDevice).not.toHaveBeenCalled();
    expect(isVisitorAccount('bob')).toBe(true);
  });
});

describe('a device binding core-service refuses, answered by its typed reason (review of #4427)', () => {
  const logouts = () =>
    fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/auth/logout'));

  afterEach(() => {
    forgetVisitorAccount('alice');
  });

  it('device-retiring: the device is reset and the login fails with the reason, never unexplained', async () => {
    // An ordinary sign-in that took over a passing device whose retirement is already queued.
    const s = session('alice');

    const failure = await resetRefusedDeviceImpl(s.ctx, s.cb, 'device-retiring');

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(logouts()).toHaveLength(1);
    expect(loginErrorCode(failure)).toBe('device_revoked');
    expect(failure.message).toBe(m.auth_device_retiring_reset());
    expect(s.logs()).toContain('Device binding refused (device-retiring)');
  });

  it('passing-device-fixed: the passing session ends, the browser is reset as a passing one, the mark goes', async () => {
    adoptVisitorAnswer('alice', true);
    const s = session('alice');

    const failure = await resetRefusedDeviceImpl(s.ctx, s.cb, 'passing-device-fixed');

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(logouts()).toHaveLength(1);
    expect(isVisitorAccount('alice')).toBe(false);
    expect(loginErrorCode(failure)).toBe('device_revoked');
    expect(failure.message).toBe(m.auth_visitor_device_changed_reset());
    expect(s.logs()).toContain('[VISITOR] Passing-computer reset starting');
  });

  it('device-held-durably: the passing session is ended and NOTHING local is erased', async () => {
    adoptVisitorAnswer('alice', true);
    const s = session('alice');

    const failure = await refuseDurablyHeldBindingImpl(s.ctx, s.cb);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(wipeAccountOfRevokedDevice).not.toHaveBeenCalled();
    expect(removeMlsState).not.toHaveBeenCalled();
    expect(localStorage.getItem(ACCOUNT_KEY.deviceId('alice'))).toBe(localDevice);
    expect(logouts()).toHaveLength(1);
    expect(isVisitorAccount('alice')).toBe(false);
    expect(loginErrorCode(failure)).toBe('visitor_refused');
    expect(failure.message).toBe(m.auth_visitor_refused_durable());
  });
});

describe('a passing ending owes its identity providers a sign-out, DURABLY, from before its reset (P1, 2026-12-04)', () => {
  // Read on dev, 1.8.7-alpha.1: alone in the browser, the whole-store wipe took
  // `canari_oidc_id_token` with it, the leave found none (`no-id-token`), MiConnect stayed signed in,
  // and the next "Se connecter" opened the account that had left.
  const ISSUER = 'https://auth.example/application/o/canari/';
  const ID_TOKEN = `h.${btoa(JSON.stringify({ iss: ISSUER, sub: 'alice', aud: 'client' })).replace(/=+$/, '')}.s`;
  /** `stores/user.ts`'s key of the account this browser is signed in as (read by `getSavedUserId`). */
  const SAVED_USER_KEY = 'canari_saved_user';
  /** Whether the owed leave and the id_token were in the store when each factory wipe ran. */
  let atWipe: { owed: boolean; token: string | null }[] = [];
  /** Where the document was sent, in order. */
  let navigations: string[] = [];

  /** A REAL passing sign-in of alice: the callback keeps the id_token and marks the account. */
  async function passingSignIn(): Promise<void> {
    // The device is enrolled after the sign-in: before it, the browser keeps nothing of alice.
    localStorage.removeItem(ACCOUNT_KEY.deviceId('alice'));
    localStorage.setItem('canari_oidc_state', 'st');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          access_token: liveToken(),
          id_token: ID_TOKEN,
          visitor: true,
          user: { id: 'alice' },
        })
      )
    );
    await handleOidcCallback('code', 'st');
    vi.stubGlobal('fetch', fetchMock);
    localStorage.setItem(ACCOUNT_KEY.deviceId('alice'), localDevice);
    // What the real `saveUserLocally` (mocked in this file) leaves: the browser names alice.
    localStorage.setItem(SAVED_USER_KEY, 'alice');
  }

  /** The end-session request the document was sent to, checked for its return address. */
  function endSession(): URL {
    expect(navigations).toHaveLength(1);
    const url = new URL(navigations[0]!);
    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}end-session/`);
    expect(url.searchParams.get('post_logout_redirect_uri')).toBe('https://canari.example/login');
    expect(url.searchParams.get('id_token_hint')).toBe(ID_TOKEN);
    return url;
  }

  beforeEach(() => {
    vi.stubEnv('VITE_AUTHENTIK_URL', 'https://auth.example');
    // Each test is a fresh page: the one-hop-per-page guard of the previous one does not carry over.
    startNewPageForTests();
    atWipe = [];
    // The factory wipe's storage step as production runs it: the allowlist read, the store cleared,
    // the allowlist put back (`utils/deviceReset.ts`).
    wipeDeviceToFactory.mockImplementation(async () => {
      atWipe.push({
        owed: localStorage.getItem(PASSING_LEAVE_KEY) !== null,
        token: localStorage.getItem('canari_oidc_id_token'),
      });
      const kept = passingLeaveEntriesToKeep();
      localStorage.clear();
      for (const [k, v] of kept) localStorage.setItem(k, v);
      return [];
    });
    navigations = [];
    vi.stubGlobal('location', {
      origin: 'https://canari.example',
      href: 'https://canari.example/chat',
      assign: (url: string) => navigations.push(url),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    wipeDeviceToFactory.mockImplementation(async () => {
      if (factoryHeld) await factoryHeld;
      return [];
    });
    setVisitorSignOutHandler(null);
    forgetVisitorAccount('alice');
    localStorage.removeItem(PASSING_LEAVE_KEY);
    localStorage.removeItem('canari_oidc_id_token');
    localStorage.removeItem(SAVED_USER_KEY);
    sessionStorage.clear();
  });

  it('the sign-out somebody chose: owed before the wipe, kept by it, and the end-session carries the token', async () => {
    await passingSignIn();
    const s = session('alice');
    setVisitorSignOutHandler((account) => endVisitorSessionImpl(s.ctx, s.cb, account));

    await signOutByChoice();

    expect(wipeDeviceToFactory).toHaveBeenCalledTimes(1);
    expect(atWipe).toEqual([{ owed: true, token: ID_TOKEN }]);
    endSession();
    // Durable until MiConnect's return proves its leg.
    expect(localStorage.getItem(PASSING_LEAVE_KEY)).not.toBeNull();
    expect(localStorage.getItem('canari_oidc_id_token')).toBe(ID_TOKEN);
  });

  // EVERY CALLER OF `clearAuth` / `leaveSignedOut` THAT CAN END A PASSING ACCOUNT, enumerated
  // (review of #4438): IdentitySplitOverlay (`identity-split`), SettingsDangerZone
  // (`account-deleted`), the root layout's other-tab deletion (`clearAuthLocally`), a sign-out with no
  // passing ending registered (`signOutByChoice` -> `clearAuth`), PlatformGateOverlay and the PIN
  // gate's sign-out (`leaveSignedOut` after the chosen sign-out above), and the resets
  // (`visitor-ended`, `device-revoked`, below). The leave is owed at the root, so none can forget it.
  it.each([
    ['the identity-split notice', () => clearAuth('identity-split')],
    ['the account deletion in Settings', () => clearAuth('account-deleted')],
    ['the account deleted in another tab', () => clearAuthLocally()],
    ['a chosen sign-out with NO passing ending registered', () => signOutByChoice()],
  ])(
    '%s on a passing account owes the leave, and `leaveSignedOut` sends it',
    async (_case, end) => {
      await passingSignIn();

      await end();
      expect(localStorage.getItem(PASSING_LEAVE_KEY)).not.toBeNull();
      await leaveSignedOut();

      endSession();
    }
  );

  it('a LINGERING tab of the passing account, signing out after the next person signed in elsewhere, owes nothing', async () => {
    await passingSignIn();
    // The passing ending ran and its leave completed in another tab; then bob signed in there. This
    // tab still holds alice in memory, and is told of a deletion late.
    localStorage.setItem(SAVED_USER_KEY, 'bob');

    await clearAuthLocally();

    expect(localStorage.getItem(PASSING_LEAVE_KEY)).toBeNull();
    expect(leaveAfterPassingEnding()).toBe(false);
    expect(navigations).toEqual([]);
  });

  it('the same endings on an ORDINARY account owe nothing', async () => {
    await passingSignIn();
    forgetVisitorAccount('alice');

    await clearAuth('identity-split');

    expect(localStorage.getItem(PASSING_LEAVE_KEY)).toBeNull();
    expect(leaveAfterPassingEnding()).toBe(false);
    expect(navigations).toEqual([]);
  });

  it('the session found ended by a refresh (closed browser, deadline, replay): the same leave', async () => {
    await passingSignIn();
    refreshAnswer = expiredRefusal;
    const s = session('');

    await refresh().catch(() => {});
    await expect(s.settled()).resolves.toBe(true);
    expect(atWipe).toEqual([{ owed: true, token: ID_TOKEN }]);
    expect(navigations).toEqual([]);

    expect(leaveAfterPassingEnding()).toBe(true);
    endSession();
  });

  it("a PIN unlock meeting the dead session (sessionAuth's login catch forgets the user BEFORE onSessionExpired): the refresh's own verdict owed the leave first", async () => {
    await passingSignIn();
    refreshAnswer = expiredRefusal;
    const s = session('alice');

    // `loginImpl` -> `getToken` -> `refresh`: the 401 announces the verdict while the user is still
    // known (`notifySessionExpired`), and the reset it starts owes the leave.
    await refresh().catch(() => {});
    // Then the login's catch (sessionAuth.ts, `SessionExpiredError`): the user forgotten, then
    // `onSessionExpired` - which finds the logout already run.
    currentUserId.mockReturnValue(null);
    localStorage.removeItem(SAVED_USER_KEY);
    try {
      (s.cb.onSessionExpired as () => void)();
      await expect(s.settled()).resolves.toBe(true);
    } finally {
      currentUserId.mockReturnValue('alice');
    }

    expect(atWipe).toEqual([{ owed: true, token: ID_TOKEN }]);
    expect(leaveAfterPassingEnding()).toBe(true);
    endSession();
  });

  it('a device_revoked frame on the passing tab (reset as `revoked`): the same leave', async () => {
    await passingSignIn();
    refreshAnswer = revokedRefusal;
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await s.settled();
    expect(atWipe).toEqual([{ owed: true, token: ID_TOKEN }]);

    expect(leaveAfterPassingEnding()).toBe(true);
    endSession();
  });

  it('a binding refused at the gate (passing-device-fixed): the same leave', async () => {
    await passingSignIn();
    const s = session('alice');

    await resetRefusedDeviceImpl(s.ctx, s.cb, 'passing-device-fixed');
    expect(atWipe).toEqual([{ owed: true, token: ID_TOKEN }]);

    expect(leaveAfterPassingEnding()).toBe(true);
    endSession();
  });

  it('device-held-durably: the person asked for a passing sign-in, so the leave is owed and the refusal carried', async () => {
    await passingSignIn();
    const s = session('alice');

    await refuseDurablyHeldBindingImpl(s.ctx, s.cb);

    expect(wipeDeviceToFactory).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PASSING_NOTICE_KEY)).toBe('visitor-refused');
    expect(leaveAfterPassingEnding()).toBe(true);
    endSession();
    sessionStorage.removeItem(PASSING_NOTICE_KEY);
  });

  it("the expiry seam (`handleSessionExpired`'s exit): a passing ending leaves, and never ALSO goes to /login", async () => {
    await passingSignIn();
    refreshAnswer = expiredRefusal;
    const s = session('');
    await refresh().catch(() => {});
    await s.settled();
    const goToLogin = vi.fn();

    const exit = leaveEndedSession({
      leavePassing: () => leaveAfterPassingEnding(),
      goToLogin,
      log: vi.fn(),
    });

    expect(exit).toBe('passing-leave');
    expect(goToLogin).not.toHaveBeenCalled();
    endSession();
  });

  it('the expiry seam for an ORDINARY dead session: /login, nothing owed', async () => {
    refreshAnswer = expiredRefusal;
    const s = session('');
    await refresh().catch(() => {});
    await s.settled();
    const goToLogin = vi.fn();

    expect(
      leaveEndedSession({ leavePassing: () => leaveAfterPassingEnding(), goToLogin, log: vi.fn() })
    ).toBe('login');
    expect(goToLogin).toHaveBeenCalledTimes(1);
    expect(navigations).toEqual([]);
  });

  it('a TAB KILLED between the reset and the leave: the marker survives, and the next load leaves', async () => {
    await passingSignIn();
    refreshAnswer = expiredRefusal;
    const s = session('');
    await refresh().catch(() => {});
    await s.settled();
    // The tab dies here: nothing left this page. The next load of the site, anywhere:
    expect(leaveAfterPassingEnding(new URL('https://canari.example/chat'))).toBe(true);
    endSession();
  });

  it('an ORDINARY revoked device owes nothing: the wipe takes the token as before, no leave', async () => {
    await passingSignIn();
    forgetVisitorAccount('alice');
    refreshAnswer = revokedRefusal;
    const s = session();

    await answerDeviceRevokedFrame(s.ctx, s.cb, s.mls);
    await s.settled();

    expect(atWipe).toEqual([{ owed: false, token: ID_TOKEN }]);
    expect(localStorage.getItem('canari_oidc_id_token')).toBeNull();
    expect(leaveAfterPassingEnding()).toBe(false);
    expect(navigations).toEqual([]);
  });

  it('the id_token never reaches a log line, on any path', async () => {
    const lines: string[] = [];
    const capture = (...args: unknown[]) => lines.push(args.map(String).join(' '));
    vi.spyOn(console, 'log').mockImplementation(capture);
    vi.spyOn(console, 'warn').mockImplementation(capture);
    vi.spyOn(console, 'error').mockImplementation(capture);
    vi.spyOn(console, 'debug').mockImplementation(capture);
    vi.spyOn(console, 'info').mockImplementation(capture);
    await passingSignIn();
    const s = session('alice');
    setVisitorSignOutHandler((account) => endVisitorSessionImpl(s.ctx, s.cb, account));

    await signOutByChoice();
    leaveAfterPassingEnding(new URL(`https://canari.example/login?state=x`));

    const cbLines = (s.cb.log as ReturnType<typeof vi.fn>).mock.calls.flat().map(String);
    for (const line of [...lines, ...cbLines]) expect(line).not.toContain(ID_TOKEN);
    expect(lines.join('\n')).toContain('[VISITOR_LEAVE]');
  });
});
