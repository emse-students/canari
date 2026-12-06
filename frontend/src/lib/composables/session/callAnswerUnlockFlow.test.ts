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
    modeHint: () => 'on',
    confirmModeLive: async () => 'on',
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
    mode: 'on',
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
    [{ mode: 'off' as const }, 'switch-off'],
    [{ deviceUnlockedAndActive: false }, 'phone-locked'],
    [{ keyHardwareHeld: false }, 'key-not-hardware-held'],
    [{ sessionIdle: false }, 'session-busy'],
  ])('%o -> %s', (change, refusal) => {
    expect(decideCallAnswerUnlock({ ...open, ...change })).toEqual({ open: false, refusal });
  });
});

describe('openSessionForAnsweredCall', () => {
  it('an ordinary launch (no answer held) asks nothing and holds nothing', async () => {
    const confirmModeLive = vi.fn(async () => 'on' as const);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ nativeAnswerHeld: () => false, confirmModeLive, login })
    );
    expect(outcome).toBe('refused');
    expect(confirmModeLive).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it('a switch this device heard as off costs nothing: no probe, no native read, the lock', async () => {
    const confirmModeLive = vi.fn(async () => 'on' as const);
    const deviceUnlockedAndActive = vi.fn(async () => true);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ modeHint: () => 'off', confirmModeLive, deviceUnlockedAndActive, login })
    );
    expect(outcome).toBe('refused');
    expect(confirmModeLive).not.toHaveBeenCalled();
    expect(deviceUnlockedAndActive).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it('a hint of on with a live answer of off (an emergency off): the lock, as before', async () => {
    const login = vi.fn(async () => true);
    const keyHardwareHeld = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ confirmModeLive: async () => 'off', login, keyHardwareHeld })
    );
    expect(outcome).toBe('refused');
    expect(login).not.toHaveBeenCalled();
    expect(keyHardwareHeld).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain('switch-off');
  });

  it('a key that is not hardware-held has no unattended copy: the lock is asked', async () => {
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ keyHardwareHeld: async () => false, login })
    );
    expect(outcome).toBe('refused');
    expect(login).not.toHaveBeenCalled();
  });

  it('THE PHONE LOCKED (a background launch, a lock screen) never opens: no probe, the lock', async () => {
    const confirmModeLive = vi.fn(async () => 'on' as const);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ deviceUnlockedAndActive: async () => false, confirmModeLive, login })
    );
    expect(outcome).toBe('refused');
    expect(confirmModeLive).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
    expect(appLockHeldForCall()).toBe(false);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toContain('phone-locked');
  });

  it('a phone LOCKED WHILE THE SWITCH WAS CONFIRMED never opens: read again before the hold', async () => {
    let locked = false;
    const deviceUnlockedAndActive = vi.fn(async () => !locked);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({
        deviceUnlockedAndActive,
        confirmModeLive: async () => {
          locked = true; // the person pressed the side button during the probe
          return 'on';
        },
        login,
      })
    );
    expect(outcome).toBe('refused');
    expect(deviceUnlockedAndActive).toHaveBeenCalledTimes(2);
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

  it('a PIN typed while the switch was confirmed wins: refused, nothing held, no login', async () => {
    let pinSubmitted = false;
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({
        confirmModeLive: async () => {
          pinSubmitted = true; // the person typed the PIN during the probe
          return 'on';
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

  it('the web and the desktop never open before the lock, whatever the switch', async () => {
    const confirmModeLive = vi.fn(async () => 'on' as const);
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({ phone: false, confirmModeLive, login })
    );
    expect(outcome).toBe('refused');
    expect(confirmModeLive).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it('an answer taken or expired while the switch was read is no answer', async () => {
    let held = true;
    const login = vi.fn(async () => true);
    const outcome = await openSessionForAnsweredCall(
      deps({
        nativeAnswerHeld: () => held,
        confirmModeLive: async () => {
          held = false;
          return 'on';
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
