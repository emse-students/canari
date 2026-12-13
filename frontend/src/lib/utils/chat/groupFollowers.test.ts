import { describe, expect, it, vi } from 'vitest';
import {
  announceGroupRekeyed,
  announceGroupRemoved,
  registerGroupFollower,
} from './groupFollowers';

describe('groupFollowers: a follower that only needs the removal', () => {
  it('is told of a removal and skipped by a re-key', async () => {
    const removed = vi.fn(async () => undefined);
    const off = registerGroupFollower({ removed });
    try {
      await announceGroupRemoved('g1');
      expect(removed).toHaveBeenCalledWith('g1');
      // Nothing re-keyable is held: the outcome is still "unfollowed", and the follower is not called.
      expect(await announceGroupRekeyed('g1', 'g2')).toBe('unfollowed');
      expect(removed).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });

  it('stops hearing once unsubscribed', async () => {
    const removed = vi.fn(async () => undefined);
    registerGroupFollower({ removed })();
    await announceGroupRemoved('g1');
    expect(removed).not.toHaveBeenCalled();
  });
});
