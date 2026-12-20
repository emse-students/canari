# Admission fix-forward - slice 5, the re-arm (built 2026-12-20)

Part of [admission-fix-forward](admission-fix-forward.md) (the design, slices 1 to 4, the prerequisites
this page meets, and the gate's measurement).

## Built behind its switch

**What shipped, DEFAULT OFF.** The predicate of slice 4 now refuses when
`platform_config.admission_gate_mode` reads `refuse` (migration `050` of core-service; default
`count`; no admin screen - the lead flips it in the database, like a mode, once the reading below
passes). Principle 1 cited ([principes](../../principes.md)): nobody joins your conversation without a
member letting them in. Reversible: `count` is the slice-4 behaviour exactly.

- **The refusal.** An external commit into a group conversation whose stored base holds no leaf of the
  committer's user is answered `403 EXTERNAL_ENTRY_NOT_ADMITTED` (`RefusalCode`, the typed code; the
  old `message` says "ask a member"). It is thrown INSIDE the advance's transaction, so the rollback
  takes every write of that attempt with it: no epoch advance, no base replaced, no commit-log row, no
  seat. A duplicate of an accepted commit is answered `duplicate` first (`answerIfAlreadyAccepted`),
  never as the refusal. The refusal is then COUNTED DURABLY, after the rollback and in a short
  transaction of its own, as `gate-refused` in `uninvited_entries` (one row per entrant device and
  epoch; a retry is a repeat), beside its WARN `[ADMISSION_GATE] REFUSED`.
  A user holding a leaf (a further device, or its own prior leaf), a 1:1 and a key group pass, as
  before.
- **(A) Provenance.** `mls_group_info.writtenBy` (migration `241` of chat-delivery-service):
  `commit` when the accepted commit stored the base in its own transaction (`putGroupInfo(...,
  'commit')`), `refresh` for every other writer and for every row older than the column. A base not
  written by `commit` reads `unread`. **Every existing row reads `refresh` until the group's next
  accepted commit rewrites it**, so a quiet group's base is unread - the safe direction (below).
- **(B) One reading, under the row's lock.** `readServerAdmission` runs inside the transaction, AFTER
  the conditional `dm_groups` advance and before `putGroupInfo`, with `SELECT ... FOR UPDATE` on the
  base row, which the same transaction then replaces. **Lock order: `dm_groups`, then
  `mls_group_info`**, the order `tombstoneGroups` takes (reading the base first deadlocked with a
  group deletion, 40P01; [durable rule](../durable-rules-mls-state-writes.md)). The switch is read
  BEFORE the transaction. A base read that fails inside it fails the commit typed (503
  `ADMISSION_UNREADABLE`, retryable; the client reads it as an answer, does not retry in the join, and `requestReAdd` on the watchdog cadence is the retry): a failed statement aborts the transaction, so there is no
  "unread" to fall back to. The advance's WHERE also carries `deletedAt IS NULL`: a group deleted while the commit waited
  on its row matches nothing and is answered Gone `group_deleted` (the row is read again to tell it
  from a lost epoch race), so a commit is never accepted on a deleted group. The count after the
  ACCEPT is unchanged.
- **(C) The witness acts.** Decided: the members' `Uninvited` verdict reaches the user as the visible
  line `chat_system_uninvited_entry` (`writeUninvitedLine`, already pinned in
  `deviceNotices.svelte.test.ts`), and that line IS the act. "Merge, then remove" is DISMISSED: a
  member's client evicting a leaf on its own judgment is a second unilateral gate with no server
  fact behind it, and the gate it would backstop refuses at the ordering point. Reversible - it is
  one more commit a member could build later.
- **`unread` never refuses, in either mode** (decided, reversible): a hole in COMM-22's provenance
  then lets an entry through and COUNTS it (`gate-unread`), where refusing would block a legitimate
  entry on the server's own uncertainty. An unreadable switch (row missing, unknown value, failed
  read - read before the transaction) reads `count` at ERROR for the same reason: the refusal is the new direction, and nothing
  unread may arm it.
- **The client.** `externalJoin` reads `403 EXTERNAL_ENTRY_NOT_ADMITTED` as the slice-3 outcome
  `no_leaf_of_user`: the staged commit is dropped, nothing is retried (it would be refused the same),
  and `recovery.ts` asks a member (`askAMemberToReAddUs`). A client at slice 3's build never sends
  such a commit, so this reaches only an older or modified client. The code is
  `TYPED_ELSEWHERE_CODES` on the client: no screen words it.
- **Kept, not pruned**: `PersistedState.admission`'s `Closed` classification and
  `judge_external_commit` stay as the witness (they are the line above).

**The test that pins it.** `admission-gate.integration.spec.ts` on a real PostgreSQL (the refusal leaves
epoch, base, commit log and seats untouched and counts once after the rollback; a leaf holder passes; a
base read that fails inside the transaction fails the commit typed; a commit parked behind a deletion
that holds `dm_groups` and then deletes the base ends without a 40P01, and a burst of real tombstones
against real commits raises neither 40P01 nor 25P02), then `messaging.commit-log.spec.ts` ("the commit gate's refusal"): refused
typed with the epoch advance, the base write, the commit-log row and the count all untouched; a leaf
holder and a 1:1 accepted; every unread cause (refresh-written, pre-column, no base, other epoch,
unparseable) admitted and counted `gate-unread`; the base read with a `pessimistic_write` lock inside
the transaction; the switch at `count` counts; a missing or unknown switch reads `count` at ERROR; a
key group exempt even armed; the commit's base stored as `commit`, any other as `refresh`
(`messaging.group-info.spec.ts`). Mutations proven: dropping the provenance check fails three
cases, dropping the refusal fails two. Client: `BaseMlsService.externalJoin.test.ts`.

**Owed before the flip (production, read-only, the lead's).** Not taken by this change.

1. After the stable carrying this has run its normal week: how many groups' current base is
   `writtenBy = 'commit'`: `SELECT "writtenBy", count(*) FROM mls_group_info GROUP BY 1;`. A high
   `refresh` share means the gate would admit most entries as `unread` for now; it heals with
   traffic, and arming earlier is safe, only weaker.
2. The count the arm rests on, still zero (and, once armed, `gate-refused` is the refusals, a GROUP BY): `SELECT kind, count(*) FROM uninvited_entries WHERE kind
   LIKE 'gate-%' AND "firstSeenAt" > <the stable's deploy> GROUP BY kind;` - zero `gate-no-leaf` (no
   honest client was ever the entrant the gate would refuse).
3. Then flip it on dev first (`UPDATE platform_config SET admission_gate_mode = 'refuse' WHERE id =
   1;`), run the rig's ADM-11/12, and on production read, a week later, `[ADMISSION_GATE] REFUSED`
   in the delivery log: every refusal must name an entrant no member made. A refusal of an honest
   client is the signal to set it back to `count`.
