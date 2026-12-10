import { beforeEach, describe, expect, it, vi } from 'vitest';

const authority = vi.hoisted(() => ({ refuses: false }));
vi.mock('$lib/mls-client/stateAuthority', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./stateAuthority')>()),
  refusesCommitsHere: () => authority.refuses,
}));

import { topUpKeyPackagesOnLowSignal } from './keyPackageTopUp';

/**
 * The server's `key_packages_low` frame runs the connection's round while still connected (2026-12-03):
 * before it, a device connected through more than fifty joins was served its static row until it
 * reconnected. These pin the three answers and that the round is JOINED, never forced fresh.
 */
describe('topUpKeyPackagesOnLowSignal', () => {
  const log = vi.fn();
  beforeEach(() => {
    authority.refuses = false;
    log.mockClear();
  });

  it('runs the round, joining one in flight rather than starting a second', async () => {
    const generateKeyPackage = vi
      .fn()
      .mockResolvedValue({ bytes: new Uint8Array(), notAfterSecs: 0 });

    const outcome = await topUpKeyPackagesOnLowSignal({ generateKeyPackage }, 'key', 3, log);

    expect(outcome).toBe('topped-up');
    expect(generateKeyPackage).toHaveBeenCalledTimes(1);
    // No `{ fresh: true }`: a burst of claims sends a frame each, and they must share one round.
    expect(generateKeyPackage).toHaveBeenCalledWith('key');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('3 one-time package(s) left'));
  });

  it('leaves it to the leader on a copy that may not commit, minting nothing', async () => {
    authority.refuses = true;
    const generateKeyPackage = vi.fn();

    expect(await topUpKeyPackagesOnLowSignal({ generateKeyPackage }, 'key', 0, log)).toBe(
      'not-leader'
    );
    expect(generateKeyPackage).not.toHaveBeenCalled();
  });

  it('a failed round is said and ends there - the next connection refills', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const generateKeyPackage = vi.fn().mockRejectedValue(new Error('offline'));

    expect(await topUpKeyPackagesOnLowSignal({ generateKeyPackage }, 'key', null, log)).toBe(
      'failed'
    );
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('refills at the next connection'));
    warn.mockRestore();
  });
});
