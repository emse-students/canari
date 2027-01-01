// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));

const performPinChange = vi.fn();
/** Whether this tab is the account's leader - the only one that may move the device key. */
let leader = true;
vi.mock('$lib/utils/chat/pinChange', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/pinChange')>()),
  performPinChange: (...args: unknown[]) => performPinChange(...args),
  thisTabMayChangeDeviceKey: () => leader,
}));
const holdResealOwed = vi.fn();
const releaseResealOwed = vi.fn();
vi.mock('$lib/utils/resealOwedLock', () => ({
  holdResealOwed: (userId: string) => holdResealOwed(userId),
  releaseResealOwed: (userId: string) => releaseResealOwed(userId),
  resealOwedElsewhere: async () => false,
}));
// The derivations, by name: the decisions under test are which key moves where, not PBKDF2.
vi.mock('$lib/crypto/deviceKey', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/crypto/deviceKey')>()),
  deriveDeviceKeyB64: async (_u: string, pin: string, salt: string) => `key(${pin},${salt})`,
}));
vi.mock('$lib/utils/chat/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/auth')>()),
  computePinVerifier: async (_u: string, pin: string, salt: string) => `verifier(${pin},${salt})`,
}));
const endIntoKeyRecovery = vi.fn();
vi.mock('$lib/db/deviceKeyGate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/db/deviceKeyGate')>()),
  endIntoKeyRecovery: (reason: string) => endIntoKeyRecovery(reason),
}));

const pinServerRequest = vi.fn();
vi.mock('./pinServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pinServer')>()),
  pinServerRequest: (args: unknown) => pinServerRequest(args),
}));
vi.mock('$lib/stores/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/stores/auth')>()),
  getToken: async () => 'token',
}));

import { m } from '$lib/paraglide/messages';
import { notePinSaltSealedUnder } from '$lib/utils/pinSaltSealedUnder';
import { pinSaltFingerprint } from './pinReset';
import { KeyChangeInterruptedError, KeyChangeSupersededError } from '$lib/utils/chat/pinChange';
import type { SessionContext } from './sessionTypes';
import {
  leadHoldsInFlight,
  onLeadHoldsReleased,
  resetLeadHoldsForTests,
} from '$lib/mls-client/leadHolds';
import {
  changePinImpl,
  endSessionImpl,
  pinResetElsewhereSuspectedImpl,
  resealAfterResetElsewhereImpl,
  resealOldKeyFor,
  runResealKeyChange,
} from './sessionAuth';

/**
 * AN INTERRUPTED RE-SEAL NEVER ENDS THE SESSION (review of #4381, principle 2). After a PIN reset
 * elsewhere no PIN derives the old key: ending the session into the old-PIN recovery, as the PIN
 * change does, would lose every store not yet moved. So the session runs on, the old key is held in
 * memory, the re-seal is asked again, and the retry moves from that held key even once the session
 * key is the new one.
 */
function fakeCtx(): SessionContext & { key: string } {
  const ctx = {
    key: 'OLD',
    getUserId: () => 'user-1',
    isLoggedIn: () => true,
    isLocalReady: () => false,
    getDeviceKey: () => ctx.key,
    setDeviceKey: (k: string) => {
      ctx.key = k;
    },
    ensureMls: () => ({}),
    getHistoryBaseUrl: () => 'https://h.test',
    retireMls: async () => {},
  };
  return ctx as unknown as SessionContext & { key: string };
}

/** Ends a session, which drops any held re-seal key: no test leaks one into the next. */
function endSession(): void {
  endSessionImpl(
    {
      ...fakeCtx(),
      isLoggedIn: () => false,
      isLocalReady: () => false,
    } as unknown as SessionContext,
    { log: vi.fn() } as never
  );
}

const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function stubLocalStorage(): void {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  });
}

afterEach(() => {
  endSession();
  leader = true;
});

describe('runResealKeyChange - the re-seal ending', () => {
  beforeEach(() => {
    performPinChange.mockReset();
    endIntoKeyRecovery.mockReset();
  });

  it('an interruption that moved data keeps the session and the old key, and the retry uses it', async () => {
    const ctx = fakeCtx();
    const log = vi.fn();
    // The move got past the session key (the MLS step is after it), then stopped.
    performPinChange.mockImplementationOnce(async (opts: { setDeviceKey: (k: string) => void }) => {
      opts.setDeviceKey('NEW');
      throw new KeyChangeInterruptedError('mls', true, new Error('cut'));
    });
    await expect(runResealKeyChange(ctx, log, 'OLD', 'NEW')).rejects.toThrow(
      m.auth_pin_reseal_interrupted()
    );
    expect(endIntoKeyRecovery).not.toHaveBeenCalled();
    // Other tabs are told a re-seal is owed here, so none offers the restart over these stores.
    expect(holdResealOwed).toHaveBeenCalledWith('user-1');
    expect(ctx.getDeviceKey()).toBe('NEW');
    // The retry moves from the HELD old key, not the session's (already new) one.
    expect(resealOldKeyFor(ctx)).toBe('OLD');
    // And the reconnect check asks for it again without a network question.
    expect(await pinResetElsewhereSuspectedImpl(ctx, log)).toBe(true);

    performPinChange.mockResolvedValueOnce(undefined);
    await runResealKeyChange(ctx, log, resealOldKeyFor(ctx), 'NEW');
    expect(performPinChange).toHaveBeenLastCalledWith(expect.anything(), 'OLD', 'NEW');
    // Finished: the held key is gone, the session's is the reference again, the marker withdrawn.
    expect(resealOldKeyFor(ctx)).toBe('NEW');
    expect(releaseResealOwed).toHaveBeenCalledWith('user-1');
  });

  it('publishes the marker BEFORE the move and keeps it for the whole move', async () => {
    const ctx = fakeCtx();
    holdResealOwed.mockClear();
    releaseResealOwed.mockClear();
    performPinChange.mockImplementationOnce(async () => {
      // Inside the move: a sibling queued behind the device-key lock already finds the marker.
      expect(holdResealOwed).toHaveBeenCalledWith('user-1');
      expect(releaseResealOwed).not.toHaveBeenCalled();
    });
    await runResealKeyChange(ctx, vi.fn(), 'OLD', 'NEW');
    expect(releaseResealOwed).toHaveBeenCalledWith('user-1');
  });

  it('an unexpected throw keeps the held key AND the marker - they live and go together', async () => {
    const ctx = fakeCtx();
    releaseResealOwed.mockClear();
    performPinChange.mockRejectedValueOnce(new Error('untyped'));
    await expect(runResealKeyChange(ctx, vi.fn(), 'OLD', 'NEW')).rejects.toThrow('untyped');
    expect(resealOldKeyFor(ctx)).toBe('OLD');
    expect(releaseResealOwed).not.toHaveBeenCalled();
  });

  it('an interruption that moved nothing runs on and drops the held key', async () => {
    const ctx = fakeCtx();
    performPinChange.mockRejectedValueOnce(
      new KeyChangeInterruptedError('vault', false, new Error('refused'))
    );
    await expect(runResealKeyChange(ctx, vi.fn(), 'OLD', 'NEW')).rejects.toThrow(
      m.auth_pin_reseal_not_applied()
    );
    expect(endIntoKeyRecovery).not.toHaveBeenCalled();
    expect(resealOldKeyFor(ctx)).toBe('OLD');
  });

  it('no message of the re-seal mentions the old PIN', () => {
    for (const text of [
      m.auth_pin_reseal_interrupted(),
      m.auth_pin_reseal_not_applied(),
      m.auth_pin_reseal_superseded(),
    ]) {
      expect(text.toLowerCase()).not.toContain('ancien');
      expect(text.toLowerCase()).not.toContain('old pin');
    }
  });

  it('only another realm moving the key first ends this tab - nothing moved here', async () => {
    const ctx = fakeCtx();
    performPinChange.mockRejectedValueOnce(new KeyChangeSupersededError());
    await expect(runResealKeyChange(ctx, vi.fn(), 'OLD', 'NEW')).rejects.toThrow(
      m.auth_pin_reseal_superseded()
    );
    expect(endIntoKeyRecovery).toHaveBeenCalledTimes(1);
  });

  it('the session ending drops the held key - no key outlives it in memory', async () => {
    const ctx = fakeCtx();
    // The second argument is `keystoreMoved`, a different fact: `dataMoved` is read from the STAGE,
    // and `stores` is a stage that moved data.
    performPinChange.mockRejectedValueOnce(
      new KeyChangeInterruptedError('stores', false, new Error('cut'))
    );
    await expect(runResealKeyChange(ctx, vi.fn(), 'OLD', 'NEW')).rejects.toThrow();
    ctx.setDeviceKey('NEW');
    expect(resealOldKeyFor(ctx)).toBe('OLD');
    endSession();
    expect(resealOldKeyFor(ctx)).toBe('NEW');
  });
});

describe('resealAfterResetElsewhereImpl - a retry over stores partly under each key', () => {
  beforeEach(() => {
    performPinChange.mockReset();
    pinServerRequest.mockReset();
    stubLocalStorage();
  });

  it('moves from the HELD old key when the session key is already the new one', async () => {
    const ctx = fakeCtx();
    const newKey = 'key(1234,new-salt)';
    // First attempt: the stores moved and the session adopted the new key, then the MLS step stopped.
    performPinChange.mockImplementationOnce(async (opts: { setDeviceKey: (k: string) => void }) => {
      opts.setDeviceKey(newKey);
      throw new KeyChangeInterruptedError('mls', true, new Error('cut'));
    });
    await expect(runResealKeyChange(ctx, vi.fn(), 'OLD', newKey)).rejects.toThrow();
    expect(ctx.getDeviceKey()).toBe(newKey);

    // The retry through the whole flow: proven with the server, then the move from the held key.
    const route = (r: string) => (c: unknown[]) => (c[0] as { route: string }).route === r;
    pinServerRequest.mockImplementation(async (args: { route: string }) =>
      args.route === 'pin-status'
        ? answer({ registered: true })
        : args.route === 'pin-salt'
          ? answer({ salt: 'new-salt' })
          : answer({ status: 'ok' })
    );
    performPinChange.mockResolvedValueOnce(undefined);
    expect(await resealAfterResetElsewhereImpl(ctx, vi.fn(), '1234')).toBe('resealed');
    expect(performPinChange).toHaveBeenLastCalledWith(expect.anything(), 'OLD', newKey);
    expect(pinServerRequest.mock.calls.filter(route('pin-check'))).toHaveLength(1);
    expect(resealOldKeyFor(ctx)).toBe(newKey);
  });
});

describe('pinResetElsewhereSuspectedImpl - the check a reconnect and a return to the screen make', () => {
  const ctxWithRecord = (): SessionContext => fakeCtx();

  beforeEach(() => {
    pinServerRequest.mockReset();
    stubLocalStorage();
  });

  it('a follower tab asks the server nothing and logs nothing', async () => {
    leader = false;
    notePinSaltSealedUnder(localStorage, 'user-1', 'fp');
    const log = vi.fn();
    expect(await pinResetElsewhereSuspectedImpl(ctxWithRecord(), log)).toBe(false);
    expect(pinServerRequest).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('asks pin-status BEFORE the salt - reading the salt of an account with no PIN mints one', async () => {
    notePinSaltSealedUnder(localStorage, 'user-1', await pinSaltFingerprint('old-salt'));
    pinServerRequest.mockResolvedValueOnce(answer({ registered: false }));
    expect(await pinResetElsewhereSuspectedImpl(ctxWithRecord(), vi.fn())).toBe(false);
    expect(pinServerRequest).toHaveBeenCalledTimes(1);
    expect(pinServerRequest.mock.calls[0][0]).toMatchObject({ route: 'pin-status' });
  });

  it('another salt than the recorded one is a reset elsewhere; the same one is not', async () => {
    notePinSaltSealedUnder(localStorage, 'user-1', await pinSaltFingerprint('old-salt'));
    pinServerRequest
      .mockResolvedValueOnce(answer({ registered: true }))
      .mockResolvedValueOnce(answer({ salt: 'new-salt' }));
    expect(await pinResetElsewhereSuspectedImpl(ctxWithRecord(), vi.fn())).toBe(true);
    expect(pinServerRequest.mock.calls.map((c) => (c[0] as { route: string }).route)).toEqual([
      'pin-status',
      'pin-salt',
    ]);

    pinServerRequest
      .mockResolvedValueOnce(answer({ registered: true }))
      .mockResolvedValueOnce(answer({ salt: 'old-salt' }));
    expect(await pinResetElsewhereSuspectedImpl(ctxWithRecord(), vi.fn())).toBe(false);
  });

  it('decides nothing without a record, and nothing on a failed answer', async () => {
    expect(await pinResetElsewhereSuspectedImpl(ctxWithRecord(), vi.fn())).toBe(false);
    expect(pinServerRequest).not.toHaveBeenCalled();

    notePinSaltSealedUnder(localStorage, 'user-1', 'fp');
    pinServerRequest.mockResolvedValueOnce(new Response('', { status: 502 }));
    expect(await pinResetElsewhereSuspectedImpl(ctxWithRecord(), vi.fn())).toBe(false);
  });
});

describe('changePinImpl - a takeover in the late window waits for the change', () => {
  beforeEach(() => {
    performPinChange.mockReset();
    pinServerRequest.mockReset();
    resetLeadHoldsForTests();
    stubLocalStorage();
  });
  afterEach(() => resetLeadHoldsForTests());

  it('holds the lead from the second leadership check to the end, so a hand-over is answered after', async () => {
    let takeoverAnswered = 0;
    let heldAtServer = false;
    let heldAtReseal = false;
    let answeredBeforeReseal = true;
    pinServerRequest.mockImplementation(async (args: { route: string }) => {
      if (args.route === 'pin-salt') return answer({ salt: 'salt' });
      // The takeover arrives HERE, after the leadership check and with the verifier about to rotate:
      // exactly what `answerHandover` does - ask for the holds, answer when they are released.
      heldAtServer = leadHoldsInFlight() > 0;
      if (heldAtServer) onLeadHoldsReleased(() => void takeoverAnswered++);
      return answer({ status: 'ok' });
    });
    performPinChange.mockImplementationOnce(async () => {
      heldAtReseal = leadHoldsInFlight() > 0;
      answeredBeforeReseal = takeoverAnswered > 0;
    });

    await changePinImpl(fakeCtx(), vi.fn(), '1234', '5678');

    expect(heldAtServer).toBe(true);
    expect(heldAtReseal).toBe(true);
    expect(answeredBeforeReseal).toBe(false);
    expect(performPinChange).toHaveBeenCalledTimes(1);
    expect(leadHoldsInFlight()).toBe(0);
    expect(takeoverAnswered).toBe(1);
  });

  it('releases the lead when the change fails, so the takeover is not stuck behind it', async () => {
    pinServerRequest.mockImplementation(async (args: { route: string }) =>
      args.route === 'pin-salt' ? answer({ salt: 'salt' }) : new Response('{}', { status: 403 })
    );
    await expect(changePinImpl(fakeCtx(), vi.fn(), '1234', '5678')).rejects.toThrow();
    expect(leadHoldsInFlight()).toBe(0);
  });
});
