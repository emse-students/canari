## P2 - Admin: people, queues as views, view-as-member, account suspension and the observatory

target: 1.12.1

_Consolidated by chantier (owner decision, 14 December 2026). Decisions: [admin people](../decisions/owner-decisions-of-2026-12-06-admin-people.md); S6 and S7 shipped 2026-12-17; S8 and the observatory remainder below._

### A platform admin suspends an account, in Canari only (owner, 2026-11-19)

Decided 2026-11-19 ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): a SUSPENSION, stronger than the mute. In Canari only, by the platform admin alone, reversible and journaled. **Designed 2026-12-17, not built**: [the design](../decisions/2026-12-17/account-suspension-design.md) settles the refusal point (`/api/auth/verify`, refresh, WebSocket token), the person's screen, the devices' state and the journal; left: the verified inventory of every authenticated route (with the spec that asserts it), and the migration number. S8's UI half: an end-sessions action next to suspension on the Moderation tab, no sessions tab.

### Admin tool - "Voir en tant que": a platform admin sees the feeds as one chosen member sees them

**Built 2026-12-19** (owner: read-only, NO trace; [the decision](../decisions/2026-12-19/admin-view-as-no-trace.md), which refuses the journal the 2026-12-17 [design](../decisions/2026-12-17/admin-view-as-member-design.md) proposed): `/admin/people/<id>/view-as` shows the five chronological feeds with the doors that open each post, server side `AdminViewAsController` (global admin, GET only, one feed implementation, no cache, no snapshot). Left: the **reading** (closed when read on the web by an admin against two test accounts on different campuses and formations - `Reading owed - ` entry to open when the pre-release serves dev), and the institutions' own feeds if wanted.

### P2 - The admin observatory: what is left

`/admin/storage`, `/admin/usage` (account total, active this month, new accounts per month) and `/admin/status` (shared chart, "not measured") are rebuilt ([admin](../frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)). Left: the **active in the last 30 days** figure, which needs a distinct-count over a rolling window that the usage service does not keep (it keeps calendar days, weeks and months), so `/admin/usage` shows the calendar month's people instead; and a status tile per service beyond the live connections (core-service, social-service health), which needs a health read per service. Both need a decision on what the usage service may keep, so they wait.
