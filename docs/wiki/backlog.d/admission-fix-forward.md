## P1 - P1 admission fix-forward: emission side, production readings, unfreeze

target: 1.11.0

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P1 - the admission fix-forward, slice 3: a user holding no leaf asks a member instead of entering a group conversation alone


_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

**BUILT 2026-11-30** ([slice 3](../protocols/admission-fix-forward.md#slice-3---the-emission-side-built-2026-11-30)):
`externalJoin`'s `asANewPerson: 'ask'` answers `no_leaf_of_user` before building anything, and
`requestReAdd` passes it on both of a group's joins and asks a member as a new person (`asANewPerson`:
no push wake, one queued copy, put again only when the epoch pair or the seat moves on a `pending` seat (every pass elsewhere), the asker told a
member must add them; an Android phone still woken refuses it before the lock and remembers it).
**Ships in `1.8.4-alpha.8`**, first stable `1.8.4` (2026-12-01). **Owed:**
(2) **MET 2026-12-06**: `minClientVersion` reads `1.8.6` on dev AND production (both stores serve `1.8.7`; read back through `GET /api/version`), past `1.8.4`, the first stable carrying this slice; (3) **the gate's 14-day measurement starts 2026-12-06 and ends 2026-12-20**, written into [the gate](../protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal). *Size: ten minutes after 2026-12-20.*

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
planned 2026-11-25. **Waited on slice 2's floor** ([the fix-forward](../protocols/admission-fix-forward.md),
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

### P1 - the admission fix-forward: the production readings behind their waits


_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

Split off on 2026-12-07 (owner: "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md))
from [the admission rule's fix-forward](../protocols/admission-fix-forward.md) and
[slices 4 and 5](admission-fix-forward.md#p1---the-admission-fix-forward-slice-5-only-re-arm-the-refusal-at-the-commit-gate-behind-its-gate-slice-4-the-disarmed-reading-is-built-and-read): everything built is on `main`,
and what is left is READINGS on production, each behind a wait of two weeks of production that cannot
end before `1.9.0` ships on 2026-12-09. Read-only, by the lead; the queries are on
[admission-fix-forward](../protocols/admission-fix-forward.md).
_2026-12-15 (interim production readings by the lead, read-only, ~16:10 UTC, counts only): (a) entrant kinds since 2026-12-06: 0 rows. (c) gate-no-leaf / gate-unread since 2026-12-06: 0 rows. (b) new-person in group conversations since 2026-12-06: 0, read before subtracting the pre-038 list (zero needs no subtraction). The whole `uninvited_entries` table holds 2 rows ever: `unvouched-device` (week of 2026-11-23) and `direct-peer` (week of 2026-12-07); the `direct-peer` row proves the member-side writer works. **Owner decision 2026-12-15: very satisfying, so readings 1 to 3 are CONCLUDED early, at 9 of 14 days; the re-arm (slice 5) is unblocked on that basis** ([decisions](../decisions/2026-12-15/timed-production-readings-may-conclude-early.md))._


1. **Slice 1's two statements**, once the stable carrying it has served 14 days.
2. **The members' count by `kind`** (`new-person`, `returning`, `direct-peer`, `unvouched-device`): one
   `GROUP BY` on `uninvited_entries`, once the table has held two weeks of production
   ([mls-protocol](../protocols/mls-protocol.md#the-count-is-a-table-uninvited_entries-migration-053-2026-11-17)).
3. **Slice 4's production reading (c)**: the `gate-%` kinds of `uninvited_entries`, 14 days counted from
   the production deploy of the stable carrying the disarmed gate, read with (a) and (b). The
   emission side's own 14-day measurement runs 2026-12-06 to 2026-12-20
   ([its entry](admission-fix-forward.md#p1---the-admission-fix-forward-slice-3-a-user-holding-no-leaf-asks-a-member-instead-of-entering-a-group-conversation-alone)).

The re-arm (slice 5) stays in the slices 4 and 5 entry: it waits on these readings.

### P1 - the admission fix-forward, slice 5 only: re-arm the refusal at the commit gate behind its gate (slice 4, the disarmed reading, is built and read)


_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-07: slice 4's production reading (c) and its dev reading are HANDED OVER (owner, "Les separer", [decisions](../decisions/owner-decisions-of-2026-12-07.md)) to [the production readings entry](admission-fix-forward.md#p1---the-admission-fix-forward-the-production-readings-behind-their-waits), `1.9.1`, and slice 4's DEV reading (ADM-11/12 and the `gate-%` query) to its own `1.9.0` entry (read PASS 2026-12-12, [verdicts](../device-readings-1-10-1-web-fixtures.md)); only the re-arm (slice 5, about a week of build) stays here, at `1.9.1`, and waits on those readings._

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
