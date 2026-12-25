import { ForbiddenException, type Logger } from '@nestjs/common';
import {
  ALL_PERMISSION_FLAGS,
  AssociationPermissionFlag,
  SUPER_ADMIN_EXCLUDED_FLAGS,
} from './entities/association-member.entity';

/**
 * THE GRANT CEILING: AN ORDINARY MEMBER MAY CHANGE ONLY THE FLAGS IT HOLDS ITSELF (2026-11-02).
 *
 * `MANAGE_MEMBERS` says WHO may write a member's bitmask; it never said WHICH bits. Until this file,
 * a member holding it could write any bitmask, so it could hand out (to someone else or to itself) a
 * flag it did not hold. The ceiling is the second half of the question, judged at the WRITE, in the
 * service, so no route reaches a member bitmask without it.
 *
 * THREE STANDINGS (owner, 2026-11-02):
 * - **the platform administrator**: no ceiling.
 * - **a BDE super-admin of this association** (`MANAGE_ASSO` in its parent BDE, WP-D2): NO
 *   CEILING EITHER on member writes - it may grant any flag, to anyone, itself included. A BDE
 *   officer is often also the president of another association and must be able to seat themself
 *   there with full rights. `SUPER_ADMIN_EXCLUDED_FLAGS` keeps its meaning, which is about
 *   INHERITANCE, not granting: the BDE role never EXERCISES `POST_AS_ASSO` or
 *   `MANAGE_PAYOUT_ACCOUNT` on an association through `mayAct`; only an explicit membership row
 *   carries them. Writing such a row is therefore a visible act, and every super-admin write that
 *   grants an excluded flag is logged for audit (`logSuperAdminExcludedGrant`).
 * - **an ordinary member holding `MANAGE_MEMBERS`**: capped at its own row.
 *
 * ONE RULE COVERS GRANTING, REVOKING AND REMOVING: the bits a write CHANGES (`before XOR after`)
 * must all sit under the ceiling. A bit outside it is neither added nor removed - it is not the
 * granter's to decide either way. Revoking is held to the same rule because a flag a granter does
 * not hold is one it cannot judge the removal of (the treasurer's payout right). REMOVING A MEMBER
 * is a revocation of everything it holds (`before` = its flags, `after` = 0): otherwise a member
 * holding only `MANAGE_MEMBERS` could remove the treasurer and re-add them with nothing. So removing
 * a target above the remover's ceiling takes a super-admin or the platform admin; LEAVING (removing
 * oneself, the "Quitter" button, `DELETE :id/members/me`) is judged by neither, and only the
 * last-member-manager guard can refuse it.
 *
 * ONE RULE FOR EVERY KIND (owner, 2026-12-02: "les institutions devraient pouvoir se gerer elle-meme
 * au niveau de leurs membres, commes les associations"): an institution's members are managed by its
 * own `MANAGE_MEMBERS` holders under this same ceiling and the same last-manager guard. The kind
 * changes only the TIERS above the member: no BDE is ever an institution's super-admin
 * (`holdsBdeFlagOverSql` never holds over one), so its ceiling is the platform admin's or the
 * granter's own row - an institution's member can pass on only what it holds, and never seat itself
 * with a right (a moderation flag included) the platform admin did not first give it.
 *
 * ONE NARROWING ON AN INSTITUTION (the lead's decision, 2026-12-02, reversible): the three BDE-only
 * flags (`INSTITUTION_PLATFORM_ADMIN_FLAGS`) are granted, revoked and removed with their holder by the
 * platform administrator ALONE, even by a manager who holds them, and even on the holder's own row:
 * a holder parts with one only by leaving the institution (or by erasing its account), never by a
 * PATCH, which keeps ONE rule with no self-write exception. On an institution that governs a space
 * they reach beyond the institution itself (the agenda of that space's associations), so they never
 * spread by its own hand (`assertInstitutionReachFlagsByPlatformAdmin`).
 */

/**
 * The flags an institution's own managers never write: `VALIDATE_EVENTS`, `MANAGE_ASSO`, `MODERATE`.
 * Granted, revoked, and removed with their holder, by the platform administrator only.
 */
export const INSTITUTION_PLATFORM_ADMIN_FLAGS =
  AssociationPermissionFlag.VALIDATE_EVENTS |
  AssociationPermissionFlag.MANAGE_ASSO |
  AssociationPermissionFlag.MODERATE;

/** The typed code of a non-admin write that changes one of `INSTITUTION_PLATFORM_ADMIN_FLAGS`. */
export const INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY = 'INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY';

/** The typed code of a write that changes a flag outside the granter's ceiling. */
export const MEMBER_FLAGS_BEYOND_GRANTER = 'MEMBER_FLAGS_BEYOND_GRANTER';

/**
 * The typed code of a removal that would leave an association with nobody holding
 * `MANAGE_MEMBERS` - its last member manager leaving, or being removed (owner, 2026-11-03: every
 * member may leave from the association's page, except its last member manager).
 */
export const LAST_MEMBER_MANAGER = 'ASSOCIATION_LAST_MEMBER_MANAGER';

/** Who is writing a member row - the identity the gateway vouched for. */
export interface MemberGranter {
  userId: string;
  isGlobalAdmin: boolean;
}

/** The three facts a ceiling is computed from, read by the service. */
export interface GranterStanding {
  isGlobalAdmin: boolean;
  /** `MANAGE_ASSO` in this association's parent BDE (`isAssociationSuperAdminOf`, WP-D2). */
  isSuperAdminOf: boolean;
  /** The granter's own bitmask in this association; 0 when not a member. */
  ownPermissions: number;
}

/**
 * The bits a granter may change on a member of one association: every flag for the platform
 * administrator and for a BDE super-admin of it; otherwise the granter's own row.
 */
export function grantCeiling(standing: GranterStanding): number {
  if (standing.isGlobalAdmin || standing.isSuperAdminOf) return ALL_PERMISSION_FLAGS;
  return standing.ownPermissions & ALL_PERMISSION_FLAGS;
}

/** The bits a write from `before` to `after` changes that `ceiling` does not cover. */
export function flagsBeyondCeiling(ceiling: number, before: number, after: number): number {
  return (before ^ after) & ~ceiling;
}

/** The enum names of the bits set in `mask`, for a log line a reader can act on. */
export function flagNames(mask: number): string[] {
  return Object.entries(AssociationPermissionFlag)
    .filter(([, value]) => typeof value === 'number' && (mask & value) !== 0)
    .map(([name]) => name);
}

/**
 * Refuses (403, typed) a member write that changes a bit outside the granter's ceiling. Logged at
 * WARN: the current editor never offers such a bit, but an older installed client still does.
 */
export function assertWithinGrantCeiling(
  logger: Logger,
  ceiling: number,
  before: number,
  after: number,
  ctx: { associationId: string; what: string }
): void {
  const beyond = flagsBeyondCeiling(ceiling, before, after);
  if (beyond === 0) return;
  logger.warn(
    `[MEMBER-CEILING] ${ctx.what} refused: association=${ctx.associationId} beyond=${flagNames(beyond).join('|')}`
  );
  throw new ForbiddenException({
    statusCode: 403,
    code: MEMBER_FLAGS_BEYOND_GRANTER,
    message: 'A member right can only be granted or revoked by someone who holds it',
  });
}

/**
 * Refuses (403, typed `INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY`) a write on an INSTITUTION's member, by
 * anyone but the platform administrator, that changes one of `INSTITUTION_PLATFORM_ADMIN_FLAGS` -
 * granted, revoked, or taken away by removing its holder (`after` = 0). Judged before the ceiling,
 * so a manager holding the flag itself still meets this code, never the ceiling's. Logged at WARN:
 * the current editor never offers such a box, an older installed client still can.
 */
export function assertInstitutionReachFlagsByPlatformAdmin(
  logger: Logger,
  kind: string | null,
  isGlobalAdmin: boolean,
  before: number,
  after: number,
  ctx: { associationId: string; what: string }
): void {
  if (kind !== 'institution' || isGlobalAdmin) return;
  const touched = (before ^ after) & INSTITUTION_PLATFORM_ADMIN_FLAGS;
  if (touched === 0) return;
  logger.warn(
    `[MEMBER-CEILING] ${ctx.what} refused: institution ${ctx.associationId} flags=${flagNames(touched).join('|')} are the platform admin's`
  );
  throw new ForbiddenException({
    statusCode: 403,
    code: INSTITUTION_FLAG_PLATFORM_ADMIN_ONLY,
    message: "Only the platform administrator changes this right on an institution's member",
  });
}

/**
 * THE TRACE of a non-admin's write on an INSTITUTION's member (lead, 2026-12-02): at INFO, after
 * the write landed, naming the association, the kind of write and the flags it added and removed,
 * never a user. The institution's roster is its own managers' since 2026-12-02; this line is what
 * lets a reader of the logs see it being used, until the moderation journal covers member writes.
 */
export function logInstitutionMemberWrite(
  logger: Logger,
  kind: string | null,
  isGlobalAdmin: boolean,
  before: number,
  after: number,
  ctx: { associationId: string; what: string }
): void {
  if (kind !== 'institution' || isGlobalAdmin) return;
  const added = after & ~before;
  const removed = before & ~after;
  logger.log(
    `[MEMBER-CEILING] ${ctx.what} on institution ${ctx.associationId}: added=${flagNames(added).join('|') || '-'} removed=${flagNames(removed).join('|') || '-'}`
  );
}

/**
 * The rights whose grant BY A BDE SUPER-ADMIN is audited: the two the BDE role does not inherit
 * (`SUPER_ADMIN_EXCLUDED_FLAGS`), plus `MANAGE_PRODUCTS`. That one IS inherited, but holding it on an
 * explicit row is what makes its holder one of the association's OWN managers - the standing that
 * accepts a list's payment delegation (owner rule: acceptance belongs to the receiver's managers).
 * A super-admin seating itself with it is therefore a visible act, like the other two. Auditing
 * changes nothing about who may grant it.
 */
export const SUPER_ADMIN_AUDITED_GRANTS =
  SUPER_ADMIN_EXCLUDED_FLAGS | AssociationPermissionFlag.MANAGE_PRODUCTS;

/**
 * THE AUDIT LINE of a BDE super-admin writing a row that carries a right in
 * `SUPER_ADMIN_AUDITED_GRANTS`: at INFO, naming the association and the flags, never a user. Logged
 * only for a granter that is a super-admin of the association and not the platform administrator,
 * and only for an audited bit the write ADDS.
 */
export function logSuperAdminExcludedGrant(
  logger: Logger,
  standing: GranterStanding,
  before: number,
  after: number,
  ctx: { associationId: string; what: string }
): void {
  if (standing.isGlobalAdmin || !standing.isSuperAdminOf) return;
  const granted = after & ~before & SUPER_ADMIN_AUDITED_GRANTS;
  if (granted === 0) return;
  logger.log(
    `[MEMBER-CEILING] ${ctx.what}: a BDE super-admin granted ${flagNames(granted).join('|')} on association ${ctx.associationId}`
  );
}

/** The typed code of a platform admin's member write that is neither a seating nor a recovery. */
export const PLATFORM_ADMIN_MEMBER_WRITE_ELEVATION = 'PLATFORM_ADMIN_ELEVATION_REQUIRED';

/** What `assertPlatformAdminMemberScope` reads: the facts, never a repository. */
export interface PlatformMemberScope {
  granterUserId: string;
  targetUserId: string;
  /** The admin holds `MANAGE_MEMBERS` on its OWN row here: it acts as a member, like anyone. */
  holdsManageMembersAsMember: boolean;
  /** How many members hold `MANAGE_MEMBERS` now: 0 means a last admin to recover. */
  manageMembersHolders: number;
}

/**
 * WHAT A PLATFORM ADMIN MAY DO TO A ROSTER WITHOUT BEING ITS MEMBER MANAGER (owner, 2026-12-24):
 * seat themself (adding oneself, or raising one's own row, so that elevation stays possible) and
 * recover an association left with NO member manager (seating someone to hold the right). Anything
 * else on a roster is the member managers' - the admin makes themself one first.
 *
 * Returns the reason the write is allowed (`member`, `self`, `recovery`) so the audit line names it,
 * or null when it is refused. Pure: the service reads the facts and judges nothing else.
 */
export function platformAdminMemberScope(
  scope: PlatformMemberScope
): 'member' | 'self' | 'recovery' | null {
  if (scope.holdsManageMembersAsMember) return 'member';
  if (scope.granterUserId === scope.targetUserId) return 'self';
  if (scope.manageMembersHolders === 0) return 'recovery';
  return null;
}

/**
 * THE JOURNAL OF A PLATFORM ADMIN'S MEMBER WRITE (owner, 2026-12-24): a BDE super-admin's grant of a
 * right its tier does not inherit was audited (`logSuperAdminExcludedGrant`) while the admin's own
 * member writes were exempt. They are not any more: at INFO, after the write landed, the actor, the
 * target (first eight characters, who a platform admin is is not secret and WHO seated WHOM is the
 * point), whether it is the admin's own row, the scope that allowed it and the flags added and
 * removed. The roster itself shows the seating; this line is what survives a later removal of it.
 */
export function logPlatformAdminMemberWrite(
  logger: Logger,
  granter: MemberGranter,
  before: number,
  after: number,
  ctx: { associationId: string; targetUserId: string; what: string }
): void {
  if (!granter.isGlobalAdmin) return;
  const added = after & ~before;
  const removed = before & ~after;
  logger.log(
    `[MEMBER-AUDIT] platform admin ${ctx.what}: association=${ctx.associationId} actor=${granter.userId.slice(0, 8)} target=${ctx.targetUserId.slice(0, 8)} self=${granter.userId === ctx.targetUserId} added=${flagNames(added).join('|') || '-'} removed=${flagNames(removed).join('|') || '-'}`
  );
}
