// Break the app-wide import cycle (auth store -> composables -> mlsService -> subclasses ->
// BaseMlsService) that otherwise loads the concrete services before BaseMlsService is defined.
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));

const performPinChange = vi.fn();
vi.mock('$lib/utils/chat/pinChange', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/chat/pinChange')>()),
  performPinChange: (...args: unknown[]) => performPinChange(...args),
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
  endSessionImpl,
  pinResetElsewhereSuspectedImpl,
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
    getDeviceKey: () => ctx.key,
    setDeviceKey: (k: string) => {
      ctx.key = k;
    },
    ensureMls: () => ({}),
  };
  return ctx as unknown as SessionContext & { key: string };
}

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
    expect(ctx.getDeviceKey()).toBe('NEW');
    // The retry moves from the HELD old key, not the session's (already new) one.
    expect(resealOldKeyFor(ctx)).toBe('OLD');
    // And the reconnect check asks for it again without a network question.
    expect(await pinResetElsewhereSuspectedImpl(ctx, log)).toBe(true);

    performPinChange.mockResolvedValueOnce(undefined);
    await runResealKeyChange(ctx, log, resealOldKeyFor(ctx), 'NEW');
    expect(performPinChange).toHaveBeenLastCalledWith(expect.anything(), 'OLD', 'NEW');
    // Finished: the held key is gone, the session's is the reference again.
    expect(resealOldKeyFor(ctx)).toBe('NEW');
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
    performPinChange.mockRejectedValueOnce(
      new KeyChangeInterruptedError('stores', false, new Error('cut'))
    );
    // `stores` moved data:
    await expect(runResealKeyChange(ctx, vi.fn(), 'OLD', 'NEW')).rejects.toThrow();
    ctx.setDeviceKey('NEW');
    expect(resealOldKeyFor(ctx)).toBe('OLD');
    endSessionImpl(
      { ...ctx, isLoggedIn: () => false, retireMls: async () => {} } as unknown as SessionContext,
      { log: vi.fn() } as never
    );
    expect(resealOldKeyFor(ctx)).toBe('NEW');
  });
});

describe('pinResetElsewhereSuspectedImpl - the check a reconnect and a return to the screen make', () => {
  const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  function ctxWithRecord(): SessionContext {
    const ctx = fakeCtx();
    return { ...ctx, getHistoryBaseUrl: () => 'https://h.test' } as unknown as SessionContext;
  }

  beforeEach(() => {
    pinServerRequest.mockReset();
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    });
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
