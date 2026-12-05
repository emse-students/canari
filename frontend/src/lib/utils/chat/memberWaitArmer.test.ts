import { describe, expect, it, vi } from 'vitest';
import { memberWaitArmer } from './memberWaitArmer';

const GROUP = 'group-0123456789';

/** A client holding `groups`, as device `me:phone`, whose tree of GROUP is `tree`. */
function client(tree: string[], groups: string[] = [GROUP]) {
  return {
    getLocalGroups: vi.fn(() => groups),
    getDeviceId: vi.fn(() => 'phone'),
    getGroupMemberIdentities: vi.fn(async () => tree),
  };
}

function armerOver(mls: ReturnType<typeof client> | null) {
  const cancel = vi.fn();
  const watch = vi.fn((_users: string[], _retry: () => void) => cancel);
  const log = vi.fn();
  const arm = memberWaitArmer({ mls: () => mls, userId: () => 'me', watch, log });
  return { arm, watch, cancel, log };
}

describe('memberWaitArmer (the wait for a member of the group)', () => {
  it('watches the OTHER users on the tree, never this account', async () => {
    const mls = client(['me:phone', 'alice:a1', 'alice:a2', 'bob:b1']);
    const { arm, watch, cancel } = armerOver(mls);
    const retry = vi.fn();

    const wait = await arm(GROUP, retry);

    expect(watch).toHaveBeenCalledWith(['alice', 'bob'], retry);
    wait?.cancel();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("splits this account's OTHER devices out for their live frames, and leaves this device out", async () => {
    const mls = client(['me:phone', 'me:laptop', 'me:tablet']);
    const { arm, watch } = armerOver(mls);

    const wait = await arm(GROUP, vi.fn());

    expect([...(wait?.ownDevices ?? [])]).toEqual(['me:laptop', 'me:tablet']);
    // Nobody else on the tree: presence has nothing to watch, and the cancel is still callable.
    expect(watch).not.toHaveBeenCalled();
    expect(() => wait?.cancel()).not.toThrow();
  });

  it('arms nothing for a group this device does not hold, without reading a tree', async () => {
    const mls = client(['alice:a1'], ['another-group']);
    const { arm, watch, log } = armerOver(mls);

    expect(await arm(GROUP, vi.fn())).toBeNull();

    expect(mls.getGroupMemberIdentities).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('is not held here'));
  });

  it('lets a tree read that fails reject, so the group stays deferred', async () => {
    const mls = client([]);
    mls.getGroupMemberIdentities.mockRejectedValue(new Error('tree unreadable'));
    const { arm, watch } = armerOver(mls);

    await expect(arm(GROUP, vi.fn())).rejects.toThrow('tree unreadable');
    expect(watch).not.toHaveBeenCalled();
  });

  it('arms nothing once the session has ended (no client is built)', async () => {
    const { arm, watch } = armerOver(null);

    expect(await arm(GROUP, vi.fn())).toBeNull();
    expect(watch).not.toHaveBeenCalled();
  });
});
