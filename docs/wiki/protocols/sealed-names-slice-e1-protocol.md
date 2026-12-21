# Sealed names, slice E1 - the design (part 2: write protocol, dual write, size, decisions, tests)

Part of [sealed-names](sealed-names.md); starts in [part 1](sealed-names-slice-e1-design.md).

### 5. The write protocol, the counter and the authority (B2, B7)

**The counter.** Per record, `uint32`, the index of the one message. A device never goes backwards on
a counter it has opened (an older record: logged at ERROR with the record id and both counters,
never the content, and not shown). **The server accepts any counter greater than its current one**
(not exactly current + 1: a database restored from a backup would otherwise deadlock every device
that remembers a higher number), and the writer uses `max(server counter, its own memory) + 1`.

**The write, in order, and what survives a crash (B2).** Distributing a seed and recording a row are
two operations in two services, so the order and the journal are what make a record readable:

1. The writer mints the seed and session id and seals, then **persists the intent durably BEFORE
   anything leaves the device**: record id, counter, session id, the seed, the sealed parts. The
   intent is resumed at every boot until it ends. It carries the Ed25519 session secret only until
   the write is confirmed, and the secret is DROPPED at confirmation (nothing may keep a signing key
   that has no further use).
2. `PUT` the record at its counter as `pending`. The server keeps the previous `current` row,
   unchanged and still served.
3. Distribute the seed on the community key group.
4. `POST confirm`: the server promotes `pending` to `current` and deletes the previous row.

A reader is only ever served a `current` row, whose seed was distributed. A lost response: the writer
resumes, finds a 409 or a row naming ITS OWN session id (compare `session_id` with the intent: a lost
response is a win), and continues at the next step instead of writing again. Two writers: the second
`PUT` finds a `pending` row of another session and replaces it (the row is not served, so nothing a
reader holds is taken; the first writer resumes, sees another session id, and ends its intent
without confirming, a lost race that re-reads and re-decides from the durable state). No timer
decides anything.

**Supersession on a device.** A device deletes the previous state seed ONLY after it has OPENED the
new record, and calls `forgetGraineMirroredSessions` for the old session (the native mirror holds
the session; it must not keep a seed the device no longer does).

**No holder.** If a repair of a state session ends in `no-holder` (every device that had the seed is
gone), a permission holder that still KNOWS the state (it holds the opened record, or the plaintext)
re-seals it at the next counter, with the same content and `origin` as it knew; the minter is the
re-sealer.

**B7 - the permission is enforced at the PUT, not at read time.** A reader does NOT check the author's
CURRENT role: a valid record would be refused the day its author left or was demoted, and the
endorsement of an erased account cannot be verified by a new member (the tree no longer holds the
device and the server no longer publishes its keys: `checkSeedEndorsement` answers `refused` or
`unanswered`). So: the server's `PUT` refuses a caller without the plaintext write's permission
(and a body whose header `minterUserId` is not the caller); a reader checks the AUTHOR - in E1a, `stateRecordAuthorMatches`: the row's `minter_user_id` equals the STORED session's endorsed `senderId`, with no role as an input - (the
endorsement, as above), never the role. **When the author's device has left the tree or the account is
erased, a PRESENT permission holder re-seals the record** (same content, same origin), which gives it a
live endorsement. **What remains trusted in the server:** that it applied the permission at the PUT
and does not serve a record a non-holder wrote through some other path; and the published keys of a
departed device (a `source: 'server'` endorsement). The claim of the first draft that a record "cannot
be forged" is withdrawn: a plain member cannot mint a record that names an admin (the endorsement
binds the minter), but a hostile SERVER can serve a record written by a member who never held the
permission, and the reader cannot tell. It is the trust a BasicCredential already gives the server,
no more, and it is stated, not hidden.

**B8 is gone (owner decision, 2026-12-16).** A salon rename needs the permission only, as today: an administrator renames a private salon without joining it, since the record rides the community group.

**What a hostile server can still do.** Withhold a write; serve an OLD but genuine record to a NEW
device that has no memory of the counter (an older name the community really had), or a record written by a member who never held the
permission, which a reader cannot tell (point 5 above). The record's own `firstIndex` is a hint only. Same class
as the 48-hour rename ordering power already accepted above.

### 6. The dual write and the heal (B6)

An old build writes the plaintext only, so the server bumps the kind's revision and a record's
`based_on_plain_rev` falls behind: that is the DETECTION, a clear comparison with no opening.

**The heal does not belong to E1.** Making a permission holder seal "whatever plaintext the server
serves" has the admin SIGN a name the server may have changed. So in E1b a record is written ONLY by
the holder who changes the state on purpose (`origin: authored`): a rename, a role label, a
creation. The MIRRORED heal (the first record of an existing community, an
old client's rename) is its own step between E2 and E3, labelled `mirrored`, sequential, from the
LEADER tab only (the heal of 31 records on a 199-seat group is about 3 MB of queue rows, and
parallel tabs or admins would multiply it), never over an authored record. Until it runs, the
plaintext stays the reader's authority whenever its revision is newer than the record's.

### 7. Size and traffic (against the measured 199-seat key group)

- A write: a community record under 1 KB, a salon's about 300 bytes (the photo is out). The seed is
  one v2 `GraineMsg` (about 330 bytes) in one MLS frame (about 170 bytes of framing) which the server
  queues once per recipient device seat: about 100 KB of `queued_message` rows on 199 seats (the
  measured cost of any seed, channel-encryption 4.3). Writes are a few per community per year.
- A join: the records (about 31 KB at 30 salons) and one `SESSIONS` repair ask for 31 sessions
  (about 10 KB back, one page).
- A boot: nothing beyond the list already fetched; opened records are kept on the device.

### 8. What the owner decided (settled, 2026-12-16)

Recorded in [decisions](../decisions/2026-12-16/the-sealed-state-hides-names-from-the-server-only.md); nothing here is open.

1. **The sealed state is opaque to the SERVER, not to members.** What each person sees and can do
   stays exactly as today: an administrator who has not joined a private salon keeps its name and
   the "Rejoindre" button, and renames it without joining. Every record rides the community group.
2. **Who is served a salon record stays the server's current listing rule** (not widened). For
   members, hiding a private salon's name rests on that rule, not on cryptography (section 3).
3. **Nicknames come second**, after the names, with a report carrying the nickname concerned so
   moderation keeps working: [its own entry](../backlog.d/sealed-state-nicknames-second-step.md), `1.12.0`.
4. **Whether a seed frame carries the counter** is settled: `first_index = counter` is a hint only.

### 9. The choices, and the alternatives rejected

| Choice | Alternative rejected | Why |
| --- | --- | --- |
| A record is a Graine v2 one-message session | A new community state key, versioned, in a new frame | no new key kind, no rotation trigger, no version-N race, no proto change |
| A fresh seed per write | The writer's ordinary outbound session | its rotation rules (100 messages, 7 days, join, departure) are unwanted; a newcomer could not read a seed minted before it joined |
| `stateScopeOf`, the one parser | A `startsWith` per site | seven sites decide by channelId; one missed site drops a whole bundle |
| Exempt state sessions at every site, keyed on the stored endorsed channelId | Treat a record as history under the floor | `joined` would hide the current name from every newcomer |
| Roles have their own text | Roles in the community record | a swap between two blobs of one scope must not open |
| One record per community, per salon, for roles | One blob | a blob shows private salon names to members who cannot see them |
| Server live list counts current records, client exempts the stored scope | Leave retention alone | a name not changed for a year would be deleted |
| Persist the intent, PUT as `pending`, distribute, confirm | PUT, then distribute | a crash between the two leaves a record no one can open, for ever |
| Any counter above current, writer uses max + 1 | Exactly current + 1 | a restored database must not deadlock the devices that remember more |
| `origin: authored/mirrored`, the heal at its own step | An admin seals what the server serves | the admin would sign the server's word |
| Permission enforced at the PUT; re-seal when the author's device leaves | Check the author's current role at read | a valid record would be refused after a demotion or an erasure |
| A salon PUT needs the permission and the salon's key group | Permission only | the seed could not be distributed in a group the writer is not in |
| One revision per kind | One revision for all | each plaintext write bumps only the kind it touches |
| EVERY record's seed rides the community group, a private salon's too | A private salon's own group for its record | an unjoined administrator must keep seeing the name and the join button; the seal targets the server (owner, 2026-12-16) |
| A salon record not listed to this viewer is dropped quietly | A waiting list under the salon's id | no list to fill, a later listing asks by the normal repair |
| Partial unique indexes and an atomic upsert | A plain unique index | a NULL `channel_id` defeats it |
| Readers (E1a) ship first, writing (E1b) behind `minClientVersion` | One release | an old build refuses, parks and can stall a repair |
| Photo reference left out | Sealing the media id | the server serves the media; sealing the id hides nothing |

### 10. Tests and mutation proofs owed

- Pure: seal/open round-trip; a header vector (text, counter); **mutations:** another `channelId`
  text (community against roles, salon A against B), counter, session id or minter fails to open.
- `stateScopeOf`: one table test; every consumer is tested with a state text; **mutation:** a site
  that parses on its own fails the newcomer test.
- `joined` end-to-end FROM THE NEWCOMER (above); **mutation:** the floor applied at any one of the
  four sites fails it; a bundle with one state session is not dropped.
- Retention: a state session older than 365 days survives a sweep whose server answer omits it, and
  the server's live list names the current record. **Mutations:** removing either half fails.
- Storage: two concurrent first inserts of one record, exactly one wins (a NULL `channel_id` kind
  and a salon); a counter below the current is refused, above accepted; a restored lower counter
  does not deadlock. **Mutation:** a plain unique index fails the first.
- The write: a crash after the intent, after the PUT, after the distribution each resumes to a
  readable record; a lost PUT response is a win (same `session_id`); the old seed is deleted only
  after the new record opens; the signing secret is gone after the confirm.
- Authority: a PUT without the permission is refused; a record whose
  author's role changed still opens; an author's departure makes a present holder's re-seal appear.
  **Mutation:** a read-time role check fails the demotion test.
- Origin: a mirrored write over an authored record is refused (settled as above).
- E1a alone, against a writer's output: an E1a build opens a record; a build without E1a is not
  handed one (the floor gate).

### 11. E1b as built (2026-12-20)

The writers ship OFF and are turned on in the order of [the decision](../decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md): the floor `1.12.0` on dev, the switch on dev, the floor on production, the switch on production.

- **The switch.** `SEALED_STATE_WRITER_ENABLED=true` on social-service (the shape of `VSS_ENABLED`, off by default in every compose file). `GET workspace/:id/state-records` answers `{ writerEnabled, records, plainRevs }`; a client asks first, so it never learns that writing is off by a refusal. The sweep of an erased minter's rows is NOT behind it.
- **The routes** (`sealed-state-writer.service.ts`). `PUT` inserts a `pending` row (one conditional `INSERT ... ON CONFLICT DO UPDATE`: a pending row of another session is replaced, the same session is an idempotent replay); the permission is the plaintext write's (`MANAGE_WORKSPACE`; `MANAGE_CHANNEL` for a salon, no need to have joined it). A counter at or below the current is `409 sealed_state_counter_stale`, more than `SEALED_STATE_MAX_COUNTER_STEP` (1000) above is `409 sealed_state_counter_jump`. `POST confirm` runs in one transaction: the row must be the pending one of that session (else `409 sealed_state_not_pending` with `currentSessionId`, which is how a lost response is recognised as a win), the permission and the salon's readability are RE-CHECKED, and the plaintext revision must not have moved past the row's `basedOnPlainRev` (`409 sealed_state_plain_moved`); then the previous row goes and the pending one is promoted.
- **Where "exactly one wins" holds.** Two concurrent first PUTs can both succeed, because a PUT replaces a pending row by design; exactly one CONFIRM wins, and the loser gets `not_pending` (or `stale` if it PUTs after the winner confirmed).
- **The revisions** (migration `241`). `plainRevState` and `plainRevRoles` on `channel_workspaces`, `plainRev` on `channels`, bumped in the same statement as the plaintext write (a salon rename, a role label). `minterErasedAt` on `sealed_state_records`.
- **A write is sealed against the revision IT produced.** A client never reads the revision afterwards (another admin's write in between would make two writers seal against the same number, with the plaintext of one and the record of the other, undetectably). The salon rename answers `plainRev` (`UPDATE ... RETURNING "plainRev"`); the role label answers `plainRevRoles` and `labels` (every custom label of the community), both read in the SAME transaction as the write, so a client seals exactly what that write produced. A creation seals revision 0. The confirm reads the revision `FOR SHARE`, so a plaintext write in flight is waited for, never missed.
- **The bound on an erased minter, and the counter floor** (migration `242` allows the status). The erasure stamps `minterErasedAt`; a daily sweep (`sealed-state-sweep.scheduler.ts`) turns the `current` row 30 days after into an `erased` TOMBSTONE (counter kept; session, minter, nonce, ciphertext and signature blanked; never served, never live) and deletes any `pending` row of an erased minter at the same age and any other `pending` row older than 7 days. **A tombstone, not a deletion, because the counter must never go backwards:** every device that noted a higher counter refuses an older record (section 5), so a restart from 1 would be the deadlock the design rejected. The PUT's floor is the highest counter over the current row AND the tombstone (strictly above it, at most 1000 above it); the confirm deletes the previous current row and the tombstone. A tombstone with no live row stays (one per record, a few bytes, no id, no content) until a new record is confirmed over it or its community or salon is deleted (the deletion paths delete every row of the record). A re-seal by a present holder is a new row with no stamp.
- **`originHint: mirrored` is refused** (400 `sealed_state_bad_request`) until the heal step of section 10 exists.
- **The client** (`stateWriter.ts`, `stateIntentJournal.ts`, `stateGestures.ts`). A write mints a fresh seed and session, endorses and seals, and PERSISTS the session (sealed under the device key: it holds the seed and the signing secret) and the intent (`localStorage`, ciphertext and ids only) BEFORE anything leaves; then PUT, distribute on the community key group, confirm; then the signing secret is dropped, the session becomes the noted one (`stateSeedNotes.ts`) and the record's older state seeds with `firstIndex <= counter` are deleted and forgotten from the native mirror. `resumeStateWrites` carries an unended intent on at every boot (leader tab), and a new write of the same record resumes a live one first. The counter is `max(server, noted) + 1`. Only the leader tab writes; each write is `origin: authored`.
- **What a record is sealed against (review of #5089).** The plaintext write returns its OWN new revision, read atomically with the write (`RETURNING "plainRev"` for a salon rename; `plainRevRoles` and the whole label map, read in the same transaction, for a role label), and the client seals exactly that content against exactly that revision. A creation seals at revision 0. A revision read by a separate GET afterwards would let two concurrent admins seal different content against the same revision, which nothing detects; now the older write's confirm is refused (`sealed_state_plain_moved`). The confirm reads the revision under `FOR SHARE` on the workspace or channel row.
- **An unended intent is never overwritten.** A new write of a record whose intent is still live resumes it first and does not start unless it ended; otherwise the old session (seed and signing secret) would be orphaned for a year. `installStateWriteResume` re-runs the resume on foreground, `online` and page-visible events (no timer), which is also how a tab that led later than login picks its intents up.
- **THE ONE LOCK ORDER (delta review of #5089).** Everywhere a transaction touches both a plaintext row and `sealed_state_records`, it takes the PLAINTEXT row first (the workspace `channel_workspaces`, or the salon `channels`), the records after. The confirm takes the workspace or salon row `FOR SHARE` before locking the records; an account erasure updates `channel_workspaces."createdBy"` and then stamps the records (`account-erasure.ts`, in that order); a community deletion locks the workspace row and every salon row `FOR UPDATE` before deleting the records, and a salon deletion locks its salon row first. The reverse order was a `40P01` cycle between a confirm and an erasure. The PUT and the sweep touch only the records, one statement each, and take no plaintext lock. Real-postgres tests open the erasure-shaped and the deletion-shaped transactions against a confirm; restoring the old order in the confirm makes both fail with "deadlock detected".
- **Tombstones have no cutoff (lead decision, 2026-12-21).** A tombstone is one counter-only row per record (no id, no session, no content); it stays until a new record is confirmed over it or its community or salon is deleted. It is what keeps the counter floor, so a cutoff would reopen the reset the tombstone exists to prevent.
- **Migration 242 is one transaction** (`BEGIN`, drop and add the status check, `COMMIT`): a lock timeout on the add cannot leave the table without its check. The local replay classifier (`migration-class.mjs`) now replays a `DROP CONSTRAINT IF EXISTS` followed by an `ADD CONSTRAINT ... CHECK` of the SAME name on the same table inside a transaction, so a developer's local database gets the widened check too.
- **The journal is compare-and-set on the session (delta review of #5089).** `saveStateIntent` refuses to overwrite the intent of ANOTHER session and `endStateIntent` ends only the intent of the session the caller holds, so a stale resume (the foreground, `online` and visible events fire together) cannot erase a newer write's entry and orphan its seed and signing secret. `resumeStateWrites` is single-flight and re-reads each intent inside its record's serialized section. After a failure that is not a refusal (a network error, a 503, a distribution that cannot happen) the writer probes the records answer: if the server's switch is off the intent ends and the secret is dropped, otherwise it is kept for the retry.
