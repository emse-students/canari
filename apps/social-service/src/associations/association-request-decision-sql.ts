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

/**
 * Who decides request `r` (`$1` the account, `$2` whether it is a platform admin): a MANAGE_ASSO holder
 * of the BDE, or a platform admin where the BDE has none. `mayDecide` is the same rule in code; the
 * decision queue and the navigation badge (`AdminQueuesService`) read THIS one fragment, so the badge
 * never counts a request the queue would not list.
 */
export const REQUEST_MAY_DECIDE_SQL = `(EXISTS (SELECT 1 FROM association_members qm
    WHERE qm."associationId" = r."bdeId" AND qm."userId" = $1
      AND (qm.permissions & ${AssociationPermissionFlag.MANAGE_ASSO}) <> 0)
  OR ($2::boolean AND ${bdeHasNoAssoManagerSql('r."bdeId"')}))`;
