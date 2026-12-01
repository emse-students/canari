## Reading owed - a report's notice reaches its scope's and its community's moderators, by bell and push, and clears for all (2026-12-01)

target: 1.8.4

**Built and tested against PostgreSQL, never read on a device** ([decisions](../decisions/owner-decisions-of-2026-12-01.md);
[admin](../frontend/modules/admin.md#pending-counts-and-the-admin-notices-owner-2026-11-18)). The recipients
(`REPORT_REGULATORS_SQL`), the per-reader coverage (`reportAlreadyToldSql`) and the bell gates
(`BELL_ROW_GATE.admin_report`, `.community_nickname_report`) are proved in
`bde-moderation.integration.spec.ts`; the client's `community_nickname_report` row and its list landing
in `NotificationRow.svelte.test.ts` and `notificationTarget.test.ts`. Its floor is `1.8.5`: read it on
a `1.8.5` pre-release.

**What to read** (dev, after the pre-release deploy, on one bench phone):

1. **A BDE moderator.** A bench account holding MODERATE in a BDE, not a platform admin; a second account
   of a space it governs reports a personal post there. Expected: the push "Nouveau signalement", the
   bell row, the badge; social-service logs `[ADMIN_QUEUES] admin_report <id> told to N of N handler(s)`
   with the moderator counted. Tapping opens `/admin/moderation` listing it; a platform admin dismissing
   it takes the row off the moderator's bell.
2. **A community moderator.** In a bench community, a member reports another's nickname. Expected: the
   community's moderator gets the push "Pseudo signalé", which opens the notifications list; the row
   says to judge it from "Modifier les pseudos"; clearing it there takes the row off the bell. No
   platform admin is told.
3. **Control**: a report outside that BDE's spaces reaches the platform admins only.

**What closes it**: 1 and 2 pass on one bench phone, and 3 holds.
