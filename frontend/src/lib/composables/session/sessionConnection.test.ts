/**
 * The pause/resume pair, and the reconnect ladder that must never end.
 *
 * These pin the shape of two defects. On hardware 2026-08-10: a phone parked on /chat with the
 * "En attente de connexion" banner up for ~20 minutes, making ZERO reconnect attempts while HTTP
 * kept working, then reconnecting 330 ms after a network change - `pauseConnection` disarmed the
 * watchdogs and nothing re-armed them.
 *
 * On production tabs 2026-08-14 (WP-RECONNECT-1): the same silence, from the other cause. The
 * ladder stopped after 20 attempts and latched a circuit whose only two release events - foreground
 * and `online` - a visible desktop tab on an unchanged network cannot emit. Measured: seven-hour-old
 * pages, the watchdog firing every 60 s, zero attempts, zero sockets. So the test below is now the
 * MIRROR of the one it replaces: the ladder is asserted to keep climbing past any count.
 */
const startSyncWatchdogImpl = vi.hoisted(() => vi.fn());
const openGatewayConnection = vi.hoisted(() => vi.fn());
const syncConnectionAfterWsOpen = vi.hoisted(() => vi.fn(async () => {}));
const discoverMissingGroups = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('./sessionWatchdogs', () => ({ startSyncWatchdogImpl }));
const order = vi.hoisted(() => [] as string[]);
const endSessionStatePersister = vi.hoisted(() =>
  vi.fn(async (finalCheckpoint: boolean) => {
    order.push(`persister ended (final checkpoint: ${finalCheckpoint})`);
  })
);
vi.mock('./sessionStatePersisterEnd', () => ({ endSessionStatePersister }));
vi.mock('$lib/utils/graine/salonSendGate', () => ({
  resetSalonSendGate: () => order.push('salon send gate reset'),
}));
vi.mock('$lib/navigation/gotoLoginAfterExpiry', () => ({ gotoLoginAfterExpiry: vi.fn() }));
vi.mock('./sessionAuth', () => ({
  makeRecoveryDeps: vi.fn(() => ({})),
  processDeviceInvitationsLocally: vi.fn(),
}));
vi.mock('$lib/utils/chat/connection', () => ({
  openGatewayConnection,
  syncConnectionAfterWsOpen,
  getIsTabLeader: () => true,
}));
vi.mock('$lib/utils/chat/actions', () => ({ discoverMissingGroups }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ appendLog: vi.fn() }));
const sessionLogLines = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/sessionLog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/sessionLog')>()),
  appendLog: sessionLogLines,
}));

const {
  attemptReconnectImpl,
  pauseConnectionImpl,
  resumeConnectionImpl,
  scheduleReconnectImpl,
  stopConnectionForSuspensionImpl,
} = await import('./sessionConnection');
const { AccountSuspendedError } = await import('$lib/stores/authErrors');
const suspensionStore = await import('$lib/stores/accountSuspension');
const { SessionExpiredError } = await import('$lib/stores/auth');
import type { SessionContext, ChatSessionCallbacks } from './sessionTypes';

/** Minimal SessionContext covering only what these three functions read or write. */
function makeCtx(over: { connected?: boolean } = {}) {
  const state = {
    loggedIn: true,
    wsConnected: over.connected ?? false,
    reconnecting: false,
    paused: false,
    attempts: 0,
  };
  const timers: Record<string, unknown> = {
    reconnect: null,
    health: null,
    syncWatchdog: null,
    connectionWatchdog: null,
  };
  // ONE instance, so a test can ask what the pause did to the socket.
  const mls = { sendDisconnect: vi.fn(), pauseSocket: vi.fn(), isWsOpen: () => false };
  return {
    state,
    timers,
    mls,
    ctx: {
      isLoggedIn: () => state.loggedIn,
      isWsConnected: () => state.wsConnected,
      setIsWsConnected: (v: boolean) => {
        state.wsConnected = v;
      },
      isReconnecting: () => state.reconnecting,
      setIsReconnecting: (v: boolean) => {
        state.reconnecting = v;
      },
      isConnectionPaused: () => state.paused,
      setConnectionPaused: (v: boolean) => {
        state.paused = v;
      },
      getReconnectAttempts: () => state.attempts,
      setReconnectAttempts: (v: number) => {
        state.attempts = v;
      },
      timers,
      getStorage: () => undefined,
      // THE FIXTURE HAS TO BE COMPLETE ENOUGH FOR attemptReconnect TO REACH THE GATEWAY CALL.
      // Without these, it threw a TypeError on `ctx.getUserId()`, the catch classified it as a
      // transport failure and scheduled a rung - so every test here measured a ladder driven by its
      // own fixture's incompleteness rather than by the connection outcome it was mocking.
      getUserId: () => 'someone',
      getDeviceKey: () => 'device-key',
      connectionRecoveryTimers: new Map(),
      ensureMls: () => mls,
      RECONNECT_DELAYS: [1000, 2000, 4000],
    } as unknown as SessionContext,
  };
}

const makeCb = () =>
  ({
    log: vi.fn(),
    conversations: new Map(),
    invalidateRestores: vi.fn(),
    saveConversation: vi.fn(),
  }) as unknown as ChatSessionCallbacks;

describe('the pause/resume pair', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    openGatewayConnection.mockResolvedValue(true);
  });
  afterEach(() => vi.useRealTimers());

  it('re-arms the watchdogs that pausing stopped', async () => {
    const { ctx, timers } = makeCtx();
    const cb = makeCb();

    // Arm, then background: this is the transition that used to be one-way.
    startSyncWatchdogImpl.mockImplementation(() => {
      timers.syncWatchdog = 1;
    });
    startSyncWatchdogImpl(ctx, cb);
    timers.connectionWatchdog = 1;

    pauseConnectionImpl(ctx);
    expect(timers.connectionWatchdog).toBeNull();
    expect(timers.syncWatchdog).toBeNull();

    await resumeConnectionImpl(ctx, cb);
    expect(timers.connectionWatchdog).not.toBeNull();
    expect(startSyncWatchdogImpl).toHaveBeenCalledTimes(2);
  });

  // MEASURED ON A Mi 9T, 2026-10-01: the pause sent `disconnect` and KEPT the socket, the gateway
  // stopped reading it, and 32 s later the zombie watchdog reported a disconnection that the ladder
  // answered by reconnecting a backgrounded app - which pulled a row a shade reply had just answered.
  it('releases the socket on pause and refuses every reconnect until the foreground', async () => {
    const { ctx, mls } = makeCtx({ connected: true });
    const cb = makeCb();

    pauseConnectionImpl(ctx);
    expect(mls.pauseSocket).toHaveBeenCalledTimes(1);

    // What the zombie watchdog, an `online` event or the service's own hook would now ask for.
    scheduleReconnectImpl(ctx, cb);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(openGatewayConnection).not.toHaveBeenCalled();
    expect(cb.log).toHaveBeenCalledWith(expect.stringContaining('connection is paused'));

    // The foreground is the one fact the pause was waiting for.
    await resumeConnectionImpl(ctx, cb);
    expect(openGatewayConnection).toHaveBeenCalledTimes(1);
  });

  // REVIEW OF #4249: a leave, a return superseded before it lifted the pause, a leave again - the
  // second leave said `connection paused` a second time, as if something had been running.
  it('a second pause while still paused is said as such and stops nothing twice', () => {
    const { ctx, mls } = makeCtx({ connected: true });
    sessionLogLines.mockClear();

    pauseConnectionImpl(ctx);
    pauseConnectionImpl(ctx);

    expect(mls.pauseSocket).toHaveBeenCalledTimes(1);
    const lines = sessionLogLines.mock.calls.map(([line]) => line);
    expect(
      lines.filter((l) => l === '[LIFECYCLE] App in background - connection paused.')
    ).toHaveLength(1);
    expect(lines).toContain(
      '[LIFECYCLE] App in background again - the connection is still paused.'
    );
  });

  it('re-arms even when the socket survived the background, since pausing disarmed it anyway', async () => {
    const { ctx, timers } = makeCtx({ connected: true });
    const cb = makeCb();

    pauseConnectionImpl(ctx);
    // pauseConnection clears the flag itself; the app may reconnect underneath before we resume.
    ctx.setIsWsConnected(true);

    await resumeConnectionImpl(ctx, cb);
    expect(timers.connectionWatchdog).not.toBeNull();
    expect(startSyncWatchdogImpl).toHaveBeenCalled();
    // Already connected - no reason to open a second socket.
    expect(openGatewayConnection).not.toHaveBeenCalled();
  });

  it('climbs for ever on its own, with no lifecycle event and no watchdog', async () => {
    const { ctx, state, timers } = makeCtx();
    const cb = makeCb();
    openGatewayConnection.mockResolvedValue(false);

    // ONE push, then the real clock. Nothing in this test emits `online`, a foreground transition,
    // or a watchdog tick - so every rung after the first was armed by the ladder itself. That is the
    // half that never worked: both in-function reschedules ran while `isReconnecting` was still
    // true and were dropped in silence, which is why the 60 s watchdog was the true retry driver.
    scheduleReconnectImpl(ctx, cb);
    for (let i = 0; i < 40; i++) await vi.advanceTimersByTimeAsync(30_000);

    // Far past the 20 attempts at which the circuit used to latch shut for ever.
    expect(state.attempts).toBeGreaterThan(20);
    expect(openGatewayConnection.mock.calls.length).toBeGreaterThan(20);
    expect(timers.reconnect).not.toBeNull();

    // Unbounded in COUNT must still be bounded in RATE, and exactly one rung may be armed at a
    // time: a ladder that leaked a timer per attempt would turn "never gives up" into a storm.
    expect(vi.getTimerCount()).toBe(1);
  });

  it('resets the ladder to its first rung on resume, and clears the rung already armed', async () => {
    const { ctx, state, timers } = makeCtx();
    const cb = makeCb();

    // A client deep in the backoff, waiting out its 30 s cap.
    state.attempts = 42;
    scheduleReconnectImpl(ctx, cb);
    expect(timers.reconnect).not.toBeNull();

    await resumeConnectionImpl(ctx, cb);
    // Back to the first rung, so real evidence that the outage ended is acted on now rather than
    // up to 30 s later - which is all these two events buy, now that recovery no longer needs them.
    expect(state.attempts).toBe(0);
    // And the armed rung is CLEARED rather than orphaned: merely dropping the reference left it
    // running, and it later orphaned the rung scheduled in the meantime - two ladders in parallel.
    expect(timers.reconnect).toBeNull();
  });

  // THE SILENCES, PINNED AS OUTPUT (WP-RECONNECT-2). A capture on 2026-08-14 held 98 seconds between
  // a socket close and the first retry with not one line inside it, and the record could not say
  // which of three mechanisms owned that interval. Each of these two branches is CORRECT to drop the
  // work it drops - something else already owns the next attempt - so what is asserted here is that
  // it says so. A branch that returns in silence is a branch that cannot be diagnosed from a log.
  it('says which owner already has the next attempt when it drops a reconnect request', () => {
    const { ctx, state, timers } = makeCtx();
    const cb = makeCb();

    // Owner one: a rung is armed. The close event arriving now must not silently vanish.
    scheduleReconnectImpl(ctx, cb);
    expect(timers.reconnect).not.toBeNull();
    scheduleReconnectImpl(ctx, cb);
    expect(cb.log).toHaveBeenCalledWith(expect.stringContaining('a retry is already armed'));

    // Owner two: an attempt is in flight, which is a different fault with a different fix.
    vi.mocked(cb.log).mockClear();
    state.reconnecting = true;
    scheduleReconnectImpl(ctx, cb);
    expect(cb.log).toHaveBeenCalledWith(expect.stringContaining('an attempt is already running'));
  });

  it('names both the flag and the socket when a resume declines to reconnect', async () => {
    const { ctx } = makeCtx({ connected: true });
    const cb = makeCb();

    // The fixture's socket reports CLOSED while the flag says connected - the exact disagreement
    // that lets a resume decline to reconnect over a link that is already dead. Whether it happens
    // in production is a measurement; that the log would show it is what this pins.
    await resumeConnectionImpl(ctx, cb);
    expect(cb.log).toHaveBeenCalledWith(
      expect.stringContaining('already connected (flag=true, socket=false)')
    );
  });

  it('stays out of the way when logged out', async () => {
    const { ctx, state, timers } = makeCtx();
    state.loggedIn = false;
    await resumeConnectionImpl(ctx, makeCb());
    expect(timers.connectionWatchdog).toBeNull();
    expect(startSyncWatchdogImpl).not.toHaveBeenCalled();
  });
});

describe('the foreground line', () => {
  it('carries what the resume waited for, so one resume still prints one line', async () => {
    const { ctx } = makeCtx({ connected: true });
    sessionLogLines.mockClear();
    await resumeConnectionImpl(ctx, makeCb(), 'resume prepared in 540 ms: reload 40 ms');
    const lines = sessionLogLines.mock.calls.map((c) => String(c[0]));
    const foreground = lines.filter((l) => l.includes('[LIFECYCLE] App in foreground'));
    expect(foreground).toHaveLength(1);
    expect(foreground[0]).toContain('(resume prepared in 540 ms: reload 40 ms)');
  });

  it('prints the plain line when the caller had nothing to wait for', async () => {
    const { ctx } = makeCtx({ connected: true });
    sessionLogLines.mockClear();
    await resumeConnectionImpl(ctx, makeCb());
    const line = sessionLogLines.mock.calls
      .map((c) => String(c[0]))
      .find((l) => l.includes('App in foreground'));
    expect(line).toBe('[LIFECYCLE] App in foreground - re-arming watchdogs and reconnecting...');
  });
});

describe('an expired session (review of #4053)', () => {
  it('ends its state persister, final checkpoint included, BEFORE the session flag falls', async () => {
    const { ctx, state } = makeCtx();
    order.length = 0;
    (ctx as unknown as { setIsLoggedIn: (v: boolean) => void }).setIsLoggedIn = (v) => {
      state.loggedIn = v;
      order.push(`logged in: ${v}`);
    };
    openGatewayConnection.mockRejectedValueOnce(new SessionExpiredError());
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await attemptReconnectImpl(ctx, makeCb());

    // The flag falling is what lets the lead go (`leadPublisher`): the persister - and the lead hold
    // its final write takes - must already be there, and no checkpoint of this client lands after.
    // And a send parked on a salon of this session is refused, so a follower's delegated seal ends.
    expect(order).toEqual([
      'persister ended (final checkpoint: true)',
      'salon send gate reset',
      'logged in: false',
    ]);
  });
});

describe('an expired session and the boot phase (local-ready design 2.2)', () => {
  it('clears the map and retires the restore generation ITSELF, right after the flag falls', async () => {
    const { ctx, state } = makeCtx();
    order.length = 0;
    (ctx as unknown as { setIsLoggedIn: (v: boolean) => void }).setIsLoggedIn = (v) => {
      state.loggedIn = v;
      order.push(`logged in: ${v}`);
    };
    const cb = makeCb();
    cb.conversations.set('row', { id: 'row' } as never);
    const clear = cb.conversations.clear.bind(cb.conversations);
    cb.conversations.clear = () => {
      order.push('map cleared');
      clear();
    };
    (cb.invalidateRestores as ReturnType<typeof vi.fn>).mockImplementation(() =>
      order.push('generation retired')
    );
    openGatewayConnection.mockRejectedValueOnce(new SessionExpiredError());
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await attemptReconnectImpl(ctx, cb);

    // The sign-out that follows finds no live session and no login in flight, so it does neither.
    expect(order.slice(-3)).toEqual(['logged in: false', 'map cleared', 'generation retired']);
    expect(cb.conversations.size).toBe(0);
  });
});

describe('a suspended account (docs/wiki/services/account-suspension.md)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    suspensionStore.clearAccountSuspension();
    openGatewayConnection.mockResolvedValue(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    suspensionStore.clearAccountSuspension();
  });

  it('closes the socket and every timer the moment the suspension is noted', () => {
    const { ctx, mls, timers } = makeCtx({ connected: true });
    timers.reconnect = setTimeout(() => {}, 1000);
    timers.connectionWatchdog = setInterval(() => {}, 1000);
    const off = suspensionStore.onAccountSuspended(() => stopConnectionForSuspensionImpl(ctx));

    suspensionStore.noteAccountSuspended();

    expect(mls.pauseSocket).toHaveBeenCalledTimes(1);
    expect(timers.reconnect).toBeNull();
    expect(timers.connectionWatchdog).toBeNull();
    off();
  });

  it('refuses every reconnect request, from the ladder, the watchdog and the foreground alike', async () => {
    const { ctx } = makeCtx();
    const cb = makeCb();
    suspensionStore.noteAccountSuspended();

    scheduleReconnectImpl(ctx, cb);
    await resumeConnectionImpl(ctx, cb);
    await attemptReconnectImpl(ctx, cb);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(openGatewayConnection).not.toHaveBeenCalled();
  });

  it('stops the ladder by TYPE when a connect is answered as suspended: no rung, no log-out, no redirect', async () => {
    const { ctx, state } = makeCtx();
    const cb = makeCb();
    openGatewayConnection.mockRejectedValueOnce(new AccountSuspendedError());
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    await attemptReconnectImpl(ctx, cb);
    await vi.advanceTimersByTimeAsync(120_000);

    expect(openGatewayConnection).toHaveBeenCalledTimes(1);
    expect(state.loggedIn).toBe(true);
    expect(state.reconnecting).toBe(false);
    expect(cb.log).toHaveBeenCalledWith(expect.stringContaining('suspended'));
  });
});
