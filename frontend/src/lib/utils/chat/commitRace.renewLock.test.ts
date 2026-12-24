import { describe, expect, it, vi } from 'vitest';
import { CommitRefusedError } from '$lib/mls-client/CommitRefusedError';
import type { IMlsService } from '$lib/mls-client/IMlsService';
import { rebuildOnRace } from './commitRace';

/**
 * A LONG REBUILD CHAIN MUST NOT OUTLIVE THE ADD LOCK (review of #2416): each rebuild of a lost race
 * renews the lock this device holds, so the server's lifetime restarts per rebuild.
 */
const G = 'g1234567-0000-4000-8000-000000000001';
const raceLost = () => new CommitRefusedError('epoch_mismatch', 4, 5);

function mls(epochs: number[], renewAddLock?: IMlsService['renewAddLock']) {
  const queue = [...epochs];
  return { getEpoch: vi.fn(() => queue.shift() ?? 99), renewAddLock };
}

describe('rebuildOnRace - the add lock renew', () => {
  it('renews once per REBUILD, never on the first attempt', async () => {
    const renew = vi.fn<IMlsService['renewAddLock']>().mockResolvedValue('renewed');
    const attempt = vi
      .fn()
      .mockRejectedValueOnce(raceLost())
      .mockRejectedValueOnce(raceLost())
      .mockResolvedValueOnce('merged');

    await expect(rebuildOnRace(mls([5, 6], renew), G, 'the Add', attempt, () => {})).resolves.toBe(
      'merged'
    );

    expect(attempt).toHaveBeenCalledTimes(3);
    expect(renew).toHaveBeenCalledTimes(2);
    expect(renew).toHaveBeenCalledWith(G);
  });

  it('renews BEFORE the rebuilt attempt runs', async () => {
    const order: string[] = [];
    const renew = vi.fn(async () => {
      order.push('renew');
      return 'renewed' as const;
    });
    const attempt = vi.fn(async (index: number) => {
      order.push(`attempt${index}`);
      if (index === 0) throw raceLost();
      return 'ok';
    });

    await rebuildOnRace(mls([5], renew), G, 'the Add', attempt, () => {});

    expect(order).toEqual(['attempt0', 'renew', 'attempt1']);
  });

  it('renews nothing for a refusal that proves no progress - it leaves as thrown', async () => {
    const renew = vi.fn<IMlsService['renewAddLock']>();
    const stuck = raceLost();
    const attempt = vi.fn().mockRejectedValue(stuck);

    // The epoch did not move (4 -> 4): no proof of progress.
    await expect(rebuildOnRace(mls([4], renew), G, 'the Add', attempt, () => {})).rejects.toBe(
      stuck
    );
    expect(renew).not.toHaveBeenCalled();
  });

  it('a renew that throws is said, and the rebuild goes on', async () => {
    const renew = vi.fn<IMlsService['renewAddLock']>().mockRejectedValue(new Error('socket reset'));
    const attempt = vi.fn().mockRejectedValueOnce(raceLost()).mockResolvedValueOnce('merged');
    const log = vi.fn();

    await expect(rebuildOnRace(mls([5], renew), G, 'the Add', attempt, log)).resolves.toBe(
      'merged'
    );
    expect(log).toHaveBeenCalledWith(expect.stringContaining('the add lock renew threw'));
  });

  it('a service with no renew (a Remove holds no lock) rebuilds as before', async () => {
    const attempt = vi.fn().mockRejectedValueOnce(raceLost()).mockResolvedValueOnce('merged');
    await expect(rebuildOnRace(mls([5]), G, 'the Remove', attempt, () => {})).resolves.toBe(
      'merged'
    );
  });
});
