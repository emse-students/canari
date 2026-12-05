## P1 - the admission fix-forward, slice 3: a user holding no leaf asks a member instead of entering a group conversation alone

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**BUILT 2026-11-30** ([slice 3](../protocols/admission-fix-forward.md#slice-3---the-emission-side-built-2026-11-30)):
`externalJoin`'s `asANewPerson: 'ask'` answers `no_leaf_of_user` before building anything, and
`requestReAdd` passes it on both of a group's joins and asks a member as a new person (`asANewPerson`:
no push wake, one queued copy, put again only when the epoch pair or the seat moves on a `pending` seat (every pass elsewhere), the asker told a
member must add them; an Android phone still woken refuses it before the lock and remembers it).
**Ships in `1.8.4-alpha.8`**, first stable `1.8.4` (2026-12-01). **Owed:**
(2) `minClientVersion` raised to `1.8.4` (the first stable carrying it; a later one serves too) once BOTH
stores serve it (the floor rule, a production setting) - the repo records the floor at `1.8.3`
(2026-11-29), so it is not raised yet; (3) 14 days after THAT raise, the gate's measurement below.
**The 14-day clock starts at the floor's raise, not at a stable**, so it has not started: the day it
is raised is written here and into [the gate](../protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal).
*Size: one gesture, then ten minutes after the wait.*

**Reading 2026-12-05** (dev serving `1.8.7-alpha.4`, production `1.8.7`; the rig on `dev`):

- **(1) ADM-11 PASS(-DIRTY), ADM-12 PASS(-DIRTY)** - `bun archive/admitcard.mjs`, both rows in one
  run. Per row: the subject's only device revoked (`200`), the seat standing (`admitted`) with no
  active device; the new device's own word for each group, twice
  (`[MLS] externalJoin <g8>... the served tree holds no leaf of this account - not built` then
  `[READD] <g8>... externalJoin -> no_leaf_of_user`), then `[JOIN_REQUEST] <u8>... asks to join
  <g8>... - a member's answer is awaited`; the witness (one `status-unsent 503` rule per row group on
  `POST /api/mls/commit`) caught **0** commits in either group; W6 showed the card. ADM-11: Refuser
  read as `declined - their seat, not an invitation-link ask, is removed`, seat `absent`, no device
  left. ADM-12: Accepter -> `admitted`, 1 active seat, the conversation listed, the message sent after
  the Accept read (1). The invariant held on both passes (after the action, after a reload). **Dirty,
  not failed**: the subject's sign-in narration inside the window, the notepad shim's documented
  `410 NOTEPAD_MOVED` ([legacy-compatibility](../legacy-compatibility.md)), and a `403` on
  `GET mls/history` of the ADM-11 group after its seat was removed. **A rig defect found and fixed on
  the way**: the first run read both rows `VACUOUS` with every assertion true, because the runner
  still fed the witness's silence to `composeVerdict` as an unfired fault; since slice 3 that
  silence IS the reading (asserted as `external === 0`, never alone: the `no_leaf_of_user` line is
  required beside it), so `admitcard.mjs` passes no vacuous fault any more.
- **(1b) production baseline: 0 rows** of any `entrant-*` kind (read-only, inside
  `BEGIN READ ONLY; ... ROLLBACK;`), written to [the gate](../protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal)
  with why a read four days after `1.8.4` is still the baseline.

Slice 3 of [the admission fix-forward](../protocols/admission-fix-forward.md#the-slices-in-order),
planned 2026-11-25. **Waited on slice 2's floor** ([the fix-forward](p1-the-admission-rule-fix-forward.md),
`1.8.1`): before every client allowed to connect raises the member-side card, an asker would wait for
ever. **Met 2026-11-29**: the floor reads `1.8.3`, and slice 2 first shipped in `1.7.1`.

**The change.** `externalJoin` under the conversation door answers `no-leaf-of-user`
(`external_join_standing`, built by slice 1) with a new typed refusal, built before any commit, in
a GROUP conversation; `requestReAdd` then asks a member (`askAMemberToReAddUs`, the further-device
door's path) with NO self-join when nobody answers - a user with no leaf has nothing in the tree to
vouch for it ([mls-availability-no-holder](../protocols/mls-availability-no-holder.md#decisions-taken-2026-10-31)).
Never in a 1:1, where the peer IS the conversation (`entrant-direct-peer` stays legitimate). The
three legitimate producers of `admission_policy.rs` are pinned to the ask instead of the merge,
and so is the **D1 further-device self-join** that lands on a base with no leaf of the account (the
account's other leaf removed between the two reads): `requestReAdd` must ask there too, never join.

**What it proves.** The gate's TEST, then - once `minClientVersion` is this build and has served 14
days - the gate's MEASUREMENT: zero `entrant-unhonoured-seat`, `entrant-not-pending`,
`entrant-no-device-row` rows AND zero member `new-person` rows of a group conversation since the
floor, the pre-038 seats subtracted ([the gate](../protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal)).

*Size: about one week (mls-core, recovery, tests), then a store cycle for the floor.*
