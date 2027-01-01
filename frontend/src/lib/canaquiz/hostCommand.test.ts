import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { HostViewStaleError } from './gameApi';
import { runHostCommand } from './hostCommand';

function io(run: () => Promise<void>) {
  const failures: (string | null)[] = [];
  return {
    failures,
    refresh: vi.fn().mockResolvedValue(undefined),
    io: (refresh: (why: string) => Promise<void>) => ({
      run,
      refresh,
      setFailure: (t: string | null) => failures.push(t),
      failureText: 'could not send',
    }),
  };
}

describe('runHostCommand', () => {
  it('accepts: one refresh, no failure line', async () => {
    const t = io(async () => undefined);
    expect(await runHostCommand(t.io(t.refresh))).toBe(true);
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(t.failures).toEqual([null]);
  });

  it('a stale tap shows no failure line, refreshes once and returns false', async () => {
    const t = io(async () => {
      throw new HostViewStaleError('question');
    });
    expect(await runHostCommand(t.io(t.refresh))).toBe(false);
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(t.failures).toEqual([null]);
  });

  it('any other refusal shows the failure line, refreshes once and returns false', async () => {
    const t = io(async () => {
      throw new Error('boom');
    });
    expect(await runHostCommand(t.io(t.refresh))).toBe(false);
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(t.failures).toEqual([null, 'could not send']);
  });
});
