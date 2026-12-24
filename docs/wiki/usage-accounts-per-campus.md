# Usage dashboard: accounts per campus

Part of the [usage dashboard](usage-dashboard.md).

**Owner, 2026-12-24.** `GET /api/users/admin/account-totals` (core-service, global admin only) also answers `byCampus`: the accounts
per campus slug, most first, plus a `campus: null` row for accounts with no campus (`admin-account-totals.ts`).
The campus of an account is read in ONE place, the `CAMPUS_MEMBERSHIP_SQL` fragment (today `users.campus`); when a
person may hold several campuses (per-cursus campuses), repoint that fragment only. The count is DISTINCT
accounts per campus, so a person is counted once per campus they belong to and **the rows can add up to more than
the total number of accounts**; the page says so under the chart. The page names campuses through the profile's
campus label (Paraglide fr and en), an unknown slug showing as itself. Active people per campus is NOT
shown: the usage counters are keyed HyperLogLogs that never hold an account id, so no campus can be attached
to them without storing one (charter principle 3).

