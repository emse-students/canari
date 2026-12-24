## P2 - MLS state ownership: shared worker, native checkpoint, resume, pin recovery and sealing

target: 1.12.7

Each section is one open subject of this area. Readings that carry the `Reading owed - ` title stay
separate entries.

### P2 - A browser-wide worker holds the MLS state, instead of a leader tab

Reference: [mls-shared-worker](../frontend/mls-shared-worker.md) (the page wins over this entry).
The shell, the locks, the versioned snapshot, the deploy window, the host interface, the real
`WebMlsService` in the worker (inline crypto workers), the four switch gates and PR 3's close
discipline (socket paused, final checkpoint awaited behind the service's own commits, a lost worker's
service destroyed synchronously, re-election of a worker out of the race at a member's act, the
gateway signals over the ports) are built behind
`SHARED_WORKER_MLS_COMPILED = false` (`frontend/src/lib/features.ts`).

**Left.** PR 4a is BUILT (2026-12-23, [page](../frontend/mls-shared-worker-service-environment.md)): the service runs in a worker scope through a service environment, effects travel over the ports (protocol 5), the barrel is narrowed. PR 4b (the boot wiring: the tabs APPLYING the worker's effects; `connect` with a mirrored fence and the token; the reconnect owner; the typed-error allowlist; the tab's signal transport; the flush at "every tab hidden"; whether the history replay and the display-name, pin and nickname application run in the worker or stay a tab's job; and a PERSISTER in the worker - none exists there until the pipeline does, so every final checkpoint accuses at error: no switch without it), PR 5 (the switch on for dev, then the
deletion of the leader-tab seams on the engines that have the worker: promotion reload, hand-over,
freeze release, eligibility, `stateAuthority`'s load fact, the relay's BroadcastChannel), then slices 4
and 5 ([the slices](../frontend/mls-shared-worker.md#the-slices), [PR 3](../frontend/mls-shared-worker.md#pull-request-3-the-socket-and-the-persister-in-the-worker-2026-12-17)).
The unlock becomes browser-wide (owner, 2026-12-06, charter principle 1). Engines without
`SharedWorker` (Samsung Internet) keep the tab model, chosen once at boot by feature detection and
logged; a worker that fails to start on an engine that has one is an ERROR, never a quiet switch.

**Gates before the switch goes on** (deep review of #4678; two writers on one group storage is an
epoch fork, so 1 and 2 are P1 at flip time). State on 2026-12-17, each with its test in
[the page's table](../frontend/mls-shared-worker.md#pull-request-3-the-socket-and-the-persister-in-the-worker-2026-12-17):

1. `retire()` drains or destroys the service before releasing the locks: CLOSED (2b).
2. A call parked on the service build is drained before the destroy, never run after it: CLOSED (PR 3).
3. A `service.run` that rejects answers `failed`, at the core too: CLOSED (PR 3).
4. A `DataCloneError` at `postMessage` leaves nothing pending: CLOSED (PR 3).
5. `MlsHostCallError.errorName` re-raised as typed classes from one allowlist at the port: OPEN, PR 4
   (the allowlist comes from the consumers, which the boot creates).
6. Worker stand-ins apply to worker builds only; under `vite dev` the worker loads the real
   `stores/auth`: OPEN, PR 5 (no dev-server worker is requested while the switch is off).
7. `WebMlsService` runs in a real worker scope: CLOSED by PR 4a (the gate-7 run of
   `workerMlsService.test.ts`; the persister since PR 3). PR 3 also closed the four gates recorded for it (final checkpoint, lost worker,
   no successor, socket paused first).
8. HARD GATE (4a review): the worker's offline fact must count request-deadline stalls like the page
   store, else the mailbox barrier pulls on a dead link in the worker: OPEN, before the flip.
9. HARD GATE (4a review): the seen-ciphertext set must live where `persistCheckpoint` stages it, or
   replay marks be forwarded; a replay in a tab with staging in the worker is the TAB-3b
   `SecretReuseError` defect: OPEN, decided with 4b ([4a](../frontend/mls-shared-worker-service-environment.md)).

**Done when**, on Chromium and Firefox desktop, two tabs and one worker give no promotion reload, a
hidden or frozen tab changes nothing, a gesture from either tab runs once, and the deploy window
keeps one writer (read on dev with the web rig).

### P2 - a leave whose checkpoint failed still releases the guard, over a live manager ahead of `mls.bin`

**Wrong.** `runLeave` (`screenLifecycle.ts`) releases the foreground guard in a `finally`, also after
a FAILED checkpoint. The live manager then holds a ratchet advance `mls.bin` does not
(`has_unsaved_ratchet_advance`), and every background `mls.bin` writer (iOS quick reply, outbox
retry, Android `OutboxRetryWorker`) loads a file that is behind: the frame re-issues a spent
generation and peers refuse it (`SecretReuseError`). Rare (a failed seal or write at the leave).
Only `BackgroundWriteRefused::WarmProcess` exists in `src-tauri/src/concurrency.rs` today.

**Build.** The background writer refuses while a live manager in this process is ahead of the file:
a process-global atomic kept by the manager's flag setters (never a lock: `mls_bin_write_lock` ranks
after the manager mutex), checked by `background_write_mls_bin_compare_and_swap` and typed as its own
refusal. The iOS route asks the same fact and hands such a reply to the page.

**Check.** A Rust test: export, failed write, then a background send is refused; the route's shape
test. Page:
[mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01).

### P2 - a passing computer keeps no readable metadata after a close

**Wrong.** The passing-computer sign-in ([visitor-sign-in](../visitor-sign-in.md#what-a-closed-browser-leaves-until-the-next-visit))
erases the account at sign-out or at the next opening. Between a closed browser and that opening,
`ConversationMeta` rows (names, avatar media ids, read state) sit in clear in IndexedDB and the
passing mark names the account id. The `auth_visitor_hint` card promises only the messages.

**Build** (a second `IStorage` was measured out of proportion: 67 members, 26 call sites):
1. Seal `ConversationMeta`'s sensitive fields (`name`, `imageMediaId`, read marks) under the tab-held
   device key for a passing account, one path in each of `indexeddb.ts` and `sqlite.ts`; the clear
   columns the indexes need stay.
2. A `pagehide` wipe as a SIGNAL only (the next-visit erasure stays the mechanism); log how often a
   passing account's stores were already gone at the next visit.

**Check.** Close the browser, inspect IndexedDB with the profile offline: nothing readable. Then the
card and [visitor-sign-in](../visitor-sign-in.md) may say "nothing stays".

### P2 - a re-seal killed half way leaves stores under a key nothing derives (2026-12-02)

**Wrong.** After a PIN reset elsewhere a live session re-seals its history from the old key held in
memory ([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).
A kill of the page, or a reload the app starts (demotion after freeze or bfcache restore in
`useChatSession.svelte.ts`, the promotion reload, `goStale` in `db/deviceKeyGate.ts`), loses the key;
the stores not yet moved stay under a key no PIN derives. The marker `resealOwedLock.ts` dies with
the tab.

**Build.** Before the move, persist the old key wrapped under the new key beside the state; a
new-PIN unlock that finds it unwraps and finishes the move with `performPinChange`; delete it once
done. The wrap format is read by an at-rest reader in the same commit. It weakens nothing (both need
the new PIN).

**Check.** A test that kills the move between the stores and the MLS step. Not supported, stated: a
SECOND reset elsewhere while a re-seal is interrupted (stores under `K_old` and `K_partial`).

### P2 - a reload in the instant after a first PIN interrupts the enrolment, and the next load rotates the device identity

**Wrong.** A navigation right after the first PIN reloads the page while the enrolment is in flight;
the next document finds a device id with no saved MLS state and rotates it (`[MLS] Rotating device
identity (saved state lost ...)`), the abandoned id retired server-side. The admission rig waits for
the KeyPackage, which hides it from the rig, not from a person ([admission-fix-forward](../protocols/admission-fix-forward.md)).

**Build.** Make the enrolment resumable from durable state: the device id is written only with the
state it names, or a half-done enrolment is completed instead of read as "saved state lost".

**Check.** A test that reloads between the two writes and asserts the same device id and no rotation
line.

### P2 - An old-PIN recovery installs bytes it read before the PIN check, with no compare under the lock (review of #2782)

**Wrong.** The recovery reads `mls.bin` early (`sessionAuth.ts`, `loadMlsState`, ~1887 and ~4389),
checks the PIN, then hands those bytes to `openLocalStateWithKey` (`performPinChange`) ->
`loadStateWithKey` -> `initialiser_mls`, which installs them via `mark_foreground_manager_loading`
(`commands/mls.rs`, the `(supplied, _)` arm) without re-reading under `mls_bin_write_lock`. A
background write (CallKit Decline, quick reply) landing during the PIN check can be erased by the
recovery's next blind write. Mitigated by `reconcileSendRatchets`.

**Build.** Preferred: the recovery asks for the state on disk (`stateOnDisk`, already native and
tested) so the blob is read under the lock. That needs a new "state on disk" form of the call through
`IMlsService`, `BaseMlsService`, the Tauri and web services and the in-page host proxy, plus the
recovery's existence check (`mlsStateSize`) and `finishMigrationAtUnlockForLogin`'s
`loadStoredState`; the web keeps its bytes. Fallback: a digest of the supplied bytes compared with the
file under the lock, refusing with a typed refusal. A dedicated Opus-reviewed pull request.

**Check.** A Rust test that a write landing between the read and the install survives;
`TauriMlsService.stateOnDisk.test.ts` extended for the recovery.

### P2 - the Android background/resume sequence hangs on a visibility edge that never fires (owed ONE device run)

`handleVisibilityChange`, the `mls_foreground_heartbeat` interval and the resume reload must move
TOGETHER onto the native edge, after one Mi 9T run: background past the 30 s guard, send, return,
read whether the background engine delivered, the warm engine reloaded and the socket paused
([the three pieces](../protocols/campaign-measured-defects.md#the-android-backgroundresume-sequence-2026-09)).
It is the lead's bench reading, taken when the build is installed. The register of the next entry
replaces the heartbeat deadline this one depends on.

### P2 - the web checkpoint is 82 % WASM ChaCha20 seal - the hardened reader merged (#2074), the writer OFF

The framed `state_blob` v2 (WebCrypto AES-GCM) takes a 7.7 MB checkpoint from ~198 to ~47 ms and the
cold-start load from ~240 to ~97 ms ([performance-audit](../frontend/performance-audit-2026-10-12.md#the-webcrypto-seal-v2---measured-2026-10-12)).
The hardened reader ships (`v1.5.0`, `minClientVersion` 1.8.6); `MLS_STATE_SEAL_V2_WRITER_ENABLED`
is still `false` (`frontend/src/lib/mls-client/mlsStateSeal.ts:62`). Why the writer waits: `v1.2.7`
turns a refused v2 blob into a PIN-recovery prompt and `v1.4.0` into `STATE_ALTERED`, which rotates
the identity irreversibly ([framing](../protocols/mls-protocol.md#the-state-blobs-framing---read-first-write-later)).

**Left, in order.** (3) flip the writer in its OWN pull request, an alpha first, read on both bench
phones' BROWSERS, with the reader enumeration of mls-protocol re-checked on `main`; (4) once a stable
carries the flip, delete the encrypt worker and `encryptMlsStateOnMainThread`; (5) after the flip,
count the `stayed unreadable after 3 reads` and `bytes that mls-core OPENS` lines per browser (a state
WebCrypto refuses and `mls-core` does not prove altered is re-read 3 times per start, then the login
stops with the blob untouched); only if one recurs, decide what the product offers (an explicit
reset; an export first).

### P2 - WP-CHECKPOINT-CAS: one owner of the MLS state per process, handed over by the platform (nothing built)

**Wrong.** On a phone the visible app and the background engines share one process and one state
file; a heartbeat deadline decides who may write it, and on Android visibility never changes, so the
heartbeat runs while the app is hidden.

**Build.** An explicit owner register under the state-file write lock: `Vacant`, `Foreground`,
`Parked` (live manager frozen and checkpointed, background engines work by compare-and-swap),
following a host-visibility flag the platform lifecycle writes, re-read under the lock at every
transition; a live call counts as visible; the unpark runs inside the WebView's mutex grant. Four
pull requests, no runtime switch, each `--draft`, MLS and native, Opus review before merge:

0. The host test that a pending external join survives a save and reload and that dropping the group
   leaves the key store byte-identical (`mls-core` tests); correct the external join's docblock (it
   still calls the join's commit staged).
1. The outbox: one Rust module owns both outbox files behind one OS file lock (one descriptor per
   acquisition), atomic writes, claim before sealing, incremental settle; the Android drain
   (`CanariFirebaseMessagingService.kt` `drainOutboxBackground`) and the app flush call it. Tests: two
   interleaved writers never lose an entry, a claimed entry is sent once.
2. The job fence: a session generation stamped at install (`initialiser_mls`), carried by every
   command, refused typed on a mismatch (`state.rs` `live_manager`; no generation exists there today).
   Test: a command of client A after B's install is refused.
3. The register, written from Android `onStart`/`onStop` and iOS scene phase; a native park that
   writes nothing when nothing changed; the socket paused while hidden on Android; a pending external
   join skipped by every background writer.
4. The stages: a background key-group join staged in the state file, hidden from listings until
   settled from the server's answer.

**Decided.** Lock order: WebView MLS mutex -> background state lock -> checkpoint lock -> manager
mutex -> state-file write lock; the outbox, key-group ledger and in-flight set locks are leaves.
REJECTED: a per-group reconcile of the file into the live manager (a heal); background engines
borrowing the live manager; a park driven by the WebView or by the renderer's death; a transition
waiting for background jobs; an outbox under two lock families; call keys exported from a parked
manager; a server-side fence for the late landing. Each PR writes its design into the wiki page of
the code it changes and lists its Mi 9T rows (D1-D10).

### P2 - a resume still re-registers the device and reloads mls.bin, whatever changed (2026-11-22)

Two per-resume costs remain (the key-group passes are closed). Neither is a log line or a timer.

**The key-package round on every socket open is a real `register-device`.**
`syncConnectionAfterWsOpen` (`mls-client/initializeConnection.ts`) always POSTs `register-device`
with the same last-resort bytes. Gating on `needed > 0` is wrong: the route (`devices.controller.ts`
`registerDevice`) also resets `createdAt` (read by the device list's 30-day cutoff), writes pending
seats (`writePendingSeats`) and answers `push.registered`. A gate needs the count route (read each
round) to say whether the row holds exactly this package (a digest) and whether a re-registration
would change anything a reader uses; the cutoff must be re-expressed as durable state (a device is
live while its socket is open or it holds a session), not a clock. Old servers: fields absent, POST
as today.

**The `mls.bin` reload on every resume is a full read, decrypt and install.**
`recharger_mls_au_resume` (`src-tauri/src/commands/storage.rs`) reads, decrypts (Argon2 + AES) and
grades the file under the checkpoint ordering lock and the manager lock: 400-2000 ms on the Mi 9T
(p90 1 747 ms). It exists to pick up a background engine's write. Skip it when no OTHER engine wrote
the file since the live manager last loaded or wrote it: a writer generation in a sidecar written in
the same `mls_bin_write_lock` section, or the SHA-256 of the sealed bytes last loaded or written.
Care: the Android background engine shares the process (JNI) and must be told apart from the
foreground's own writes; `live-ahead` grading keeps its persist. Opus-reviewed.

**Check.** A Rust test of the skip and of a background write between two resumes. On the Mi 9T, 10
back-to-back resumes with no push show no `register-device` and no `mls.bin reloaded on resume`
beyond the first, and a resume after a background-decrypted push still reloads.

### P3 - A leader taken over in the middle of its own PIN change reloads and tears the change (review of #2058)

**Wrong.** Another tab's "Take over" makes the changing leader `releaseLeadership`; the demotion
handler (`setTabLeaderDemotedHandler`, `useChatSession.svelte.ts`) reloads it 50 ms later whatever it
is doing. The recovery finishes the move, at the cost of a recovery prompt
([auth](../frontend/modules/auth.md#the-other-tabs-of-the-account)).

**Build** (design from two reviews of a first attempt, 2026-12-13, which widened in MLS-critical
code): the marker is taken where the change really runs, by `performPinChange`,
`moveSealedStoresOnly` and `holdOtherRealmsForKeyChange`, one token per call (nesting is safe); a
marker only in `changePinImpl` would drop the cover the other key-change paths have today
(`resealAfterResetElsewhereImpl`, the hardware-key migration, `finishMigrationAtUnlock`, the PIN
recovery). Waiters are per token, snapshotting the tokens active when they begin to wait. The outer
window re-checks `thisTabMayChangeDeviceKey` right before the `pin-change` POST and refuses cleanly
if demoted (else a demoted tab POSTs as a follower and rotates the verifier). The demotion handler
waits on the snapshot gate, then reloads. The residual (a follower refused after the server took the
new PIN) ends in a recovery prompt: safe, no fork.

**Check.** Two realms, a takeover in the early window (derivations) and the late window (re-seal),
one test per path above.

### P3 - A rotation that fails every time loops through the PIN gate (2026-10-28)

**Wrong.** A device identity rotation that fails on every attempt (a disk refusing every checkpoint)
loops: PIN gate -> unlock -> key-package round answered "revoked" -> rotation fails -> session lost
(`reportMlsSessionLost`, ERROR) -> PIN gate. Each lap costs one PIN entry; nothing is revoked or
erased ([mls-protocol](../protocols/mls-protocol.md#the-native-manager-does-not-outlive-its-account-2026-10-27)).

**Build.** A durable count of consecutive failed rotations for this install, stored beside the MLS
state and reset by the first success; past a bound decided in the PR, the unlock answers its own typed
outcome (a screen saying the device cannot renew its identity, with sign-out) instead of another lap.
Termination from the durable proof, never a clock. MLS and native: Opus review, PR born `--draft`.

**Check.** N failures stop the loop; one success resets the count; a count from another account is
not read.

### P3 - The native command boundary carries its error codes as string prefixes (2026-10-28)

**Wrong.** Step 1 (#2596) typed the `STATE_*` load codes and `KEYSTORE_KEY_UNAVAILABLE` as
`{ code, message }`. Step 2 is NOT built: `MLS_MANAGER_ABSENT` (via `live_manager` /
`live_manager_mut` in `state.rs`, across `commands/mls.rs`, `storage.rs`, `concurrency.rs`,
`mobile/background.rs`, `mobile/key_group_join.rs`; read by `isMlsManagerAbsent`), `EVICTED:` and
`ALREADY_MEMBER:` (the `MlsError` Display in `mls-core/src/lib.rs`, crossing Tauri and WASM, read in
`mlsDecryptError.ts`, `mlsSendError.ts`, `utils/chat/actions.ts`), `GAP_QUEUED:`,
`GAP_DB_INSERT_FAILED:` and `UNRECOVERABLE:` (the decrypt commands in `commands/mls.rs`) still travel
as string prefixes. Two conventions coexist until step 2 merges
([mls-protocol](../protocols/mls-protocol.md#the-native-manager-does-not-outlive-its-account-2026-10-27)).

**Build.** One MLS-critical pull request (Opus, `--draft`). FIRST a test per marker PAIR of
`classifyIncomingDecryptError` (`mlsDecryptError.ts`) pinning today's decode order, green on main (the
order drives re-add and heal decisions). Then move the six markers to typed `{ code, message }` on
BOTH crossings, decoded at the one `invoke` boundary; delete `isMlsManagerAbsent`'s prefix read and
every `startsWith` on these markers.
