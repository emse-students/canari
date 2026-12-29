//! Concurrency primitives for multi-engine MLS state (`mls.bin`) coordination.
//!
//! On Android, three MLS engines coexist in the SAME process (same .so Rust):
//! foreground (MlsManager via Tauri commands), FCM JNI and Worker JNI.
//! Only FCM<->Worker shared a lock (Kotlin `MlsStateLock`); the foreground didn't
//! participate and never reloaded `mls.bin`. Result: a background advance
//! (Welcome/send/worker) was overwritten on foreground return (lost-update -> SecretReuse).

use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::Manager;

/// Process-global lock serializing `mls.bin` WRITES across the three engines. Held briefly, just
/// around the atomic write. `nativeDecryptMessage` does not write (ephemeral manager) -> not
/// concerned. (C1)
pub(crate) fn mls_bin_write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Process-global lock ORDERING the foreground engine's own checkpoints: held from before the export
/// until `mls.bin` is written, by every foreground path that writes the file from the live manager
/// or reads it into the live manager.
///
/// **IT EXISTS BECAUSE THE MANAGER LOCK NO LONGER SPANS THE WRITE** (see [`checkpoint_live_manager`]).
/// While it did, the manager mutex gave two guarantees for free, and both must survive its release:
///
/// - **An older checkpoint never lands over a newer one.** Two checkpoints export in the order they
///   take this lock and write before releasing it, so the file only ever moves forward.
/// - **A resume reload never reads a file a checkpoint is about to replace.** The export clears
///   `has_unsaved_ratchet_advance`, so between the export and the write the live manager says it is
///   NOT ahead of a file that is still behind it. `recharger_mls_au_resume` takes this lock first,
///   so it waits for the write and then reads it.
///
/// Lock order: THIS, then the manager mutex, then [`mls_bin_write_lock`]. Background JNI engines
/// never take it: they are fenced by [`ForegroundCritical`] and the deadline, exactly as before.
///
/// **IT RETURNS THE GUARD, AND A POISONED LOCK IS TAKEN ANYWAY.** It guards an ORDER, not data: a
/// writer that panicked while holding it left nothing behind to be inconsistent (the file write is
/// tmp + rename), so refusing every later checkpoint, mint and resume for the rest of the process
/// would turn one panic into an app that can never persist again. The panic is named, not hidden.
pub(crate) fn foreground_checkpoint_lock() -> CheckpointOrdered {
    let guard = checkpoint_ordering_mutex().lock().unwrap_or_else(|poisoned| {
        log::error!(
            "[MLS] the checkpoint ordering lock was poisoned by a writer that PANICKED while holding it - taken anyway, it guards an order and no data"
        );
        poisoned.into_inner()
    });
    CheckpointOrdered { _guard: guard }
}

/// The mutex behind [`foreground_checkpoint_lock`], ONE per process.
fn checkpoint_ordering_mutex() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

/// Proof that the caller holds the checkpoint ordering lock ([`foreground_checkpoint_lock`]).
///
/// A TYPE, SO THE ORDER IS IN THE SIGNATURE: a function that must run in checkpoint order takes
/// `&CheckpointOrdered`, and the only way to obtain one is to take the lock - the pattern
/// `reload_into` follows for the manager lock. A comment saying "take the ordering lock first" compiles
/// whether or not anyone did.
pub(crate) struct CheckpointOrdered {
    _guard: std::sync::MutexGuard<'static, ()>,
}

/// Whether the checkpoint ordering lock is FREE right now - for the tests that assert a writer holds
/// it, which is a fact about the lock and needs no clock.
#[cfg(test)]
pub(crate) fn checkpoint_ordering_is_free() -> bool {
    checkpoint_ordering_mutex().try_lock().is_ok()
}

/// Checkpoints the live manager, holding the manager lock ONLY for the export, and returns the
/// sealed length.
///
/// **THE MANAGER LOCK USED TO SPAN EXPORT + SEAL + WRITE, AND ON ANDROID THAT FROZE THE SCREEN.** A
/// synchronous command (`envoyer_message_bytes`, `confirmer_commit`) runs inside the WebView's
/// JavaScript bridge call, so waiting for this lock blocked the JS thread itself: 1.6-3.2 s per call,
/// 21.8 s of a 38.9 s profile on the Mi 9T (debug build, 2026-10-13 - see
/// `docs/wiki/frontend/community-open-slowness-mi9t-2026-10-13.md`). Only the export reads the
/// state; the seal and the write work on the exported copy, so the lock is released between them.
///
/// What the release does NOT change: the caller still resolves only once the file is written (the
/// durability contract of `persistState`), the write is still the atomic tmp + rename under
/// [`mls_bin_write_lock`], and a mutation landing after the export is simply not in this snapshot -
/// its own dirty bit (`invalidate` / `invalidate_ratchet`) is set AFTER the export cleared it, so
/// the next checkpoint and the resume guard both see it. Ordering is [`foreground_checkpoint_lock`]'s.
pub(crate) fn checkpoint_live_manager(
    manager_state: &Mutex<Option<mls_core::MlsManager>>,
    key: &[u8; 32],
    write: impl FnOnce(&[u8]) -> Result<(), SlotWriteError>,
) -> Result<usize, String> {
    checkpoint_live_manager_with_change(manager_state, key, |_| Ok(()), |_, ()| {}, write)
        .map(|((), len)| len)
        .map_err(CheckpointFailure::into_message)
}

/// Why [`checkpoint_live_manager_with_change`] failed, CLASSIFIED WHERE IT IS DECIDED: before the
/// export (the manager absent, the change refused - nothing was exported or changed), or at the
/// export, the seal or the write (the checkpoint itself failed; the change was undone). Only the
/// second is a state that could not be WRITTEN, which the key-package round reports as such
/// (`MLS_STATE_NOT_WRITTEN`); the first keeps its own error.
#[derive(Debug)]
pub(crate) enum CheckpointFailure {
    /// Nothing was exported: the manager lock, the manager, or `change` refused.
    BeforeExport(String),
    /// The export, the seal or the write failed; `undo` ran when the manager was still there.
    NotWritten(String),
    /// The write was REFUSED because `mls.bin` moved since this process's live manager last loaded,
    /// wrote or graded it ([`StaleSlot`]): nothing was written, and the change was undone exactly as
    /// for [`Self::NotWritten`]. A TYPE of its own because the caller's answer differs: re-read the
    /// file (the resume reload), never try the same write again.
    Stale(StaleSlot),
}

impl CheckpointFailure {
    /// The plain message, for a caller that does not distinguish the kinds. A stale refusal leads
    /// with its code ([`crate::state::MLS_STATE_STALE`]), the token the app reads.
    pub(crate) fn into_message(self) -> String {
        match self {
            Self::BeforeExport(e) | Self::NotWritten(e) => e,
            Self::Stale(stale) => stale.to_error_string(),
        }
    }
}

/// Why a foreground write of `mls.bin` failed, CLASSIFIED WHERE IT IS DECIDED: the file's generation
/// moved under it ([`StaleSlot`]), or the write itself failed (an I/O error, a poisoned lock).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SlotWriteError {
    /// The compare-and-swap refused: another writer replaced the file since this process's live
    /// manager last read or wrote it. Nothing was written.
    Stale(StaleSlot),
    /// Anything else, said in prose for the log.
    Failed(String),
}

impl From<String> for SlotWriteError {
    fn from(e: String) -> Self {
        Self::Failed(e)
    }
}

impl From<&str> for SlotWriteError {
    fn from(e: &str) -> Self {
        Self::Failed(e.to_string())
    }
}

impl std::fmt::Display for SlotWriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Stale(stale) => stale.fmt(f),
            Self::Failed(e) => f.write_str(e),
        }
    }
}

/// The generation token that made [`write_foreground_checkpoint_held`] refuse: the generation of
/// `mls.bin` this process's live manager descends from (`seen`) and the one the file is at now
/// (`current`). Every slot write by ANY writer of the process (a background engine, the legacy
/// re-seal, `save_mls_state`) moves `current` by one, so `current - seen` counts the writes the
/// live manager never read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StaleSlot {
    pub seen: u64,
    pub current: u64,
}

impl StaleSlot {
    /// The error string that crosses the Tauri boundary: the code first, never the sentence after.
    pub(crate) fn to_error_string(self) -> String {
        format!("{}: {}", crate::state::MLS_STATE_STALE, self)
    }
}

impl std::fmt::Display for StaleSlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "mls.bin is at generation {} and this process's live manager descends from generation {} - {} write(s) by another writer were never read; nothing was written",
            self.current,
            self.seen,
            self.current.saturating_sub(self.seen)
        )
    }
}

/// [`checkpoint_live_manager`] for a checkpoint that CHANGES the state as it exports it (the
/// key-package mint and forget): `change` runs under the manager lock, right before the export, so
/// no resume reload can fall between the two (the ordering lock is held throughout). The seal and
/// the write then run OFF the manager lock, like every checkpoint.
///
/// **THE CHANGE IS UNDONE WHEN ITS WRITE FAILS** (`undo`, under the manager lock again): a key
/// package minted into the live manager and never written is found by the next round
/// (`existing_last_resort_key_package`) and published with no private half on disk - a kill or a
/// reload loses it, and peers get `NoMatchingKeyPackage`. So the mint and its write are atomic in
/// memory too: either both happened, or neither is visible. `change` must undo its OWN partial work
/// before returning `Err` (nothing was exported then).
///
/// Returns what `change` produced and the sealed length.
pub(crate) fn checkpoint_live_manager_with_change<T>(
    manager_state: &Mutex<Option<mls_core::MlsManager>>,
    key: &[u8; 32],
    change: impl FnOnce(&mut mls_core::MlsManager) -> Result<T, String>,
    undo: impl FnOnce(&mls_core::MlsManager, &T),
    write: impl FnOnce(&[u8]) -> Result<(), SlotWriteError>,
) -> Result<(T, usize), CheckpointFailure> {
    let _ordered = foreground_checkpoint_lock();
    let started = std::time::Instant::now();
    let (changed, plain, ratchet_was_unsaved) = {
        let mut lock = manager_state
            .lock()
            .map_err(|_| CheckpointFailure::BeforeExport("Failed to lock state".to_string()))?;
        let manager =
            crate::state::live_manager_mut(&mut lock).map_err(CheckpointFailure::BeforeExport)?;
        let changed = change(manager).map_err(CheckpointFailure::BeforeExport)?;
        let ahead = manager.has_unsaved_ratchet_advance();
        match manager.save_state() {
            Ok(plain) => (changed, plain, ahead),
            Err(e) => {
                undo(manager, &changed);
                return Err(CheckpointFailure::NotWritten(e.to_string()));
            }
        }
    };
    let exported = started.elapsed();
    let written = mls_core::MlsManager::encrypt_state_blob_with_key(&plain, key)
        .map_err(|e| SlotWriteError::Failed(e.to_string()))
        .and_then(|sealed| {
            drop(plain);
            write(&sealed).map(|()| sealed)
        });
    let sealed = match written {
        Ok(sealed) => sealed,
        Err(e) => {
            // The export cleared the ratchet flag for a file that never received it, and the change
            // is in a live manager the disk does not hold. Still under the ordering lock, so no
            // resume reload can have read either in between.
            match manager_state.lock() {
                Ok(lock) => match lock.as_ref() {
                    Some(manager) => {
                        if ratchet_was_unsaved {
                            restore_ratchet_flag_after_failed_write(manager, &e.to_string());
                        }
                        undo(manager, &changed);
                    }
                    None => log::error!(
                        "[MLS] checkpoint failed ({e}) and the manager is gone - no ratchet flag to restore, and what the change made (a mint's bundles) was NOT taken back; it went with the manager"
                    ),
                },
                Err(_) => log::error!(
                    "[MLS] checkpoint failed ({e}) and the manager lock is poisoned - the ratchet flag stays DOWN over a file that is behind, and what the change made (a mint's bundles) was NOT taken back"
                ),
            }
            return Err(match e {
                SlotWriteError::Stale(stale) => CheckpointFailure::Stale(stale),
                SlotWriteError::Failed(e) => CheckpointFailure::NotWritten(e),
            });
        }
    };
    // The file now holds everything the export held; what a frame decrypted after the export adds is
    // the manager's own flag, which the page's hand-off gate keeps out once the guard is released.
    set_live_ahead_of_file(false, "a checkpoint write landed");
    log::debug!(
        "[MLS] checkpoint: manager lock held {} ms (export), seal + write {} ms off it, {} bytes",
        exported.as_millis(),
        started.elapsed().saturating_sub(exported).as_millis(),
        sealed.len()
    );
    Ok((changed, sealed.len()))
}

/// The one gesture both writers owe a failed write that followed a ratchet-clearing export.
fn restore_ratchet_flag_after_failed_write(manager: &mls_core::MlsManager, error: &str) {
    manager.restore_unsaved_ratchet_advance();
    set_live_ahead_of_file(true, "a checkpoint write failed after the export");
    log::error!(
        "[MLS] mls.bin write FAILED after the export cleared the ratchet flag ({error}) - flag re-raised so a resume reload refuses the older file instead of rewinding the ratchet"
    );
}

/// Deadline (ms since epoch) until which the foreground is considered active. While
/// `now < deadline`, background JNI writes GIVE UP rather than overwrite the state the foreground
/// holds in memory and has not reloaded yet. Refreshed by heartbeat while the WebView is visible;
/// expires on its own if the foreground dies or freezes -> NO stuck-true that would kill background
/// delivery (FCM1/FCM2 regression). (C1 / FCM3)
fn foreground_active_until() -> &'static AtomicI64 {
    static UNTIL: AtomicI64 = AtomicI64::new(0);
    &UNTIL
}

/// Foreground heartbeat margin: must comfortably exceed its cadence (10 s) so the guard does not
/// expire while the app really is in the foreground.
const FOREGROUND_GRACE_MS: i64 = 30_000;

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// Refreshes the foreground guard (heartbeat, resume, or foreground write).
pub(crate) fn mark_foreground_active() {
    foreground_active_until().store(now_ms() + FOREGROUND_GRACE_MS, Ordering::SeqCst);
}

/// The last answer [`heartbeat_foreground_guard`] gave, so it logs a change and never a tick:
/// 0 = not asked yet, 1 = refreshed, 2 = nothing loaded.
fn heartbeat_last_outcome() -> &'static std::sync::atomic::AtomicU8 {
    static LAST: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
    &LAST
}

/// The WebView's heartbeat: refreshes the guard ONLY WHILE A FOREGROUND MANAGER IS LOADED in this
/// process, and says whether it did.
///
/// **THE GUARD PROTECTS A LOADED MANAGER'S MEMORY, AND AT THE PIN GATE THERE IS NONE.** The
/// background gives way because the foreground holds state newer than `mls.bin` and would write
/// over it. Before a login nothing is loaded - the login reads the file under the lock and marks
/// the guard itself first ([`foreground_load_mls_bin`]) - so a guard held there protects nothing
/// and only refuses every background write. That is what the CallKit Decline met on the iPhone
/// (1.5.2-alpha.2): PushKit launches a killed app in the background, WKWebView loads the page as
/// `visible` and keeps it so through the whole background run, the page's heartbeat ticked every
/// 10 s at the PIN gate, and the hangup's write was refused (`ok=false`, the caller rang out). A
/// `visibilityState` is the WebView's opinion; whether a manager is loaded is a fact this process
/// holds ([`live_manager_flag`], set before the login's read, cleared with the manager).
pub(crate) fn heartbeat_foreground_guard() -> bool {
    let loaded = live_manager_flag().load(Ordering::SeqCst);
    if loaded {
        mark_foreground_active();
    }
    let outcome = if loaded { 1 } else { 2 };
    if heartbeat_last_outcome().swap(outcome, Ordering::SeqCst) != outcome {
        if loaded {
            log::debug!("[MLS] foreground heartbeat: a manager is loaded - the guard is held");
        } else {
            log::debug!(
                "[MLS] foreground heartbeat: no foreground manager is loaded - the guard is not refreshed, background writes may land"
            );
        }
    }
    loaded
}

/// Releases the foreground guard (moving to the background).
pub(crate) fn mark_foreground_inactive() {
    foreground_active_until().store(0, Ordering::SeqCst);
}

/// The leave's release: mirrors the live manager's OWN ratchet flag into the "ahead of mls.bin"
/// flag, THEN releases the guard.
///
/// **THE FLAG IS COPIED FROM THE FACT AT RELEASE, NOT RAISED BY THE FAILURE MODES.** A checkpoint
/// can fail BEFORE the export (the page's refusal at the `rows` step, a poisoned manager lock) or at
/// `save_state`: none of those clears the manager's flag, none attempted a write, and none raised the
/// mirror - yet the guard is released after any of them, so a background writer would load the
/// stale `mls.bin`, encrypt and pass the compare-and-swap (`SecretReuseError` at the peers). Reading
/// the manager once, here, covers every failure mode and iOS alike.
///
/// Takes the checkpoint ordering lock, then the MANAGER mutex, never the `mls.bin` write lock (lock order: a background writer
/// holds the write lock and reads the mirror, never the manager). The mirror is set BEFORE the guard
/// drops so no writer can see the guard released with the flag still down. An absent manager leaves
/// the mirror alone (nothing to copy); a poisoned lock raises it (refusing is the safe side).
pub(crate) fn release_foreground_over(manager_state: &Mutex<Option<mls_core::MlsManager>>) {
    // THE ORDERING LOCK FIRST, like every checkpoint: a checkpoint in flight has exported (cleared the
    // manager's flag) and may still FAIL its write, re-raising the flag only after the write lock is
    // released. Copying before it ends would read false, drop the guard, and leave the file behind a
    // flag that rises too late. Waiting here means the copy sees the flag after that restore.
    let _ordered = foreground_checkpoint_lock();
    match manager_state.lock() {
        Ok(lock) => match lock.as_ref() {
            Some(manager) => {
                let ahead = manager.has_unsaved_ratchet_advance();
                log::debug!(
                    // log-safe: a boolean, the manager's own ratchet flag.
                    "[MLS] the foreground leaves: manager ratchet flag is {ahead}"
                );
                set_live_ahead_of_file(
                    ahead,
                    "the leave released the guard over the manager's own flag",
                );
            }
            None => {
                log::debug!("[MLS] the foreground leaves with no manager loaded - flag untouched")
            }
        },
        Err(_) => {
            log::error!(
                "[MLS] the foreground leaves and the manager lock is poisoned - flagging the manager as ahead of mls.bin (refusing is the safe side)"
            );
            set_live_ahead_of_file(true, "the leave met a poisoned manager lock");
        }
    }
    mark_foreground_inactive();
}

/// Whether the foreground has handed the MLS state to the background engines and not taken it back:
/// set by the leave's `pause_mls_foreground`, cleared by the resume reload or the end of the session.
fn handed_off_flag() -> &'static AtomicBool {
    static HANDED_OFF: AtomicBool = AtomicBool::new(false);
    &HANDED_OFF
}

/// The foreground commands that ran while the state was handed off, by name: each advanced a ratchet
/// or wrote `mls.bin` after the leave's export, which the page's hand-off gate exists to prevent.
fn advances_while_handed_off() -> &'static Mutex<std::collections::BTreeMap<&'static str, u32>> {
    static ADVANCES: OnceLock<Mutex<std::collections::BTreeMap<&'static str, u32>>> =
        OnceLock::new();
    ADVANCES.get_or_init(|| Mutex::new(std::collections::BTreeMap::new()))
}

/// The leave handed the state to the background engines (mobile only: desktop has none, and nothing
/// would ever clear the flag there, since no resume reload runs).
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn mark_handed_off() {
    // ONLY OVER A LIVE MANAGER: a page at the PIN gate holds nothing to hand off, and a mark set there
    // would accuse the login that follows.
    if !live_manager_flag().load(Ordering::SeqCst) {
        log::debug!("[MLS] the foreground paused with no manager loaded - nothing handed off");
        return;
    }
    log::debug!("[MLS] the foreground handed the state to the background engines");
    handed_off_flag().store(true, Ordering::SeqCst);
}

/// A foreground command that advances a ratchet, changes the key store or writes `mls.bin` calls this
/// first. While the state is handed off it is a LEAK: counted under `op` and said at ERROR, so the next
/// ungated path is accused by name at the resume reload ([`end_hand_off`]) instead of being found as a
/// `live-ahead` regression. Never refuses: the page's gate is where this is prevented, and a refusal
/// here would strand a command the page believes is ordered.
pub(crate) fn note_foreground_advance(op: &'static str) {
    if !handed_off_flag().load(Ordering::SeqCst) {
        return;
    }
    let mut counts = advances_while_handed_off()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *counts.entry(op).or_insert(0) += 1;
    log::error!(
        "[MLS] UNGATED {op} ran while the state is handed off to the background engines - it advances state after the leave's export"
    );
}

/// `name xN, name xN`: the commands of a hand-off's leaks, for the one line that reports them.
fn describe_advances(taken: &[(&'static str, u32)]) -> String {
    taken
        .iter()
        .map(|(command, times)| format!("{command} x{times}"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Ends the hand-off (the resume reload answered, or the session ended) and returns the commands that
/// ran during it, by name, for the caller to say. Clears both.
pub(crate) fn end_hand_off(why: &str) -> Vec<(&'static str, u32)> {
    let was = handed_off_flag().swap(false, Ordering::SeqCst);
    let mut counts = advances_while_handed_off()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let taken: Vec<(&'static str, u32)> = std::mem::take(&mut *counts).into_iter().collect();
    if was {
        log::debug!(
            "[MLS] hand-off ended ({why}): {} ungated command(s)",
            taken.len()
        );
    }
    if !taken.is_empty() {
        let commands = describe_advances(&taken);
        log::error!(
            // log-safe: fixed command names of this crate with their call counts, never user content.
            "[MLS] the state was handed off and these foreground commands advanced it anyway ({why}): {commands}"
        );
    }
    taken
}

/// Whether THIS PROCESS holds a foreground manager loaded from `mls.bin` - set by
/// [`foreground_load_mls_bin`] before the read, cleared only by [`end_native_session`] (a sign-out,
/// an account switch, a sweep, or a failed install) together with the manager it describes.
fn live_manager_flag() -> &'static AtomicBool {
    static LOADED: AtomicBool = AtomicBool::new(false);
    &LOADED
}

/// Whether the live manager of this process is KNOWN to be ahead of `mls.bin` after a checkpoint
/// whose write failed (the leave's export that could not be sealed or written). Raised where the
/// failed write re-raises the manager's own ratchet flag ([`restore_ratchet_flag_after_failed_write`]),
/// lowered by a write that lands, by a resume reload that installs the file and by the end of the
/// session. A process-global atomic and never a lock: [`mls_bin_write_lock`] ranks AFTER the manager
/// mutex, so a background writer holding the former cannot ask the manager for its flag.
///
/// It is written in two places: where a failed write re-raises the manager's flag, and at the leave's
/// release ([`release_foreground_over`]), which copies the manager's own flag - the only way a
/// checkpoint that failed BEFORE its export (nothing written, nothing raised) still keeps the writers
/// out. The hand-off keeps every later page advance out, and `note_foreground_advance` names the ones
/// that leak.
fn live_ahead_of_file_flag() -> &'static AtomicBool {
    static AHEAD: AtomicBool = AtomicBool::new(false);
    &AHEAD
}

/// True while the live manager holds a ratchet advance the newest `mls.bin` does not (see
/// [`live_ahead_of_file_flag`]). A background writer must refuse then: the file it loaded is BEHIND
/// the live ratchet, so a frame built from it re-issues a spent generation (`SecretReuseError` at the
/// peer). The iOS quick-reply route asks the same fact.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn live_manager_ahead_of_file() -> bool {
    live_ahead_of_file_flag().load(Ordering::SeqCst)
}

/// Sets the mirror of the manager's ratchet flag, saying every CHANGE (a steady state is silent).
pub(crate) fn set_live_ahead_of_file(ahead: bool, why: &str) {
    if live_ahead_of_file_flag().swap(ahead, Ordering::SeqCst) != ahead {
        if ahead {
            log::error!(
                "[MLS] the live manager is now AHEAD of mls.bin ({why}) - background mls.bin writers refuse until a checkpoint lands or the file is reloaded"
            );
        } else {
            log::debug!("[MLS] the live manager is no longer ahead of mls.bin ({why})");
        }
    }
}

/// True while a foreground manager is loaded in this process (or being loaded).
///
/// **A WRITE THAT ONLY ADDS MUST NOT LAND UNDER A WARM MANAGER**, and the deadline cannot say so:
/// a backgrounded app keeps its manager in memory with the guard expired. If that manager holds a
/// ratchet advance when the app comes back, the resume reload is refused (`LiveAhead`) and the
/// live state is persisted OVER the file - erasing whatever a background engine wrote meanwhile.
/// The key-group join from a push (channel-encryption section 26) is the one background write
/// that can be deferred to the app without losing anything, so it refuses here. And the account
/// switch refuses on it on every platform (`mls_account_state.rs`): the slot is never handed to
/// another account under a manager whose next checkpoint would write into it.
pub(crate) fn live_manager_in_process() -> bool {
    live_manager_flag().load(Ordering::SeqCst)
}

/// Test-only: forget the warm manager, so tests sharing the process start cold.
#[cfg(test)]
pub(crate) fn forget_live_manager_for_test() {
    live_manager_flag().store(false, Ordering::SeqCst);
    live_ahead_of_file_flag().store(false, Ordering::SeqCst);
}

/// Marks the foreground active and this process warm - the half of [`foreground_load_mls_bin`] a
/// login whose caller SUPPLIED the bytes (old-PIN recovery) can still do before installing them.
pub(crate) fn mark_foreground_manager_loading() {
    // A manager installed by a login is the page owning the state: no hand-off outlives it.
    end_hand_off("a manager was loaded");
    live_manager_flag().store(true, Ordering::SeqCst);
    mark_foreground_active();
}

/// The generation of the foreground session this process was last marked warm FOR by a sign-in's
/// selection ([`claim_foreground_session_held`]). Bumped by every claim AND by every end of a
/// session ([`end_native_session`], a sign-out included), always under [`mls_bin_write_lock`]. Read
/// under that lock by every step a sign-in takes after its selection - its read of `mls.bin`, its
/// warm mark, its install, its failure's teardown - so each of them happens only while the session
/// it claimed is still the current one (round 3 of the review of #2919).
fn session_generation() -> &'static AtomicU64 {
    static GENERATION: AtomicU64 = AtomicU64::new(0);
    &GENERATION
}

/// The proof that ONE sign-in attempt marked this process warm for itself - handed out by
/// [`claim_foreground_session_held`] and spent by [`end_native_session_claimed`].
///
/// **A FAILED SIGN-IN ENDS ONLY THE SESSION IT ESTABLISHED** (review of #2919). The warm mark is
/// process-wide, and a sign-in refused BECAUSE another one holds it must not clear it: that was the
/// other sign-in's guard against a background write under its loading manager, and against a third
/// selection switching the slot under it. A token, not a reading of the refusal's text: the attempt
/// that never received one has nothing to end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub(crate) struct SessionClaim(u64);

/// Marks this process warm for the sign-in whose selection holds [`mls_bin_write_lock`], and returns
/// the claim that alone may end that session if the sign-in fails.
///
/// **THE CALLER HOLDS [`mls_bin_write_lock`]**: the selection that decided the slot is this account's
/// and this mark are one step, so no other selection fits between them.
pub(crate) fn claim_foreground_session_held() -> SessionClaim {
    let generation = session_generation().fetch_add(1, Ordering::SeqCst) + 1;
    mark_foreground_manager_loading();
    log::debug!("[MLS] foreground session claimed (generation {generation})");
    SessionClaim(generation)
}

/// Why a sign-in's step was refused: the session it claimed is no longer the current one - another
/// selection claimed the process since, or a session end (a sign-out, a failed sign-in's teardown)
/// closed it. A TYPE the install guard branches on, never a sentence.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SessionSuperseded;

impl std::fmt::Display for SessionSuperseded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("this sign-in's session was superseded or ended while it loaded")
    }
}

/// Runs `step` under [`mls_bin_write_lock`] ONLY while `claim` is the current session, after
/// (re-)asserting the warm mark and the foreground guard in the same hold: a sign-in's read of
/// `mls.bin`, its warm mark and its install are each either inside its own session or refused.
///
/// **WHY THE CHECK IS AT EVERY STEP AND NOT AT THE SELECTION ALONE.** The mark is process-wide and a
/// session end clears it. A sign-in whose session was ended while it loaded - a sign-out, or another
/// sign-in's failure (round 3 of the review of #2919) - would otherwise install a live manager over
/// a cleared mark: a later selection then switches the slot under it, and the cold-only background
/// writers write under it. Refused here, the manager is never installed.
pub(crate) fn while_claim_current<R>(
    claim: SessionClaim,
    step: impl FnOnce() -> R,
) -> Result<R, SessionSuperseded> {
    let _guard = mls_bin_write_lock().lock().unwrap_or_else(|poisoned| {
        log::error!(
            "[MLS] the mls.bin write lock was POISONED - taken anyway, it orders the session's steps"
        );
        poisoned.into_inner()
    });
    let current = session_generation().load(Ordering::SeqCst);
    if current != claim.0 {
        log::warn!(
            "[MLS] a sign-in step refused: its session (generation {}) is no longer current ({current})",
            claim.0
        );
        return Err(SessionSuperseded);
    }
    mark_foreground_manager_loading();
    Ok(step())
}

/// [`foreground_load_mls_bin`] for a sign-in holding `claim`: the warm mark and the read happen in
/// one hold, and only while the claim is current ([`while_claim_current`]).
pub(crate) fn foreground_load_mls_bin_claimed(
    path: &std::path::Path,
    claim: SessionClaim,
) -> Result<Option<Vec<u8>>, String> {
    while_claim_current(claim, || {
        let read = match std::fs::read(path) {
            Ok(b) => Ok(Some(b)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("read mls.bin: {e}")),
        };
        // THE MANAGER BUILT FROM THESE BYTES DESCENDS FROM THIS GENERATION, read in the same hold as
        // the bytes: a write landing between this read and the install moves the slot past it, and
        // the first checkpoint is then refused instead of writing over what it never read.
        if read.is_ok() {
            foreground_adopts_current_slot("the sign-in read mls.bin");
        }
        read
    })
    .map_err(|e| e.to_string())?
}

/// The sign-in whose caller SUPPLIED the state bytes (the old-PIN recovery, the migration retry):
/// the same claim check as [`foreground_load_mls_bin_claimed`], and the generation adopted at this
/// moment. The bytes were read earlier by the caller and cannot say which generation they were, so
/// this is the honest limit of the token: a write between that earlier read and this call is not
/// seen. No background engine writes meanwhile (the selection marked the process warm first).
pub(crate) fn foreground_claims_supplied_state(
    claim: SessionClaim,
) -> Result<(), SessionSuperseded> {
    while_claim_current(claim, || {
        foreground_adopts_current_slot("the sign-in was handed its state bytes");
    })
}

/// Reads `mls.bin` for the FOREGROUND manager about to be built from it: marks the foreground
/// active and this process warm FIRST, then reads under [`mls_bin_write_lock`].
///
/// The order is the proof. A background writer checks both marks under the same lock before it
/// writes, so it either wrote before this read (and the read sees it) or sees a mark and gives up:
/// there is no write the manager built from these bytes can later persist over. Before
/// 2026-10-22 the login read the file with neither, and the heartbeat's first tick came up to
/// 10 s later.
///
/// Test-only since round 3 of the review of #2919: the sign-in reads through
/// [`foreground_load_mls_bin_claimed`], which refuses a session that was ended while it loaded.
#[cfg(test)]
pub(crate) fn foreground_load_mls_bin(path: &std::path::Path) -> Result<Option<Vec<u8>>, String> {
    mark_foreground_manager_loading();
    let _guard = mls_bin_write_lock()
        .lock()
        .map_err(|_| "mls_bin write lock poisoned".to_string())?;
    match std::fs::read(path) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read mls.bin: {e}")),
    }
}

/// Ends the foreground MLS session of this process: the manager, its cached at-rest key and the
/// warm-process mark go, and with `sweep_dir` the state files of [`remove_mls_state_held`] go too -
/// ALL IN ONE HOLD, taken in the documented order: [`foreground_checkpoint_lock`], then the manager
/// mutex (the device-key mutex is taken and released inside it), then [`mls_bin_write_lock`].
///
/// **WHY ONE HOLD.** A sign-out on a phone is an in-app navigation, not a process restart, so whatever
/// this process holds for account A is still there when account B signs in. Emptying the slot and
/// removing the files in two steps leaves a window in which a command finds A's manager over no file,
/// or a background engine that loaded before the sweep finds a file and no foreground. Under one hold a
/// command waiting on the manager mutex finds `None` and answers [`crate::state::MLS_MANAGER_ABSENT`],
/// and a background engine that loaded before fails its compare-and-swap re-read (no file): nothing can
/// put the state back.
///
/// **EVERY LOCK IS TAKEN EVEN WHEN POISONED.** A teardown that refused on a poisoned mutex would leave
/// the previous account's manager installed for the rest of the process, which is the defect this
/// exists to close; the poison is named at ERROR. The checkpoint lock already behaves this way.
///
/// It may wait for an in-flight checkpoint (the checkpoint lock spans a whole serialise); the wait is
/// logged with its duration. Nothing under the hold calls into the JVM or the WebView: the manager is
/// DROPPED after every lock is released, and the sweep is plain file removal.
///
/// [`remove_mls_state_held`]: crate::commands::storage::remove_mls_state_held
pub(crate) fn end_native_session(
    manager_state: &Mutex<Option<mls_core::MlsManager>>,
    device_key_state: &Mutex<Option<[u8; 32]>>,
    sweep_dir: Option<&std::path::Path>,
    why: &str,
) -> Result<SessionEnded, String> {
    end_session(manager_state, device_key_state, sweep_dir, why, None)
        .map(|ended| ended.unwrap_or_default())
}

/// [`end_native_session`] for a sign-in that FAILED: ends the session only while `claim` is still
/// the current one, and answers `Ok(None)` - nothing ended, nothing cleared - when a later selection
/// has claimed the process since. The check and the clearing of the warm mark happen in ONE hold of
/// [`mls_bin_write_lock`], where every claim is made, so no claim lands between them.
pub(crate) fn end_native_session_claimed(
    manager_state: &Mutex<Option<mls_core::MlsManager>>,
    device_key_state: &Mutex<Option<[u8; 32]>>,
    claim: SessionClaim,
    why: &str,
) -> Result<Option<SessionEnded>, String> {
    end_session(manager_state, device_key_state, None, why, Some(claim))
}

/// The one body of [`end_native_session`] and [`end_native_session_claimed`]: `Ok(None)` means
/// `only_if` was given and is no longer the current claim.
fn end_session(
    manager_state: &Mutex<Option<mls_core::MlsManager>>,
    device_key_state: &Mutex<Option<[u8; 32]>>,
    sweep_dir: Option<&std::path::Path>,
    why: &str,
    only_if: Option<SessionClaim>,
) -> Result<Option<SessionEnded>, String> {
    // DEBUG: what was ended is known only under the hold, and the closing line reports it.
    log::debug!(
        "[MLS] ending the native MLS session ({why}, state files {})",
        if sweep_dir.is_some() { "swept" } else { "kept" }
    );
    // The session a hand-off belonged to is gone: nothing is handed off, and nothing is owed a report.
    end_hand_off("the session ended");
    let waited = std::time::Instant::now();
    let _ordered = foreground_checkpoint_lock();
    let mut slot = manager_state.lock().unwrap_or_else(|poisoned| {
        log::error!(
            "[MLS] teardown: the manager mutex was POISONED - taken anyway, the session must end"
        );
        poisoned.into_inner()
    });
    let waited_ms = waited.elapsed().as_millis();
    if waited_ms > 0 {
        log::debug!("[MLS] teardown waited {waited_ms} ms for the checkpoint and manager locks");
    }
    let swept = {
        let _file = mls_bin_write_lock().lock().unwrap_or_else(|poisoned| {
            log::error!(
                "[MLS] teardown: the mls.bin write lock was POISONED - taken anyway, it guards file order and the files are removed by unlink"
            );
            poisoned.into_inner()
        });
        if let Some(SessionClaim(claimed)) = only_if {
            let current = session_generation().load(Ordering::SeqCst);
            if current != claimed {
                // Another sign-in's selection claimed the process after this one: the manager, the
                // key and the warm mark belong to THAT session, and this failed attempt ends nothing.
                log::debug!(
                    "[MLS] teardown ({why}) skipped: this attempt's session (generation {claimed}) was superseded by generation {current} - nothing ended"
                );
                return Ok(None);
            }
        }
        // Under the write lock, where a background writer reads it: no foreground manager is loaded
        // any more, so the warm-process refusal must not outlive the manager it described.
        live_manager_flag().store(false, Ordering::SeqCst);
        set_live_ahead_of_file(false, "the session ended");
        // And the session is OVER: a sign-in still loading under the claim just ended can no longer
        // read, mark or install under it (`while_claim_current`).
        let ended_generation = session_generation().fetch_add(1, Ordering::SeqCst) + 1;
        log::debug!("[MLS] session generation now {ended_generation} ({why})");
        sweep_dir.map(crate::commands::storage::remove_mls_state_held)
    };
    // Still under the manager mutex, so no command sees the cleared mark beside a manager.
    let manager = slot.take();
    let had_key = device_key_state
        .lock()
        .unwrap_or_else(|poisoned| {
            log::error!(
                "[MLS] teardown: the device-key mutex was POISONED - taken anyway, the key must go"
            );
            poisoned.into_inner()
        })
        .take()
        .is_some();
    drop(slot);
    drop(_ordered);
    let ended = SessionEnded {
        had_manager: manager.is_some(),
        had_key,
    };
    // Dropped OFF every lock: freeing a large state costs time, and nothing waiting needs to.
    drop(manager);
    // INFO only when something was ended. One exit runs several teardowns in a row (a revoked device:
    // the reset, the failed re-enrolment, the sign-out), and only the first finds a session; the
    // others are expected no-ops, at DEBUG.
    let level = if ended.had_manager || ended.had_key {
        log::Level::Info
    } else {
        log::Level::Debug
    };
    log::log!(
        level,
        "[MLS] native MLS session ended ({why}): manager {}, at-rest key {}",
        if ended.had_manager {
            "dropped"
        } else {
            "already absent"
        },
        if ended.had_key {
            "cleared"
        } else {
            "already absent"
        }
    );
    match swept {
        Some(Err(e)) => {
            log::error!("[MLS] teardown ({why}): the state files were NOT all removed: {e}");
            Err(e)
        }
        _ => Ok(Some(ended)),
    }
}

/// What [`end_native_session`] found and ended - read by its tests and its log line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) struct SessionEnded {
    pub had_manager: bool,
    pub had_key: bool,
}

/// Number of foreground operations currently holding state a background write would clobber.
///
/// THE DEADLINE ABOVE CANNOT ANSWER THIS AND IT WAS ASKED TO. `sauvegarder_mls_et_persister` locks
/// the manager, spends `save_encrypted_with_key` serialising and encrypting the whole state, and
/// only THEN calls `write_mls_state_blob`, which is the first thing that refreshes the deadline.
/// That middle step cost **48 s** on a Mi 9T with an 8 MB blob. The JS heartbeat that keeps the
/// deadline fresh auto-pauses on `hidden`, so backgrounding the app during a checkpoint lets the
/// guard lapse 30 s in while the checkpoint still has ~18 s to run - and a background engine that
/// loaded `mls.bin` before the checkpoint began is then free to write it back, losing everything
/// the foreground had just done. The window is a function of the checkpoint's cost, which is why
/// the symptom followed the slow checkpoint and never appeared on a 6.9 s one.
///
/// So this is a PROOF rather than a prediction: non-zero exactly while such an operation runs,
/// whatever it costs, and no margin to choose. See `docs/wiki/backlog.md` for the measurement and
/// for the compare-and-swap that would let the deadline stop being load-bearing altogether.
fn foreground_critical_depth() -> &'static AtomicUsize {
    static DEPTH: AtomicUsize = AtomicUsize::new(0);
    &DEPTH
}

/// RAII marker for a foreground operation that must not be clobbered - see
/// [`foreground_critical_depth`]. Held across the WHOLE of a checkpoint, not just its write.
///
/// **WHY THIS DOES NOT REINTRODUCE THE STUCK-TRUE THE DEADLINE WAS CHOSEN TO AVOID.** The original
/// comment is right that a guard which can latch permanently kills background delivery
/// (FCM1/FCM2). `Drop` releases on every exit an unwinding runtime has: normal return, `?`, and
/// panic. What remains is a checkpoint that never finishes at all - and that one also holds the
/// manager mutex, so the foreground engine is already dead and no background write could be
/// reconciled with it anyway.
pub(crate) struct ForegroundCritical;

impl ForegroundCritical {
    /// Enters the critical section. Nests: several foreground writers may hold one at once.
    pub(crate) fn enter() -> Self {
        foreground_critical_depth().fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for ForegroundCritical {
    fn drop(&mut self) {
        foreground_critical_depth().fetch_sub(1, Ordering::SeqCst);
    }
}

/// True while the foreground guard holds (the background must then refrain from writing): either a
/// foreground operation is IN FLIGHT, or the heartbeat deadline has not expired.
/// Mobile only: that is where the background writer (`background_write_mls_bin_if_unchanged`) lives.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn foreground_is_active() -> bool {
    foreground_critical_depth().load(Ordering::SeqCst) > 0
        || now_ms() < foreground_active_until().load(Ordering::SeqCst)
}

/// The digest a background engine takes of the `mls.bin` bytes it LOADED, so that
/// [`background_write_mls_bin_if_unchanged`] can refuse to write over a file that moved since.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn mls_bin_digest(bytes: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes).into()
}

/// Writes `mls.bin` from the background under the global lock, UNLESS the foreground is active (it
/// gives up: the foreground holds the up-to-date state in memory and would overwrite it - C1/FCM3),
/// AND ONLY OVER THE FILE THE CALLER LOADED - a compare-and-swap. The ONE background writer: the
/// plain write it replaced let a state loaded under one key land over a file re-sealed under another
/// (`mobile/background.rs`, `write_over_loaded_state`).
///
/// A background engine that loads, works and writes cannot rely on the foreground guard alone: the
/// foreground can start, checkpoint and stop again inside that span, after which the guard reads
/// "inactive" and a plain write would erase what the foreground did. So this write compares the
/// file's CURRENT bytes with the digest of the bytes the caller loaded, under the same write lock
/// every `mls.bin` writer takes, and refuses on any difference.
///
/// A refusal is an error the caller must say out loud: what it wanted to persist is not written. A
/// send batch is re-encrypted at the next drain; a background Welcome's stage, already in the file,
/// is settled by the foreground.
///
/// **THIS GUARDS THE BACKGROUND HALF.** The foreground's checkpoint compares a generation token of
/// its own ([`write_foreground_checkpoint_held`], docs/wiki/protocols/mls-state-write-token.md), so a
/// live manager that never read what a background engine wrote is refused instead of writing over it.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn background_write_mls_bin_if_unchanged(
    path: &std::path::Path,
    loaded_digest: &[u8; 32],
    data: &[u8],
) -> Result<(), BackgroundWriteRefused> {
    background_write_mls_bin_compare_and_swap(path, loaded_digest, data, false, || ())
}

/// [`background_write_mls_bin_if_unchanged`], AND ALSO REFUSED IN A WARM PROCESS - the writer of
/// the key-group join from a push (channel-encryption section 26).
///
/// That join holds its loaded state across TWO round trips to the server, and it is the one
/// background write that can be deferred to the app without losing anything: a foreground manager
/// loaded in this process ([`live_manager_in_process`]) would persist over the install at its next
/// resume, so the join refuses and the app's own load joins the group instead. The check is made
/// under the same write lock as the compare, which is what makes it a proof
/// ([`foreground_load_mls_bin`] marks the process warm before it reads under that lock).
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn background_write_mls_bin_if_unchanged_and_cold(
    path: &std::path::Path,
    loaded_digest: &[u8; 32],
    data: &[u8],
) -> Result<(), String> {
    background_write_mls_bin_compare_and_swap(path, loaded_digest, data, true, || ())
        .map_err(|e| e.to_string())
}

/// [`background_write_mls_bin_if_unchanged_and_cold`], then `then` UNDER THE SAME HOLD of
/// [`mls_bin_write_lock`], only once `data` is written - the background Welcome's stage and its
/// ledger entry (`mobile/background.rs`). A state reset's sweep takes that lock too
/// ([`end_native_session`], through `remove_mls_state_held`), so it removes both or neither: never
/// a ledger naming a stage beside no state. `then` must not take the lock.
///
/// The refusal is TYPED ([`BackgroundWriteRefused`]): its caller answers the warm-process refusal with
/// its own token, and the warm mark read AFTER the refusal cannot say which it was - a sign-out clears
/// it in between.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn background_write_mls_bin_if_unchanged_and_cold_then<R>(
    path: &std::path::Path,
    loaded_digest: &[u8; 32],
    data: &[u8],
    then: impl FnOnce() -> R,
) -> Result<R, BackgroundWriteRefused> {
    background_write_mls_bin_compare_and_swap(path, loaded_digest, data, true, then)
}

/// Why a background `mls.bin` write was refused, classified where it is decided.
#[cfg(any(target_os = "android", target_os = "ios", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackgroundWriteRefused {
    /// A foreground manager is loaded (or loading) in this process: a resume would persist over it.
    WarmProcess,
    /// The live manager holds a ratchet advance `mls.bin` does not (a leave's checkpoint failed and
    /// the guard was released anyway): a frame built from the file would re-issue a spent generation.
    LiveAhead,
    /// Anything else - the foreground is active, `mls.bin` moved since it was loaded, an I/O or lock
    /// failure - said in prose for the log.
    Other(String),
}

#[cfg(any(target_os = "android", target_os = "ios", test))]
impl std::fmt::Display for BackgroundWriteRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::WarmProcess => f.write_str(
                "a foreground manager is loaded in this process - background mls.bin write abandoned (a resume would persist over it)",
            ),
            Self::LiveAhead => f.write_str(
                "the live manager is ahead of mls.bin (a checkpoint failed) - background mls.bin write abandoned (it would re-issue a spent generation)",
            ),
            Self::Other(why) => f.write_str(why),
        }
    }
}

/// The one body of the background writers above: the foreground guard, optionally the warm-process
/// refusal, then the compare-and-swap and `then`, all under [`mls_bin_write_lock`].
#[cfg(any(target_os = "android", target_os = "ios", test))]
fn background_write_mls_bin_compare_and_swap<R>(
    path: &std::path::Path,
    loaded_digest: &[u8; 32],
    data: &[u8],
    refuse_warm_process: bool,
    then: impl FnOnce() -> R,
) -> Result<R, BackgroundWriteRefused> {
    use BackgroundWriteRefused::Other;
    let _guard = mls_bin_write_lock()
        .lock()
        .map_err(|_| Other("mls_bin write lock poisoned".to_string()))?;
    if foreground_is_active() {
        return Err(Other(
            "foreground active - background mls.bin write abandoned (C1/FCM3)".to_string(),
        ));
    }
    if refuse_warm_process && live_manager_in_process() {
        return Err(BackgroundWriteRefused::WarmProcess);
    }
    // Under the write lock like the compare: the leave's release copied the manager's own flag here
    // (`release_foreground_over`) before the guard dropped, so a writer that got past
    // `foreground_is_active` meets it here, whichever step of the checkpoint failed.
    if live_manager_ahead_of_file() {
        log::warn!(
            "[MLS] background mls.bin write refused: the live manager is ahead of the file after a failed checkpoint"
        );
        return Err(BackgroundWriteRefused::LiveAhead);
    }
    let current = std::fs::read(path).map_err(|e| Other(format!("re-read mls.bin: {e}")))?;
    if &mls_bin_digest(&current) != loaded_digest {
        return Err(Other(
            "mls.bin changed since it was loaded - background write abandoned (lost update refused)"
                .to_string(),
        ));
    }
    write_slot_mls_bin(path, data).map_err(Other)?;
    Ok(then())
}

/// Writes the SLOT - `<data_dir>/mls.bin`, the state the app runs on - and makes the iOS
/// notification extension's copy in the App Group follow it, in the caller's hold of
/// [`mls_bin_write_lock`]. EVERY write of the slot goes through here, and THE COMPILER SAYS SO: the
/// atomic write is private to `slot_file`, whose only other item is the follower-taking writer
/// below - so no other code of the crate, test code included, can write `mls.bin` bytes without the
/// copy following them.
///
/// **WHY AT THE WRITE, NOT AT A LIFECYCLE EVENT** (`1.6.5-alpha.1`, iPhone 12): the copy was made
/// only at `didBecomeActive` and `willResignActive` (`canari_ios.mm`). A DM created while the app
/// was open lives in the slot from its checkpoint on, but a process killed in the foreground never
/// resigns, so the extension kept the copy of the last activation - no such group - and every
/// message of that DM read `Nouveau message de <sender>` until the app was opened and left again.
/// A salon was not touched: its key group is older than the activation. Whatever ends the process,
/// the copy is now as new as the slot from the moment the write returns.
pub(crate) fn write_slot_mls_bin(slot: &std::path::Path, data: &[u8]) -> Result<(), String> {
    write_slot_mls_bin_then(
        slot,
        data,
        crate::commands::mls_account_state::refresh_extension_copy,
    )
}

/// The slot's bytes reach the disk here and nowhere else. Until 2026-11-06 the rule was a source
/// scan (`only_the_slot_writer_writes_mls_bin`) refusing a call of the atomic write outside the slot
/// writer; the write is now PRIVATE to this module, so a second caller is a compile error rather
/// than a test failure - the same rule at a stronger layer.
mod slot_file {
    /// Writes `data` to `path` atomically: write to a temporary file followed by a `rename(2)`,
    /// which is atomic within one filesystem. Guarantees a reader never sees a partially written
    /// file. Private: [`write_slot_mls_bin_then`] is its only caller.
    fn write_mls_bin_atomically(path: &std::path::Path, data: &[u8]) -> Result<(), String> {
        let tmp = path.with_extension("bin.tmp");
        std::fs::write(&tmp, data).map_err(|e| format!("write mls.bin.tmp: {e}"))?;
        std::fs::rename(&tmp, path).map_err(|e| format!("rename mls.bin.tmp -> mls.bin: {e}"))
    }

    /// [`super::write_slot_mls_bin`] with the follower handed in - the App Group exists only on a
    /// device, so a test hands a directory of its own. The follower runs only once the slot is
    /// written.
    pub(super) fn write_slot_mls_bin_then(
        slot: &std::path::Path,
        data: &[u8],
        follow: impl FnOnce(&std::path::Path),
    ) -> Result<(), String> {
        write_mls_bin_atomically(slot, data)?;
        super::note_slot_written();
        match slot.parent() {
            Some(data_dir) => follow(data_dir),
            None => log::error!(
                "[MLS] the slot written has no directory - the extension's copy does not follow it"
            ),
        }
        Ok(())
    }
}
use slot_file::write_slot_mls_bin_then;

/// The slot's WRITE TOKEN: two counters, one in the file's name and one in the live manager's.
///
/// - the **slot generation**: how many times this process has written `mls.bin`, by ANY writer. Bumped
///   by [`write_slot_mls_bin`] after the atomic write lands (the one door every write goes through,
///   which is what makes the count complete). Read and compared only under [`mls_bin_write_lock`],
///   where every writer takes it.
/// - the **seen generation**: the one the LIVE manager descends from. Set where it loads the file (the
///   sign-in), where a resume reload installs or grades the file, and where its own checkpoint lands.
///
/// **THEY ARE THE WRITE TOKEN OF THE FOREGROUND CHECKPOINT'S COMPARE-AND-SWAP** (the background writers
/// already compare the DIGEST of what they loaded; [`background_write_mls_bin_compare_and_swap`]). A
/// counter and not a digest here because the foreground's question is "has anyone written since I last
/// read or wrote", which a counter answers without reading and hashing an 8 MB file at every
/// checkpoint. It is per PROCESS and not durable, on purpose: every writer of the slot lives in this
/// process (the Android and iOS engines are JNI and in-process calls), and a new process starts with no
/// live manager, whose load records the generation it read.
///
/// ONE COUNTER PER PROCESS, AND PER TEST THREAD UNDER `cfg(test)`: the unit tests of this crate run in
/// parallel threads of one process and many write a slot of their own, which would move a shared counter
/// under a test that asserts on it. The semantics are the same; only the storage differs.
mod slot_token {
    mod cells {
        #[cfg(not(test))]
        use std::sync::atomic::{AtomicU64, Ordering};
        #[cfg(not(test))]
        static SLOT: AtomicU64 = AtomicU64::new(0);
        #[cfg(not(test))]
        static SEEN: AtomicU64 = AtomicU64::new(0);
        #[cfg(test)]
        thread_local! {
            static SLOT: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
            static SEEN: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
        }

        pub(super) fn slot() -> u64 {
            #[cfg(not(test))]
            {
                SLOT.load(Ordering::SeqCst)
            }
            #[cfg(test)]
            {
                SLOT.with(std::cell::Cell::get)
            }
        }
        pub(super) fn set_slot(v: u64) {
            #[cfg(not(test))]
            SLOT.store(v, Ordering::SeqCst);
            #[cfg(test)]
            SLOT.with(|c| c.set(v));
        }
        pub(super) fn seen() -> u64 {
            #[cfg(not(test))]
            {
                SEEN.load(Ordering::SeqCst)
            }
            #[cfg(test)]
            {
                SEEN.with(std::cell::Cell::get)
            }
        }
        pub(super) fn set_seen(v: u64) -> u64 {
            #[cfg(not(test))]
            {
                SEEN.swap(v, Ordering::SeqCst)
            }
            #[cfg(test)]
            {
                SEEN.with(|c| c.replace(v))
            }
        }
    }

    /// The slot's current generation.
    pub(super) fn current() -> u64 {
        cells::slot()
    }

    /// Counts one write of the slot and returns the new generation. The caller holds the write lock.
    pub(super) fn bump() -> u64 {
        let next = cells::slot() + 1;
        cells::set_slot(next);
        next
    }

    /// The generation the live manager descends from.
    pub(super) fn seen() -> u64 {
        cells::seen()
    }

    /// Sets the generation the live manager descends from and returns the previous one.
    pub(super) fn adopt(generation: u64) -> u64 {
        cells::set_seen(generation)
    }
}

/// Records one write of the slot. The caller holds [`mls_bin_write_lock`].
fn note_slot_written() {
    let generation = slot_token::bump();
    log::debug!("[MLS] mls.bin written - slot generation {generation}");
}

/// The slot's current generation, for a reader that holds [`mls_bin_write_lock`] and reads the file
/// in the same hold: the pair (bytes, generation) is then consistent, which is what a load or a
/// reload needs to record.
pub(crate) fn slot_generation_held() -> u64 {
    slot_token::current()
}

/// Declares that the live manager now descends from generation `generation` of the slot - the one a
/// load, a reload or a write read or made UNDER THE SAME HOLD of [`mls_bin_write_lock`]. `why` is
/// said once per change, never per tick.
///
/// A manager that adopts a generation it did NOT read would disarm the compare-and-swap, so the
/// callers are the few places that read the bytes themselves: the sign-in's claimed read, the resume
/// reload (installing the file, or grading it before the live state is persisted over it), and the
/// foreground write that just made the new generation.
pub(crate) fn foreground_adopts_slot_generation(generation: u64, why: &str) -> u64 {
    let previous = slot_token::adopt(generation);
    if previous != generation {
        log::debug!(
            "[MLS] the live manager now descends from mls.bin generation {generation} (was {previous}): {why}"
        );
    }
    previous
}

/// The ERROR line owed when the live state is KEPT over a file that moved since the live manager last
/// read it: `None` when the generation read is the one the manager already descended from (nothing
/// unread), otherwise the sentence naming how many writes of another writer the persist will erase and
/// the groups the live manager holds (prefixes, at most eight). Pure, so a test asserts the text.
pub(crate) fn unread_writes_report(
    previous: u64,
    generation: u64,
    why: &str,
    groups: &[String],
) -> Option<String> {
    if previous == generation {
        return None;
    }
    let count = generation.abs_diff(previous);
    let mut shown: Vec<String> = groups
        .iter()
        .take(8)
        .map(|g| g.chars().take(8).collect())
        .collect();
    if groups.len() > shown.len() {
        shown.push(format!("+{} more", groups.len() - shown.len()));
    }
    Some(format!(
        "[MLS] persisting the live state over {count} write(s) by another writer it never read ({why}); groups held {shown:?}. A same-epoch ratchet advance on both sides cannot be merged: what the other writer sent or decrypted since is erased, and a send re-issuing one of its generations is dropped by peers as secret reuse."
    ))
}

/// [`foreground_adopts_slot_generation`] for the two places that KEEP THE LIVE STATE over a file they
/// have just read and graded (an epoch regression, a live-ahead refusal): the informed overwrite is
/// allowed, but when the file moved since the manager last read it ([`unread_writes_report`]) the
/// persist erases another writer's work, so it is said at ERROR - the discriminator a debug line
/// threw away. `groups` are the group ids the live manager holds. Returns the previous generation.
pub(crate) fn foreground_adopts_over_unread_writes(
    generation: u64,
    why: &str,
    groups: &[String],
) -> u64 {
    let previous = foreground_adopts_slot_generation(generation, why);
    if let Some(line) = unread_writes_report(previous, generation, why, groups) {
        log::error!("{line}");
        #[cfg(test)]
        LAST_UNREAD_REPORT.with(|c| *c.borrow_mut() = Some(line));
    }
    previous
}

#[cfg(test)]
thread_local! {
    /// The last ERROR line [`foreground_adopts_over_unread_writes`] said on this test thread, so a
    /// wiring test can assert that a call site reaches it (reverting the call to a plain adoption fails it).
    static LAST_UNREAD_REPORT: std::cell::RefCell<Option<String>> = const { std::cell::RefCell::new(None) };
}

/// Takes (and clears) the line [`foreground_adopts_over_unread_writes`] last said on this thread.
#[cfg(test)]
pub(crate) fn take_unread_report_for_test() -> Option<String> {
    LAST_UNREAD_REPORT.with(|c| c.borrow_mut().take())
}

/// Adopts the slot's CURRENT generation for the caller that wrote or read it in the hold it is in.
pub(crate) fn foreground_adopts_current_slot(why: &str) {
    foreground_adopts_slot_generation(slot_generation_held(), why);
}

/// Writes the MLS state to `{app_data_dir}/mls.bin` under the global lock, refreshing the
/// foreground guard - AS A COMPARE-AND-SWAP ([`write_foreground_checkpoint_held`]).
pub(crate) fn write_mls_state_blob(
    app: &tauri::AppHandle,
    data: &[u8],
) -> Result<(), SlotWriteError> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    // A foreground write proves the foreground is alive: refresh the guard so background engines
    // refrain from writing in parallel (C1/FCM3). Global lock held briefly around the atomic write.
    mark_foreground_active();
    let _guard = mls_bin_write_lock()
        .lock()
        .map_err(|_| "mls_bin write lock poisoned".to_string())?;
    write_foreground_checkpoint_held(&data_dir.join("mls.bin"), data)
}

/// The foreground checkpoint's write: REFUSED unless the file is still at the generation the live
/// manager descends from ([`foreground_adopts_slot_generation`]). The caller holds
/// [`mls_bin_write_lock`], the lock every writer of the slot takes, so the compare and the write are
/// one step.
///
/// **WHY A COMPARE-AND-SWAP AND NOT THE GUARD'S DEADLINE.** The deadline and the in-flight counter
/// keep a background engine OUT of the file while the page is active; they say nothing about the
/// opposite order. After a refused resume reload (`EpochRegression`, `LiveAhead`) the live state
/// is persisted, and a background engine's same-epoch ratchet advance in the file - a send or a decrypt
/// inside an epoch the live manager does not hold - is erased by a blind write. `mls-core` exposes no
/// per-group generation to compare, so the whole slot carries the token ([`slot_token`]).
///
/// **A REFUSAL WRITES NOTHING AND IS NEVER RETRIED AS IT STANDS.** It is a typed [`SlotWriteError::Stale`]:
/// the checkpoint undoes its change and restores the ratchet flag (`checkpoint_live_manager_with_change`),
/// and the app answers by RE-READING the file (the resume reload, which grades it against the live
/// manager and adopts its generation). The same write sent again would be refused again.
pub(crate) fn write_foreground_checkpoint_held(
    slot: &std::path::Path,
    data: &[u8],
) -> Result<(), SlotWriteError> {
    let seen = slot_token::seen();
    let current = slot_token::current();
    if seen != current {
        let stale = StaleSlot { seen, current };
        log::error!(
            "[MLS] foreground checkpoint REFUSED (compare-and-swap): {stale}. A background engine or another writer replaced the file under the live manager; the state is re-read before anything is written over it."
        );
        return Err(SlotWriteError::Stale(stale));
    }
    write_slot_mls_bin(slot, data)?;
    // The generation this very write made: the live manager wrote it, so it descends from it.
    foreground_adopts_current_slot("a foreground checkpoint landed");
    Ok(())
}

/// Fixtures shared by every test module that exercises the process-global locks above.
#[cfg(test)]
pub(crate) mod test_support {
    use super::Mutex;
    use mls_core::MlsManager;

    /// The guards under test are PROCESS-global, so these tests cannot run beside each other or
    /// beside anything else touching them - `cargo test` threads one process.
    pub(crate) fn serialise() -> std::sync::MutexGuard<'static, ()> {
        static M: Mutex<()> = Mutex::new(());
        M.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Alice and Bob in one group, Bob joined by Welcome - so Alice's frames move Bob's ratchet.
    pub(crate) fn joined_pair(tag: &str) -> (MlsManager, MlsManager, String) {
        let gid = format!("g-{tag}");
        let mut alice = MlsManager::load_or_create(&format!("{tag}-alice"), "d1", None).unwrap();
        let mut bob = MlsManager::load_or_create(&format!("{tag}-bob"), "d1", None).unwrap();
        alice.create_group(gid.clone()).unwrap();
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(&gid, &[&kp]).unwrap();
        alice.merge_pending_commit_for(&gid).unwrap();
        let tree = alice.export_ratchet_tree_for(&gid).unwrap();
        bob.process_welcome(welcome.as_deref().unwrap(), Some(&tree))
            .unwrap();
        (alice, bob, gid)
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{joined_pair, serialise};
    use super::*;
    use mls_core::MlsManager;

    /// The CallKit Decline of a killed iPhone (1.5.2-alpha.2): the page sat at the PIN gate and its
    /// heartbeat held the guard, so the hangup's background write was refused. With no manager
    /// loaded the heartbeat holds nothing; once the login loads one, it holds the guard again.
    #[test]
    fn the_heartbeat_holds_the_guard_only_over_a_loaded_manager() {
        let _s = serialise();
        forget_live_manager_for_test();
        mark_foreground_inactive();

        assert!(!heartbeat_foreground_guard(), "the PIN gate has no manager");
        assert!(
            !foreground_is_active(),
            "a heartbeat at the PIN gate must leave background writes free"
        );

        mark_foreground_manager_loading();
        mark_foreground_inactive();
        assert!(heartbeat_foreground_guard(), "the login loaded a manager");
        assert!(
            foreground_is_active(),
            "over a loaded manager the heartbeat holds the guard, as before"
        );

        forget_live_manager_for_test();
        mark_foreground_inactive();
    }

    /// The defect this file was changed for: the deadline has lapsed (the app is backgrounded and
    /// the heartbeat stopped) while the checkpoint it was supposed to cover is still running.
    #[test]
    fn a_lapsed_deadline_does_not_free_the_background_while_a_checkpoint_runs() {
        let _s = serialise();
        mark_foreground_inactive();
        assert!(
            !foreground_is_active(),
            "precondition: the deadline has lapsed"
        );

        let checkpoint = ForegroundCritical::enter();
        assert!(
            foreground_is_active(),
            "a checkpoint in flight must hold the guard even with no deadline left - this is the \
             48 s window that lost fifty freshly minted key packages"
        );

        drop(checkpoint);
        assert!(
            !foreground_is_active(),
            "and it must release, or background delivery dies"
        );
    }

    /// Several foreground writers may checkpoint at once; the last one out releases.
    #[test]
    fn the_guard_nests() {
        let _s = serialise();
        mark_foreground_inactive();

        let outer = ForegroundCritical::enter();
        let inner = ForegroundCritical::enter();
        drop(inner);
        assert!(
            foreground_is_active(),
            "the outer checkpoint is still running"
        );
        drop(outer);
        assert!(!foreground_is_active());
    }

    /// The stuck-true the deadline was chosen to avoid: a checkpoint that dies must not latch the
    /// guard on for ever.
    #[test]
    fn a_panicking_checkpoint_still_releases_the_guard() {
        let _s = serialise();
        mark_foreground_inactive();

        let panicked = std::panic::catch_unwind(|| {
            let _c = ForegroundCritical::enter();
            panic!("checkpoint exploded");
        });
        assert!(panicked.is_err());
        assert!(
            !foreground_is_active(),
            "Drop runs while unwinding, so a dead checkpoint cannot strand background delivery"
        );
    }

    /// The hand-off gate's native counter: a foreground command that advances state while the leave
    /// has handed it off is accused BY NAME, once per call, and the resume reload reports and clears it.
    #[test]
    fn a_command_that_advances_state_while_handed_off_is_named_at_the_resume() {
        let _s = serialise();
        end_hand_off("test setup");
        live_manager_flag().store(true, Ordering::SeqCst);

        mark_handed_off();
        note_foreground_advance("creer_groupe");
        note_foreground_advance("creer_groupe");
        note_foreground_advance("generer_key_packages_et_persister");

        let named = end_hand_off("resume reload");
        assert_eq!(
            named,
            vec![
                ("creer_groupe", 2),
                ("generer_key_packages_et_persister", 1)
            ],
            "each ungated command is named with how many times it ran"
        );
        assert!(
            end_hand_off("again").is_empty(),
            "the report is taken once: the next hand-off starts from zero"
        );
    }

    /// Outside a hand-off the same commands are ordinary foreground work and cost nothing.
    #[test]
    fn a_command_that_advances_state_with_no_hand_off_is_not_counted() {
        let _s = serialise();
        end_hand_off("test setup");

        note_foreground_advance("envoyer_message_bytes");

        assert!(end_hand_off("resume reload").is_empty());
    }

    /// A pause with no manager loaded (the PIN gate) hands nothing off, so the login that follows is not accused.
    #[test]
    fn a_pause_with_no_manager_loaded_hands_nothing_off() {
        let _s = serialise();
        end_hand_off("test setup");
        forget_live_manager_for_test();

        mark_handed_off();
        note_foreground_advance("trailer_welcome");

        assert!(end_hand_off("resume reload").is_empty());
    }

    /// A session that ends owes no report: the hand-off it belonged to went with it.
    #[test]
    fn ending_a_hand_off_without_a_reload_drops_the_count() {
        let _s = serialise();
        live_manager_flag().store(true, Ordering::SeqCst);
        mark_handed_off();
        note_foreground_advance("trailer_welcome");

        end_hand_off("the session ended");

        mark_handed_off();
        assert!(
            end_hand_off("next resume").is_empty(),
            "a stale count must never be charged to the next hand-off"
        );
    }

    /// The end the guard exists for, asserted through the writer rather than the predicate.
    #[test]
    fn a_background_write_is_refused_while_a_checkpoint_runs() {
        let _s = serialise();
        mark_foreground_inactive();

        let path = std::env::temp_dir().join(format!("canari-cas-{}.bin", std::process::id()));
        std::fs::write(&path, b"loaded state").unwrap();
        let loaded = mls_bin_digest(b"loaded state");

        let checkpoint = ForegroundCritical::enter();
        let refused = background_write_mls_bin_if_unchanged(&path, &loaded, b"background state");
        assert!(
            refused.is_err(),
            "the background must give up, not overwrite"
        );
        assert_eq!(
            std::fs::read(&path).unwrap(),
            b"loaded state",
            "and it must not have written anything"
        );

        drop(checkpoint);
        background_write_mls_bin_if_unchanged(&path, &loaded, b"background state")
            .expect("allowed once the checkpoint ends");
        assert_eq!(std::fs::read(&path).unwrap(), b"background state");
        let _ = std::fs::remove_file(&path);
    }

    /// A LEAVE WHOSE CHECKPOINT FAILED BEFORE THE EXPORT (the page's `rows` refusal, a poisoned
    /// lock, `save_state`) attempted no write and so raised no mirror, yet the manager is ahead of
    /// `mls.bin`. The release copies the manager's own flag, so the background writer must still be
    /// refused. Fails if `release_foreground_over` is replaced by `mark_foreground_inactive`.
    #[test]
    fn a_leave_whose_checkpoint_failed_before_the_export_still_refuses_the_background() {
        let _s = serialise();
        set_live_ahead_of_file(false, "test start");
        mark_foreground_active();
        let (mut alice, mut bob, gid) = joined_pair("ahead-before-export");
        let frame = alice.send_message(&gid, b"spent here").unwrap();
        bob.process_incoming_message(&gid, &frame).unwrap();
        assert!(bob.has_unsaved_ratchet_advance(), "precondition");
        let manager = Mutex::new(Some(bob));

        let path = std::env::temp_dir().join(format!(
            "canari-ahead-before-export-{}.bin",
            std::process::id()
        ));
        std::fs::write(&path, b"loaded state").unwrap();
        let loaded = mls_bin_digest(b"loaded state");

        let failed = checkpoint_live_manager_with_change(
            &manager,
            &CKPT_KEY,
            |_| Err::<(), String>("rows step refused".into()),
            |_, ()| {},
            |_| panic!("no write is attempted before the export"),
        );
        assert!(matches!(failed, Err(CheckpointFailure::BeforeExport(_))));
        assert!(
            !live_manager_ahead_of_file(),
            "precondition: a failure before the export raised nothing"
        );

        release_foreground_over(&manager);
        assert!(!foreground_is_active(), "the leave released the guard");
        assert!(live_manager_ahead_of_file());

        let refused = background_write_mls_bin_if_unchanged(&path, &loaded, b"background state");
        assert_eq!(refused, Err(BackgroundWriteRefused::LiveAhead));
        assert_eq!(std::fs::read(&path).unwrap(), b"loaded state");

        // A leave over a manager that is NOT ahead clears the mirror (copied both ways).
        *manager.lock().unwrap() = Some(joined_pair("ahead-clean").1);
        release_foreground_over(&manager);
        assert!(!live_manager_ahead_of_file());
        let _ = std::fs::remove_file(&path);
    }

    /// A LEAVE THAT ARRIVES WHILE A CHECKPOINT IS BETWEEN ITS EXPORT AND ITS FAILED WRITE waits for it:
    /// the export cleared the manager's flag, so a release copying NOW would read false, drop the guard,
    /// and the failed write would raise the mirror too late. The release takes the ordering lock first,
    /// so it observes the flag AFTER the restore. Fails without that lock (the release returns inside
    /// the write, having copied false).
    #[test]
    fn a_leave_during_a_checkpoint_that_then_fails_its_write_sees_the_restored_flag() {
        let _s = serialise();
        set_live_ahead_of_file(false, "test start");
        mark_foreground_active();
        let (mut alice, mut bob, gid) = joined_pair("leave-mid-checkpoint");
        let frame = alice.send_message(&gid, b"spent here").unwrap();
        bob.process_incoming_message(&gid, &frame).unwrap();
        let manager = std::sync::Arc::new(Mutex::new(Some(bob)));
        let (tx, rx) = std::sync::mpsc::channel::<bool>();
        let mut leave = None;

        let failed = checkpoint_live_manager(&manager, &CKPT_KEY, |_| {
            // Inside the write: the export has cleared the manager's flag and the ordering lock is held.
            assert!(
                !manager
                    .lock()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .has_unsaved_ratchet_advance(),
                "precondition: the export cleared the flag"
            );
            let m = manager.clone();
            leave = Some(std::thread::spawn(move || {
                release_foreground_over(&m);
                let _ = tx.send(live_manager_ahead_of_file());
            }));
            // Without the ordering lock the release answers at once (false); with it, it is parked
            // behind this write. The bound only ends the wait on the broken path.
            if let Ok(early) = rx.recv_timeout(std::time::Duration::from_millis(500)) {
                assert!(
                    early,
                    "the release copied the flag before the failed write raised it"
                );
            }
            Err("disk full".into())
        });
        assert!(failed.is_err());
        leave.unwrap().join().unwrap();
        assert!(live_manager_ahead_of_file());
        assert!(!foreground_is_active());
    }

    /// A LEAVE WHOSE CHECKPOINT FAILED RELEASES THE GUARD OVER A MANAGER AHEAD OF `mls.bin`: the
    /// background writer must refuse (typed), the iOS route must read the guard as held, and a
    /// checkpoint that lands - what the resume's persist does - frees both.
    #[test]
    fn a_background_write_is_refused_while_the_live_manager_is_ahead_of_the_file() {
        let _s = serialise();
        set_live_ahead_of_file(false, "test start");
        mark_foreground_inactive();
        let (mut alice, mut bob, gid) = joined_pair("ahead-refusal");
        let frame = alice.send_message(&gid, b"spent here").unwrap();
        bob.process_incoming_message(&gid, &frame).unwrap();
        let manager = Mutex::new(Some(bob));

        let path = std::env::temp_dir().join(format!("canari-ahead-{}.bin", std::process::id()));
        std::fs::write(&path, b"loaded state").unwrap();
        let loaded = mls_bin_digest(b"loaded state");

        let failed = checkpoint_live_manager(&manager, &CKPT_KEY, |_| Err("disk full".into()));
        assert!(failed.is_err());
        mark_foreground_inactive();
        assert!(
            !foreground_is_active(),
            "precondition: the leave released the guard"
        );
        assert!(live_manager_ahead_of_file());

        let refused = background_write_mls_bin_if_unchanged(&path, &loaded, b"background state");
        assert_eq!(refused, Err(BackgroundWriteRefused::LiveAhead));
        assert_eq!(
            std::fs::read(&path).unwrap(),
            b"loaded state",
            "a refused write leaves the file alone"
        );
        assert!(
            background_write_mls_bin_if_unchanged_and_cold(&path, &loaded, b"x").is_err(),
            "the cold writer refuses too"
        );

        checkpoint_live_manager(&manager, &CKPT_KEY, |_| Ok(())).unwrap();
        assert!(!live_manager_ahead_of_file(), "a landed write frees it");
        background_write_mls_bin_if_unchanged(&path, &loaded, b"background state")
            .expect("allowed once the file holds the live state");
        let _ = std::fs::remove_file(&path);
    }

    const CKPT_KEY: [u8; 32] = [7u8; 32];

    /// A live manager holding one group, as the commands see it.
    fn live_manager(user: &str) -> std::sync::Arc<Mutex<Option<mls_core::MlsManager>>> {
        let mut manager = mls_core::MlsManager::load_or_create(user, "d1", None).unwrap();
        manager.create_group(format!("g-{user}")).unwrap();
        std::sync::Arc::new(Mutex::new(Some(manager)))
    }

    /// Runs a checkpoint on its own thread whose write STALLS until released, and returns once it is
    /// inside the write: the export is done, the seal is done, the file is not written yet.
    fn checkpoint_stalled_in_write(
        manager: std::sync::Arc<Mutex<Option<mls_core::MlsManager>>>,
        path: std::path::PathBuf,
        written: std::sync::mpsc::Sender<&'static str>,
    ) -> (
        std::sync::mpsc::Sender<()>,
        std::thread::JoinHandle<Result<usize, String>>,
    ) {
        let (in_write_tx, in_write_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let handle = std::thread::spawn(move || {
            checkpoint_live_manager(&manager, &CKPT_KEY, |sealed| {
                in_write_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                std::fs::write(&path, sealed).map_err(|e| e.to_string())?;
                written.send("older").unwrap();
                Ok(())
            })
        });
        in_write_rx
            .recv()
            .expect("the checkpoint reached its write");
        (release_tx, handle)
    }

    /// THE FREEZE OF 2026-10-13, AS THE PROPERTY THAT REMOVES IT: while a checkpoint seals and
    /// writes, the manager is free, so a synchronous command (a send, a commit, `groupe_actif`) runs
    /// at once instead of holding the WebView's JavaScript thread for the rest of the checkpoint.
    #[test]
    fn the_manager_lock_is_free_while_a_checkpoint_seals_and_writes() {
        let _s = serialise();
        let path =
            std::env::temp_dir().join(format!("canari-ckpt-free-{}.bin", std::process::id()));
        let manager = live_manager("u-ckpt-free");
        let (written_tx, _written_rx) = std::sync::mpsc::channel();
        let (release, handle) =
            checkpoint_stalled_in_write(manager.clone(), path.clone(), written_tx);

        {
            let mut guard = manager.try_lock().expect(
                "the manager lock must be free once the export is done - holding it across the seal \
                 and the write is what froze the Mi 9T for 1.6-3.2 s per synchronous command",
            );
            let live = guard.as_mut().unwrap();
            assert!(live.is_group_active("g-u-ckpt-free").unwrap());
            live.create_group("g-created-mid-checkpoint".into())
                .unwrap();
        }

        release.send(()).unwrap();
        handle.join().unwrap().expect("the checkpoint completes");
        let on_disk = mls_core::MlsManager::load_with_key(
            "u-ckpt-free",
            "d1",
            Some(std::fs::read(&path).unwrap()),
            &CKPT_KEY,
        )
        .unwrap();
        assert!(
            on_disk
                .get_known_groups()
                .contains(&"g-u-ckpt-free".to_string()),
            "the file holds the exported state"
        );
        let _ = std::fs::remove_file(&path);
    }

    /// WRITER ORDER: a checkpoint started while an older one is still writing must not export until
    /// the older one has written, so the file only moves forward. Without the ordering lock the
    /// newer checkpoint writes first and the older, slower one lands over it - erasing, here, a group
    /// created in between (in production: a mint's fifty private bundles, or a ratchet advance).
    ///
    /// The bounded wait only ever makes the BROKEN version pass by accident on a starved machine;
    /// with the ordering in place the newer checkpoint cannot write at all until released, so no
    /// timing can fail the correct code.
    #[test]
    fn an_older_checkpoint_never_lands_over_a_newer_one() {
        let _s = serialise();
        let path =
            std::env::temp_dir().join(format!("canari-ckpt-order-{}.bin", std::process::id()));
        let manager = live_manager("u-ckpt-order");
        let (written_tx, written_rx) = std::sync::mpsc::channel();
        let (release_older, older) =
            checkpoint_stalled_in_write(manager.clone(), path.clone(), written_tx.clone());

        // A mutation the older checkpoint did not export.
        manager
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .create_group("g-after-the-older-export".into())
            .unwrap();

        let newer = {
            let manager = manager.clone();
            let path = path.clone();
            std::thread::spawn(move || {
                checkpoint_live_manager(&manager, &CKPT_KEY, |sealed| {
                    std::fs::write(&path, sealed).map_err(|e| e.to_string())?;
                    written_tx.send("newer").unwrap();
                    Ok(())
                })
            })
        };
        assert!(
            written_rx
                .recv_timeout(std::time::Duration::from_millis(500))
                .is_err(),
            "the newer checkpoint wrote while the older one was still in flight"
        );

        release_older.send(()).unwrap();
        older.join().unwrap().unwrap();
        newer.join().unwrap().unwrap();
        let order: Vec<_> = written_rx.try_iter().collect();
        assert_eq!(order, vec!["older", "newer"]);

        let on_disk = mls_core::MlsManager::load_with_key(
            "u-ckpt-order",
            "d1",
            Some(std::fs::read(&path).unwrap()),
            &CKPT_KEY,
        )
        .unwrap();
        assert!(
            on_disk
                .get_known_groups()
                .contains(&"g-after-the-older-export".to_string()),
            "the file must hold the NEWER export, mutation included"
        );
        let _ = std::fs::remove_file(&path);
    }

    /// A FRAME DECRYPTED BETWEEN THE EXPORT AND THE WRITE IS OWED TO THE NEXT CHECKPOINT, and the
    /// flag says so. The export cleared `has_unsaved_ratchet_advance`; the decrypt, which the released
    /// manager now lets through mid-checkpoint, must raise it again AFTER that clear - otherwise the
    /// completed write would read as covering a generation it does not hold.
    #[test]
    fn a_decrypt_during_the_write_stays_owed_to_the_next_checkpoint() {
        let _s = serialise();
        let path =
            std::env::temp_dir().join(format!("canari-ckpt-owed-{}.bin", std::process::id()));
        let (mut alice, bob, gid) = joined_pair("ckpt-owed");
        let manager = std::sync::Arc::new(Mutex::new(Some(bob)));
        let (written_tx, _written_rx) = std::sync::mpsc::channel();
        let (release, handle) =
            checkpoint_stalled_in_write(manager.clone(), path.clone(), written_tx);

        let frame = alice.send_message(&gid, b"read mid-checkpoint").unwrap();
        {
            let mut guard = manager.lock().unwrap();
            let live = guard.as_mut().unwrap();
            assert!(
                !live.has_unsaved_ratchet_advance(),
                "precondition: the export cleared the flag"
            );
            live.process_incoming_message(&gid, &frame).unwrap();
        }

        release.send(()).unwrap();
        handle.join().unwrap().unwrap();
        assert!(
            manager
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .has_unsaved_ratchet_advance(),
            "the write that just landed predates the decrypt - the flag must still say the file is behind"
        );

        checkpoint_live_manager(&manager, &CKPT_KEY, |sealed| {
            std::fs::write(&path, sealed).map_err(|e| SlotWriteError::from(e.to_string()))
        })
        .unwrap();
        let mut on_disk = mls_core::MlsManager::load_with_key(
            "ckpt-owed-bob",
            "d1",
            Some(std::fs::read(&path).unwrap()),
            &CKPT_KEY,
        )
        .unwrap();
        assert!(
            on_disk.process_incoming_message(&gid, &frame).is_err(),
            "the next checkpoint holds the generation the mid-checkpoint decrypt spent"
        );
        let _ = std::fs::remove_file(&path);
    }

    /// A WRITE THAT FAILS MUST NOT LEAVE THE RATCHET FLAG DOWN. The export cleared it; if the file
    /// never received the export, a resume reload reading the flag down installs a file behind the
    /// live ratchet and re-derives a generation this device already spent. Both writers - the
    /// checkpoint that releases the manager and the one that changes the state as it exports - put it back.
    #[test]
    fn a_failed_write_puts_the_ratchet_flag_back() {
        let _s = serialise();
        let (mut alice, mut bob, gid) = joined_pair("ckpt-fail");
        let frame = alice.send_message(&gid, b"one").unwrap();
        bob.process_incoming_message(&gid, &frame).unwrap();
        assert!(bob.has_unsaved_ratchet_advance(), "precondition");

        let manager = Mutex::new(Some(bob));
        let refused = checkpoint_live_manager_with_change(
            &manager,
            &CKPT_KEY,
            |_| Ok(()),
            |_, ()| {},
            |_| Err("disk full".into()),
        );
        assert!(refused.is_err());
        assert!(
            manager
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .has_unsaved_ratchet_advance(),
            "a mint whose write failed left the flag down over a file that is behind"
        );

        let refused = checkpoint_live_manager(&manager, &CKPT_KEY, |_| Err("disk full".into()));
        assert!(refused.is_err());
        let guard = manager.lock().unwrap();
        let bob = guard.as_ref().unwrap();
        assert!(
            bob.has_unsaved_ratchet_advance(),
            "a checkpoint whose write failed left the flag down over a file that is behind"
        );
        drop(guard);

        checkpoint_live_manager(&manager, &CKPT_KEY, |_| Ok(())).unwrap();
        assert!(
            !manager
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .has_unsaved_ratchet_advance(),
            "and a write that lands clears it - the flag is not latched"
        );
    }

    /// A fresh directory standing for `app_data_dir`.
    fn teardown_dir(tag: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("canari-teardown-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// THE GAP THIS CLOSES: account A's manager and at-rest key stayed in the slot after a sign-out,
    /// into account B's session. After the teardown the slot is empty, the key is gone, the process
    /// is no longer marked warm, and a command reading the slot gets the typed refusal.
    #[test]
    fn the_teardown_empties_the_slot_and_the_key_and_keeps_the_state_files() {
        let _s = serialise();
        let dir = teardown_dir("keep");
        std::fs::write(dir.join("mls.bin"), b"account A").unwrap();
        mark_foreground_manager_loading();
        let manager = Mutex::new(Some(
            MlsManager::load_or_create("teardown-a", "d1", None).unwrap(),
        ));
        let key = Mutex::new(Some(CKPT_KEY));

        let ended = end_native_session(&manager, &key, None, "test sign-out").unwrap();

        assert_eq!(
            ended,
            SessionEnded {
                had_manager: true,
                had_key: true
            }
        );
        assert!(
            manager.lock().unwrap().is_none(),
            "the manager outlived its account"
        );
        assert!(
            key.lock().unwrap().is_none(),
            "the at-rest key outlived its account"
        );
        assert!(
            !live_manager_in_process(),
            "the warm-process mark outlived the manager it described"
        );
        let refused = crate::state::live_manager(&manager.lock().unwrap())
            .err()
            .unwrap();
        assert!(
            refused.starts_with(crate::state::MLS_MANAGER_ABSENT),
            "{refused}"
        );
        assert!(
            dir.join("mls.bin").exists(),
            "a sign-out keeps the local state for the account's next sign-in"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A reset sweeps the state IN THE SAME HOLD as it empties the slot.
    #[test]
    fn the_teardown_with_a_sweep_removes_the_state_and_what_was_built_from_it() {
        let _s = serialise();
        let dir = teardown_dir("sweep");
        for name in [
            "mls.bin",
            "mls.owner",
            "background_stages.json",
            "unrelated.json",
        ] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        let manager = Mutex::new(Some(
            MlsManager::load_or_create("teardown-sweep", "d1", None).unwrap(),
        ));
        let key = Mutex::new(Some(CKPT_KEY));

        end_native_session(&manager, &key, Some(&dir), "test reset").unwrap();

        assert!(manager.lock().unwrap().is_none());
        assert!(key.lock().unwrap().is_none());
        for gone in ["mls.bin", "mls.owner", "background_stages.json"] {
            assert!(!dir.join(gone).exists(), "{gone} outlived the reset");
        }
        assert!(
            dir.join("unrelated.json").exists(),
            "only what belongs to mls.bin"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A teardown must END the session even when a previous holder panicked: refusing on poison
    /// would leave the previous account's manager installed for the rest of the process.
    #[test]
    fn the_teardown_ends_a_session_whose_mutexes_are_poisoned() {
        let _s = serialise();
        let manager = std::sync::Arc::new(Mutex::new(Some(
            MlsManager::load_or_create("teardown-poison", "d1", None).unwrap(),
        )));
        let key = std::sync::Arc::new(Mutex::new(Some(CKPT_KEY)));
        let (m, k) = (manager.clone(), key.clone());
        let _ = std::thread::spawn(move || {
            let _a = m.lock().unwrap();
            let _b = k.lock().unwrap();
            panic!("a holder died");
        })
        .join();
        assert!(manager.is_poisoned() && key.is_poisoned(), "precondition");

        end_native_session(&manager, &key, None, "test poisoned").unwrap();

        assert!(manager.lock().unwrap_or_else(|e| e.into_inner()).is_none());
        assert!(key.lock().unwrap_or_else(|e| e.into_inner()).is_none());
    }

    /// A fresh directory under the system temp dir, unique to `tag` and this process.
    fn scratch(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-slot-{tag}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// `1.6.5-alpha.1`, iPhone 12: a DM created in the foreground and the app killed there - the
    /// extension's copy was the last activation's and the DM's pushes read the generic line. A slot
    /// write is now followed at once: the copy holds exactly what the slot holds when the write
    /// returns, with no lifecycle event in between.
    #[test]
    fn a_slot_write_is_the_extensions_copy_when_it_returns() {
        let dir = scratch("follow-data");
        let group = scratch("follow-group");
        std::fs::write(group.join("mls.bin"), b"state of the last activation").unwrap();
        let follow = |data_dir: &std::path::Path| {
            crate::commands::mls_account_state::sync_extension_copy(data_dir, &group).unwrap()
        };

        write_slot_mls_bin_then(&dir.join("mls.bin"), b"state holding the new DM", follow).unwrap();
        assert_eq!(
            std::fs::read(group.join("mls.bin")).unwrap(),
            b"state holding the new DM"
        );

        write_slot_mls_bin_then(&dir.join("mls.bin"), b"the next checkpoint", follow).unwrap();
        assert_eq!(
            std::fs::read(group.join("mls.bin")).unwrap(),
            b"the next checkpoint"
        );
        assert!(!group.join("mls.bin.tmp").exists(), "no temporary left");
        std::fs::remove_dir_all(&dir).ok();
        std::fs::remove_dir_all(&group).ok();
    }

    /// A write that failed leaves the copy alone: the follower runs only once the slot is written.
    #[test]
    fn a_failed_slot_write_is_not_followed() {
        let dir = scratch("follow-fail").join("missing-directory");
        let mut followed = false;
        let refused =
            write_slot_mls_bin_then(&dir.join("mls.bin"), b"never written", |_| followed = true);
        assert!(refused.is_err());
        assert!(!followed);
    }

    /// A checkpoint asked of an empty slot is refused with the typed code, never a silent success.
    #[test]
    fn a_checkpoint_of_an_empty_slot_is_refused_with_the_typed_code() {
        let manager: Mutex<Option<MlsManager>> = Mutex::new(None);
        let refused = checkpoint_live_manager(&manager, &CKPT_KEY, |_| Ok(()))
            .err()
            .unwrap();
        assert!(
            refused.starts_with(crate::state::MLS_MANAGER_ABSENT),
            "{refused}"
        );
    }

    // ---- the foreground checkpoint's compare-and-swap (WP: a write token the page and the engines both check) ----

    /// A directory of the test's own, so no other test's slot is touched.
    fn cas_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-cas-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The page's checkpoint write, as `write_mls_state_blob` runs it: under the write lock.
    fn page_writes(slot: &std::path::Path, data: &[u8]) -> Result<(), SlotWriteError> {
        let _guard = mls_bin_write_lock().lock().unwrap();
        write_foreground_checkpoint_held(slot, data)
    }

    /// A background engine's write over what it loaded, the page being away.
    fn engine_writes(
        slot: &std::path::Path,
        loaded: &[u8],
        data: &[u8],
    ) -> Result<(), BackgroundWriteRefused> {
        background_write_mls_bin_if_unchanged(slot, &mls_bin_digest(loaded), data)
    }

    /// The page re-reads the file: the one gesture that lets its next write land.
    fn page_rereads() {
        let _guard = mls_bin_write_lock().lock().unwrap();
        foreground_adopts_current_slot("test: the page re-read the file");
    }

    /// THE RACE THIS ENTRY EXISTS FOR, TWO WRITERS WITH INTERLEAVED GENERATIONS. The page loads the
    /// slot, checkpoints, and goes to the background; an engine writes a same-epoch ratchet advance;
    /// the page's NEXT checkpoint must not overwrite it. Fails without the compare-and-swap: the page's
    /// older bytes land over the engine's.
    #[test]
    fn a_foreground_checkpoint_never_overwrites_what_an_engine_wrote_since_the_page_read_the_file()
    {
        let _s = serialise();
        mark_foreground_inactive();
        set_live_ahead_of_file(false, "test start");
        let dir = cas_dir("interleaved");
        let slot = dir.join("mls.bin");

        write_slot_mls_bin(&slot, b"loaded at sign-in").unwrap();
        page_rereads();
        page_writes(&slot, b"page checkpoint 1").expect("the page owns the file it just read");
        page_writes(&slot, b"page checkpoint 2").expect("and the one it wrote itself");

        // The page leaves; an engine loads checkpoint 2 and advances a ratchet inside the epoch.
        engine_writes(&slot, b"page checkpoint 2", b"engine advance 1").unwrap();

        let refused = page_writes(&slot, b"page checkpoint 3 (older than the engine)")
            .expect_err("the engine's write is a generation the page never read");
        let SlotWriteError::Stale(stale) = refused else {
            panic!("a refusal by the token is TYPED, never a failure: {refused:?}")
        };
        assert_eq!(
            stale.current,
            stale.seen + 1,
            "one write the page never read"
        );
        assert_eq!(
            std::fs::read(&slot).unwrap(),
            b"engine advance 1",
            "the refused write wrote NOTHING"
        );

        // Never retried as it stands: the same write is refused again until the file is re-read.
        assert!(matches!(
            page_writes(&slot, b"page checkpoint 3 (older than the engine)"),
            Err(SlotWriteError::Stale(_))
        ));
        page_rereads();
        page_writes(&slot, b"page checkpoint 4").expect("after the re-read the write lands");
        assert_eq!(std::fs::read(&slot).unwrap(), b"page checkpoint 4");

        // Interleaved again, in the other order: the engine's loaded digest is now stale, so ITS
        // compare-and-swap refuses, and the page's own write still lands (the engine wrote nothing).
        assert!(engine_writes(&slot, b"engine advance 1", b"engine advance 2").is_err());
        page_writes(&slot, b"page checkpoint 5").expect("a refused engine moved no generation");

        // Three engine writes the page never read are counted, not collapsed to one.
        engine_writes(&slot, b"page checkpoint 5", b"e1").unwrap();
        engine_writes(&slot, b"e1", b"e2").unwrap();
        engine_writes(&slot, b"e2", b"e3").unwrap();
        let Err(SlotWriteError::Stale(stale)) = page_writes(&slot, b"page 6") else {
            panic!("refused")
        };
        assert_eq!(stale.current - stale.seen, 3);
        assert_eq!(std::fs::read(&slot).unwrap(), b"e3");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A LOAD RECORDS THE GENERATION IT READ: a write landing after the sign-in's read - before the
    /// install, or at any time before the first checkpoint - refuses that checkpoint. Fails if the
    /// claimed read does not adopt (the manager then descends from nothing and the first write is
    /// either always refused or never).
    #[test]
    fn the_sign_in_reads_the_generation_it_descends_from() {
        let _s = serialise();
        forget_live_manager_for_test();
        mark_foreground_inactive();
        let dir = cas_dir("sign-in");
        let slot = dir.join("mls.bin");
        write_slot_mls_bin(&slot, b"state before the sign-in").unwrap();
        write_slot_mls_bin(&slot, b"state at the sign-in").unwrap();

        let claim = {
            let _guard = mls_bin_write_lock().lock().unwrap();
            claim_foreground_session_held()
        };
        let read = foreground_load_mls_bin_claimed(&slot, claim).unwrap();
        assert_eq!(read.as_deref(), Some(&b"state at the sign-in"[..]));
        page_writes(&slot, b"first checkpoint").expect("nothing moved since the read");

        // A second sign-in's read, then a write the manager never saw.
        let claim = {
            let _guard = mls_bin_write_lock().lock().unwrap();
            claim_foreground_session_held()
        };
        foreground_load_mls_bin_claimed(&slot, claim).unwrap();
        {
            let _guard = mls_bin_write_lock().lock().unwrap();
            write_slot_mls_bin(&slot, b"written between the read and the install").unwrap();
        }
        assert!(matches!(
            page_writes(&slot, b"first checkpoint of the manager"),
            Err(SlotWriteError::Stale(_))
        ));
        forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE SUPPLIED-BYTES SIGN-IN ADOPTS THE CURRENT GENERATION, and that is its honest limit: the bytes
    /// were read earlier by the caller, so a write between that read and this call is not seen. A write
    /// AFTER it is, and refuses the first checkpoint. Fails if the supplied-state door adopts nothing
    /// (the first checkpoint would then always be refused after a sign-in with supplied bytes).
    #[test]
    fn the_supplied_bytes_sign_in_adopts_the_current_generation() {
        let _s = serialise();
        forget_live_manager_for_test();
        mark_foreground_inactive();
        let dir = cas_dir("supplied");
        let slot = dir.join("mls.bin");
        write_slot_mls_bin(&slot, b"state the caller read").unwrap();
        assert!(
            matches!(
                page_writes(&slot, b"before any claim"),
                Err(SlotWriteError::Stale(_))
            ),
            "precondition: the manager descends from nothing of this slot"
        );
        let claim = {
            let _guard = mls_bin_write_lock().lock().unwrap();
            claim_foreground_session_held()
        };
        foreground_claims_supplied_state(claim).unwrap();
        page_writes(&slot, b"first checkpoint").expect("adopted at the claim");
        {
            let _guard = mls_bin_write_lock().lock().unwrap();
            write_slot_mls_bin(&slot, b"an engine write after the claim").unwrap();
        }
        assert!(matches!(
            page_writes(&slot, b"second checkpoint"),
            Err(SlotWriteError::Stale(_))
        ));
        forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE DISCRIMINATOR OF THE INFORMED OVERWRITE: keeping the live state over a file that moved since
    /// the manager last read it is reported with how many writes it erases; keeping it over the
    /// generation it already descends from is not. Fails if the report is dropped or always on.
    #[test]
    fn keeping_the_live_state_over_unread_writes_is_reported_with_their_count() {
        let _s = serialise();
        let groups = vec!["0123456789abcdef".to_string(), "g2".to_string()];
        assert_eq!(unread_writes_report(4, 4, "why", &groups), None);
        let line = unread_writes_report(4, 7, "the refused reload", &groups).expect("moved");
        assert!(
            line.contains("over 3 write(s) by another writer it never read"),
            "{line}"
        );
        assert!(
            line.contains("01234567") && !line.contains("89abcdef"),
            "{line}"
        );
        assert!(line.contains("\"g2\""), "{line}");
        let many: Vec<String> = (0..11).map(|i| format!("group-{i:03}")).collect();
        let line = unread_writes_report(0, 1, "why", &many).unwrap();
        assert!(line.contains("+3 more"), "{line}");

        // Through the adoption itself: an engine write the page never read makes the previous
        // generation differ from the one read; a second adoption of the same one does not.
        forget_live_manager_for_test();
        let dir = cas_dir("unread");
        let slot = dir.join("mls.bin");
        write_slot_mls_bin(&slot, b"loaded").unwrap();
        page_rereads();
        engine_writes(&slot, b"loaded", b"e1").unwrap();
        engine_writes(&slot, b"e1", b"e2").unwrap();
        let read = {
            let _guard = mls_bin_write_lock().lock().unwrap();
            slot_generation_held()
        };
        let previous = foreground_adopts_over_unread_writes(read, "test", &groups);
        assert_eq!(read - previous, 2, "two writes the manager never read");
        let again = foreground_adopts_over_unread_writes(read, "test", &groups);
        assert_eq!(again, read, "already descended from it: nothing unread");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE WHOLE CHECKPOINT, NOT ONLY THE WRITE: a refused write is a typed `Stale` failure, the
    /// change it carried is undone, the ratchet flag the export cleared is raised again (so a reload
    /// refuses the older file and a background engine keeps out), nothing reached the file, and the
    /// string the app reads leads with the code. Fails without the token (the write lands and there is
    /// no failure to classify).
    #[test]
    fn a_refused_checkpoint_is_typed_undone_and_leaves_the_manager_ahead() {
        let _s = serialise();
        mark_foreground_inactive();
        set_live_ahead_of_file(false, "test start");
        let dir = cas_dir("typed");
        let slot = dir.join("mls.bin");
        write_slot_mls_bin(&slot, b"loaded").unwrap();
        page_rereads();
        engine_writes(&slot, b"loaded", b"engine advance").unwrap();

        let (mut alice, bob, gid) = joined_pair("cas-typed");
        let frame = alice.send_message(&gid, b"spent here").unwrap();
        let mut bob = bob;
        bob.process_incoming_message(&gid, &frame).unwrap();
        assert!(bob.has_unsaved_ratchet_advance(), "precondition");
        let manager = Mutex::new(Some(bob));
        let undone = std::cell::Cell::new(false);

        let failed = checkpoint_live_manager_with_change(
            &manager,
            &CKPT_KEY,
            |_| Ok::<(), String>(()),
            |_, ()| undone.set(true),
            |sealed| page_writes(&slot, sealed),
        );
        let Err(CheckpointFailure::Stale(stale)) = failed else {
            panic!("a refusal by the token is its own failure kind: {failed:?}")
        };
        assert_eq!(stale.current, stale.seen + 1);
        assert!(
            undone.get(),
            "the change is undone as for any unwritten checkpoint"
        );
        assert!(
            manager
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .has_unsaved_ratchet_advance(),
            "the export cleared the flag for a file that never received it: raised again"
        );
        assert!(
            live_manager_ahead_of_file(),
            "background writers keep out too"
        );
        assert_eq!(std::fs::read(&slot).unwrap(), b"engine advance");

        // The string form the app reads: the code first.
        let refused =
            checkpoint_live_manager(&manager, &CKPT_KEY, |sealed| page_writes(&slot, sealed))
                .unwrap_err();
        assert!(
            refused.starts_with(&format!("{}:", crate::state::MLS_STATE_STALE)),
            "{refused}"
        );
        // And a failure that is NOT the token keeps its own kind.
        page_rereads();
        let failed = checkpoint_live_manager_with_change(
            &manager,
            &CKPT_KEY,
            |_| Ok::<(), String>(()),
            |_, ()| {},
            |_| Err(SlotWriteError::Failed("disk full".into())),
        );
        assert!(matches!(failed, Err(CheckpointFailure::NotWritten(_))));
        set_live_ahead_of_file(false, "test end");
        std::fs::remove_dir_all(&dir).ok();
    }
}
