## P1 - Sealed community state: E3 and E4, the server stops and the held migration

target: 1.12.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - sealed community state: the mirrored heal seals what already exists (built 2026-12-23, to run and to measure)

_Found 2026-12-23 (lead's measurement): production holds 22 communities and 47 salons, ALL with plaintext names, and `sealed_state_records` is EMPTY. The writer switch has been on since 1.12.1, but a record is written only when a holder renames, creates or relabels ON PURPOSE (`origin: authored`), and nobody has._

**The gap.** The heal that seals the names that ALREADY exist (`originHint: mirrored`, refused by the server until this entry) is named in [the protocol](../protocols/sealed-names-slice-e1-protocol.md#6-the-dual-write-and-the-heal-b6) and [the E1b entry](p1-sealed-community-state-slice-e1b-the-writers.md) as "its own step between E2 and E3", and the writers page pointed at a "section 10" that does not exist. No entry plans it. **Without it E3 can never stop serving the plaintext and E4 can never null it: a community nobody renames has no record, so a device that cannot open one would show a generic word for every name.** It is a blocker of E3 and E4, not a refinement.

**BUILT 2026-12-23 (draft pull request, ships with the next pre-release; [page](../protocols/sealed-names-mirrored-heal.md)):**
- The server accepts `originHint: mirrored`, stores it labelled `mirrored`, and refuses it over an `authored` record, current or pending, by a 409 `sealed_state_mirrored_over_authored` decided in the insert statement itself (and again at the confirm).
- A permission holder's device seals the plaintext the server serves ONLY from a button in the community's admin panel (an explicit, logged step), sequential, from the LEADER tab only, over the scopes the list answer reports without a record; a scope that already holds one is never touched, so a community with no record gets exactly one per scope. It signs a name the server could have changed, which is why the label stays `mirrored`.
- Tests: the server integration spec (mirrored accepted, refused over current and pending authored, per kind, the confirm re-check, a second heal finding the record, each proved by a mutation), `stateHeal.test.ts` (missing scopes, sequential, leader only, only what is missing, moved revisions, stop and refusal), `stateWriter.test.ts` (origin, already-sealed), `CommunitySealNames.test.ts` (nothing runs without the tap).

**What remains (before E3 and E4):**
- **Run it** on dev, then on production once the build carrying the button is installed: an administrator of each community taps "Chiffrer les noms" on a leader tab (22 communities and 47 salons on 2026-12-23). The lead may run it with a test administrator account on communities it owns; a community of someone else is run by one of its own administrators or by the owner.
- **The measured proof before E4**, written as three read-only readings in [the page](../protocols/sealed-names-mirrored-heal.md#the-measured-proof-before-e4-the-lead-takes-it-how): every community, role set and salon has a current record (SQL counts, expected 0 missing); every current record is current against the plaintext revision (expected 0 behind); and a device OTHER than the writer opens them all (`[STATE] community <id8>: N record(s) served, M opened` with M = N). The measurement is the lead's.
- Two cases the step does not heal, named on the page: a scope whose record was erased to a tombstone, and a record left behind by an old client's rename (the plaintext stays the authority while newer; how it is settled before E3 is open).
- **A choice the owner may reverse:** the step is a button an administrator taps, not an automatic seal at the first administrator's listing, because the device signs a name the server served. The cost is that someone with the permission must tap it in each of the 22 communities; the automatic variant is one small change (call `healCommunityState` once per community from the administrator's listing, behind a switch) if that cost is too high.

### P1 - sealed community state, slice E3: the server stops accepting and serving the plaintext


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E3 follows E2 behind a floor)._

The server refuses the plaintext community and channel names and slug and stops serving them, behind the version floor that carries E2 (the [floor rule](../protocols/sealed-names.md) as for slice C). Needs E2 shipped one stable earlier.

### P1 - sealed community state, slice E4: the held migration nulling the names and the slug, and the slug's index


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E4 follows E3)._

The held migration nulls `channel_workspaces.name`, `channel_workspaces.slug` and `channels.name` and drops the slug's unique index, with a before and after count, one stable after E3 (a rollback target must serve no plaintext). Held (`-- canari:hold-for-owner`): its approval line is merged by the owner or by the lead under the 2026-11-03 delegation, and the counts are read on dev first, then on production by a read-only measure (as slice D's was).
