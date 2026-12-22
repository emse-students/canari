import {
  AssociationPermissionFlag,
  hasPermissionFlag,
  type AssociationMember,
} from '$lib/associations/api';

/**
 * The roster after a successful role/permissions write, applied locally: the target's role, and -
 * when the write carried a bitmask - its `permissions` and `isAdmin`. `isAdmin` is the BOARD flag
 * (MANAGE_MEMBERS), the same meaning the server gives it on a roster read; never "any right".
 */
export function applyMemberRoleUpdate(
  members: AssociationMember[],
  targetId: string,
  role: string,
  permissions?: number
): AssociationMember[] {
  return members.map((m) =>
    m.userId === targetId
      ? {
          ...m,
          role,
          ...(permissions === undefined
            ? {}
            : {
                permissions,
                isAdmin: hasPermissionFlag(permissions, AssociationPermissionFlag.MANAGE_MEMBERS),
              }),
        }
      : m
  );
}
