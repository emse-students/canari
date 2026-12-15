## P2 - Admin: people, queues as views, view-as-member, account suspension and the observatory

target: 1.11.0

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### A platform admin suspends an account, in Canari only (owner, 2026-11-19)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

**Decided by the owner on 2026-11-19** ([decisions](../decisions/owner-decisions-of-2026-11-19.md)), answering the
question parked on 2026-11-15: Canari gains a sanction stronger than the mute - a SUSPENSION.

- **In Canari only.** The person can no longer use Canari; MiConnect and the other sites are untouched
  (nothing is asked of the identity provider).
- **The platform admin alone** decides it; a BDE does not have this power
  ([moderation-authority](../moderation-authority.md#sanctions)).
- **Reversible and journaled**, like every moderation act.

**Owed (design, then build):** where the refusal lives so EVERY service honours it (core-service's
session and refresh, the WebSocket tokens, chat-delivery and the media routes - a refused session, never
a per-screen check); what the person sees on sign-in (Paraglide); what happens to their devices'
encrypted state (kept, not wiped: a lifted suspension restores the account); whether their
conversations show anything to others (principle 1 of the [charter](../../principes.md)); the GDPR
register row (a new processing); and a spec that every authenticated route refuses a suspended account.

_2026-12-14: folded in `admin-people-s8-suspension` (the UI half)._ Admin people S8 is the surface of this entry: an end-sessions action next to suspension on the person page, and no sessions tab; the view-as half is the section on viewing the feeds as a member, below. Decisions: [admin people](../decisions/owner-decisions-of-2026-12-06-admin-people.md). It is built after S6 and S7 and after the refusal above exists.

### Admin tool - "Voir en tant que": a platform admin sees the feeds as one chosen member sees them


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

Asked by the owner on 2026-11-19, its four answers taken the same day ([decisions](../decisions/owner-decisions-of-2026-11-19.md)).
It is a TEST tool: the audience model (campus x formation x public,
`apps/social-service/src/spaces/reader-spaces.ts`, [reform](../spaces-and-audiences-reform.md)) is
hard to check by hand, and the [audience audit](../decisions/audience-audit-2026-11-14.md) had to read it from the
code. With this a platform admin checks it on the real data.

**What was decided:**

- **Who:** platform (global) admins only, like every other moderation tool.
- **What:** the FEEDS and POSTS only - the Campus feed and its tabs, CanaReels, the institutions'
  feeds - exactly as the chosen member's reader spaces select them. **Never their messages**:
  they are end-to-end encrypted and out of reach anyway, and principle 1 of the
  [charter](../../principes.md) protects them. No events, forms, communities or profile in this
  first version.
- **Where:** a "Voir en tant que" button in the admin interface: pick a member, then the feeds
  are shown as that member's reader spaces select them. Read-only: no reaction, comment, vote or
  "seen" mark is written as the member, and none of the member's own state (read marks, ranking
  signals, the daily cap) is touched.
- **Trace:** none. The owner's words: *"Aucune trace, c'est juste un outil de tests."* The
  person is not notified, and no audit row is written. This is the owner's decision against the
  lead's recommendation (an audit-log row). Recorded here so nobody adds one by default.

**Built as (the design the lead owes):** the server computes the feed for the chosen user's reader
spaces (one implementation, the one the member's own feed uses - never a copy), behind the
global-admin guard, from an explicit `asUserId` parameter that the reading user's identity never
supplies. A test proves three things: a non-admin is refused; the admin's result equals the
member's own feed query for the same cursor; and nothing is written on the member's behalf.
Strings go through Paraglide on the first draft.

**Closed when:** it is built, and read on the web by an admin against two test accounts on
different campuses and formations, whose feeds must differ the way the model says.

### P2 - Admin people: the two queues become views, old routes redirect (S6)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

?view=corrections and ?view=duplicates; deep links and the push notice keep working. Decisions: [admin people](../decisions/owner-decisions-of-2026-12-06-admin-people.md).

### P2 - Admin people: the tabs are filled (S7)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Roles et acces, Corrections, Identite Alumni (the only place for the e-mail and last sign-in disclosure), Moderation. Decisions: [admin people](../decisions/owner-decisions-of-2026-12-06-admin-people.md).

### P2 - The admin observatory: /admin/usage and /admin/status get the same rebuild as /admin/storage


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Owner, 2026-12-06: rebuild `/admin/storage`, `/admin/usage` and `/admin/status` as ONE observatory -
global totals, time series, distributions, charts - aggregates only, never a person (charter
principle 3). **Slice 1 shipped: `/admin/storage`** ([admin](../frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)).
Scope stays these three pages.

#### Left to build

- **`/admin/usage`**: the page already draws distinct people per day/week/month, the hour map and
  daily activity ([usage-dashboard](../usage-dashboard.md)). Left: global totals as tiles (accounts,
  active in the last 30 days: 619 and about 386 measured on production on 2026-12-06), growth per
  month, and the `BarChart` / `LineChart` components shared with the storage page. Compute the
  account totals server-side in ONE implementation (core-service owns the account table), return
  aggregated series only.
- **`/admin/status`**: keeps its health role (services, versions, queues, presence census); present it
  with the same tiles and chart components, and say "not measured" for a service that did not answer.

#### Rules carried over from slice 1

- Charts are `lib/components/admin/BarChart.svelte` and `LineChart.svelte`, colours from the
  `--chart-series-N` tokens; no new dependency.
- A missing figure is `null` and drawn as "not measured", never zero.
- No user id, name or email in a response or on screen; a per-owner figure is a histogram or
  percentiles, never a ranked list. Every endpoint gets a test that serialises its answer and fails
  on an identity it was fed.
