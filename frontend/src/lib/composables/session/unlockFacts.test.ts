import { describe, expect, it } from 'vitest';
import { startUnlockFacts, type UnlockFactsDeps } from './unlockFacts';

/** Deferred promise, so a test controls the ORDER in which the reads answer, never a clock. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDeps(over: Partial<UnlockFactsDeps> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const deps: UnlockFactsDeps = {
    isBiometricConfigured: async () => {
      calls.push('configured');
      return false;
    },
    keystoreAliasOf: () => 'alias-1',
    isKeyPresent: async () => {
      calls.push('keyPresent');
      return true;
    },
    isPromptDue: async () => {
      calls.push('promptDue');
      return true;
    },
    joinKeyLock: () => calls.push('joinLock'),
    loadVault: async () => {
      calls.push('vault');
      return { deviceKeyB64: 'k', ownerProven: true };
    },
    log: (l) => logs.push(l),
    now: () => 0,
    ...over,
  };
  return { deps, calls, logs };
}

describe('startUnlockFacts', () => {
  it('starts the flag read at once, before anything the caller awaits', () => {
    const { deps, calls } = makeDeps();
    startUnlockFacts('u1', deps);
    // Synchronous: the first read is already in flight when the function returns.
    expect(calls).toEqual(['configured']);
  });

  it('reads the vault (and no keystore) when biometrics are not configured', async () => {
    const { deps, calls } = makeDeps();
    const facts = startUnlockFacts('u1', deps);
    expect(await facts.configured).toBe(false);
    expect(await facts.biometric).toBeNull();
    expect(await facts.vault).toEqual({
      read: true,
      value: { deviceKeyB64: 'k', ownerProven: true },
    });
    expect(calls).toEqual(['configured', 'joinLock', 'vault']);
  });

  it('reads keystore then cadence (and no vault) when biometrics are configured', async () => {
    const { deps, calls } = makeDeps({ isBiometricConfigured: async () => true });
    const facts = startUnlockFacts('u1', deps);
    expect(await facts.biometric).toEqual({ keyPresent: true, promptDue: true });
    expect(await facts.vault).toEqual({ read: false });
    expect(calls).toEqual(['keyPresent', 'promptDue']);
  });

  it('does not ask the cadence for an absent key', async () => {
    const { deps, calls } = makeDeps({
      isBiometricConfigured: async () => true,
      isKeyPresent: async () => false,
    });
    const facts = startUnlockFacts('u1', deps);
    expect(await facts.biometric).toEqual({ keyPresent: false, promptDue: false });
    expect(calls).not.toContain('promptDue');
  });

  it('reads no keystore when no device id is stored', async () => {
    const { deps, calls } = makeDeps({
      isBiometricConfigured: async () => true,
      keystoreAliasOf: () => null,
    });
    const facts = startUnlockFacts('u1', deps);
    expect(await facts.biometric).toBeNull();
    expect(calls).not.toContain('keyPresent');
  });

  it('runs concurrently with a gate the caller awaits: the answers exist when the gate ends', async () => {
    const gate = deferred<void>();
    const { deps, calls } = makeDeps();
    const facts = startUnlockFacts('u1', deps);
    // The caller's gate is still pending; the vault read is nevertheless allowed to finish.
    const order: string[] = [];
    void facts.vault.then(() => order.push('vault'));
    void gate.promise.then(() => order.push('gate'));
    await facts.vault;
    expect(order).toEqual(['vault']);
    gate.resolve();
    await gate.promise;
    expect(calls).toContain('vault');
  });

  it('a failed flag read is treated as not configured, and said', async () => {
    const { deps, logs } = makeDeps({
      isBiometricConfigured: async () => {
        throw new Error('flags down');
      },
    });
    const facts = startUnlockFacts('u1', deps);
    expect(await facts.configured).toBe(false);
    expect(logs.some((l) => l.includes('flags down'))).toBe(true);
  });

  it('a vault failure is logged once and still rejects for the caller that awaits it', async () => {
    const { deps, logs } = makeDeps({
      loadVault: async () => {
        throw new Error('vault broken');
      },
    });
    const facts = startUnlockFacts('u1', deps);
    await expect(facts.vault).rejects.toThrow('vault broken');
    expect(logs.filter((l) => l.includes('vault read failed'))).toHaveLength(1);
  });

  it('a vault read nobody awaits is no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { deps } = makeDeps({
        loadVault: async () => {
          throw new Error('dropped');
        },
      });
      startUnlockFacts('u1', deps); // a gate ends the flow: nobody awaits `vault`
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });
});
