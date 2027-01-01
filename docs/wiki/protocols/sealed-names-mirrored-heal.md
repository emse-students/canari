# Sealed names - the mirrored heal (built 2026-12-23)

Part of [sealed-names](sealed-names.md); the design it carries out is [slice E1, section 6](sealed-names-slice-e1-protocol.md#6-the-dual-write-and-the-heal-b6). Principle 1 of [Nos principes](../../principes.md) is why: a community nobody renames has no record, and a device that cannot open one would show a generic word for every name once the server stops serving the plaintext (E3) and nulls it (E4).

## What it is

The E1b writers seal only what a holder changes on purpose (`origin: authored`). On 2026-12-23 production held 22 communities and 47 salons, all with plaintext names, and `sealed_state_records` was empty. The heal seals what ALREADY exists, labelled `mirrored`, because the device signs a name the SERVER served and could have changed. An authored record therefore outranks it **while it is current against the plaintext revision** (below: since 2026-12-30 a record BEHIND the plaintext revision may be re-sealed).

### The one exception: an authored record behind the plaintext (owner, 2026-12-30, "Réécrire seulement un nom en retard")

An old client (or a tab left behind) renames the PLAINTEXT after an authored record: the plaintext revision of the kind moves, the record's `basedOnPlainRev` stays, and the record no longer says what the community is called; the reader already keeps the plaintext while it is newer (`record wins only when basedOnPlainRev >= plaintext revision`), so before E3 nothing could ever bring the record back. The rule, decided where each guard already stood:

- **Server, the PUT** (`SealedStateWriterService.put`). The mirrored insert is refused only while an authored record HOLDS the scope: a `pending` one (a deliberate write in flight, always), or a `current` one whose `basedOnPlainRev` is at least the scope's plaintext revision (a scalar subquery on `channel_workspaces."plainRevState"`, `"plainRevRoles"` or `channels."plainRev"` inside the SAME statement). An authored record behind lets the mirrored one in as `pending`. The DO UPDATE guard only ever meets a pending row: a pending authored one is never rewritten by a mirrored one, and since 2026-12-30 no pending row is replaced by a write sealed against an OLDER plaintext revision (`EXCLUDED.basedOnPlainRev >= basedOnPlainRev`: of two administrators renaming at once, the older revision cannot overwrite the newer pending row).
- **Server, the confirm.** The defence in depth refuses a mirrored pending over an authored current unless that record is behind the revision read under `FOR SHARE`; the existing `sealed_state_plain_moved` check then makes sure the mirrored body names the plaintext as it is.
- **Client, the writer.** A mirrored write answers `already-sealed` unless the held record is behind the revision it was asked to seal, judged from the `basedOnPlainRev` the record SIGNED (read from the opened, signature-checked body via `readOpenedState`, never from the unsigned column the server serves: a lowered column cannot trigger a re-seal). A record this device could not open is left alone. Behind, it goes on and writes above the held counter.
- **Client, the heal.** The candidates (`healCandidateScopes`) are the scopes with NO record or with a record whose SIGNED revision is BEHIND the plaintext revision of the answer (a record that did not open is not a candidate); the second read of the revisions drops a scope that became current meanwhile. The new record stays labelled `mirrored`, and a second run finds it current and writes nothing.

Tests: the integration spec of the writer (behind accepted and promoted, equal refused, pending refused, per-scope revisions, the confirm re-check), `stateWriter.test.ts`, `stateHeal.test.ts`.

- **Server** (`SealedStateWriterService`). The PUT accepts `originHint: mirrored` (it was a 400). It is refused with a 409 `sealed_state_mirrored_over_authored` when an `authored` record, current OR pending, holds the scope; the test is part of the same SQL statement as the insert, so no authored write can slip in between. The confirm re-checks it (defence in depth). An authored PUT may replace a mirrored pending row, and an authored confirm replaces a mirrored current one. A mirrored record over a mirrored one is accepted by the server (the counter rule only), but the client never asks for it (below).
- **Client, the writer.** `writeStateRecord` takes `origin` (default `authored`). With `mirrored` it first reads the records answer and, when the server already holds a current record of the scope, answers `already-sealed` and sends nothing. That is what makes "exactly one per scope" true even when two admins run the step together: the second finds the record, or meets a stale counter, and ends without replacing anything.
- **Client, the step** (`stateHeal.ts`). `healCommunityState(workspaceId)`:
  1. LEADER TAB ONLY (`not-leader` otherwise, nothing read, nothing sent): a seal mints and distributes with the leader's MLS state, and parallel tabs or admins would multiply the roughly 100 KB of queue rows per record on a 199-seat group.
  2. Reads the records answer, and takes the scopes it reports MISSING (the community, the roles, each salon of `plainRevs.salons` without a `salon` record). Nothing else is touched.
  3. Reads the plaintext once (`GET workspaces/:id/detail`: name, slug, role labels, salon names) and the records answer again. A scope whose revision moved between the two reads, or whose record is no longer the one the first read served (compared by session id), is skipped and logged: a name is never sealed under a revision that names another text. The server re-checks at the confirm (`sealed_state_plain_moved`).
  4. Seals them ONE AT A TIME, in a fixed order (community, roles, salons by id), each through the ordinary writer (intent journal, PUT pending, distribution, confirm). A failure the next scope would share (`writer-off`, `key-group-unavailable`, `retry-later`) stops the run; a refusal of one scope (an authored record appeared) leaves the others to go on.
  5. ONE FLIGHT per community on the device. Never rejects; every branch is logged with the `[STATE_HEAL]` prefix.
- **AUTOMATIC, nothing to tap** (owner, 2026-12-23, [decision](../decisions/2026-12-23/the-sealed-names-heal-is-automatic.md)). `loadCommunitySalons` (`useChannelWorkspaces.svelte.ts`) only QUEUES a community the viewer MANAGES (`viewerCanManage`); the boot walk starts `drainAutoHeals` once every community has settled, so no heal competes with the boot reads, and the queue runs ONE community at a time, device-wide, never awaited. Entries are keyed by account (`userId|workspaceId`): another account's entries are dropped when a community is queued, and the drain skips, with an accusing log, one that is not the current account's. The loop clears its own flag in the same synchronous step as its last empty check, so a community queued after it ended starts a new flight. Each community is walked once per signed-in account per app session. The durable guard is the server's own answer: a scope with a record current against the plaintext is never a candidate, so a restart that runs it again costs one read. A stopped run (any reason, the switch off included, so a rollout needs no restart; one read per listing) is forgotten and the next listing retries, EXCEPT while the writer holds an unended intent for the community: `resumeStateWrites` owns that retry, and the moment the resume ENDS a write of the community it frees the mark (`setStateIntentEndedListener`), so the other scopes are walked at the next listing. The account is captured when a run starts and read again before each write: a switch of account ends the run, and every write carries `expectedUserId`: the writer, which resolves its runtime later inside its serialized section, refuses (`refused`, logged) when that runtime is another account. There is no button, no card and no message: a person has nothing to understand. A salon a manager cannot write (no `channel.manage`) is refused by the server and counted as skipped.
- **Trust on first use.** The device signs the plaintext the server served to its own read; see the [decision](../decisions/2026-12-23/the-sealed-names-heal-is-automatic.md).
- **The tombstone floor.** A record erased with its minter keeps a counter nobody sees. The first PUT is refused as stale and the 409 names the floor (`currentCounter`, now parsed into `StateRecordRefusal`); when the scope has no current row, `writeStateRecord` writes ONCE MORE above that floor, never in a loop. The floor travels in the outcome of that one refusal (no state kept between writes, so no other `lost` is ever retried over a winner) and is accepted only within the server's own step (1000) of the counter this device already noted. This heals an erased scope and also serves any later authored write on one.
- **The reader checks the origin it was told.** `readOpenedState` refuses a row whose clear `originHint` differs from the `origin` the writer signed (logged at `error`, the plaintext stays, and the row is not noted, so it never advances the counter floor): the server's refusal rests on the clear column, so a writer stating `mirrored` over an `authored` body, or the reverse, is caught at the first read.
- **Under the MLS worker host.** The leader test is `mlsGestureHost().runsHere()`, like every state write (E1b) and every other gesture. With the worker host switched on ([mls-shared-worker](../frontend/mls-shared-worker.md), slice 3) it is false in every tab, so the heal answers `not-leader` and seals nothing until the writers are routed through `handOver`; that change owes the state writers and the heal together, and is listed with the switch.

## Decisions taken (reversible, 2026-12-23)

| Choice | Alternative rejected | Why |
| --- | --- | --- |
| Automatic, from an administrator's listing (owner, 2026-12-23) | A button each administrator must tap (built first, replaced the same day) | 22 communities, nobody to explain it to: the owner wants nothing to understand. The step stays logged, leader-only and sequential. |
| A mirrored record is refused over a PENDING authored record, and over a current one that is not behind the plaintext | Refuse over any authored record (the first rule, until 2026-12-30) | A pending authored write is a deliberate act in flight; the heal must never knock it out. A current record behind the plaintext names an older word than the one members see (owner, 2026-12-30). |
| Scopes with NO record, or a record BEHIND the plaintext | Only scopes with no record | A stale record could never be brought back, and E3 would serve the old name. The re-seal is labelled `mirrored` (it signs the server's word) and never touches a current record. |
| The roles record holds only labels the community chose (an empty map when none) | No roles record for a community without labels | E4's proof counts "every role set has a current record"; an empty one is a record. |

## What is not covered, and stays owed

- **Accepted until E3 (owner, 2026-12-30).** The "behind" verdict reads the signed revision of the opened record, taken from the SAME answer the decision is made on, so a server cannot trigger a re-seal by lowering the revision column it serves. An omitted row is not a gap to fill when this device noted a record of the scope before: the heal and the writer skip it and accuse it once per session. An ERASED scope (its minter's account erased, 30 days on) is told apart: `GET state-records` also serves `erasedScopes` (kind, channelId, counter, no body) for a readable scope with no current record, and a served tombstone is honest emptiness that heals, never an accusation. A tombstone whose counter is below the counter this device noted is a provable lie and is accused like an omission. Older clients ignore the additive field. The accusation only catches a server that naively omits a row. What genuinely remains, whether or not the device ever opened the scope: a lying server can bypass it with a plausible tombstone or by moving the plaintext revision and name, and the next administrator's device then re-seals the word the server chose, which is what the owner accepted on 2026-12-30. This ends when E3 removes the plaintext source of the heal.
- **Known limits, left as they are (2026-12-30).** When an authored write ends `lost` as stale because another administrator's heal mirrored the same new plaintext first, the result is right but the record's origin is `mirrored`. There is no rate limit on renames. The older of two racing renames ends `lost` at info level (a typed 409 `sealed_state_superseded_pending`). A write left pending by a crash can make the next write answer a 409 that is logged until the journal resumes it.

- **An old client's rename after an authored record** is settled by the exception above. What stays open: a reader still never applies the origin (below), and the proof below must show 0 stale rows before E4.
- **The reader never applies the origin, and need not.** A reader trusts the signed body and that the clear column agrees with it, and keeps its revision rule (the record wins only when `basedOnPlainRev` >= the plaintext revision). There is one record per scope, so nothing chooses between an `authored` and a `mirrored` one (settled 2026-12-30).
- **The seed's arrival after the record event**: built, [E2](sealed-names-slice-e2.md#e2b---the-joins-the-events-and-the-community-link) (a stored state seed re-reads its community's names).

## The measured proof before E4 (the lead takes it; how)

E4 may be proposed only when all three readings hold, on dev first and then on production, read only.

1. **Every scope has a current record.** Three counts, each expected to be 0:

```sql
-- communities with no current community record
SELECT count(*) FROM channel_workspaces w WHERE NOT EXISTS (
  SELECT 1 FROM sealed_state_records r
   WHERE r."workspaceId" = w.id AND r.kind = 'community' AND r.status = 'current');
-- communities with no current roles record
SELECT count(*) FROM channel_workspaces w WHERE NOT EXISTS (
  SELECT 1 FROM sealed_state_records r
   WHERE r."workspaceId" = w.id AND r.kind = 'roles' AND r.status = 'current');
-- salons with no current record
SELECT count(*) FROM channels c WHERE NOT EXISTS (
  SELECT 1 FROM sealed_state_records r
   WHERE r."channelId" = c.id AND r.kind = 'salon' AND r.status = 'current');
```

2. **Every current record is current against the plaintext** (its `basedOnPlainRev` equals the revision of its kind, so the record is not the stale side of an old client's rename). Expected 0 per kind:

```sql
SELECT count(*) FROM sealed_state_records r JOIN channel_workspaces w ON w.id = r."workspaceId"
 WHERE r.status = 'current' AND r.kind = 'community' AND r."basedOnPlainRev" <> w."plainRevState";
SELECT count(*) FROM sealed_state_records r JOIN channel_workspaces w ON w.id = r."workspaceId"
 WHERE r.status = 'current' AND r.kind = 'roles' AND r."basedOnPlainRev" <> w."plainRevRoles";
SELECT count(*) FROM sealed_state_records r JOIN channels c ON c.id = r."channelId"
 WHERE r.status = 'current' AND r.kind = 'salon' AND r."basedOnPlainRev" <> c."plainRev";
```

Also record the split `SELECT "originHint", count(*) FROM sealed_state_records WHERE status = 'current' GROUP BY 1` (how many are mirrored, how many authored): it is the size of what the server could have worded.

3. **Opened by a device OTHER than its writer.** The server cannot know who opened a record, so this is read on a device. Take a bench device whose MLS device is not the one that sealed (a second device of the writing admin, or a member account of the community, signed in on the bench phone), with the debug log on. After it opens the community (a listing), the line `[STATE] community <id8>: N record(s) served, M opened` must read `M = N` for every community it belongs to, with no `[STATE]` line at `error` level about a record that did not open and none saying a record `mirrors plaintext revision A, the server is at B`. A community where `M < N` names a record that device cannot open: a missing seed, repaired by the E2 reader's ask, or a defect. Record the community ids (first eight characters) and the counts in the entry's reading notes, never a name.

The heal's own log trail for the run itself is `[STATE_HEAL]` (started, scopes missing, each outcome, done or stopped) plus the writer's `[STATE]` lines.
