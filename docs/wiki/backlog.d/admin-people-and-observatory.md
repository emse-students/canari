## P2 - Admin: people, queues as views, view-as-member, account suspension and the observatory

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026). Decisions: [admin people](../decisions/owner-decisions-of-2026-12-06-admin-people.md); order S6, S7, then S8._

### A platform admin suspends an account, in Canari only (owner, 2026-11-19)

Decided 2026-11-19 ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): a SUSPENSION, stronger than the mute. In Canari only (MiConnect and the sites untouched), by the platform admin alone (never a BDE, [moderation-authority](../moderation-authority.md#sanctions)), reversible and journaled. Not built: no suspension state exists in core-service.

To build: the refusal lives where EVERY service honours it (core-service session and refresh, WebSocket tokens, chat-delivery, media routes: a refused session, never a per-screen check); what the person sees on sign-in (Paraglide); the devices' encrypted state kept, not wiped; whether conversations show anything to others (charter principle 1); the GDPR register row; a spec that every authenticated route refuses a suspended account. S8's UI half: an end-sessions action next to suspension on the person page, no sessions tab.

### Admin tool - "Voir en tant que": a platform admin sees the feeds as one chosen member sees them

Not built. A TEST tool (owner, 2026-11-19, [decisions](../decisions/owner-decisions-of-2026-11-19.md)) to check the audience model (`apps/social-service/src/spaces/reader-spaces.ts`) on real data.

- Platform admins only; FEEDS and POSTS only (Campus feed and tabs, CanaReels, institutions' feeds), never messages; a "Voir en tant que" button picks a member.
- Read-only: no reaction, comment, vote or seen mark written as the member, none of their state touched.
- NO trace and no notification (owner: "Aucune trace, c'est juste un outil de tests"): never add an audit row by default.
- The server computes the feed through the ONE implementation the member's own feed uses, behind the global-admin guard, from an explicit `asUserId` the reading user's identity never supplies. Tests: a non-admin is refused; the admin's result equals the member's own feed for the same cursor; nothing is written on the member's behalf. Paraglide on the first draft.
- Closed when read on the web by an admin against two test accounts on different campuses and formations, whose feeds differ as the model says.

### P2 - Admin people: the two queues become views, old routes redirect (S6)

`/admin/alumni-duplicates` and `/admin/profile-corrections` are still standalone pages. Fold them into the people page as `?view=corrections` and `?view=duplicates`; deep links and the push notice keep working.

### P2 - Admin people: the tabs are filled (S7)

The person page (`frontend/src/routes/admin/people/[id]`) has no tabs yet. Fill: Roles et acces, Corrections, Identite Alumni (the only place for the e-mail and last sign-in disclosure), Moderation.

### P2 - The admin observatory: /admin/usage and /admin/status get the same rebuild as /admin/storage

Owner, 2026-12-06: ONE observatory, aggregates only, never a person (charter principle 3). `/admin/storage` shipped ([admin](../frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)). Left, scope stays these three pages:

- **`/admin/usage`** (already draws distinct people per day/week/month, hour map, daily activity, [usage-dashboard](../usage-dashboard.md)): add global totals as tiles (accounts, active in the last 30 days), growth per month, and the shared `BarChart` / `LineChart`. Account totals computed server-side in ONE implementation (core-service owns the account table), aggregated series only.
- **`/admin/status`**: keeps its health role; present it with the same tiles and chart components, and say "not measured" for a service that did not answer.

Rules from slice 1: charts are `lib/components/admin/BarChart.svelte` and `LineChart.svelte` with the `--chart-series-N` tokens, no new dependency; a missing figure is `null`, drawn "not measured", never zero; no user id, name or email in a response or on screen (a per-owner figure is a histogram or percentiles, never a ranked list); every endpoint gets a test that serialises its answer and fails on an identity it was fed.
