## P1 - the admission fix-forward: the production readings behind their waits

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [the admission rule's fix-forward](../protocols/admission-fix-forward.md) and
[slices 4 and 5](p1-admission-fix-forward-unfreeze-and-never-drop.md): everything built is on `main`,
and what is left is READINGS on production, each behind a wait of two weeks of production that cannot
end before `1.9.0` ships on 2026-12-09. Read-only, by the lead; the queries are on
[admission-fix-forward](../protocols/admission-fix-forward.md).

1. **Slice 1's two statements**, once the stable carrying it has served 14 days.
2. **The members' count by `kind`** (`new-person`, `returning`, `direct-peer`, `unvouched-device`): one
   `GROUP BY` on `uninvited_entries`, once the table has held two weeks of production
   ([mls-protocol](../protocols/mls-protocol.md#the-count-is-a-table-uninvited_entries-migration-053-2026-11-17)).
3. **Slice 4's production reading (c)**: the `gate-%` kinds of `uninvited_entries`, 14 days counted from
   the production deploy of the stable carrying the disarmed gate, read with (a) and (b). The
   emission side's own 14-day measurement runs 2026-12-06 to 2026-12-20
   ([its entry](p1-admission-fix-forward-the-emission-side.md)).

The re-arm (slice 5) stays in the slices 4 and 5 entry: it waits on these readings.
