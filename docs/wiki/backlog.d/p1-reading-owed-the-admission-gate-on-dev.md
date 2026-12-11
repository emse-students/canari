## P1 - Reading owed - The admission commit gate's disarmed reading on dev (slice 4)

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: rig seats, read-only dev DB
reading-procedure: Rerun ADM-11 and ADM-12 (admitrows.mjs) on the current dev alpha, then SELECT kind,count(*) FROM uninvited_entries WHERE kind LIKE 'gate-%' GROUP BY kind; PASS = zero rows.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [slices 4 and 5](p1-admission-fix-forward-unfreeze-and-never-drop.md). The gate's reading is BUILT
(2026-12-01, [slice 4](../protocols/admission-fix-forward.md#slice-4---the-refusal-belongs-to-the-ordering-point-designed-2026-12-01)).
On dev, once a pre-release carries it: run ADM-11/12 again, then read

`SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'gate-%' GROUP BY kind;`

Zero is expected: clients at slice 3's build send no such commit. Delete this entry when read. The
production half (14 days) is in [the production readings](p1-admission-fix-forward-the-production-readings.md).

**Procedure for the lead (2026-12-10: the bench, the web and dev; nothing here needs the owner's hand).**

1. On dev, rerun ADM-11 and ADM-12 of tools/cross-client-harness on the current dev alpha.
2. Read-only on the dev database: `SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'gate-%' GROUP BY kind;`.
3. PASS: zero rows (clients at slice 3's build send no gated commit). Any row: keep the entry and name the kind. The production half stays in the production-readings entry.
