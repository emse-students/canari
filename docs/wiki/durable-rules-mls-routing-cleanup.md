# MLS routing rules: ownership, cleanup, markers and decrypt failures

This page covers what the delivery service and the client must delete together when a group ends, how durable recovery markers behave, how a decrypt failure is classified, and how the cross-client rig must grade it. Read it before touching group deletion routes, the orphan sweep and reaper, `dropGroupState`, the message queue, or the failure classifiers. For who is a member and who is routed to, see the membership page of this area.

## Where the code is

- `apps/chat-delivery-service/src/` - `app.controller.ts` (`purgeOrphanGroups`, reaper), `services/messaging.service.ts`, `entities/user-dismissed-group.entity.ts` (`dm_user_dismissed_groups`), `controllers/members.controller.ts`.
- `frontend/src/lib/utils/chat/dropGroupState.ts`, `frontend/src/lib/mls-client/liveFrame.ts` (`enqueueMessage`), `messagePipeline/setupMessageHandler.ts`, `commitBatch.ts`.
- `frontend/mls-core/src/` and `frontend/mls-core/tests/same_epoch_ratchet.rs` - Rust error types.
- `tools/cross-client-harness/` - the rig; classifier self-tests are in `archive/classify-selftest.mjs`.

## Rules

### Data loss: what a group owns and how it ends

- **When two paths both end the same thing, "what it owns" is ONE exported list, called by every route that ends the thing.** The owned rows drop in the same transaction as their parent. Enumerate the list's call sites against the acts that end the group (all delete routes, the reaper, the orphan sweep), not only against the collectors.
- **The shared list is not the same for a soft delete and a hard one.** `dm_user_dismissed_groups` is a fact about a person, built to outlive the group row. A hard delete may take it; a soft delete must not, because the tombstone means discovery still asks and would show a banner to the person who asked for silence. Ask whose fact each row is and who still reads it after the parent dies; the caller declares which kind of death it is. Enforced by: `apps/chat-delivery-service/src/orphanGroups.onePolicy.spec.ts`.
- **A row kept on purpose hides its own leak.** The orphan sweep finds groups with no row, so it is blind to what a soft delete forgot. Whenever a deletion leaves a marker, ask which collector can still see what it left.
- **A repair that deletes the evidence it was found by leaves residue nothing can name again.** The sweep must delete from and discover by the same list, read twice. When a discovery is shorter than its remedy the gap is invisible by construction. Never delete the one key (`group:members:<id>`) through which the rest (`history:` stream) is reachable.
- **A second collector for residue the first should have taken hides the first one's absence.** The fetch path drops an undeliverable frame and names its group at WARN; it sweeps nothing. The fix belongs in the delete route that leaked.
- **A sweep that looks for orphans where the reaper already deleted finds none and reads as proof there are none.** Read a cleanup's predicate against what runs before it.
- **When a resource keeps refilling, deleting it is not the fix: revoke whatever keeps naming it as a destination.** A DELETE leaves routing memberships standing and the count starts over.
- **A row is not a destination: presence and deliverability are two questions.** A tombstoned group's row exists but cannot receive; handing it a frame starts a loop nothing ends. `purgeOrphanGroups` returns the two sets named (absent: this call's to repair; tombstoned: a delete route's). Enforced by: `apps/chat-delivery-service/src/services/messaging.deliverability.spec.ts`.
- **A device good enough to be messaged must be at least as valid as one good enough to be invited.** The invitation path checks the key package; the fan-out does not.
- **State that describes other state dies with what it describes, and the undo of a durable change is itself durable.** Dropping a group's local MLS state goes through one function (`dropGroupState`), never `forgetGroup` directly: a drop without a checkpoint is undone by the next load, and a left-behind epoch-gap entry blocks encryption in a cleanly re-joined group. The test: does the fact survive its subject? An epoch gap cannot; a per-user dismissal can. Where callers differ, the flag states a fact about the state (`'never-persisted'`), not a preference. Enforced by: `frontend/src/lib/utils/chat/dropGroupState.onePolicy.test.ts`.
- **A fact is learnt in many places and recorded in one, and the record outlives the page that learnt it.** "This device is no longer a member" must be persisted (not only a notice, a composer string or a cache), and must not share a hook with a group deletion. Sites differ only in the evidence, which travels as data; when the fact was learnt by failing (a refused send), the log line is shaped differently so no rule written to forgive the healthy path can reach it.
- **"Online" is a claim about a socket, never about a process, so every realtime delivery owes a fallback.** A frozen app can keep its socket and presence key (`user:online:...`) alive. A deferred push belongs to every frame the transport carries, including `sendWelcome` (a missed Welcome blocks the join), and the envelope is built from the row being delivered, not from the request. Enforced by: `apps/chat-delivery-service/src/services/queuedDelivery.onePolicy.spec.ts`.
- **When several devices must not all destroy the same thing, restrict what each may delete to a fact they all share.** A device folds a crossed 1:1 pair only into the lowest group id and otherwise holds; a client-side server delete is a guess, so the real fix is prevention on the server.

### Markers, ghosts and reports

- **A durable marker must carry the evidence that justified it,** so the diagnosis can be revisited; one written without evidence is legacy: drop it, do not replay it.
- **A marker is discharged by anything that falsifies its own evidence,** not only by the answer it waited for; discharges differ per reason, and a guard implemented as silence makes a fixed point no convergence argument covers.
- **A device that has not noticed its own gap will vouch for its store,** turning a silent upstream failure into a trusted witness for others' repairs.
- **A responder is elected at random among online devices, so any check on a repair must record which device answered.**
- **Rules stated in CLAUDE.md apply here unchanged:** a liveness clock is written by the thing whose liveness it measures (`updatedAt` is not "last seen"); a predicate that named the last incident is not the next one; a correct GC with no report is found by hand a day late.

### Classifying a decrypt failure

- **One server row, one decryption, and its identity is the server's queue id.** A frame arrives by the live socket and by the `/pending` pull. A single-use ratchet secret makes a duplicate delivery look like a corrupt message. Dedupe at the one seam both channels pass (`enqueueMessage`), keyed on the queue id, never by widening a classifier. `queued` and `done` are different answers to a repeat; a delivery the drain left unacknowledged must be forgotten; a frame with no id is always admitted.
- **An error says what it says.** "This generation is consumed" is not "I already have this message"; a layer that cannot make a distinction must not make it. Enforced by: `frontend/mls-core/tests/same_epoch_ratchet.rs`.
- **Epoch and generation are different axes with different repairs.** A verdict computed over one never answers a question about the other.
- **When a wrapper string carries both markers (`GAP_QUEUED:<group>:<error>`), the order of a substring classifier is a decision.**
- **A shim that downgrades a log's severity by re-reading its text is a missing classification.** Classify at the source; severity is the classification's to report, not the bare fact that a call returned `Err`. Only what nothing has explained keeps `error!`.
- **A comment asserting where a line comes from is a claim and must be checked;** a bad measurement is worse than none.
- **Two commits of one group never share a MLS mutex hold; one hold may carry commits of different groups.** `commitBatch.ts` caps a hold at `COMMIT_BATCH_MAX_GROUPS` (16), takes one checkpoint covering every stage before any request, and batches only what already waited at the grant, never a window on a clock. Enforced by: `frontend/src/lib/mls-client/commitBatch.test.ts`.

- **A spent generation is spent at ANY epoch the device still holds, so `is_spent_generation` is asked before the epoch comparison (`mls-core/src/messaging.rs`).** Because an application frame read twice across one commit has `msg_epoch < group_epoch` and was named "past epoch application frame" - the frontend then read the withheld windows and judged a loss for a frame it had already read. Classify at the throw, from the error's type; a stale HANDSHAKE keeps its silent path. Enforced by: `mls-core/tests/past_epoch_frame.rs`.
- **A frame already read is a duplicate whatever the withheld windows say: the two local ledgers are asked BEFORE any request, and the windows are read once per drain.** Because a catch-up applies frames one by one, so a read shared only while in flight shared nothing (~80% of a 378 s drain). `ownWindowsMemo.ts` keeps the read until the last bulk-ingest window closes and drops a group's entry at its membership event (`noteGroupTreeChanged`); no clock. Enforced by: `setupMessageHandler.lostFrame.test.ts`.
- **Only a frame excused by a withheld window gets the durable "never readable" mark; a genuine loss never does (`setupMessageHandler.ts`, `markNeverReadable`).** A frame outside every window of this device is a real loss, and what answers it is the reconcile request, which lives in MEMORY. The archive replay re-raises that request next session by walking the frame again; a durable mark written for it would make the replay skip the frame, and a request that died with the tab would never be raised again. A window-excused frame is not a loss (the device was never meant to read it), so it is marked and the replay does not walk it. Enforced by: `setupMessageHandler.lostFrame.test.ts`.

- **A line a drain would print per frame is a count: say the total once when the window closes (`drainTally.ts`).** Duplicate deliveries and held read saves are counted per group and printed with their breakdown (which path wrote the mark: `whoMarkedFrame`); outside a window the call site keeps its own line. A group deferred as `no-probe-sender` counts as raised, so further lost frames are absorbed and the total is said by `retryDeferredReconciliations`.

### Grading in the cross-client rig

- **Classify the site, never the line.** When a line lands in `unexplained`, enumerate every log call under its tag, take variable values from their type, measure where each spelling lands, and pin them all in `archive/classify-selftest.mjs`. A fix landing mid-run disqualifies the run (different rule sets are not repeated passes). A line that no text can separate from a real defect stays `PASS-DIRTY` with the dirt named; widening a classifier to green it deletes the rig's only detector. A `console.warn` that names a defect needs a `SEVERE` rule, since the warn bucket never breaks `clean`.
- **A test account's other sessions are part of the check.** Every device of a group's creator is fanned into every group a check makes; enumerate who else is online (the pre-flight prints it) before blaming the product.
- **A precondition cannot produce a product verdict.** When a clause's failure moves the run to a different subject (dead process, OS that cut the network, app never warmed up), report `SETUP-FAILED` naming what was not measured, never `FAIL`. A merely ungradeable discriminator does not generalise this: a slow warm-up proves the app is routing, so a real failure elsewhere still wins.
- **A swallowed setup failure makes the run mean something else without saying so.** Record the reason, announce it, and assert it as its own clause; `.catch(() => null)` on a setup step turns "never opened" and "opened and nothing came" into one run.
- **A client console is evidence about the client, never about its peer.** Read the other end (gateway, delivery service logs, the device's own ACK) before filing a defect from a client log.

## See also

- [chat](frontend/modules/chat.md), [mobile](frontend/mobile.md)
- [mls-protocol](protocols/mls-protocol.md#our-own-frame-was-classified-as-a-retryable-gap-2026-08-15), [mls-recovery-ladder](protocols/mls-recovery-ladder.md), [history-reconciliation](protocols/history-reconciliation.md#a-crossed-11-pair-the-lower-id-is-never-deleted-2026-11-12)
- [mls-desync-prevention](protocols/mls-desync-prevention.md#6bis-client---there-is-one-way-to-stop-holding-a-group-and-it-is-durable), [chat-delivery-groups](services/chat-delivery-groups.md#what-a-group-owns), [chat-delivery-queue](services/chat-delivery-queue.md#a-group-that-cannot-receive-frames)
- [testing-methodology](testing-methodology-environment-traps.md#environment-traps-that-read-as-application-bugs), [storage-forecast](infrastructure/storage-forecast.md)
