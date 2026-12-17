## P1 - sealed community state, slice E1a: the readers understand a state record (E1 is split in two, E1b is the writer)

target: 1.11.2

_2026-12-14: SPLIT PER STEP (owner): this entry is E1 only, `1.11.1` (E1 is not built yet); E2 is [its own entry](p1-sealed-community-state-e2-the-readers-move-to-the-device.md) (`1.11.1`), E3 and E4 are [E3](sealed-community-state-server-and-held-migration-1-10-5.md#p1---sealed-community-state-slice-e3-the-server-stops-accepting-and-serving-the-plaintext) and [E4](sealed-community-state-server-and-held-migration-1-10-5.md#p1---sealed-community-state-slice-e4-the-held-migration-nulling-the-names-and-the-slug-and-the-slugs-index) (`1.11.2`; the tier is opened for them)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [slice E of the names entry](../protocols/sealed-names.md), so that
`1.9.0` ships on 2026-12-09 with every other P1 done. The names of groups were sealed by slices A to D;
what is left here is the COMMUNITY and salon side, which is 2 to 4 weeks of work and cannot finish
by then. Principle 1 of [Nos principes](../../principes.md) is why it stays P1.

The slicing, one draft pull request each, each safe alone (the detail is on
[sealed-names](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01)):

1. **E1** (this entry) - the state's format and its sealing under a key the community's key group (Graine) distributes, versioned by a monotone counter, written BESIDE the plaintext columns.

E2, E3 and E4 are the three entries linked above.

**E1 is split in two (2026-12-16, design review, [the design](../protocols/sealed-names.md#slice-e1---the-design-2026-12-16-revised-after-review-e1a-built-2026-12-16-e1b-waits)): READERS SHIP FIRST.** This entry is **E1a, BUILT in its pull request (2026-12-16), deleted the day it ships**: the code that parses, places, keeps and opens a `state1:` record and writes nothing - `stateScopeOf` (the one parser) and the scope, floor, repair, history-bundle, announce, mirror and retention rules at every site; the sealed format (`stateRecord.ts`); the durable note of the session each record is read from (`stateSeedNotes.ts`); the server table (migration `220`), its read endpoint and its share of the live-session list. The writer is [E1b](p1-sealed-community-state-slice-e1b-the-writers.md) (`1.12.0`), which turns on only once `minClientVersion` carries E1a. E2 moves to `1.12.1` and E3/E4 to `1.12.2`, so each follows the one before. E4 is blocked on a measured proof that every record is current and was opened by a device other than its writer.
