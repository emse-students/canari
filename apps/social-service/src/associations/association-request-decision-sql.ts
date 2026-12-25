import { AssociationPermissionFlag } from './entities/association-member.entity';

/**
 * `bdeColumn` (the BDE an association creation request addresses) has NO account holding MANAGE_ASSO:
 * the platform RESCUE of a request nobody could decide (owner, 2026-12-24: a platform admin acts
 * inside an association only once seated, except to unblock a BDE nobody manages).
 *
 * THE ONE fragment of that rule, read by the decision queue (`MAY_DECIDE_SQL`, and so `mayDecide`'s
 * SQL twin) and by the bell gate of `association_request_pending`, so the two never disagree.
 */
export function bdeHasNoAssoManagerSql(bdeColumn: string): string {
  return `NOT EXISTS (SELECT 1 FROM association_members nm
  WHERE nm."associationId" = ${bdeColumn} AND (nm.permissions & ${AssociationPermissionFlag.MANAGE_ASSO}) <> 0)`;
}
