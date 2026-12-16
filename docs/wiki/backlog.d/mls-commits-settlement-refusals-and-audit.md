## P2 - MLS commits: hand-off gate, settlement, typed refusals and the audit items

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### The MLS audit items that are still real, with their verified counts (swept 2026-09-12)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Work to the swept numbers, never the audit's** (eight came back LARGER than claimed). The duplicate
half is gone ([triage](../protocols/mls-graine-state-machine.md#8-several-paths-to-one-thing---the-duplicates),
[durable-rules](../durable-rules.md#an-open-item-whose-substance-has-never-been-in-the-repository-is-not-an-open-item));
what follows is the whole of what is left. `D8` and `R-D8` are REFUTED and not to be re-opened
([triage](../protocols/mls-graine-state-machine.md#10-triage---what-is-worth-a-pull-request)). **A few
conversations rest on ONE holder** (the counts are in the private operations notes): the hourly report
says so and repairs nothing.

**Availability dead ends - every one needs an exit that EXISTS** (user, 2026-09-12: *"on ne peut pas
demander a un utilisateur de sortir de l'impasse lui-meme. La sortie de l'impasse doit exister pour
garantir la disponibilite"*, scoped to availability rather than deliberate refusals):

| Item | The state | Population |
| --- | --- | --- |
| an outbox entry with no terminal state | the two permanent dispositions are `group-deleted` and `evicted`; a group nobody can repair is **neither**, so a held entry stays pending for the life of the install | the counter it needs exists (2026-09-14); what is missing is the PROOF a terminal disposition may be taken on, and a clock is not one |
| `R-E9`, `R-E11` | peer-unresolved; `readWelcomeOwed() === null` | retried for ever, no counter |
| `DE7` | a saved state that will not open | the ALTERED half rotates with no PIN since step 2 (PK1, #2001, `v1.3.0`); a LEGACY blob still offers only the old PIN or the reset until its first rewrite |
| `G-E10` | `forgetCommunityGraine` with no runtime | warns, returns 0; seeds and joined groups stay |

### P2 - during an MLS hand-off to background engines, ratchet-advancing ops still run: DM creation, the drain, applied/flush checkpoints


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: found while fixing the duplicate 1:1 ([chat-delivery](../services/chat-delivery.md#one-live-11-per-creator-and-peer-2026-12-09)). Owner decision: the architectural gate ships in 1.10.1 after a deep review; 1.10.0 carries only the five-line `createGroup` park._

`holdForHandOff` (`BaseMlsService.ts`, 2711-2815) takes the MLS mutex and the catch-up gate, so ops parked behind them wait for `releaseHandOff`. Ops that reach the native layer WITHOUT those gates advance the ratchet after the state was exported, and the return reload then reports `live-ahead` or `epoch-regression` (`TauriMlsService.ts:1272-1285`, the E-level "UNGATED path advanced the ratchet after its export").

Entry points that skip the hold today:

- **DM creation**: `BaseMlsService.createGroup` -> `TauriMlsService.createGroupImpl` (`TauriMlsService.ts:1147-1151`), a native `creer_groupe`. Parked in 1.10.0 by `while (this.handOff) await this.handOff.takenBack`.
- **The drain**: checkpoints persisted with "Asked by: drain" during a hand-off (one seen 2026-12-07).
- **Applied/flush checkpoints**: `persistCheckpoint` (`BaseMlsService.ts:6441`) and `writeCheckpoint`/`persistState` (`TauriMlsService.ts:1160-1166`) (one seen 2026-12-08, "applied x3, flush x1"). Two of 194 scanned checkpoints were persisted during a hand-off.
- **Other native invokes** that mutate the ratchet or key store, for example `generer_key_packages_et_persister` (`TauriMlsService.ts:1673`); enumerate every `invoke` in the file, not only these.

Proposed fix: ONE choke point in the Tauri port through which every ratchet-advancing `invoke` passes and awaits `handOff.takenBack`, so a new op cannot forget the gate; plus a native counter in `recharger_mls_au_resume` (`src-tauri/src/commands/storage.rs:151`) that names the op which advanced the ratchet while handed off, so the next leak is accused by name instead of found by a regression. No key handling changes. Needs a deep review (MLS).

Related: the closed hand-off-hold failure (answered at the MLS port host).

### P2 - a frame read before a browser kill is called "never read here" on the next cold start


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

_2026-11-25: moved to 1.8.2 when 1.8.1 shipped._

_2026-11-22: moved to 1.8.0 when 1.7.3 shipped._

_2026-11-20: moved to 1.7.2 when 1.7.1 shipped._

_2026-11-20: moved to 1.7.3 when 1.7.2 shipped._

_2026-11-17: moved to 1.7.1 by the owner's 2026-11-17 scope cut ([decisions](../decisions/owner-decisions-of-2026-11-17.md))._

**What is built:** the live seen-cipher mark written at the checkpoint (#1998, `v1.3.0`).

**Measured on 2026-11-14** (TAB-3b, two runs, local estate at `ad2053fc0`, a fresh W1+W2 group): both outage messages arrived exactly once, but the SECOND cold start logged `[History] frame never read here and unreadable for good (secret-reuse); will reconcile` for the frame W1 had read in the first run (`SecretReuseError`: the ratchet had consumed it, so it WAS read here). The mark of a frame read shortly before a hard kill (the process is stopped, no lifecycle event) does not survive to the next load. The reading that closed the entry - no new such line on a cold start after a drain - therefore FAILS; what is owed is the cause (is the mark written only by the checkpoint the kill pre-empted?) and a rerun of TAB-3b reading zero lines.

**Web rig, 2026-11-16 (dev `1.7.0-alpha.2`, W6 alpha and W7 beta, a fresh three-member group): NOT REPRODUCED in 3 runs, cause still not established.** The shape of TAB-3b on two seats it can use: W6's browser crashed (`killBrowser`, a process stop), beta sent while it was down, W6 relaunched and its drain read the frame (the marker rendered), W6 crashed again 0-1 s after that read (plus the kill's own 1-2 s), relaunched, and its console was scanned for 30 s for `never read here`, `unreadable for good` and `SecretReuse`: 0 lines on the first start and 0 on the second in all three runs (273, 309 and 293 console lines on the first starts). **What the code says about the entry's question** (read, not run): since the KILL-2 fix of 2026-10-26 the seen set lives in the MLS state, not in `localStorage` (`stageSeenCipherHashes`, staged by `stagePendingHistoryMarks` into the checkpoint's export), so a mark is durable exactly when the checkpoint that carries it lands. `noteFrameConsumed` runs AFTER `processIncomingMessage` returns (`openDistributionFrame`, and the live path), so a checkpoint made INSIDE the decrypt advances the ratchet without the mark, and the mark waits for the next checkpoint: a crash between the two leaves a spent generation with no mark - the shape of the 2026-11-14 line. That would be a design gap (the mark must be registered before the checkpoint that persists the advance), but it is a reading of the order, not a measurement: the three runs above did not hit the window. **What the next reading needs:** TAB-3b itself (`archive/tab3b.mjs`, W1 and W2, five runs, a conversation that already holds thousands of marks) rerun on a build after `ad2053fc0`, with `[CHECKPOINT]`/`stagePendingHistoryMarks` lines read in the first start's console to see whether a checkpoint lands between the decrypt and the mark. Two seats of this sitting (W6, W7) cannot replace W1 and W2: they hold a few hundred frames, not the thousands that make the window wide.

**2026-11-22, web rig (dev `1.7.3-alpha.5`, W3 owner and W7 peer, not W1/W2): partial, no verdict.** Three cold starts after a process kill: the outage message arrived once each time, catch-up 64-70 s. The fourth start came back signed out, so the runner stopped before recording and the console was not scanned for the `never read here` line. Still owed: five runs on W1 and W2 with the console read. A seat that loses its session after a few crash cycles is its own question (a refresh rotated and not flushed is the guess, unmeasured).

### P3 - A refused commit replay must cross the MLS worker port as a typed code, not as an `instanceof`


`fetchCommitsSince` raises `NotAGroupMemberError` and the epoch-gap arm of `setupMessageHandler.ts` matches it with `instanceof` (`retireIfServerRecordsRemoval`, [ladder](../protocols/mls-recovery-ladder.md)). An error class does not cross a worker port (`MlsHostCallError.errorName`, `mlsHostPort.ts`): once the MLS client moves to the shared worker, the arm would see a `MlsHostCallError` and never ask the removal record, falling back silently to the gap ladder. **Owed**: classify it at the port as a typed code (carried in `refusal`), match on that in the arm, with a test through the port double. Found in the review of the 2026-12-13 batch A pull request.

### P3 - A resubmission refused for a reason that can later flip is read as definitive (ADM-3 review, 2026-10-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The settlement of an unresolved commit classifies a refusal from its body once, and treats it as
final even when the reason is a state that can change later (a seat, a block). Owed: name which
refusal reasons are definitive, and re-plan rather than settle on the others, with a test per reason.

**Plan (batch 13, 2026-11-11).** `resubmissionVerdict` (`mls-client/commitSubmission.ts`) answers `refused` for every reason but `concurrent_commit`. The gate's reasons (`messaging.service.ts`) split into the commit's own bytes (`epoch_mismatch`, `committer_not_on_roster`, `revoked`, `unresolved_identity`) and states that can change (`admit_refused`, `awaiting_admission`, `no_key_package`, `departed`, `welcome_target_not_member`). Build: a typed set of the second kind, and on those the settle clears the stage AND re-plans the invitation (the lost-invitation re-plan) instead of settling it as done; a test per reason. MLS settlement code: an agent of its own, with an adversarial review.

### P3 - An epoch-1 frame meets a device already at epoch 2 and is lost to `AeadError` (DEV-6, `1.4.1-alpha.6`, 2026-10-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

This is a finding, not design. It is open until it is known why the frame arrives late.

Group `7820dd5c` is DEV-6's group. The first minted device (W3) is a member at epoch 1. At start-up,
while `WasmMlsClient::new` loads its state, it meets an epoch-1 application frame when the group is
already at epoch 2:

```
verbose [RUST::DEBUG] Sender data decryption error
info [RUST::WARN] Past-epoch application frame, unreadable for good: msg_epoch=1 group_epoch=2 group=7820dd5c-... err=ValidationError(UnableToDecrypt(AeadError))
info [21:28:49.670] [HISTORY] 7820dd5c… holds 1 frame(s) it can never read - reconciling (e.g. k1:137qgdw)
```

The second minted device (W6) reports the same frame key at 21:30:09. The invariant held, and HISTORY
reconciled the frame. The message is not lost to the user. The loss is on the MLS path.

The failure is `AeadError`, not `TooDistantInThePast`. The epoch-1 secret was still held, so the frame
could not be opened with a secret this device had at epoch 1.

What the console shows about the order: W3 took a Welcome into the group at 21:27:48. At 21:28:34 it
rejoined by its own external commit ("`[READD] ... roster seat with NO queued Welcome and NO add in
flight - nobody owes us anything; serving ourselves`", then "externalJoin succeeded ... (base epoch
1...)"). That rejoin is what took the group to epoch 2. The questions to answer:

- why a device that had just been Welcomed rejoined by external commit;
- whether the epoch-1 frame was encrypted before or after that rejoin;
- whether delivery order (the frame before the rejoin's commit) would have prevented the loss.

In the same load, the other groups show the expected case: frames older than the joiner's membership,
`TooDistantInThePast`. W3 logged 65 such lines. For example, six on group `1589de4c`:

```
info [RUST::WARN] Past-epoch application frame, unreadable for good: msg_epoch=2 group_epoch=54 group=1589de4c-... err=ValidationError(UnableToDecrypt(SecretTreeError(TooDistantInThePast)))
info [21:28:49.602] [HISTORY] 1589de4c… holds 6 frame(s) it can never read - reconciling (e.g. oz:hnqfta, jd:326tvj, ...)
```

Those `TooDistantInThePast` lines are the item already filed above (*A past-epoch frame older than
the joiner's own Welcome is logged at WARN*). This item is the `AeadError` alone.

**Plan (batch 14, 2026-11-12) - a finding to read, not code to write.** One rig row answers the three questions: DEV-6 re-run with the minted device's console and the server's `[COMMIT]` lines for its group captured, to read (1) why `[READD]` served a device whose Welcome had just landed - the roster seat check before the Welcome's merge was recorded is the first suspect - and (2) whether the epoch-1 frame was sealed after the external commit (an `AeadError` then means the sender used a secret of a branch this device never held). A fix follows the reading; MLS, so an agent of its own.

### P3 - Key groups still accept a commit with a refused admit dropped (ADM-3 review, 2026-10-26)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

A conversation's gate refuses the whole commit when it may not admit someone (ADM-3); a key group's
gate still accepts it and drops that admit. Owed: decide whether key groups follow the same
whole-commit rule, and the client rebuild it needs, with a spec on each side.

**Decided by the lead on 2026-11-12, under the owner's delegation: key groups follow the conversation rule and refuse the whole commit** ([mls-protocol](../protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25)). **Not built yet, and not small:** the key-group Add (`graine/distributionGroup.ts`) reads no `admit_refused` today, so the server half alone would stall every grant that races a kick. Both halves land together, with a spec on each side: the gate refuses in the `admitClaims` loop of `MessagingService` for a key group too, and the key-group Add rebuilds without the named people. MLS gate and client: an agent of its own, with an adversarial review.

**Brief for an agent (2026-11-12; MLS gate and client - opus, adversarial review before the merge, the PR born `--draft`, ONE pull request so neither half ships alone).** (1) Server: in `MessagingService`'s commit transaction (`apps/chat-delivery-service/src/services/messaging.service.ts`, the `admitClaims` loop, `ADMIT_REFUSED`), a key group's refused admit is no longer dropped from `admitted` while the commit is accepted: it refuses the WHOLE commit with the same typed answer a conversation gets (`admit_refused` naming the people, nothing advanced), through the path the conversation refusal already takes - read how that path is chosen today and make the group kind NOT a branch of it. The `heldKeyPackages` drop below it (an account being erased, a revoked device) stays a drop for both kinds, as its comment explains. Spec: a key-group commit naming an unentitled person is refused whole and nothing is written; an entitled one is accepted. (2) Client: the key-group Add (`frontend/src/lib/graine/distributionGroup.ts`, and the native mobile path if it builds its own Add - check `src-tauri/src/mobile/`) reads that refusal the way `addDevicesRebuildingOnRace` (`frontend/src/lib/utils/chat/commitRace.ts`) does: rebuild without the named people, each pass drops at least one, none left = abandoned and logged. Prefer CALLING that helper over a copy. Test: a refused admit is rebuilt without that person and the grant to the others lands. (3) Wiki: [mls-protocol](../protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25) loses the key-group exception; this entry is deleted with its roadmap row. Owed after a pre-release: one rig pair (a grant racing a kick) reading no stalled grant.

### P3 - the foreground send does not name its messageId, so an adopted orphan can still be queued twice


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

Since migration 048 the server stores one message per `(group, sender, device, messageId)` and
answers a repeat with the first copy's receive time
([chat-delivery](../services/chat-delivery.md#a-message-sent-twice-under-one-id-is-stored-once-migration-048-2026-11-13)).
The native senders have always named the id; the foreground `POST mls/send` does not
(`postApplicationMessage` in `mlsDeliveryApi.ts` posts no `messageId`, though `sendMessage` in
`BaseMlsService.ts` already receives it as `_messageId`). So a native send whose answer was lost,
then ADOPTED by the app at login (`adoptOrphanedMirrorEntries`) and sent by the foreground flusher,
is still queued a second time, and so is a foreground retry after a transport failure
(`DeliveryUnreachableError`).

**Why it was not done with the server half.** A server older than 048 refuses an unknown field on
that route (`send_field_refused`, `CLIENT_SEND_FIELDS`), and a store build reaches phones before the
stable deploys production. So the client half ships in a release AFTER the stable carrying 048 is
in production (or behind a capability the client reads first), never in the same one.

**An addressed frame must not be keyed like a broadcast one.** The foreground re-sends an ADDRESSED
frame (`recipientDevices`, a history answer) under one id to different addressees; the receipt is
keyed on `(group, sender, device, messageId)` alone, so the second addressee's copy would be answered
as a repeat and dropped. Before the foreground names ids, either the key includes the addressee set,
or an addressed frame does not name its id (the server then claims no receipt for it).

**A named send holds one database connection for its whole delivery, and that is not measured.**
`sendMessage` takes the message's advisory lock on a query runner of its own (`takeSentFrameLock`,
`utils/sent-frame-receipt.ts`) before the claim and releases it after the settlement, so the
connection is out of the pool for the enqueue, the live delivery and the push of that send - beside
the connection the enqueue transaction itself uses. Today only the native background senders name
an id, a trickle. The foreground is every message: a burst of N sends at once then asks the pool for
up to 2N connections, and a send that waits for one is a send that is late. Before the foreground
names ids, read on dev, under a burst sized from production's busiest minute: the pool's size
against the connections held at the peak, how long a send waits for one, and the p95 send time with
and without ids. If the pool is the bound, the lock moves off a held connection (or the pool grows,
measured) BEFORE the client change ships.

**The change, when that holds.** Thread the id from `sendMessage` through `emitFrame` to
`postApplicationMessage` and put it in the body when present; update the at-least-once comment in
`postApplicationMessage`, and its test (`mlsDeliveryApi.addressed.test.ts`).

### P3 - The outbox sends into a group whose commit outcome it already knows is unknown (DUP-5, 2026-10-25)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

When an Add's commit is answered `503`, the client knows the outcome is unknown: it logs `the Add got
no answer - kept with its invitation, settled at the next connection` (`CommitOutcomeUnknownError`).
A message queued for the same group is still attempted. The outbox then logs `transient failure
(attempt 1..3): CommitOutcomeUnknownError …` and backs off between tries, until the reconnection
settles the commit (`duplicate`, merged) and the send goes. Read on `1.4.1-alpha.4`, DUP-5: three
failed attempts in about eight seconds. Nothing is lost, and the order holds. But the outbox learns by
failing what a fact on the same client could have told it. The fix is to carry the group's
unknown-outcome state to where the outbox decides to attempt a send, so that it waits for the
settlement instead of trying and failing.

Re-read 2026-11-11 (batch 12): still real - the outbox does not consult `CommitOutcomeUnknownError` before a send. Re-read again 2026-12-11.

_2026-12-13, examined and left open (not small): the premise is partly wrong. The outbox's send path
itself runs `settleBeforeSend` (`BaseMlsService`), which resubmits the kept commit and throws
`CommitOutcomeUnknownError` only if the outcome is STILL unknown; nothing is sealed meanwhile. That
attempt is, with a reconnect (`settleUnresolvedCommits`), the only thing that settles the commit, so
a pre-gate on `ownCommitState(groupId) === 'unresolved'` would deadlock the entry until a reconnect.
The error is already a `TransportFailureError`, so it is already a transport hold: what is left is
the attempt log line and the backoff step. A real fix is a design of its own (a settle step the
outbox drives, with the hold keyed on its answer), not a one-line pre-gate._
