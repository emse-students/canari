import type { IMlsService } from './IMlsService';

/** The two reads the epoch report needs - nothing that could mutate the client. */
type EpochSource = Pick<IMlsService, 'getLocalGroups' | 'getEpoch'>;

/** The one read the leaf dump needs - the tree as this device holds it, no mutation. */
type LeafSource = Pick<IMlsService, 'getGroupMemberIdentities'>;

/**
 * This device's MLS epoch for every group it holds local state for, keyed by group id.
 *
 * WHY IT EXISTS: a sidebar that painted says nothing about whether the device is IN STEP with the
 * group. Two production conversations sat one epoch behind for a day while every readiness signal
 * was green (`docs/wiki/testing-methodology-heal-and-identity.md`, "A green sidebar tile does not prove the group is
 * not epoch-forked"). The server already answers `activeEpoch`; this is the client half of the
 * pair, so the cross-client rig (`tools/cross-client-harness/epochfork.mjs`) can put the two side
 * by side. Epoch numbers and group ids are not secret - no key material is read.
 */
export function mlsEpochsOf(svc: EpochSource): Record<string, number> {
  const out: Record<string, number> = {};
  for (const groupId of svc.getLocalGroups()) out[groupId] = svc.getEpoch(groupId);
  return out;
}

/**
 * The leaves of one group's tree AS THIS DEVICE HOLDS IT, as `userId:deviceId` identities, sorted.
 *
 * WHY IT EXISTS: whether a removed person still holds a leaf in a key group (a private salon's) is a
 * property of the TREE, and nothing else the rig can read says it - the server's delivery rows name
 * seats, and the roster check only logs a count. A read-only dump settles it (reading owed:
 * "a key-group grant racing a kick"). Identities are ids, never key material; an unreadable group
 * answers an empty list, logged, so a missing tree is never read as "nobody holds a leaf".
 *
 * It puts `userId:deviceId` identities within reach of page scripts; those scripts can already read
 * the same ids from the app's own state and API, so it grants no new access.
 */
export async function mlsLeavesOf(svc: LeafSource, groupId: string): Promise<string[]> {
  console.debug(`[MLS] leaf dump requested for group ${groupId.slice(0, 8)}`);
  try {
    return [...(await svc.getGroupMemberIdentities(groupId))].sort();
  } catch (e) {
    console.warn(`[MLS] leaf dump of group ${groupId.slice(0, 8)} failed: ${String(e)}`);
    return [];
  }
}

/**
 * Exposes {@link mlsEpochsOf} as `window.__canariMlsEpochs()`, unconditionally.
 *
 * Unconditionally for the boot benchmark's reason: a fork is found on a device that is ALREADY in
 * that state, so a flag that had to be set beforehand would never be set on the device that
 * matters. The latest service wins - a logout/login builds a new one and re-installs.
 */
export function installMlsEpochDevTools(svc: EpochSource & Partial<LeafSource>): void {
  if (typeof window === 'undefined') return;
  console.debug('[MLS] window.__canariMlsEpochs installed for the current MLS service');
  (window as unknown as Record<string, unknown>).__canariMlsEpochs = (): Record<string, number> =>
    mlsEpochsOf(svc);
  const leafSource = svc as Partial<LeafSource>;
  if (leafSource.getGroupMemberIdentities) {
    (window as unknown as Record<string, unknown>).__canariMlsLeaves = (
      groupId: string
    ): Promise<string[]> => mlsLeavesOf(leafSource as LeafSource, groupId);
  }
}
