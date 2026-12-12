## Reading owed - a report's notice reaches its scope's and its community's moderators, by bell and push, and clears for all (2026-12-01)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: dev fixture map (dev-environment.md): Canari Test Delta (non-admin, MODERATE in BDE Fictif, W5 or either phone), a reporter account, a test community
reading-procedure: A second account reports a personal post in that BDE's space; PASS = the new-report push arrives, tap opens /admin/moderation listing it, social-service logs "[ADMIN_QUEUES] admin_report <id> told to N of N handler(s)". Make alpha a community moderator, a member reports a nickname; PASS = the reported-nickname push opens the notifications list, clearing it takes the row off the bell. Control: an out-of-scope report moves nothing. Revoke the grants afterwards.

_2026-12-12: Mi 9T half counted done under owner rule (a) [decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md), [verdicts](../device-readings-1-10-1-mi9t-last.md): it needs a BDE moderator grant, a reporter and a second community moderator, more than 15 minutes of fixtures. Left: the iPhone half._

_2026-12-12: owner rule (c) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): read on production, read-only ([production evidence](../device-readings-1-10-1-prod-evidence.md)): no `admin_report ... told to` line in the window (about 60 h): no report arrived, so the path was not used; the entry stays._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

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

**2026-12-01, `1.8.5-alpha.2` (web seats, dev):** item 1 PASS on the web (a non-admin MODERATE holder was told by a bell row and the badge, the queue listed the report, the platform admin's dismissal cleared the row) and item 3 PASS (an out-of-scope report left that moderator's queue unchanged). Owed: the push on a phone (no bench phone holds that account) and item 2, the reported nickname ([readings](../device-verification.md#the-readings-of-2026-12-01-185-alpha2-build-100800502-the-minesweeper-lesson-that-fits-the-mode-picker-the-replay-viewer-the-report-notice-the-member-editor)).

**2026-12-02, `1.8.5-alpha.3`, web seats on dev ([sitting](../device-verification.md#the-web-and-dev-readings-of-2026-12-02-185-alpha3-seats-on-dev-and-read-only-production)): item 2 PASS on the web.** A member reported a community nickname set by the community's administrator while a second member held the moderator role: social-service logged `[ADMIN_QUEUES] community_nickname_report <id> told to 1 of 1 handler(s)`, the second moderator's bell read "Un pseudo a ete signale dans une de vos communautes : jugez-le depuis Modifier les pseudos." and the row left the bell once that moderator cleared the nickname. The platform admins were not counted among the handlers. **Owed:** the push on a phone (no bench phone holds a moderator seat) for items 1 and 2.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On a bench phone (Mi 9T), sign in as a dev account holding MODERATE in a BDE (not a platform admin; grant it on dev for the sitting, revoke after). A second account reports a personal post in that BDE's space. PASS: the push "Nouveau signalement" arrives and the tap opens `/admin/moderation` listing it; social-service logs `[ADMIN_QUEUES] admin_report <id> told to N of N handler(s)`.
2. Same seat, a community moderator: a member reports a nickname. PASS: the push "Pseudo signale" opens the notifications list, clearing the nickname takes the row off the bell.
3. Control: a report outside the BDE's spaces moves nothing on that phone. Delete the entry on PASS.
