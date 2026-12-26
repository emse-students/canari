import { describe, expect, it } from 'vitest';
import { startUnlockFacts, type UnlockFactsDeps } from './unlockFacts';

function makeDeps(over: Partial<UnlockFactsDeps> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const deps: UnlockFactsDeps = {
    isBiometricConfigured: async () => {
      calls.push('configured');
      return true;
    },
    isPromptDue: async () => {
      calls.push('promptDue');
      return true;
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
    startUnlockFacts(deps);
    expect(calls).toEqual(['configured']);
  });

  it('asks the cadence when configured, and answers it', async () => {
    const { deps, calls } = makeDeps();
    const facts = startUnlockFacts(deps);
    expect(await facts.configured).toBe(true);
    expect(await facts.promptDue).toBe(true);
    expect(calls).toEqual(['configured', 'promptDue']);
  });

  it('never asks the cadence when biometrics are not configured', async () => {
    const { deps, calls } = makeDeps({ isBiometricConfigured: async () => false });
    const facts = startUnlockFacts(deps);
    expect(await facts.promptDue).toBe(false);
    expect(calls).not.toContain('promptDue');
  });

  it('the cadence finishes while a gate the caller awaits is still pending', async () => {
    let openGate!: () => void;
    const gate = new Promise<void>((r) => (openGate = r));
    const { deps } = makeDeps();
    const facts = startUnlockFacts(deps);
    const order: string[] = [];
    void gate.then(() => order.push('gate'));
    await facts.promptDue;
    order.push('cadence');
    openGate();
    await gate;
    expect(order).toEqual(['cadence', 'gate']);
  });

  it('a failed flag read is treated as not configured, and said', async () => {
    const { deps, logs } = makeDeps({
      isBiometricConfigured: async () => {
        throw new Error('flags down');
      },
    });
    expect(await startUnlockFacts(deps).configured).toBe(false);
    expect(logs.some((l) => l.includes('flags down'))).toBe(true);
  });

  it('a cadence failure is logged once and still rejects for the caller that awaits it', async () => {
    const { deps, logs } = makeDeps({
      isPromptDue: async () => {
        throw new Error('cadence broken');
      },
    });
    await expect(startUnlockFacts(deps).promptDue).rejects.toThrow('cadence broken');
    expect(logs.filter((l) => l.includes('cadence read failed'))).toHaveLength(1);
  });

  it('a cadence read nobody awaits is no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const { deps } = makeDeps({
        isPromptDue: async () => {
          throw new Error('dropped');
        },
      });
      startUnlockFacts(deps);
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(unhandled).toEqual([]);
  });
});
