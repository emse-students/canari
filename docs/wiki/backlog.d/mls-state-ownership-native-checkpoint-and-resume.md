## P2 - MLS state ownership: shared worker, native checkpoint, resume, pin recovery and sealing

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - A browser-wide worker holds the MLS state, instead of a leader tab

_2026-12-16: the four gates of the switch (page detectors, retire drain, per-tab hold, paced inline mint) are closed behind the switch ([page](../frontend/mls-shared-worker.md)); PR 3 (socket and persister into the worker) is next, retargeted to 1.11.1 (owner, 2026-12-16)._


_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**2026-12-06: the owner decided to build it now, with no interim fix, and confirmed the
browser-wide unlock** ([decisions](../decisions/owner-decisions-of-2026-12-06.md), items 4 and 5,
charter principle 1 cited there). **The feasibility is measured and the design is written:
[mls-shared-worker](../frontend/mls-shared-worker.md) is the reference from now on; where this entry
and that page disagree, the page wins.** Slice 1 (the shell, the locks, the versioned snapshot, the
death proof, `SHARED_WORKER_MLS_COMPILED = false`) and slice 2 (the deploy window decided by the served build,
one worker per account, the owner locks kept origin-wide) and the gate of slice 3 (a death before
the welcome recovered on events, the build name proved in the worker chunk) are built; the rest of
slice 3 is five pull requests (approved plan, 2026-12-06): 1 the host interface with an in-page
host and no behaviour change (built), 2 the worker hosts the real `WebMlsService` with the three
page workers inline (built, 2026-12-09, behind the switch; the service cannot yet RUN in a real worker, PR 3 and 4 own the rest), 3 the socket and the persister move in, 4 the boot is wired (with the gate
review's three items), 5 the switch on for dev with the leader-tab deletion; then slices 4 and 5
([the slices](../frontend/mls-shared-worker.md#the-slices)). **PR 2 owes the port-side answer of
the closed hand-off-hold failure (a rejected hold stops the ratchet)**: a hold the
port rejects is a hold not taken, and the page stops its ratchet on it (answered in PR 2, at the port host and again in the worker, tested).

**Between pull requests 2 and 3 sits the gesture host**, one seam every commit-bearing gesture asks
which tab runs it, in-page and with no behaviour change
([the step](../frontend/mls-shared-worker.md#the-gesture-host-a-step-of-slice-3-between-pull-requests-2-and-3-2026-12-06)).

**What the spike settled** (Chrome 158, Firefox 161 and a WebKit build, measured with
`tools/shared-worker-probe/`; sources for the rest are on the page):
- IndexedDB, Web Locks, WASM, a `WebSocket` carrying the `HttpOnly` cookie and a `fetch` carrying
  the refresh cookie all work inside a `SharedWorker` in the three engines.
- **No nested `Worker` in Chrome or WebKit** (Firefox has one): `mlsCrypto`, `mlsEncrypt` and
  `mlsKeyPackage` run INLINE in the shared worker on every engine.
- **No OPFS in WebKit's shared worker**: OPFS paths stay in the tab.
- **Chrome for Android has `SharedWorker` since Chrome 148** (May 2026), with a warning that an
  instance may be terminated silently, so "Where it does not apply" below is out of date on that
  point. The death proof (a lock the worker holds for its life, granted to a queued tab when it
  dies, measured in the three engines) answers a silent kill, so Chrome Android takes the worker.
  **Samsung Internet** keeps the tab model.
- Two builds of one worker run side by side after a deploy, and the leader lock grants one of them:
  the single writer is the lock, measured.

**Decided by the owner on 2026-11-24** ([decisions](../decisions/owner-decisions-of-2026-11-24.md)):
the leader-tab symptom is fixed in `1.8.0`
([chat](../frontend/modules/chat.md#a-leader-whose-own-session-ended-gives-the-lead-up-2026-11-24)).
This design is written now, and the worker is built in `1.9.0` under an adversarial review. The
review is Opus-class, as for every MLS change.

#### Why

On the web, one tab per browser profile runs the MLS state, the socket and the commits. The other
tabs proxy through it: sends through the outbox, commits through `tabCommitDelegation.ts`, frames
through `emit-frame`, and seals through `seal-salon-message`. Every defect of the multi-tab chantier
came from that role sitting in a DOCUMENT, which the browser hides, throttles, freezes, discards,
navigates and locks under the member:
- the follower that stayed undecided (TAB-4b);
- the tab queued behind itself (2026-09-21);
- the take-over loop (2026-09-28/29);
- the follower checkpoint that forked the state (web `1.6.10`);
- the hidden Firefox leader (2026-11-10);
- the leader whose session ended in place (2026-11-24).

Each was fixed, and each fix added a seam: the hand-over, the freeze release, `stateAuthority`, the
promotion reload, `DrainAckHold`, `whenBulkIngestsClosed`, eligibility. Two cases stay open by
construction, and no event can close them:
- a leader whose main thread is wedged;
- an engine that suspends a page without dispatching `freeze` (Firefox, Safari).

A worker owned by no tab removes the role from the document. Every tab becomes a client of one
state, and the promotion reload disappears with the promotion.

#### The shape

- **One `SharedWorker` per origin and account** (`new SharedWorker(url, { name: 'canari-mls' })`)
  holds:
  - the `BaseMlsService` web client and its openmls WASM instance - one copy of the ratchet in
    memory, so no load fact and no "promoted in place";
  - the gateway WebSocket, the inbound pipeline, the ACK hold and the checkpoint persister;
  - the outbox flush, and the executors that `tabCommitDelegation.ts` registers today.
- **Tabs are clients**. Each holds the UI state (the conversation `SvelteMap`, the stores) and talks
  to the worker over its `MessagePort`:
  - requests are typed, mirroring `DelegatedCommitOp`, plus send, decrypt-for-display, history and
    reconcile;
  - events go back to the tab (message arrived, group ready, socket state).

  `tabMessageSync`'s `BroadcastChannel` events become worker events. The durable request records
  stay: they are what makes a request survive the worker's own restart.
- **Single writer, proved by a lock rather than by the worker's uniqueness.** The worker takes
  `canari-tab-leader` (a Web Lock; `navigator.locks` exists in workers) before it loads the state.
  After a deploy, the browser can run two `SharedWorker`s at once: an old build's, still serving the
  open tabs, and a new one. The lock keeps the second from writing until the first is gone. The
  worker URL carries the build id, so both versions are worker scripts in their own right, and
  uniqueness alone would be the assumption that broke the leader tab. The write latch
  (`MlsStateWriteLatch`) keeps reading the lock role at the put.
- **The unlock becomes browser-wide.** The worker holds the device key once a tab has unlocked:
  - a second tab attaches to an unlocked worker without a PIN;
  - a lock from any tab ends the worker's session for all of them, and the worker drops the key.

  This is a product change (charter principle 1, *your messages are yours*). Today each tab unlocks
  on its own, and a locked tab shows nothing. The owner confirms it before the build.
- **Storage ownership.**
  - IndexedDB (`CanariDB_<userId>`, the MLS state store, `CanariDBTabCommit_<userId>`, the app log)
    is reachable from a `SharedWorker`. The worker becomes the only writer of the MLS state and its
    checkpoint. Tabs keep reading the message rows they render, as followers do today.
  - OPFS: `navigator.storage.getDirectory()` works in a `SharedWorker`, but `createSyncAccessHandle`
    is dedicated-worker only. Any path that relies on a sync handle (the segmented media writer, if
    it moves there) stays in a dedicated worker started by a tab.
- **Nested workers.** `mlsCrypto`, `mlsEncrypt` and `mlsKeyPackage` are dedicated workers started
  by the page today. Whether a `SharedWorker` may start a dedicated worker in every target engine
  is the first measurement of the build (Chromium and Firefox; WebKit at the `1.9.0` alpha). Where
  it may not, the worker runs that code inline. Off-main-thread is what those workers were for, and
  the shared worker is already off the main thread.
- **When every tab closes.** The worker ends with its last client: the socket closes, and nothing
  is lost that a tab close loses today. Every commit, Welcome and application frame is held by the
  ACK hold until a landed checkpoint or a stored row covers it, so the server keeps it. Push
  notifications are the service worker's job and do not change. The next tab starts a worker that
  loads the state from disk, as a cold start does.
- **Freezing.** Chromium freezes a worker only when all its clients are frozen. One visible tab
  keeps it running, which is exactly the property the leader tab lacked. This is to be measured
  (`chrome://discards` with one tab frozen and one visible) before the design is believed.

#### Where it does not apply

- **Tauri (iOS, Android, desktop)**: one webview, always the leader (`runElection`). The native
  engine holds the state, and nothing changes there.
- **Chrome for Android and Samsung Internet (the mobile web)**: no `SharedWorker`. **Safari, macOS
  and iOS**: `SharedWorker` since Safari 16. **Firefox and Chromium desktop**: supported.

  The engines without it keep the leader-tab model as it stands after `1.8.0`. This is a CAPABILITY
  chosen once, at boot, by feature detection, and logged with the engine. It is not a fallback
  reached by a failure: a `SharedWorker` that fails to start on an engine that has one is a defect,
  accused at error, never a quiet switch to the tab model. On a phone, a second tab is rare and the
  PWA is one window, so the residual cost is the code kept, not a behaviour.

#### Migration from the leader-tab model

1. **Move the MLS host behind an interface the page already almost has.** The delegation ops,
   `sendFrameFromThisTab`, the outbox flush request and the leader link are the follower's whole
   view of the leader today. Make every tab a follower of an in-page host first, with no behaviour
   change on the web, so that tests can drive both hosts.
2. **Build the worker host** behind a compiled switch (`SHARED_WORKER_MLS_COMPILED`), on by default
   on dev only. The lead may flip it once its readings pass (the release authority in `CLAUDE.md`).
3. **The upgrade path.** A browser holding an old leader tab and a new worker is the deploy window.
   The lock above makes it one writer, and the new build's tabs refuse to start a worker while an
   old build's leader holds the lock: they attach as followers until it closes, as followers do
   today.
4. **Delete on the engines that have the worker** the promotion reload, the hand-over, the freeze
   release, eligibility and `stateAuthority`'s load fact. Keep them only for the engines in the
   list above. A seam kept for no engine is dead code and goes.

#### Risks to settle in review

- **Every UI-facing MLS call becomes asynchronous across a port.** A call that today reads the
  client synchronously (group readiness, `canSendInGroup`) needs a mirrored snapshot in the tab, and
  a snapshot that lags is a new kind of race. Enumerate the call sites before choosing.
- **Debuggability.** A shared worker's console is in `chrome://inspect/#workers`, and Firefox shows
  it in `about:debugging`. The in-app log (`appLog.ts`) must flush from the worker, or the export
  loses its most important half - the 2026-11-10 lesson.
- **Memory.** One WASM instance instead of one per tab is a gain. A worker that leaks is now
  browser-wide.
- **A wedged worker** wedges every tab instead of one. A worker with no event loop answers no
  request, which is the leader-tab defect concentrated. The durable records, and the run-lock proof
  of death, still answer for a worker that died. One that hangs is visible in every tab at once
  instead of being hidden in a background one, and that visibility is the point.
- **Safari's private browsing and storage partitioning.** A third-party context is out of scope.
  Canari runs first-party.

#### Done when (slice 1 closes none of these by itself)

- On Chromium and Firefox desktop, two tabs and one worker give:
  - no promotion reload;
  - a hidden or frozen tab changes nothing;
  - a gesture from either tab runs once.
- The deploy window keeps one writer, read on dev with the web rig.
- The tab model is gone from every engine that has `SharedWorker`.

#### Gates before `SHARED_WORKER_MLS_COMPILED` goes on (deep review of #4678, 2026-12-10)

The switch stays off until EACH item below is closed by the named test; the boot wiring (PR 4) may not
land without them. Two writers on one group storage is an epoch fork, so items 1 and 2 are P1 at flip time.

1. `mlsHostCore.ts` `retire()` releases both locks while a member (an `addMember`, a commit) may still be
   running, and nothing drains or destroys the hosted service - the new worker loads the stored state
   while the old one persists: two writers. Test: "retire during an addMember waits for it, then destroys
   the service".
2. `runMlsCall` checks `owner` before the `await` of the service build and runs the member after it
   without checking again: a `retire()` in that window runs the member with no lock. Count the call as in
   flight from the phase check (or re-check before `fn.apply`). Test: "a call parked on the build is
   refused after retire".
3. `runMlsCall` has no catch-all and `runCall` is fired with `void`: a rejecting `service.run` leaves the
   call unanswered. Test: "a service.run that rejects answers failed".
4. `mlsHostConnection.ts` sets `pending` before `postMessage`; a `DataCloneError` leaves a never-sent
   call logged as "may have run" at worker death. Test: "an unclonable argument is not pending".
5. `MlsHostCallError.errorName` is a string: re-raise typed classes from an allowlist at the port, in one
   place, so no caller branches on a name. Test: one per allowlisted class (`instanceof` holds).
6. Worker stand-ins (`worker.plugins`, `workerStandIns.js`) apply to worker BUILDS only; under `vite dev`
   the worker loads the real `stores/auth` and `$app/navigation`. Test or dev check before PR 4.
7. No test runs `WebMlsService` in a worker scope (`localStorage`, `document` still referenced). Test: the
   service's first `mls` call in a real worker scope.
8. The hold's worker half (`hold-failed`) is defensive on the web (the hold is mobile-Tauri only); the
   page guard (`mlsHostPort.ts`) is the real answer - keep it that way in the doc.

### P2 - a leave whose checkpoint failed still releases the guard, over a live manager ahead of `mls.bin`


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**What is wrong.** `runLeave` (`screenLifecycle.ts`) releases the foreground guard in a `finally`,
also after a FAILED checkpoint: holding it would strand background delivery for good. But the live
manager then holds a ratchet advance `mls.bin` does not (`has_unsaved_ratchet_advance`), and every
background `mls.bin` writer now loads a file that is behind: the iOS quick reply routed native on the
released guard (#4304), the outbox retry, the Android `OutboxRetryWorker`. A frame they send
re-issues a generation the live manager already spent; the peers refuse the second as
`SecretReuseError`, and the return's reload only finds it (`LiveAhead`). Rare - it needs a failed
seal or write at the leave - but a race that heals is still a defect.

**What closes it, deterministically.** The background writer refuses while a live manager in this
process is ahead of the file, read from the manager itself, not from the guard's deadline: a
process-global view of `has_unsaved_ratchet_advance` the CAS write
(`background_write_mls_bin_compare_and_swap`) checks, typed as its own refusal like `WarmProcess`.
The iOS route then asks the same fact and hands such a reply to the page, which sends it at its
return. The lock order is the trap: the writer holds `mls_bin_write_lock`, which ranks after the
manager mutex, so the fact must be an atomic the manager's flag setters keep, never a lock taken
there. Tests: a Rust test driving an export, a failed write, then a background send refused; the
shape test of the route.

Related: the port hold (closed: the host fails closed), the
other way a leave hands over a ratchet still moving. Where it is described:
[mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01).

### P2 - a passing computer keeps no readable metadata after a close


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The passing-computer sign-in ([visitor-sign-in](../visitor-sign-in.md#what-a-closed-browser-leaves-until-the-next-visit),
[decisions, item 6](../decisions/owner-decisions-of-2026-12-03.md#6-a-web-sign-in-can-be-temporaire-the-passing-computer-ordinateur-de-passage))
erases the account at the sign-out or at the next opening of the site. **Between a closed browser and
that next opening**, message bodies, the outbox and the MLS state stay sealed under a device key that is
not on the disk. The conversation list does not: `ConversationMeta` rows hold names, avatar media ids
and read state in clear in IndexedDB, and the passing mark names the account id. Leftovers on a borrowed
computer are the threat this feature exists for (charter principle 1), so this entry exists rather than
accepting the gap. For now the login hint and the wiki promise no more than is true (review of #4427).

**The cost measured on 2026-12-04, for the option the review preferred** (keep everything in memory for a
passing account): a second implementation of `IStorage` (`frontend/src/lib/db/types.ts`, **67
members**). Its two current implementations are `indexeddb.ts` (3,102 lines) and `sqlite.ts` (2,659
lines). Conversation rows alone are written from **26 call sites** outside `lib/db` (`saveConversation` /
`mergeConversation`). The memory variant would also lose the history a reload keeps today, so a passing
tab would re-fetch on every reload. That cost is out of proportion to the leak.

**The cheaper alternatives to weigh first:**

1. **Seal `ConversationMeta` under the tab-held key for a passing account.** The same `encryptData`
   under the device key that message rows already use, applied to the sensitive fields only (`name`,
   `imageMediaId`, read marks), with the clear columns the indexes need left as they are. This is ONE
   storage path in each implementation rather than a new one. The read side already holds the key: a
   passing tab cannot read anything before its unlock.
2. **A best-effort wipe on `pagehide`, as a SIGNAL ONLY, never as the path** (the standing rule: a
   fallback is a signal, not a path). The browser may not finish it, and a crash or kill never fires
   it, so the next-visit erasure stays the mechanism. What the event can carry is measured: how often a
   passing account's stores were already gone at the next visit, logged against the population before
   its rate is believed.

Done when a closed passing browser's disk holds nothing readable of the account (the reading: close the
browser, inspect IndexedDB with the profile offline). The `auth_visitor_hint` card promises ONLY the
messages ("Vos messages sont effacés de cet ordinateur à la déconnexion"), because the conversation list
metadata, the passing mark, the log and the HTTP cache stay until the next visit; "nothing stays" may be
written on the card once this entry ships, and [visitor-sign-in](../visitor-sign-in.md) then says so again.

### P2 - a re-seal killed half way leaves stores under a key nothing derives (2026-12-02)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

When a PIN is reset elsewhere, a live web or desktop session re-seals its history under the new PIN
from the old key it holds in memory
([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).
An interruption inside the session is retried from that held key. A KILL of the page or app after
data moved loses the key, though, and so does a RELOAD the app itself starts. The stores not yet
moved then stay under a key no PIN derives (the old salt is gone). The app reloads the leader on
three paths:
- the demotion after a freeze or a back-forward cache restore (`useChatSession.svelte.ts`);
- the promotion reload;
- `goStale` (`db/deviceKeyGate.ts`), when another tab changes the device key.

The cross-tab marker (`resealOwedLock.ts`) dies with the tab, so after any of these the gate offers
the restart again.

The fix: before the move, persist the old key wrapped under the new key, beside the state. A new-PIN
unlock that finds the wrapped key unwraps it and finishes the move with `performPinChange`. The
wrapped key is deleted once the move has finished.

Owed:
- the wrap format, read by an at-rest reader in the same commit;
- the unlock hook that finishes the move;
- a test that kills the move between the stores and the MLS step.

This weakens nothing: the wrapped key is no easier to open than the stores themselves, since both
need the new PIN.

**Not supported, stated here:** a SECOND reset elsewhere while a re-seal is interrupted. The stores
then sit under the old key and under the first new key (`K_partial`), and the session holds only the
old key. Moving from both keys at once needs the held set `{K_old, K_partial}`, which the move does
not carry. The fix above (finishing at the unlock) narrows this window, but does not close it.

### P2 - a reload in the instant after a first PIN interrupts the enrolment, and the next load rotates the device identity


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found by the admission rig on 2026-11-26 ([admission-fix-forward](../protocols/admission-fix-forward.md)).
A navigation right after the first PIN reloads the page while the device's enrolment is in flight: the
next document finds a device id with no saved MLS state and rotates it (`[MLS] Rotating device identity
(saved state lost ...)`), and the abandoned id is retired server-side. The rig now waits for the new
device's KeyPackage before leaving the page, which hides the defect from the rig but not from a person
who reloads.

**What closes it:** the enrolment is resumable from durable state - the device id is written only with
the state it names, or an enrolment found half-done is completed rather than read as "saved state
lost" - with a test that reloads between the two writes and asserts the same device id afterwards and
no rotation line.

### P2 - An old-PIN recovery installs bytes it read before the PIN check, with no compare under the lock (review of #2782, 2026-10-31)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The recovery reads `mls.bin` early (`sessionAuth.ts`, `loadMlsState(userId)`), checks the PIN, then
hands those bytes to the native login, which installs them via `mark_foreground_manager_loading`
(`commands/mls.rs`, the `(supplied, _)` arm) - never re-reading the file under `mls_bin_write_lock`.
With #2782 the guard is no longer held at the PIN gate, so an in-process background write (a CallKit
Decline, a quick reply) landing during the PIN check can be erased by the recovery's next blind
write. Mitigated by `reconcileSendRatchets`. Fix: pass `stateOnDisk` so the native side reads under
the lock, or compare a digest of the supplied bytes under the lock and refuse on a difference.

**Agent brief (batch 18, 2026-11-12; Rust and the sign-in path, Opus).** Still open, read in the
code: the `(supplied, _)` arm of the native login (`commands/mls.rs`, around the `state_on_disk`
match) checks only that the claim is current and installs the bytes the page supplied, read before
the PIN check (`sessionAuth.ts`, `loadMlsState` in the recovery). Preferred fix, the one that removes
the window rather than detecting it: the recovery passes `stateOnDisk: true` and NO bytes, so the
blob is read under `mls_bin_write_lock` by `foreground_load_mls_bin_claimed`, as every ordinary
sign-in already does - the bytes the PIN check needed are only read, never handed to the install.
If the PIN check must decrypt those exact bytes, the fallback is a digest of the supplied bytes
compared with the file under the lock, refusing on a difference with a typed refusal (never a
message). Start: `sessionAuth.ts` (both `loadMlsState` calls, ~1557 and ~3450), `TauriMlsService`
(`stateOnDisk`), `commands/mls.rs` (the match), `concurrency.rs`. Proof: a Rust test that a write
landing between the read and the install survives; `TauriMlsService.stateOnDisk.test.ts` extended
for the recovery.

_2026-12-13, sized and NOT built in the native-batch pull request: the native half already exists (`stateOnDisk` in `commands/mls.rs`, tested), but the recovery's bytes do not reach it through the login. They are handed to `openLocalStateWithKey(userId, oldKey, state)` (`performPinChange`, the proof the old PIN opens them), which calls `loadStateWithKey(key, state)` and so `initialiser_mls` with the bytes. Reading under the lock means a new "state on disk" form of that call through `IMlsService`, `BaseMlsService`, the Tauri and web services and the in-page host proxy, plus the recovery's existence check (`mlsStateSize` natively) and the migration login's `loadStoredState` (`finishMigrationAtUnlockForLogin`), with the web keeping its bytes. That is a cross-cutting signature change on the sign-in path, more than moving a read under the lock: a dedicated pull request with the Rust proof named above._

### P2 - the Android background/resume sequence hangs on a visibility edge that never fires (owed ONE device run)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_Opened 2026-11-13._

`handleVisibilityChange`, the `mls_foreground_heartbeat` interval and the resume reload must move
TOGETHER onto the native edge, after one Mi 9T run (background past the 30 s guard, send, return, read
whether the background engine delivered, the warm engine reloaded and the socket paused)
([the three pieces](../protocols/campaign-measured-defects.md#the-android-backgroundresume-sequence-2026-09)).

_Context, from the former backlog section "MLS state, device healing and delivery - the defects the campaign measured":_ Open entries only; each carries a title, what is left and a link. The measurements, recurrences and
refuted readings are on [campaign-measured-defects](../protocols/campaign-measured-defects.md), the
cold-start ledger on [history-reconciliation](../protocols/history-reconciliation.md).

### P2 - the web checkpoint is 82 % WASM ChaCha20 seal - the hardened reader merged (#2074), the writer OFF (2026-10-12)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The framed `state_blob` v2 (WebCrypto AES-GCM on the web, read by `mls-core` everywhere, opened by WebCrypto in the browser) takes a 7.7 MB checkpoint from ~198 to ~47 ms and the cold-start load from ~240 to ~97 ms ([performance-audit](../frontend/performance-audit-2026-10-12.md#the-webcrypto-seal-v2---measured-2026-10-12)). **READER FIRST (#2074, review 2026-10-23): the HARDENED reader ships, the writer stays OFF** - a WebCrypto refusal is `unreadable_now` and re-read, never `STATE_ALTERED`, and the verdict on the bytes comes typed from `mls-core` ([mls-protocol](../protocols/mls-protocol.md#v2---the-browser-seals-with-webcrypto-every-platform-reads-it-2026-10-12)). Why the writer waits: `v1.2.7` turns a refused v2 blob into a PIN-recovery prompt and `v1.4.0` into `STATE_ALTERED`, which rotates the identity irreversibly - [the state-blob framing](../protocols/mls-protocol.md#the-state-blobs-framing---read-first-write-later) again, for any v2 blob reaching such a build (an old tab re-initialising, a web rollback). **Owed, in order (re-read 2026-12-07):** (1) and (2) are DONE - `v1.5.0` is the first stable carrying #2074, and `minClientVersion` is 1.8.6 on both estates ([the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24)); what remains of (2) is the allowed web rollback floor, raised with it; (3) the flip of `MLS_STATE_SEAL_V2_WRITER_ENABLED` (still `false` on main) to `true`, in its OWN pull request, an alpha first and read on both bench phones' BROWSERS (user, 2026-10-18), with the reader enumeration of mls-protocol re-checked on `main`; (4) once a stable carries the flip, delete the encrypt worker and `encryptMlsStateOnMainThread` (kept until then so a revert stays one line).

**(5) After the flip: a browser that refuses its state on EVERY start** (moved here from the heavy-state audit entry, 2026-11-11). A web state that WebCrypto refuses and `mls-core` does not prove altered (`unreadable_now`) is re-read 3 times per start, then stops the login with the blob untouched - no silent repair, no rotation; the remedy is the user's, named by `auth_local_state_unreadable_now` ([mls-protocol](../protocols/mls-protocol.md#v2---the-browser-seals-with-webcrypto-every-platform-reads-it-2026-10-12)). It can only happen once a v2 blob exists: count the `stayed unreadable after 3 reads` and `bytes that mls-core OPENS` lines per browser, and only if one recurs decide what the product offers after N starts (an explicit, user-chosen reset; an export first).

### P2 - WP-CHECKPOINT-CAS: one owner of the MLS state per process, handed over by the platform (2026-10-27, design reviewed four times, nothing built)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

**What it changes.** On a phone, the visible app and the background engines share one process and one
state file. Today a heartbeat deadline decides who may write that file, and on Android the page's
visibility never changes, so the heartbeat keeps running while the app is hidden. This WP replaces
the deadline with an explicit owner register held under the existing state-file write lock:
`Vacant`, `Foreground` (the live manager owns the file and background work stays queued) or `Parked`
(the app is hidden, the live manager is frozen and checkpointed, and background engines work from the
file by compare-and-swap). Ownership follows a host-visibility flag that the platform's lifecycle
callbacks write and that is re-read under the lock at every transition. A live call counts as
visible. The unpark runs inside the WebView's mutex grant, so nothing waits for it.

**Four pull requests, no runtime switch, each better than main alone:**

1. **The outbox.** One Rust module owns both outbox files behind one OS file lock and writes them
   atomically. Every sender claims its entries before sealing them and settles them incrementally.
   Closes a queued reply erased by a concurrent rewrite, a message sent twice by the background and
   the app, and a lost update of the sent log.
2. **The teardown and the job fence.** Manager, device key and register are reset in one hold, and
   every background job is fenced by the generation it started under. Closes state resurrected by a
   background job after sign-out. **The one-hold teardown of the manager and the key is BUILT
   (2026-10-27, `end_native_session`, [mls-protocol](../protocols/mls-protocol.md#the-native-manager-does-not-outlive-its-account-2026-10-27));
   the generation is what is left.** The native slot has no session generation today: a command issued
   by a destroyed client A that lands after B's `initialiser_mls` acts on B's manager, since the slot
   says only `Some` or `None`, never whose. Only the TypeScript side fences it (the holder retires A's
   client before B's login opens anything). The fence: a generation the install stamps and every
   command carries, refused typed on a mismatch.
3. **The register.** The register itself; a native park that writes nothing when nothing changed;
   an unpark that holds no command lock across a decrypt; one native visibility event for the page;
   on Android, the socket paused while hidden; frames in flight tracked in both directions; a pending
   external join skipped by every background writer. Closes background delivery starved while the app
   is hidden, the resume that overwrote a background advance, the blind checkpoint, and a frame
   stranded by a commit on either side. Jobs with a server effect keep today's refusal.
4. **The stages.** A background key-group join is staged inside the state file, hidden from every
   group listing until it is settled, and settled from the server's answer by whoever owns the file
   next. Closes the joined-but-not-held loss, apart from a bounded late-landing window that is
   reported. A host test settled the precondition on 2026-10-27: a pending external join survives a
   save and reload, and dropping the group leaves the key store byte-identical. That test, and a
   corrected docblock for the external join, land in their own small pull request ahead of PR4.

The design (lock order, interleavings, tests and device rows) is written into the wiki page of the code
each pull request changes, as it lands. Until then this row is its summary. **Ahead of all four:** a
small pull request lands the host test of the precondition and corrects the external join's
docblock, which still calls the join's commit staged.

**Decided.**

- **REJECTED 2026-10-23:** a per-group reconcile of the file into the live manager (a heal).
- **REJECTED 2026-10-27:** background engines borrowing the live manager; a park driven by the
  WebView; a park triggered by the renderer's death (the process dies with it); a transition waiting
  for background jobs; an outbox guarded by two lock families; a park request matched on the session;
  exporting call keys from a parked manager; a server-side fence for the late landing.
- **Lock order:** WebView MLS mutex -> background state lock -> checkpoint lock -> manager mutex ->
  state-file write lock. The outbox lock (one file descriptor per acquisition), the key-group ledger
  lock and the in-flight set lock are LEAVES: they may be taken under anything, and nothing is taken
  under them.
- **On Android the socket follows the host while no call is live**, so a hidden phone is reached by
  push.

**Owed after:** the tests in the design (red on main where today's seams allow); Mi 9T rows D1-D10;
iOS rows after a manual iOS compile; a one-time reader for the old join files, with a removal date.

**Brief for an agent (batch 15, 2026-11-12; MLS and native - opus, adversarial review before each merge, every PR born `--draft`).** Build in the order above, one pull request each, each mergeable alone. **PR0 first:** the host test that a pending external join survives a save and a reload and that dropping the group leaves the key store byte-identical (`mls-core` tests), and the corrected docblock of the external join, which still calls its commit staged. **PR1, the outbox:** one Rust module in the app crate owning both outbox files behind ONE OS file lock (`fs2`/`flock`, one descriptor per acquisition), atomic writes (temp file + rename), a claim before sealing and an incremental settle; the Android drain (`CanariFirebaseMessagingService.kt` `drainOutboxBackground`) and the app's flush call it instead of rewriting the files; tests: two writers interleaved never lose an entry, a claimed entry is sent once. **PR2, the job fence:** a session generation stamped at install (`initialiser_mls`) in the native slot, carried by every command, a typed refusal on mismatch (`state.rs` `live_manager`), with a test that a command of client A after B's install is refused. **PR3, the register:** `Vacant | Foreground | Parked` under the state-file write lock, written from the platform lifecycle callbacks (Android `onStart`/`onStop`, iOS scene phase) and re-read under the lock at every transition, in the lock order written above; a live call counts as visible. **PR4, the stages:** the background key-group join staged in the state file, hidden from listings until settled. Each PR writes its part of the design into the wiki page of the code it changes, and lists the Mi 9T rows (D1-D10) it owes. Do not build a reconcile of the file into the live manager, nor any of the variants REJECTED above.

### P2 - a resume still re-registers the device and reloads mls.bin, whatever changed (2026-11-22)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The owner's Android log (1.7.1, 2026-11-19..22, 131 resumes) named three costs per resume; the first,
the key-group passes of unchanged communities, is closed by the key-group versions
([offline-and-weak-network](../frontend/offline-and-weak-network.md#a-return-re-reads-the-key-group-only-of-a-community-that-changed-2026-11-22)).
The two left were investigated on 2026-11-22 and are NOT a log line or a timer to add:

#### The key-package round on every socket open is a real `register-device`

`KeyPackage published` (126 resumes, with `generateKeyPackage native batch path needed=0`) is true.
`syncConnectionAfterWsOpen` (`mls-client/initializeConnection.ts`) runs `generateKeyPackage(..,
{ fresh: true })` on every socket open: `GET .../prekeys/count`, the native mint (which since #458
writes nothing when `needed=0` and the last-resort is still valid), then ALWAYS
`publishKeyPackage(fallback)` = `POST /api/mls/register-device` with the SAME last-resort bytes, then
`reconcilePublishedKeyPackages`. Gating the POST on `needed > 0` would be wrong: the route does more
than store the package (`devices.controller.ts` `registerDevice`):

- it resets the row's `createdAt`, which the device list's 30-day cutoff reads - a device that stops
  re-registering drops out of the list peers invite;
- it writes a pending seat in every group the user is in (`writePendingSeats`, idempotent);
- it answers `push.registered`, on which the client re-drives a missing push token
  (`reconcilePushRegistration`).

**What a gate on a fact needs:** the count route (already read each round) to also say whether the
row holds exactly this package (a digest of `keyPackage`) and whether a re-registration would change
anything a reader of the row uses - the cutoff's `createdAt` being the hard part, since "registered
recently" is a clock unless the cutoff itself is re-expressed as durable state (for example the
device list counting a device live while its socket is open or it holds a session). The push
answer can move to the count route. Old servers: the fields absent, the POST as today.

#### The `mls.bin` reload on every resume is a full read, decrypt and install

`recharger_mls_au_resume` (`src-tauri/src/commands/storage.rs`) reads, decrypts (Argon2 + AES) and
grades `mls.bin` against the live manager on every resume, under the checkpoint ordering lock and the
manager lock - 400-2000 ms on the Mi 9T (median preparation 666 ms, p90 1 747 ms, max 2 989 ms),
even for back-to-back resumes. It exists to pick up a background engine's write (an FCM decrypt,
a Welcome) while the app was hidden. **The fact that would let it skip:** whether any engine
OTHER than the live one wrote the file since the live manager last loaded or wrote it. Every write
goes through `write_mls_state_blob` under `mls_bin_write_lock`; a writer generation (a counter in a
sidecar written in the same critical section, or the SHA-256 of the sealed bytes the live manager
last loaded or wrote, compared with the file's) answers it without the decrypt. The care it needs:
the background engine runs in the same process on Android (JNI) and must be told apart from the
foreground's own writes, and the `live-ahead` grading (a live ratchet the file does not hold) must
keep its persist. Native, under three locks, and on the MLS state: an opus-reviewed change with a
Rust test of the skip and of a background write between two resumes - not folded into the PR that
shipped the key-group versions.

**Reading that closes it:** on the Mi 9T, 10 back-to-back resumes with no push received in between
show no `register-device` and no `mls.bin reloaded on resume` beyond the first, and a resume after a
push decrypted in the background still reloads.

### P3 - A leader taken over in the middle of its own PIN change reloads and tears the change (found 2026-10-18, review of #2058)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

**Re-read 2026-11-11: unchanged.** The demotion handler (`setTabLeaderDemotedHandler`,
`useChatSession.svelte.ts`) still reloads 50 ms later, and nothing checks a key change in progress.
Another tab's "Take over" makes the changing leader `releaseLeadership`, and the demotion handler (`useChatSession.svelte.ts`) reloads it 50 ms later whatever it is doing; the recovery finishes the move, but it costs a recovery prompt. **Owed**: refuse or defer a takeover while this tab is changing the key (the realm knows it, `RealmHold.changing`), with a two-realm test ([auth](../frontend/modules/auth.md#the-other-tabs-of-the-account)).

**Design established by two reviews of a first attempt (2026-12-13, not shipped: it widened in MLS-critical code).** A marker taken only inside `changePinImpl` covers one path and silently removes the cover every other key-change path has today (`resealAfterResetElsewhereImpl` -> `runResealKeyChange`, the live hardware-key migration, `finishMigrationAtUnlock`, `moveSealedStoresOnly`, the PIN recovery), and a marker that starts before the server is asked lets a tab demoted early still POST `pin-change` and rotate the verifier as a follower. So:

- The marker is taken where the change really runs: `performPinChange`, `moveSealedStoresOnly` and `holdOtherRealmsForKeyChange` each register a token; nesting is safe because every call has its own token.
- Waiters are per change token, with a snapshot of the tokens active when they begin to wait (a change that starts later does not hold them).
- The outer window re-checks `thisTabMayChangeDeviceKey` right before the `pin-change` POST and refuses cleanly if the tab was demoted meanwhile.
- The residual case (a follower refused after the server took the new PIN) still ends in a recovery prompt: safe, no fork.
- The demotion handler waits on the snapshot gate, then reloads. Tests: two realms, a takeover in the early window (derivations) and in the late window (re-seal), and one test per path above.

### P3 - A rotation that fails every time loops through the PIN gate (2026-10-28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

A device identity rotation that fails on every attempt (a disk that refuses every checkpoint, say)
makes a loop: PIN gate -> unlock -> the key-package round is answered "revoked" -> the rotation fails
-> the session is lost -> PIN gate. Each lap costs the member one PIN entry and is logged at ERROR
(`reportMlsSessionLost`); nothing is revoked or erased, so the loop is visible and harmless but not
broken. Owed: a durable count of consecutive failed rotations for this install that, past a bound,
stops the unlock with its own typed outcome instead of another lap
([mls-protocol](../protocols/mls-protocol.md#the-native-manager-does-not-outlive-its-account-2026-10-27)).

**Brief for an agent (batch 15, 2026-11-12; MLS and native - opus, adversarial review before each merge, every PR born `--draft`).** A durable count of consecutive failed rotations for this install (stored beside the MLS state, reset by the first success), and past a bound decided in the PR, the unlock answers its own typed outcome (a screen that says the device cannot renew its identity and offers sign-out) instead of another lap. Termination from that durable proof, never a clock. Tests: N failures stop the loop; one success resets the count; a count from another account is not read.

### P3 - The native command boundary carries its error codes as string prefixes (2026-10-28)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

Tauri can serialise an error object instead of a string: one `{ code, message }` type, decoded into
typed errors at the one `invoke` boundary. The 2026-10-28 decision moved every code in one pull
request; **the owner amended it on 2026-10-29 (amended, the entry stays open): two steps, each
separately reviewed.**

- **Step 1 - PR #2596:** the `STATE_*` load codes and `KEYSTORE_KEY_UNAVAILABLE`, the ones that unblock
  CORRUPT-1/2 (a damaged state called a PIN rotation).
- **Step 2 - its own MLS-critical pull request, NOT BUILT:** everything still carried as a string
  prefix. `MLS_MANAGER_ABSENT` (81 call sites through `live_manager` / `live_manager_mut` in `state.rs`,
  across `commands/mls.rs`, `storage.rs`, `concurrency.rs`, `mobile/background.rs`,
  `mobile/key_group_join.rs`; read by `isMlsManagerAbsent`); `EVICTED:` and `ALREADY_MEMBER:` (the
  `MlsError` Display in `mls-core/src/lib.rs`, crossing both Tauri and WASM, read in
  `mlsDecryptError.ts`, `mlsSendError.ts` and `utils/chat/actions.ts`); `GAP_QUEUED:`,
  `GAP_DB_INSERT_FAILED:` and `UNRECOVERABLE:` (the decrypt commands in `commands/mls.rs`).
  **The riskiest part is the decode order:** `classifyIncomingDecryptError` depends on the ORDER of the
  markers it tests and drives re-add and heal decisions, so a typed decode must reproduce that order
  exactly, with a test per marker pair, before any code moves.
- **The interim has TWO conventions, deliberately:** typed `{ code, message }` for step 1's codes,
  string prefixes for step 2's. Each reader knows which shape its code has. **It ends when step 2 is
  merged**, and not before.

([mls-protocol](../protocols/mls-protocol.md#the-native-manager-does-not-outlive-its-account-2026-10-27)).

**Brief for an agent (batch 15, 2026-11-12; MLS and native - opus, adversarial review before each merge, every PR born `--draft`).** Step 2 only, one pull request. Before moving any code: a test per marker PAIR of `classifyIncomingDecryptError` pinning today's decode order (`mlsDecryptError.ts`), green on main. Then move `MLS_MANAGER_ABSENT`, `EVICTED:`, `ALREADY_MEMBER:`, `GAP_QUEUED:`, `GAP_DB_INSERT_FAILED:` and `UNRECOVERABLE:` to the typed `{ code, message }` of step 1, on BOTH crossings (Tauri and WASM, the `MlsError` Display in `mls-core/src/lib.rs`), decoded at the one `invoke` boundary; delete `isMlsManagerAbsent`'s prefix read and every `startsWith` on these markers. The interim two-convention note is deleted with it.
