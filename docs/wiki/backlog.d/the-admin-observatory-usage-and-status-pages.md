## P2 - The admin observatory: /admin/usage and /admin/status get the same rebuild as /admin/storage

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Owner, 2026-12-06: rebuild `/admin/storage`, `/admin/usage` and `/admin/status` as ONE observatory -
global totals, time series, distributions, charts - aggregates only, never a person (charter
principle 3). **Slice 1 shipped: `/admin/storage`** ([admin](../frontend/modules/admin.md#the-observatory-adminstorage-owner-2026-12-06)).
Scope stays these three pages.

### Left to build

- **`/admin/usage`**: the page already draws distinct people per day/week/month, the hour map and
  daily activity ([usage-dashboard](../usage-dashboard.md)). Left: global totals as tiles (accounts,
  active in the last 30 days: 619 and about 386 measured on production on 2026-12-06), growth per
  month, and the `BarChart` / `LineChart` components shared with the storage page. Compute the
  account totals server-side in ONE implementation (core-service owns the account table), return
  aggregated series only.
- **`/admin/status`**: keeps its health role (services, versions, queues, presence census); present it
  with the same tiles and chart components, and say "not measured" for a service that did not answer.

### Rules carried over from slice 1

- Charts are `lib/components/admin/BarChart.svelte` and `LineChart.svelte`, colours from the
  `--chart-series-N` tokens; no new dependency.
- A missing figure is `null` and drawn as "not measured", never zero.
- No user id, name or email in a response or on screen; a per-owner figure is a histogram or
  percentiles, never a ranked list. Every endpoint gets a test that serialises its answer and fails
  on an identity it was fed.
