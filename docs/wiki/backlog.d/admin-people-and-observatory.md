## P2 - Admin: people, queues as views, account suspension and the observatory

target: 1.12.2

_Consolidated by chantier (owner decision, 14 December 2026). Decisions: [admin people](../decisions/owner-decisions-of-2026-12-06-admin-people.md); S6, S7 and view-as-member shipped (view-as: [decision](../decisions/2026-12-19/admin-view-as-no-trace.md), read on dev 2026-12-19); S8 and the observatory remainder below._

### A platform admin suspends an account, in Canari only (owner, 2026-11-19)

Decided 2026-11-19 ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): a SUSPENSION, stronger than the mute. In Canari only, by the platform admin alone, reversible and journaled. **Designed 2026-12-17, not built**: [the design](../decisions/2026-12-17/account-suspension-design.md) settles the refusal point (`/api/auth/verify`, refresh, WebSocket token), the person's screen, the devices' state and the journal; left: the verified inventory of every authenticated route (with the spec that asserts it), and the migration number. S8's UI half: an end-sessions action next to suspension on the Moderation tab, no sessions tab.

### P2 - The admin observatory: what is left

`/admin/storage`, `/admin/usage` (account total, active this month, new accounts per month) and `/admin/status` (shared chart, "not measured") are rebuilt ([admin](../frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)). Left: the **active in the last 30 days** figure, which needs a distinct-count over a rolling window that the usage service does not keep (it keeps calendar days, weeks and months), so `/admin/usage` shows the calendar month's people instead; and a status tile per service beyond the live connections (core-service, social-service health), which needs a health read per service. Both need a decision on what the usage service may keep, so they wait.
