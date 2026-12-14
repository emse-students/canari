// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSessionCallbacks, SessionContext } from './sessionTypes';

/**
 * D1 (2026-12-14 group-call readings): account A signs out, account B signs in on the SAME process
 * (no app restart, the login runs off the shell's mount), and answering a call then failed with
 * `CallServiceRetiredError` because the session still held A's call service.
 *
 * Replayed over the REAL composable and the REAL `CallService`: only the platform client is a
 * stand-in, and the login is reduced to the one line the defect is about - the session going live
 * (`ctx.setIsLoggedIn(true)`), where the call service of the signed-in account must be ensured.
 */

vi.mock('$lib/stores/user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/user')>()),
  currentUserId: () => 'user-a',
  clearUserLocally: vi.fn(),
}));

const made: Array<{ destroy: ReturnType<typeof vi.fn> }> = [];
vi.mock('$lib/mlsService', () => ({
  createMlsService: () => {
    const client = {
      pauseSocket: vi.fn(),
      isWsOpen: () => false,
      destroy: vi.fn(),
      onWelcomeDelivered: vi.fn(),
      isDistributionGroup: vi.fn(() => true),
    };
    made.push(client);
    return client;
  },
}));

let live = false;
vi.mock('./sessionAuth', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sessionAuth')>();
  return {
    ...real,
    endSessionImpl: (ctx: SessionContext, cb: ChatSessionCallbacks) =>
      real.endSessionImpl(
        {
          ...ctx,
          isLoggedIn: () => live,
          setIsLoggedIn: (v: boolean) => {
            live = v;
            ctx.setIsLoggedIn(v);
          },
        },
        cb
      ),
    // The login, reduced to the moment the session goes live for the account in `ctx.getUserId()`.
    loginImpl: async (ctx: SessionContext) => {
      live = true;
      ctx.setIsLoggedIn(true);
    },
  };
});

const { clearAuth, setSignOutHandler } = await import('$lib/stores/auth');
const { useChatSession } = await import('../useChatSession.svelte');
const { CallService } = await import('$lib/services/CallService');
const {
  setPendingCallAccept,
  setPendingCallAcceptHandler,
  hasPendingCallAccept,
  clearPendingCallAccept,
} = await import('$lib/stores/pendingCallAccept');

/** What `CallService.acceptCall` and the hangup read first: the client, or the typed refusal. */
const readClient = (service: unknown) => (service as { mlsService: unknown }).mlsService;

afterEach(() => {
  setSignOutHandler(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a call is answered after an account switch in the same process', () => {
  it("answers on B's service, never on A's retired one", async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    made.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 200 }))
    );
    const session = useChatSession();
    const cb = {
      log: vi.fn(),
      conversations: new Map(),
      invalidateRestores: vi.fn(),
      forgetUnconfirmedSalonDraws: vi.fn(),
      setSelectedContact: vi.fn(),
    } as unknown as ChatSessionCallbacks;
    setSignOutHandler(() => session.endSession(cb));

    // A is signed in: the shell built the service, and A's first read bound it to A.
    session.userId = 'user-a';
    session.initServices(() => {});
    live = true;
    const serviceA = session.callService;
    expect(readClient(serviceA)).toBe(made[0]);

    // A signs out; B signs in. The shell does NOT run `initServices` again (the login is off its
    // mount, and its user-id effect skips the login routes): only the session going live does.
    await clearAuth('chosen');
    session.userId = 'user-b';
    await session.login(cb);

    expect(session.callService).not.toBe(serviceA);
    expect(() => readClient(serviceA)).toThrow(/retired/);
    expect(readClient(session.callService)).toBe(session.ensureMls());
    expect(session.ensureMls()).toBe(made[1]);
  });

  it("drops A's parked native answer instead of replaying it on B's service", async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    made.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 200 }))
    );
    const session = useChatSession();
    const cb = {
      log: vi.fn(),
      conversations: new Map(),
      invalidateRestores: vi.fn(),
      forgetUnconfirmedSalonDraws: vi.fn(),
      setSelectedContact: vi.fn(),
    } as unknown as ChatSessionCallbacks;
    setSignOutHandler(() => session.endSession(cb));

    session.userId = 'user-a';
    session.initServices(() => {});
    live = true;
    readClient(session.callService);

    // A's ring was answered on the native surface while no handler listened: the intent is parked.
    setPendingCallAcceptHandler(null);
    setPendingCallAccept({
      groupId: 'g1',
      callId: 'call-a',
      hasVideo: false,
      callerId: null,
      acceptedAt: Date.now(),
    });
    expect(hasPendingCallAccept('call-a')).toBe(true);

    const replayed = vi
      .spyOn(CallService.prototype, 'answerFromSystemSurface')
      .mockImplementation(() => {});

    await clearAuth('chosen');
    session.userId = 'user-b';
    await session.login(cb);

    // The new service's handler registration would hand a held intent to B's service: it must not.
    expect(replayed).not.toHaveBeenCalled();
    expect(hasPendingCallAccept('call-a')).toBe(false);
    clearPendingCallAccept('test cleanup');
  });
});
