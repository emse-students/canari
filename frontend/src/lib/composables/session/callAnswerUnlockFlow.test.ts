import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  openSessionForAnsweredCall,
  passHeldLock,
  type CallAnswerUnlockFlowDeps,
} from './callAnswerUnlockFlow';
import {
  appLockHeldFor,
  appLockHeldForCall,
  decideCallAnswerUnlock,
  holdAppLockForCall,
  releaseAppLockHold,
} from '$lib/stores/callAnswerUnlock.svelte';

/**
 * A CALL ANSWERED ON THE NATIVE RING JOINS BEFORE THE APP LOCK, AND NOTHING ELSE DOES (owner
 * decision of 2026-12-05). The order is the security: the facts first, the lock HELD before the
 * session comes up, and only a passed lock - a PIN the server accepted, a fingerprint - releases it.
 */

const log = vi.fn();

function deps(over: Partial<CallAnswerUnlockFlowDeps> = {}): CallAnswerUnlockFlowDeps {
  return {
    userId: 'alice-0123456789',
    why: 'cold start',
    nativeAnswerHeld: () => true,
    phone: true,
    deviceUnlockedAndActive: async () => true,
    keyHardwareHeld: async () => true,
    sessionIdle: () => true,
    login: async () => true,
    log,
    ...over,
  };
}

afterEach(() => {
  releaseAppLockHold('test end', () => {});
  log.mockReset();
});

describe('decideCallAnswerUnlock - each refusal names its fact', () => {
  const open = {
    phone: true,
    nativeAnswerHeld: true,
    deviceUnlockedAndActive: true,
    keyHardwareHeld: true,
    sessionIdle: true,
  } as const;

  it('opens only when every fact holds', () => {
    expect(decideCallAnswerUnlock(open)).toEqual({ open: true });
  });

  it.each([
    [{ nativeAnswerHeld: false }, 'no-native-answer'],
    [{ phone: false }, 'not-a-phone'],
    [{ deviceUnlockedAndActive: false }, 'phone-locked'],
    [{ keyHardwareHeld: false }, 'key-not-hardware-held'],
    [{ sessionIdle: false }, 'session-busy'],
  ])('%o -> %s', (change, refusal) => {
    expect(decideCallAnswerUnlock({ ...open, ...change })).toEqual({ open: false, refusal });
  });
});

describe('openSessionForAnsweredCall', () => {
  it('an ordinary launch (no answer held) asks nothing and holds nothing', async () => {
    const keyHardwareHeld = vi.fn(async () => true);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ nativeAnswerHeld: () => false, keyHardwareHeld, login })
    );
    expect(outcome).toBe('refused');
    expect(keyHardwareHeld).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it('a key that is not hardware-held has no unattended copy: the lock is asked', async () => {
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ keyHardwareHeld: async () => false, login })
    );
    expect(outcome).toBe('refused');
    expect(login).not.toHaveBeenCalled();
  });

  it('THE PHONE LOCKED (a background launch, a lock screen) never opens: no key read, the lock', async () => {
    const keyHardwareHeld = vi.fn(async () => true);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ deviceUnlockedAndActive: async () => false, keyHardwareHeld, login })
    );
    expect(outcome).toBe('refused');
    expect(keyHardwareHeld).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain('phone-locked');
  });

  it('the second phone read is the last await: a lock during the key read is seen too', async () => {
    let locked = false;
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({
        deviceUnlockedAndActive: async () => !locked,
        keyHardwareHeld: async () => {
          locked = true;
          return true;
        },
        login,
      })
    );
    expect(outcome).toBe('refused');
    expect(login).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
  });

  it('a PIN typed while the key was read wins: refused, nothing held, no login', async () => {
    let pinSubmitted = false;
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({
        keyHardwareHeld: async () => {
          pinSubmitted = true; // the person typed the PIN during the key read
          return true;
        },
        sessionIdle: () => !pinSubmitted,
        login,
      })
    );
    expect(outcome).toBe('refused');
    expect(login).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain('session-busy');
  });

  it('the web and the desktop never open before the lock', async () => {
    const keyHardwareHeld = vi.fn(async () => true);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ phone: false, keyHardwareHeld, login })
    );
    expect(outcome).toBe('refused');
    expect(keyHardwareHeld).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it('an answer taken or expired while the key was read is no answer', async () => {
    let held = true;
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({
        nativeAnswerHeld: () => held,
        keyHardwareHeld: async () => {
          held = false;
          return true;
        },
        login,
      })
    );
    expect(outcome).toBe('refused');
    expect(login).not.toHaveBeenCalled();
  });

  it('THE LOCK IS HELD BEFORE THE SESSION COMES UP, and stays held once it is up', async () => {
    let heldDuringLogin: string | null = null;
    const outcome = await openSessionForAnsweredCall(
      deps({
        login: async () => {
          heldDuringLogin = appLockHeldFor();
          return true;
        },
      })
    );
    expect(outcome).toBe('opened');
    expect(heldDuringLogin).toBe('alice-0123456789');
    expect(appLockHeldForCall()).toBe(true);
  });

  it('a login that fails releases the hold: the ordinary gate takes over', async () => {
    const outcome = await openSessionForAnsweredCall(deps({ login: async () => false }));
    expect(outcome).toBe('failed');
    expect(appLockHeldForCall()).toBe(false);
  });

  it('a login that throws releases the hold too, and says so', async () => {
    const outcome = await openSessionForAnsweredCall(
      deps({
        login: async () => {
          throw new Error('keystore refused');
        },
      })
    );
    expect(outcome).toBe('failed');
    expect(appLockHeldForCall()).toBe(false);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain('ERROR');
  });
});

describe('passHeldLock - only a passed lock releases the hold', () => {
  it('a PIN the server accepted releases it', async () => {
    holdAppLockForCall('alice-0123456789', log);
    await passHeldLock('pin', async () => {}, log);
    expect(appLockHeldForCall()).toBe(false);
  });

  it('a fingerprint proven releases it', async () => {
    holdAppLockForCall('alice-0123456789', log);
    await passHeldLock('biometric', async () => {}, log);
    expect(appLockHeldForCall()).toBe(false);
  });

  it('a refused PIN keeps the hold and reaches the keypad', async () => {
    holdAppLockForCall('alice-0123456789', log);
    await expect(
      passHeldLock(
        'pin',
        async () => {
          throw new Error('pin_mismatch');
        },
        log
      )
    ).rejects.toThrow('pin_mismatch');
    expect(appLockHeldForCall()).toBe(true);
  });

  it('a cancelled fingerprint keeps the hold', async () => {
    holdAppLockForCall('alice-0123456789', log);
    await expect(
      passHeldLock(
        'biometric',
        async () => {
          throw new Error('cancelled');
        },
        log
      )
    ).rejects.toThrow();
    expect(appLockHeldForCall()).toBe(true);
  });
});
