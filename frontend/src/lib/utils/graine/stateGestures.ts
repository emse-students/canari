/**
 * The three gestures that change a community's state on purpose, as one-line calls for their screens
 * (sealed-names, slice E1b): each seals the new state as an `authored` record AFTER the plaintext
 * write succeeded, beside it (E1 is additive: the plaintext stays the readers' authority).
 *
 * Fire and forget by design: `writeStateRecord` never rejects and logs every branch, so a gesture
 * that already succeeded is never failed, or delayed, by its sealed twin. Off by default: the write
 * happens only when the server's switch says so.
 */

import { writeStateRecord } from './stateWriter';

/** A community was created: its name and slug. */
export function sealCommunityState(workspaceId: string, name: string, slug: string): void {
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'community', workspaceId },
    content: { kind: 'community', name, slug },
  });
}

/** A salon was created or renamed: its name. `channelId` is the salon's database id. */
export function sealSalonState(workspaceId: string, channelId: string, name: string): void {
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'salon', channelId },
    content: { kind: 'salon', name },
  });
}

/** A role label changed: every custom label of the community (a role with none is left out). */
export function sealRoleLabelsState(
  workspaceId: string,
  labels: Record<string, string | null | undefined>
): void {
  const kept: Record<string, string> = {};
  for (const [roleId, label] of Object.entries(labels)) {
    if (typeof label === 'string' && label.length > 0) kept[roleId] = label;
  }
  void writeStateRecord({
    workspaceId,
    scope: { kind: 'roles', workspaceId },
    content: { kind: 'roles', labels: kept },
  });
}
