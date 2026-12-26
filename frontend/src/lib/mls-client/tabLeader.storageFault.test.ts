// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetBrowserStorageReports } from '$lib/utils/browserStorage';
import { resetPageLeavingForTests } from '$lib/utils/pageUnload';
import { initTabLeadershipAsync, resetTabLeaderStateForTests } from './tabLeader';

/**
 * A full origin must not be silent: the claim and
 * the heartbeat are lost, so the line says so (once), at an accusing level.
 */
describe('tabLeader: a refused localStorage write is reported', () => {
  beforeEach(() => {
    resetTabLeaderStateForTests();
    resetPageLeavingForTests();
    resetBrowserStorageReports();
    vi.useFakeTimers();
  });
  afterEach(() => {
    resetTabLeaderStateForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('warns once about the claim and once about the heartbeat', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const p = initTabLeadershipAsync(() => {});
    await vi.advanceTimersByTimeAsync(30);
    await p;
    await vi.advanceTimersByTimeAsync(12_000);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(
      lines.filter((l) => l.includes('claiming the leader key not done (quota)'))
    ).toHaveLength(1);
    expect(
      lines.filter((l) => l.includes('writing the leader heartbeat not done (quota)'))
    ).toHaveLength(1);
  });
});
