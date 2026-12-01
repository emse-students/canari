## The owner's decisions of 2026-12-01 - who a report is told to

Recorded so no question answered here is asked again. Asked after a BDE moderator saw a report about
a post of their BDE's spaces only as a badge, while the platform admins got a bell row and a push ([admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

1. **A report is told to the regulators of its scope** (owner: *"Oui, ceux du périmètre"*). By bell AND
   push, to every account the moderation queue's own scope admits for it (`reportInBdeScopeSql`): the
   members holding `MODERATE` in the BDE whose spaces hold the content, or in the institution whose
   content it is. Cleared for all of them as soon as anyone handles the report.
2. **The platform admins stay told of every report** (owner: *"Oui, toujours"*), whatever scope covers it.
3. **A reported community NICKNAME is told to that community's moderators, the platform admins as
   recourse** (owner: *"Modérateurs, admins en recours"*). The community's members whose roles grant
   moderation, never the reported person nor whoever set the reported nickname (a moderator never
   judges their own case, as the community's list already rules); the platform admins are told ONLY
   when no moderator of the community can judge it. The global queue keeps listing it to the admins
   either way. The lead's readings, reversible: a reporter who is the community's only able moderator
   is told nothing and the admins neither (they can act); the community moderators get their OWN
   notice, `community_nickname_report` (floor `1.8.5`), which opens the notifications list and says to
   judge it from "Modifier les pseudos", since no route opens a community's panel; the admins' recourse
   is their ordinary `admin_report`; the community moderators' badge is NOT the moderation queue's,
   which they cannot open.

**How the notice is kept, and why it is coarse** (review of #4347, the lead, reversible). The
`admin_report` row is served while the report waits and its reader is a global admin or still holds
`MODERATE` somewhere - the SCOPE is not re-asked per row. The row exists only because the announce
chose its reader through the scope, and `/admin/moderation` applies the scope itself to every list and
act; re-asking the scope tree per bell row was a correlated scan of posts and comments on every bell
read. So revoking a grant clears the row only coarsely: a moderator who loses `MODERATE` everywhere
loses it, one whose scope merely shrinks keeps it until the report is handled. Accepted, because the
row carries no content - it says "a report waits" and opens a queue that no longer lists what is out of
reach. The community notice, a far smaller set, IS re-asked exactly (the community's grant, never their
own case). A notice covers a later report on the same subject only for the readers whose bells hold
it, per type (`reportAlreadyToldSql`): a community notice its moderator can no longer see never
absorbs the admins' recourse, and a moderator named since is told.

**Charter.** Principle 3 ([principes](../../principes.md), your attention is not for sale): a moderator
is told only of a report they can act on, once per reported subject, and the notice leaves every bell
the moment anyone handles it. Principle "chaque lieu se régule seul"
([moderation-authority](../moderation-authority.md#the-principle---chaque-lieu-se-regule-seul-owner-2026-11-15)):
the place's own regulators hear of it first.

**Amends** decision 13 of [2026-11-18](owner-decisions-of-2026-11-18.md#the-afternoon-after-the-stable)
(notices to the global admins only) for reports, and decision 6 of
[2026-11-15](../moderation-authority.md) (a reported nickname goes to its community's moderators: now
also by a notice). Built: `REPORT_REGULATORS_SQL` (`admin-queue-signal.service.ts`),
`AdminQueuesService.announceReport`, the `admin_report` and `community_nickname_report` bell gates
(`posts/bell-row-gates.ts`); proved in `bde-moderation.integration.spec.ts`.
