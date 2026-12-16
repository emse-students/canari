# A global admin is counted and told of an agenda event only when no manager holds it

Owner (a global administrator), 2026-12-16: *"Si je suis administrateur global, je ne veux pas
recevoir une notification/rond rouge si il y a deja un gestionnaire d'evenements pour l'espace :
/admin/agenda. Ce n'est pas mon role, et c'est genant."* Charter principle 3, your attention is not
for sale ([principes](../../../principes.md)): a badge counts only work the reader has to do.

**The rule.** A pending agenda event is the platform admin's work only when it has NO event manager.
An event has a manager when at least one ACTIVE account holds the BDE agenda right over its
association (`VALIDATE_EVENTS` in the BDE of a space its audience targets,
`holdsBdeAgendaRightOverSql`). "Active" means the account still exists in `users` and still holds
its membership row; an erased account loses both. No other account state (ban, suspension) exists to
test here, so none is invented. An admin who is himself a manager counts as one and is counted as one.

**Where it applies** (all four read `eventHasManagerSql`, `SS/spaces/bde.ts`):

- the agenda queue's count and unseen count for a global admin (`AdminQueuesService`): the event is
  counted only when unmanaged, a manager's own count is unchanged;
- the `admin.queues.changed` frame (`AdminQueueSignal`): an admin is told to recount only when the
  event is unmanaged;
- the proposal's notice and push (`notifyEventValidatorsOfProposal`): the admins are added only when
  unmanaged. This REPLACES the former "a targeted space has no BDE" test: an event targeting one
  governed and one ungoverned space no longer tells the admins, and a BDE with nobody holding
  `VALIDATE_EVENTS` now does;
- a manager appearing, leaving or gaining or losing `VALIDATE_EVENTS` (`addMember`, `updateMemberRole`,
  `removeMember`) sends the `agenda-managers` frame to every admin and the account itself, so an open
  badge does not stay stale. Account erasure removes memberships in raw SQL and sends none: an
  admin's badge catches up at its next refetch;
- the bell's gate (`eventValidatorSql`): an admin's existing row clears once a manager exists.

**What does not change.** `/admin/agenda` lists every pending event and the admin can still act on
any of them (`mayValidateEvent` is untouched): only the badge, the dashboard count and the
notification are scoped. Mechanism and page:
[admin](../../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18).
