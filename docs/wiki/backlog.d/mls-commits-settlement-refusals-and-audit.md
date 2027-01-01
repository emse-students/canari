## P2 - Encrypted groups: leftover dead ends and audit items to close

target: 1.12.6

### The MLS audit items that are still real, with their verified counts (swept 2026-09-12)

**Work to the swept numbers, never the audit's** (eight came back LARGER than claimed). The duplicate
half is gone ([triage](../protocols/mls-graine-state-machine.md#8-several-paths-to-one-thing---the-duplicates),
[durable-rules](../durable-rules-contracts-claims-and-gates.md));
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
| `R-E9`, `R-E11` | peer-unresolved; a pending seat row that lacks its two facts | COUNTED since 2026-12-29 (below); still retried for ever until the decided proof (below) is built |
| `DE7` | a saved state that will not open | the ALTERED half rotates with no PIN since step 2 (PK1, #2001, `v1.3.0`); a LEGACY blob still offers only the old PIN or the reset until its first rewrite |

_`G-E10` is built (2026-12-27): a purge with no runtime, a failed durable delete or a throw part-way is kept as an owed community id and run at the next session wiring ([channel-encryption](../protocols/channel-encryption.md)). Left: a purge with no runtime AND no known account still only warns._

### P2 - the hand-off gate is built: its phone reading is owed (not a separate entry)

Built 2026-12-16 ([the gate](../frontend/offline-and-weak-network.md)): one classified door in the Tauri port, the checkpoint rule, the native counter. **Reading owed on a Mi 9T build carrying it (and the checkpoint compare-and-swap below):** three leave/return cycles (home, a message to a peer so the push engine advances, return) with DM creation and a key-package top-up attempted while backgrounded; the logcat/app log must show zero `UNGATED` lines, no `live-ahead` ERROR at the return and no `foreground checkpoint REFUSED (compare-and-swap)` line, and the message the engine sent must read once on the peer. A `UNGATED <op>` line names the op that slipped past; a regression of the gate is that line, not a lost message. Delete this section when the reading passes.

**Built 2026-12-29: the foreground checkpoint is a compare-and-swap** ([the token](../protocols/mls-state-write-token.md)). `write_mls_state_blob` writes only while the file is at the generation the live manager read or wrote; a stale writer (a background engine's same-epoch advance in the file) is refused typed (`MLS_STATE_STALE`, `MlsStateStaleError`), logged at ERROR, the change undone, and answered by RE-READING the file through the resume reload, never by sending the write again. **Decided 2026-12-29 (the entry left it open):** when BOTH sides advanced the same epoch the states cannot be merged (a per-group reconcile is a heal, rejected by WP-CHECKPOINT-CAS), so the persist still lands, but only over a generation a reload has READ and opened, and it says at ERROR how many writes it never read (`persisting the live state over K write(s) by another writer it never read`). **What it prevents and what it only detects:** it PREVENTS the checkpoints that carry no ratchet advance (mint, forget, structural); a same-epoch ratchet advance on BOTH sides is only DETECTED, and the engine's advance is still erased, with a next send possibly re-issuing a generation peers drop as secret reuse. Its cause is upstream (a path the hand-off gate does not gate), and the fix belongs to the gate. **Follow-up (not built, deterministic):** a per-group sender-generation readout in `mls-core`, then on a live-ahead persist with unread writes burn the live sender ratchet of each affected group PAST the file's generation before persisting, so no generation is ever re-issued; the readout does not exist, so this waits for it.

**Built 2026-12-29: the `R-E9` and `R-E11` counters.** Durable (`localStorage`, `unresolvedRetries.ts`), counting only passes the server ANSWERED, cleared by the first different outcome, one accusing line per rung (10, 100, 1000...). They only REPORT. **Decided 2026-12-29 by the lead (reversible design, the recommended option taken; the owner may overrule):** `peer-unresolved` ENDS on the group's roster read ANSWERED twice, in two separate sessions, naming no peer other than this account (a status below 500 is an answer, a transport failure or a 5xx is not and adds nothing); the group is then drawn as a group, as the tree check already does for a held one. `seat-unreadable` ENDS on nothing but the server answering: it is a server anomaly, so the exit is the server's fix and the counter is the alarm. **Still to build** (the counters only report today, so both retries still run for ever): the two-session proof for `peer-unresolved` needs a durable session stamp on each answered pass, in `unresolvedRetries.ts`, and its draw-as-group exit in `serverGroupConversation.ts`; `seat-unreadable` needs no change.

### P2 - a frame read before a browser kill is called "never read here" on the next cold start

**What is built:** the live seen-cipher mark written at the checkpoint (#1998, `v1.3.0`).

**Measured on 2026-11-14** (TAB-3b, two runs, local estate at `ad2053fc0`, a fresh W1+W2 group): both outage messages arrived exactly once, but the SECOND cold start logged `[History] frame never read here and unreadable for good (secret-reuse); will reconcile` for the frame W1 had read in the first run (`SecretReuseError`: the ratchet had consumed it, so it WAS read here). The mark of a frame read shortly before a hard kill (the process is stopped, no lifecycle event) does not survive to the next load. The reading that closed the entry - no new such line on a cold start after a drain - therefore FAILS; what is owed is the cause (is the mark written only by the checkpoint the kill pre-empted?) and a rerun of TAB-3b reading zero lines.

**Web rig, 2026-11-16 (dev `1.7.0-alpha.2`, W6 alpha and W7 beta, a fresh three-member group): NOT REPRODUCED in 3 runs, cause still not established.** The shape of TAB-3b on two seats it can use: W6's browser crashed (`killBrowser`, a process stop), beta sent while it was down, W6 relaunched and its drain read the frame (the marker rendered), W6 crashed again 0-1 s after that read (plus the kill's own 1-2 s), relaunched, and its console was scanned for 30 s for `never read here`, `unreadable for good` and `SecretReuse`: 0 lines on the first start and 0 on the second in all three runs (273, 309 and 293 console lines on the first starts). **What the code says about the entry's question** (read, not run): since the KILL-2 fix of 2026-10-26 the seen set lives in the MLS state, not in `localStorage` (`stageSeenCipherHashes`, staged by `stagePendingHistoryMarks` into the checkpoint's export), so a mark is durable exactly when the checkpoint that carries it lands. `noteFrameConsumed` runs AFTER `processIncomingMessage` returns (`openDistributionFrame`, and the live path), so a checkpoint made INSIDE the decrypt advances the ratchet without the mark, and the mark waits for the next checkpoint: a crash between the two leaves a spent generation with no mark - the shape of the 2026-11-14 line. That would be a design gap (the mark must be registered before the checkpoint that persists the advance), but it is a reading of the order, not a measurement: the three runs above did not hit the window. **What the next reading needs:** TAB-3b itself (`archive/tab3b.mjs`, W1 and W2, five runs, a conversation that already holds thousands of marks) rerun on a build after `ad2053fc0`, with `[CHECKPOINT]`/`stagePendingHistoryMarks` lines read in the first start's console to see whether a checkpoint lands between the decrypt and the mark. Two seats of this sitting (W6, W7) cannot replace W1 and W2: they hold a few hundred frames, not the thousands that make the window wide.

**2026-11-22, web rig (dev `1.7.3-alpha.5`, W3 owner and W7 peer, not W1/W2): partial, no verdict.** Three cold starts after a process kill: the outage message arrived once each time, catch-up 64-70 s. The fourth start came back signed out, so the runner stopped before recording and the console was not scanned for the `never read here` line. Still owed: five runs on W1 and W2 with the console read. A seat that loses its session after a few crash cycles is its own question (a refresh rotated and not flushed is the guess, unmeasured).

### P3 - An epoch-1 frame meets a device already at epoch 2 and is lost to `AeadError` (DEV-6, `1.4.1-alpha.6`, 2026-10-26)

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

### P3 - a re-send of an ADDRESSED frame under one id: confirm the receipt key before the next history-answer change

The foreground send NOW names its messageId (`postApplicationMessage` in `mlsDeliveryApi.ts` passes it, `emitFrame` threads it; built with #5558, sent only in the shape the server accepts), and a named send holds ONE connection from a pool of its own ([sealed group pictures](../protocols/sealed-group-pictures.md)). What nobody has pinned: the foreground re-sends an ADDRESSED frame (`recipientDevices`, a history answer) under one id to different addressees, while the receipt is keyed on `(group, sender, device, messageId)` alone (`takeSentFrameLock`, `messaging.service.ts`), so the second addressee's copy could be answered as a repeat and dropped. **Left:** a server spec proving an addressed frame's receipt is keyed by its addressee set (or that an addressed frame does not name its id), and the burst measurement on dev (pool size against connections held at the peak, p95 send time with and without ids).

### P3 - The outbox sends into a group whose commit outcome it already knows is unknown (DUP-5, 2026-10-25)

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
