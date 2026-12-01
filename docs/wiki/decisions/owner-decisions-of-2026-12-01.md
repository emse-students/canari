## The owner's decisions of 2026-12-01 - who a report is told to

Recorded so no question answered here is asked again. Asked after a BDE secretary holding `MODERATE`
in her BDE saw a report about a post of her spaces only as a badge, while the platform admins got a
bell row and a push ([admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)).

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
   is told nothing and the admins neither (they can act); the community moderators' notice opens the
   notifications list and says to judge it from "Modifier les pseudos", since no route opens a
   community's panel; their badge is NOT the moderation queue's, which they cannot open.

**Charter.** Principle 3 ([principes](../../principes.md), your attention is not for sale): a moderator
is told only of a report they can act on, once per reported subject, and the notice leaves every bell
the moment anyone handles it. Principle "chaque lieu se régule seul"
([moderation-authority](../moderation-authority.md#the-principle---chaque-lieu-se-regule-seul-owner-2026-11-15)):
the place's own regulators hear of it first.

**Amends** decision 13 of [2026-11-18](owner-decisions-of-2026-11-18.md#the-afternoon-after-the-stable)
(notices to the global admins only) for reports, and decision 6 of
[2026-11-15](../moderation-authority.md) (a reported nickname goes to its community's moderators: now
also by a notice). Built: `REPORT_REGULATORS_SQL` (`admin-queue-signal.service.ts`), `AdminQueuesService.announceReport`, the
`admin_report` bell gate (`posts/bell-row-gates.ts`); proved in `bde-moderation.integration.spec.ts`.
