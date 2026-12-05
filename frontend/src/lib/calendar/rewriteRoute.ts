import type { AssociationCalendarFeedEvent } from '$lib/associations/api';

/**
 * The association an edit of `ev` is routed THROUGH, which is the right's own (owner, 2026-11-15,
 * decision 8 of `moderation-authority.md`): the organiser when the viewer holds PROPOSE_EVENT there
 * as a member, else an ACCEPTED co-organiser they hold it in (only accepted ones are on `coOwners`).
 * It mirrors the server's `assertMayRewriteEvent`, which reads the route's association and
 * `findCalendarEventForAssociation` the partnership. Null: the viewer cannot rewrite the event, and
 * the pencil is not drawn. A validator or the platform admin holds nothing here by that title.
 *
 * @param proposeAssocIds associations where the viewer holds PROPOSE_EVENT as a member.
 */
export function rewriteRouteOf(
  ev: Pick<AssociationCalendarFeedEvent, 'associationId' | 'coOwners'>,
  proposeAssocIds: ReadonlySet<string>
): string | null {
  if (proposeAssocIds.has(ev.associationId)) return ev.associationId;
  return ev.coOwners.find((c) => proposeAssocIds.has(c.associationId))?.associationId ?? null;
}
