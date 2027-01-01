## P1 - Hide community names from the server: stop serving the plain names (held migration, after the readers)

target: 1.12.7

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - sealed community state: the mirrored heal seals what already exists (built and merged 2026-12-23, #5229, in `1.12.3-alpha.2`; to run and to measure)

_Found 2026-12-23 (lead's measurement): production holds 22 communities and 47 salons, ALL with plaintext names, and `sealed_state_records` is EMPTY. The writer switch has been on since 1.12.1, but a record is written only when a holder renames, creates or relabels ON PURPOSE (`origin: authored`), and nobody has._

**The gap.** The heal that seals the names that ALREADY exist (`originHint: mirrored`, refused by the server until this entry) is named in [the protocol](../protocols/sealed-names-slice-e1-protocol.md#6-the-dual-write-and-the-heal-b6) and [the E1b entry](p1-sealed-community-state-slice-e1b-the-writers.md) as "its own step between E2 and E3", and the writers page pointed at a "section 10" that does not exist. No entry plans it. **Without it E3 can never stop serving the plaintext and E4 can never null it: a community nobody renames has no record, so a device that cannot open one would show a generic word for every name.** It is a blocker of E3 and E4, not a refinement.

**BUILT 2026-12-23 (#5229, merged; [page](../protocols/sealed-names-mirrored-heal.md)):**
- The server accepts `originHint: mirrored`, stores it labelled `mirrored`, and refuses it over an `authored` record, current or pending, by a 409 `sealed_state_mirrored_over_authored` decided in the insert statement itself (and again at the confirm).
- A permission holder's device seals the plaintext the server serves AUTOMATICALLY (owner, 2026-12-23: nothing to tap), from the listing of a community it manages, once per account and community per app session, logged at every step, sequential, from the LEADER tab only, over the scopes the list answer reports without a record; a scope that already holds one is never touched, so a community with no record gets exactly one per scope. It signs a name the server could have changed, which is why the label stays `mirrored`. A record erased to a tombstone is written again above the floor the 409 names; a reader refuses a row whose clear origin differs from the signed one.
- Tests: the server integration spec (mirrored accepted, refused over current and pending authored, per kind, the confirm re-check, the race with an UNCOMMITTED authored PUT held open on a second connection, a second heal finding the record, each proved by a mutation), `stateHeal.test.ts` (missing scopes, sequential by hand-resolved promises, leader only, only what is missing, moved revisions, stop and refusal, the automatic trigger once per account and community), `stateWriter.test.ts` (origin, already-sealed, the tombstone floor), `stateReader.test.ts` (origin agreement), `sealedNamesWiring.test.ts` (only a manager's listing starts it).

**What remains (before E3 and E4):**
- **Let it run** on dev, then on production once the build carrying it is installed: it starts by itself when an administrator's device lists a community (22 communities and 47 salons on 2026-12-23), so the lead only needs administrator test accounts to see it on dev, and then waits for the real administrators to open the app. The proof below says when it is done.
- **The measured proof before E4**, written as three read-only readings in [the page](../protocols/sealed-names-mirrored-heal.md#the-measured-proof-before-e4-the-lead-takes-it-how): every community, role set and salon has a current record (SQL counts, expected 0 missing); every current record is current against the plaintext revision (expected 0 behind); and a device OTHER than the writer opens them all (`[STATE] community <id8>: N record(s) served, M opened` with M = N). The measurement is the lead's.
- **Built 2026-12-30 (owner, "Réécrire seulement un nom en retard"):** a record left behind by an old client's rename is re-sealed as `mirrored` by the heal, the server accepting it over an authored record ONLY when that record's `basedOnPlainRev` is behind the plaintext revision (in the insert statement and at the confirm, [page](../protocols/sealed-names-mirrored-heal.md)). The reader keeps "the record wins only when `basedOnPlainRev` >= the plaintext revision"; with one record per scope nothing chooses between origins. The proof's second reading (0 behind) is what says the heal has run everywhere.
- **Owed with the MLS worker host:** with the worker host on, `runsHere()` is false in every tab and the heal (like every state write) answers `not-leader`; the change routing the writers through `handOver` must carry both ([page](../protocols/sealed-names-mirrored-heal.md)).

### P1 - sealed community state, slice E3: the server stops accepting and serving the plaintext


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E3 follows E2 behind a floor)._

The reader-side choice between an `authored` and a `mirrored` record is settled (2026-12-30): one record per scope, the reader keeps its revision rule ([heal page](../protocols/sealed-names-mirrored-heal.md)).

The server refuses the plaintext community and channel names and slug and stops serving them, behind the version floor that carries E2 (the [floor rule](../protocols/sealed-names.md) as for slice C). Needs E2 shipped one stable earlier.

**Exit condition, explicit (owner, 2026-12-30):** E3 is done only when the heal-from-plaintext path (`stateHeal.ts` sealing what `GET workspaces/:id/detail` served) AND the plaintext `name` of `PATCH workspaces/:id/name` and of the `workspace.updated` broadcast are removed: while they exist, the heal's source can be steered by the server ([accepted until E3](../protocols/sealed-names-mirrored-heal.md#what-is-not-covered-and-stays-owed)).

### P1 - sealed community state, slice E4: the held migration nulling the names and the slug, and the slug's index


_2026-12-14: split per step from [slice E1](../protocols/sealed-names.md#the-remaining-steps-in-order---the-slicing-2026-12-01) (owner, E4 follows E3)._

The held migration nulls `channel_workspaces.name`, `channel_workspaces.slug` and `channels.name` and drops the slug's unique index, with a before and after count, one stable after E3 (a rollback target must serve no plaintext). Held (`-- canari:hold-for-owner`): its approval line is merged by the owner or by the lead under the 2026-11-03 delegation, and the counts are read on dev first, then on production by a read-only measure (as slice D's was).
