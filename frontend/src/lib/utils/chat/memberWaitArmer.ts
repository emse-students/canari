import { Log } from '$lib/utils/Log';
import { canonicalIdentity, userIdOfLeaf } from '$lib/mls-client/leafIdentity';
import type { PeerWaitArmer } from './historyReconcile';

/** What the armer reads of the MLS client: the groups held here, this device, a group's tree. */
interface MemberTreeReader {
  getLocalGroups(): string[];
  getDeviceId(): string;
  getGroupMemberIdentities(groupId: string): Promise<string[]>;
}

/**
 * Builds the session's {@link PeerWaitArmer}: who could answer `groupId`'s history ask, read from its
 * OWN tree. Other users are watched through presence (`watch`, `whenAnyComesOnline` in the session);
 * this account's other devices are returned for their live frames to wake, since presence cannot say
 * our own account came back (this device keeps it online); this device is neither.
 *
 * WHY THE TREE. The session's one presence edge named only users already watched for another reason,
 * mostly outside the group (owner web log `1.8.3`: 57 edges, 114 `no member online`). MEMBERSHIP IS
 * WHAT THIS DEVICE HOLDS (`getLocalGroups`): a group not held here has nobody to wait for, and a tree
 * read that fails for another reason rejects, which leaves the group deferred for the next deferral.
 *
 * @param deps.mls Returns the live client, or `null` once the session has ended - an ended session
 *   must never build one.
 * @param deps.userId The signed-in user, in any form `userIdOfLeaf` reads.
 * @param deps.watch Calls `retry` once any of `users` comes online; returns its cancel.
 */
export function memberWaitArmer(deps: {
  mls: () => MemberTreeReader | null;
  userId: () => string;
  watch: (users: string[], retry: () => void) => () => void;
  log: (msg: string) => void;
}): PeerWaitArmer {
  return async (groupId, retry) => {
    const mls = deps.mls();
    if (!mls) return null;
    const short = groupId.slice(0, 8);
    if (!mls.getLocalGroups().includes(groupId)) {
      deps.log(`[HISTORY_RECONCILE] ${short}… is not held here - no member to wait for`);
      return null;
    }
    const self = userIdOfLeaf(deps.userId());
    const thisDevice = canonicalIdentity(`${self}:${mls.getDeviceId()}`);
    const users = new Set<string>();
    const ownDevices = new Set<string>();
    for (const identity of await mls.getGroupMemberIdentities(groupId)) {
      const device = canonicalIdentity(identity);
      if (device === null) continue;
      const user = userIdOfLeaf(device);
      if (user !== self) users.add(user);
      else if (device !== thisDevice) ownDevices.add(device);
    }
    Log.d(
      'HISTORY_RECONCILE',
      `${short}… waits for ${users.size} member(s) and ${ownDevices.size} own device(s)`
    );
    const cancel = users.size > 0 ? deps.watch([...users], retry) : () => {};
    return { cancel, ownDevices };
  };
}
