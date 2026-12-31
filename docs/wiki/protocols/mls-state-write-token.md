# The foreground checkpoint is a compare-and-swap on `mls.bin`

On a phone the visible app and the background engines (the Android push and worker services, the iOS quick reply) share ONE process and ONE state file, `mls.bin`. The background writer has always compared the digest of the bytes it loaded (`background_write_mls_bin_compare_and_swap`, `frontend/src-tauri/src/concurrency.rs`). Until 2026-12-29 the foreground checkpoint (`write_mls_state_blob`) was a blind write. This page is the other half: what the foreground compares, what a refusal is, and what the app does about it. Read [the state-write rules](../durable-rules-mls-state-writes.md) before changing any of it.

## What was wrong

After a refused resume reload (`EpochRegression`, `LiveAhead`) the live state is persisted. A background engine that wrote a SAME-EPOCH ratchet advance meanwhile (a send, or a decrypt inside an epoch the live manager does not hold) was erased by that persist. `report_what_a_live_persist_erases` names staged commits and later epochs only: `mls-core` exposes no per-group ratchet generation, so the same-epoch case was silent. The [hand-off gate](../frontend/offline-and-weak-network.md) keeps the case rare; it did not close it.

## The token

Two counters, both per process, both written under `mls_bin_write_lock` (the lock every writer of the slot takes); the adoptions at the resume reload run under the manager lock and `foreground_checkpoint_lock` (the ordering lock) that the reload's caller holds, which is what orders them against a foreground checkpoint:

- the **slot generation**: bumped by `write_slot_mls_bin` after each atomic write. That function is the one door every writer uses (a background engine, the legacy re-seal, `save_mls_state`, the foreground checkpoint), so the count is complete. The compiler already guarantees it: the atomic write is private to `slot_file`.
- the **seen generation**: the generation the LIVE manager descends from.

A foreground checkpoint (`write_foreground_checkpoint_held`) writes only while `seen == current`; after it lands it adopts the generation it made. Anything else is refused, typed `SlotWriteError::Stale(StaleSlot { seen, current })`, and says at ERROR how many writes the live manager never read.

**What this PREVENTS and what it only DETECTS** (read before trusting it):

- PREVENTED: a checkpoint that carries no ratchet advance (a prekey mint, a forget, a structural change) over a file another writer wrote and the live manager never read. It is refused, nothing is written, the re-read installs the newer file.
- ONLY DETECTED: a same-epoch ratchet advance on BOTH sides (the engine sent or decrypted on a group, and so did the page). A refused checkpoint that carries a send or a decrypt raises the ratchet flag again, so the re-read answers `live-ahead`, the live state is kept, and the persist that follows lands over the engine's write. The two advances cannot be merged. What the token adds is the discriminator: both adoptions that keep the live state (`foreground_adopts_over_unread_writes`) say at ERROR `persisting the live state over K write(s) by another writer it never read`, with the group prefixes the live manager holds. The cause is upstream - a path the hand-off gate does not gate let an engine advance a ratchet while the page was alive - and its fix belongs to that gate.

**Where `seen` is set, and only there** (a manager that adopts a generation it did not read disarms the check):

| Where | Why it may adopt |
| --- | --- |
| the sign-in's claimed read (`foreground_load_mls_bin_claimed`) | the generation is read in the same hold as the bytes; a write between that read and the first checkpoint refuses it |
| a sign-in handed its bytes (`foreground_claims_supplied_state`) | the honest limit: the bytes were read earlier by the caller, so a write between that read and the call is not seen. The selection marked the process warm first, so no engine writes meanwhile |
| the legacy re-seal inside the sign-in | the sign-in wrote that generation itself |
| the resume reload (`reload_into`) | it installs the file, or keeps the live state over it, having read AND graded it in the same hold as the generation. The adoptions at the epoch-regression and live-ahead branches are the ones that keep the live state, so they say how many writes were never read |
| a refused reload's report (`report_what_keeping_the_live_state_loses`) | it reads the file the live state is about to be persisted over; a read that FAILED, or bytes that do not OPEN under the key, adopt nothing |
| the foreground checkpoint itself | it wrote the new generation |

Why a counter and not a digest: the foreground's question is "has anyone written since I last read or wrote", which a counter answers without reading and hashing an 8 MB file at every checkpoint. Why not durable: every writer is in this process (the engines are JNI and in-process calls), and a new process starts with no live manager, whose load records what it read.

## What a refusal does

`checkpoint_live_manager_with_change` treats a stale write as any unwritten checkpoint: the change (a mint's bundles) is undone, and the ratchet flag the export cleared is raised again, so a reload refuses the older file and a background engine stays out. The failure is its own kind, `CheckpointFailure::Stale`, and crosses the bridge as the leading code `MLS_STATE_STALE` (`state.rs`), never as a sentence to read.

On the app side `TauriMlsService.native` classifies it at the throw as `MlsStateStaleError`, the one place for every command that can write the file (checkpoint, mint, forget). The mint reports `KeyPackageRoundNotWrittenError`. The persister keeps the state dirty and prints nothing more: the native side said it at ERROR where it was decided.

**The answer is to RE-READ, never to send the same write again.** `rereadAfterStaleRefusal` runs the resume reload, once at a time (concurrent refusals share it), after the refused checkpoint's own turn has ended (the reload's `live-ahead` branch persists through `persistCheckpoint`, which would queue behind the turn it is called from). The reload either installs the file (the live manager held nothing the file lacks) or keeps the live state, reports what a persist erases, adopts the generation it read, and the persist lands.

## A decision this entry took (2026-12-29): the informed overwrite stays

When BOTH sides advanced the same epoch (the live manager holds an unsaved ratchet advance AND an engine wrote one), the two states cannot be merged: a per-group reconcile of the file into the live manager is a heal, rejected by [WP-CHECKPOINT-CAS](../backlog.d/mls-state-ownership-native-checkpoint-and-resume.md#p2---wp-checkpoint-cas-one-owner-of-the-mls-state-per-process-handed-over-by-the-platform-nothing-built). The two options were:

1. refuse the persist for good, leaving the live advance in memory only (a restart then loses it, and the file never moves again: the device is stuck);
2. read the file, report what the persist erases, and let it land.

Option 2 is taken, because it is deterministic and keeps the device available. What changed is that the overwrite is now INFORMED and never silent: it lands only over a generation the reload has read and opened, and when that generation is not the one the live manager descended from it is said at ERROR with the number of unread writes and the group prefixes. It is NOT prevented: the engine's same-epoch advance is still erased, and a next send of this device may re-issue a generation the engine used (peers drop it as secret reuse). The follow-up that would prevent it is in the entry (a per-group sender-generation readout in `mls-core`, then burning the live ratchet past the file's generation before persisting). A fork that needs a real decision (which advance wins) needs a per-group generation readout in `mls-core`, which does not exist; it is not a gate this page can lift.

## Tests

`concurrency.rs`: `a_foreground_checkpoint_never_overwrites_what_an_engine_wrote_since_the_page_read_the_file` (two writers, interleaved generations, three writes counted), `the_sign_in_reads_the_generation_it_descends_from`, `a_refused_checkpoint_is_typed_undone_and_leaves_the_manager_ahead`. `commands/storage.rs`: `a_reload_adopts_the_generation_it_read_and_a_later_engine_write_refuses_the_checkpoint`, `a_live_ahead_persist_lands_only_over_a_file_the_reload_has_read`, `an_epoch_regression_reload_adopts_the_generation_it_graded`, `a_reload_that_cannot_open_the_file_adopts_nothing`, `a_live_ahead_report_over_bytes_that_do_not_open_adopts_nothing`; `concurrency.rs` also `the_supplied_bytes_sign_in_adopts_the_current_generation` and `keeping_the_live_state_over_unread_writes_is_reported_with_their_count` (the ERROR text and count). App: `TauriMlsService.staleCheckpoint.test.ts`. Each fails with the comparison removed (mutation, run 2026-12-29: 7 of 7 Rust tests). Under `cfg(test)` the counters are per test thread, because the unit tests run in parallel threads of one process and many write a slot of their own.

## Reading owed

On a Mi 9T build carrying it: the hand-off gate's three leave/return cycles ([the gate](../frontend/offline-and-weak-network.md)), and in the same logcat no `foreground checkpoint REFUSED (compare-and-swap)` line. One such line on a normal cycle names a path that wrote the file under the live manager: it is the lead, not a flake. See the entry [MLS commits](../backlog.d/mls-commits-settlement-refusals-and-audit.md).
