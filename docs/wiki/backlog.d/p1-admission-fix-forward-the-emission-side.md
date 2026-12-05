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
**Ships in `1.8.4-alpha.8`.** **Owed:**
(1) the rig reading of ADM-11/12 (`archive/admitcard.mjs`, now reading this door: its fault is a
witness, scoped to the row groups, that must catch no commit, and the new device must log its
`no_leaf_of_user`) on dev once that pre-release carries it - the lead's, the day it is installed;
(1b) BEFORE THE STABLE, the read-only baseline on production's chat database, run by the lead:
`SELECT kind, count(*) FROM uninvited_entries WHERE kind LIKE 'entrant-%' GROUP BY kind;` -
its result written to [the gate](../protocols/admission-fix-forward.md#the-gate-that-lifts-the-refusal); (2) `minClientVersion` raised to the stable carrying it once BOTH stores serve it (the
floor rule, a production setting); (3) 14 days later, the gate's measurement below. *Size: one rig
run, one gesture, then ten minutes after the wait.*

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
