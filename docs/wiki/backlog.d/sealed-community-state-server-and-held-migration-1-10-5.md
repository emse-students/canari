## P1 - Sealed community state: E3 and E4, the server stops and the held migration

target: 1.12.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - sealed community state: the mirrored heal seals what already exists (nothing planned it until 2026-12-23)

_Found 2026-12-23 (lead's measurement): production holds 22 communities and 47 salons, ALL with plaintext names, and `sealed_state_records` is EMPTY. The writer switch has been on since 1.12.1, but a record is written only when a holder renames, creates or relabels ON PURPOSE (`origin: authored`), and nobody has._

**The gap.** The heal that seals the names that ALREADY exist (`originHint: mirrored`, refused by the server today) is named in [the protocol](../protocols/sealed-names-slice-e1-protocol.md#6-the-dual-write-and-the-heal-b6) and [the E1b entry](p1-sealed-community-state-slice-e1b-the-writers.md) as "its own step between E2 and E3", and the writers page pointed at a "section 10" that does not exist. No entry plans it. **Without it E3 can never stop serving the plaintext and E4 can never null it: a community nobody renames has no record, so a device that cannot open one would show a generic word for every name.** It is a blocker of E3 and E4, not a refinement.

**What would lift it (the entry to build, before E3):**
- The server accepts `originHint: mirrored` (400 today), labelled `mirrored` in the record, never over an authored one (by refusal).
- A permission holder's device seals the plaintext the server serves ONLY at an explicit, logged step, sequential, from the LEADER tab only (about 3 MB of queue rows for 31 records on a 199-seat group), over the records the list answer reports missing; it signs a name the server could have changed, which is why the label stays `mirrored` and an authored record always outranks it.
- A measured proof before E4 (the migration's counts): every community, role set and salon has a current record, opened by a device OTHER than its writer.
- Tests: a mirrored record is refused over an authored one; the heal is sequential and leader-only; a community with no record gets exactly one per scope.

### P1 - sealed community state, slice E3: the server stops accepting and serving the plaintext


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E3 follows E2 behind a floor)._

The server refuses the plaintext community and channel names and slug and stops serving them, behind the version floor that carries E2 (the [floor rule](../protocols/sealed-names.md) as for slice C). Needs E2 shipped one stable earlier.

### P1 - sealed community state, slice E4: the held migration nulling the names and the slug, and the slug's index


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E4 follows E3)._

The held migration nulls `channel_workspaces.name`, `channel_workspaces.slug` and `channels.name` and drops the slug's unique index, with a before and after count, one stable after E3 (a rollback target must serve no plaintext). Held (`-- canari:hold-for-owner`): its approval line is merged by the owner or by the lead under the 2026-11-03 delegation, and the counts are read on dev first, then on production by a read-only measure (as slice D's was).
