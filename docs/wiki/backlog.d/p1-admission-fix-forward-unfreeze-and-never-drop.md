## P1 - the admission fix-forward, slices 4 and 5: the refusal belongs to the commit gate - read it disarmed, then re-arm it there behind its gate

target: 1.9.1

_2026-12-07: slice 4's production reading (c) and its dev reading are HANDED OVER (owner, "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md)) to [the production readings entry](p1-admission-fix-forward-the-production-readings.md), `1.9.1`, and slice 4's DEV reading (ADM-11/12 and the `gate-%` query) to [its own `1.9.0` entry](p1-reading-owed-the-admission-gate-on-dev.md); only the re-arm (slice 5, about a week of build) stays here, at `1.9.1`, and waits on those readings._

_2026-12-07: slice 4's production reading (c) is HANDED OVER (owner, "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md)) to [the production readings entry](p1-admission-fix-forward-the-production-readings.md), `1.9.1`; the re-arm stays here and waits on it._

_2026-12-05: moved to 1.9.0 when 1.9.0 was cut to a weekly size (every P1 stays in 1.9.0; owner, 2026-12-05)._

Slices 4 and 5 of [the admission fix-forward](../protocols/admission-fix-forward.md#the-slices-in-order).
Planned 2026-11-25 as "an unfreeze path, then never drop frames and re-arm"; **re-designed
2026-12-01** ([slice 4](../protocols/admission-fix-forward.md#slice-4---the-refusal-belongs-to-the-ordering-point-designed-2026-12-01)):
a refusal made by a MEMBER cannot be lifted - the server has already moved the epoch, so a member
that does not merge the commit is frozen by construction. The refusal belongs to the commit gate,
before the advance, where it leaves nothing (no freeze, no dropped frame, no split), so there is no
unfreeze path to build and no frame-dropping to undo.

4. **The gate's reading, DISARMED. BUILT 2026-12-01.** For every external commit into a group
   conversation the commit gate reads, on the base it stores at the commit's base epoch, whether the
   committer's user holds a leaf (`groupInfoHoldsUser`), refuses nothing, and counts `gate-no-leaf` /
   `gate-unread` in `uninvited_entries` after the lock is released - the gate's statement (c), one
   row per accepted commit that no client can write or lose. **Owed:** on dev once a pre-release
   carries it, ADM-11/12 run again and
   `SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'gate-%' GROUP BY kind;` read (zero
   expected: clients at slice 3's build send no such commit); on production, (c)'s 14 days, counted
   from the production deploy of the stable that carries it, read with (a) and (b).
5. **The re-arm, at the gate.** The same predicate refusing instead of counting, with a typed code an
   honest client reads as "ask a member" (slice 3's path). It waits for BOTH windows - slice 3's floor
   plus 14 days, and (c)'s own 14 days, whichever ends later - and for its three prerequisites on
   [the design page](../protocols/admission-fix-forward.md#slice-5s-prerequisites): the gate reads only
   a base the accepted commit itself wrote, read inside the commit's transaction with its row locked,
   and the members' witness either reaches the user or removes the entrant. *Size: about one week,
   then the re-arm behind its own reading.*
