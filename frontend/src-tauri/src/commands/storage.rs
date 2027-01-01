//! Storage Tauri commands: persistence, reload, heartbeat, flags.

use crate::concurrency::{
    foreground_checkpoint_lock, mark_foreground_active, mls_bin_write_lock, write_slot_mls_bin,
};
use crate::state::AppState;
use mls_core::MlsManager;
use tauri::Manager;

/// Write an already-encrypted MLS state blob of `user_id` into {app_data_dir}/mls.bin.
/// Accepts the encrypted bytes (as number[] from JS) and writes them verbatim.
/// This is used by the frontend when it already holds an encrypted state and
/// wants to persist it to the native app data directory (avoid WebView eviction).
///
/// **THE WRITE NAMES ITS ACCOUNT, AND LANDS ONLY IN THAT ACCOUNT'S SLOT** (round 3 of the review of
/// #2919): see [`write_account_mls_state`].
#[tauri::command]
pub(crate) fn save_mls_state(
    app: tauri::AppHandle,
    user_id: String,
    data: Vec<u8>,
) -> Result<(), String> {
    log::debug!("[MLS] save_mls_state: {} bytes", data.len());
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    write_account_mls_state(&data_dir, &user_id, &data)
}

/// Why [`write_account_mls_state`] wrote nothing - a TYPE, so no caller reads a sentence.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum AccountStateWriteRefused {
    /// The slot holds a state its owner record does not name as `user_id`'s: another account's, or
    /// one whose owner was never proven. Overwriting it would destroy a state this write cannot
    /// claim.
    NotThisAccountsSlot,
    /// A move of a state between two accounts' places was cut part-way by a previous process and
    /// could not be finished: the slot may hold part of another account's state (round 4 of the
    /// review of #2919 - a backup restored over a cut park).
    MoveUnfinished(String),
    /// The directory, the lock or the file system failed.
    Io(String),
}

impl std::fmt::Display for AccountStateWriteRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotThisAccountsSlot => f.write_str(
                "mls.bin holds a state this account does not own - the write is refused",
            ),
            Self::MoveUnfinished(m) => write!(f, "the write is refused: {m}"),
            Self::Io(e) => f.write_str(e),
        }
    }
}

/// Writes `data` as `user_id`'s `mls.bin` in `data_dir`, ONLY when the slot is that account's: its
/// owner record ([`MLS_STATE_OWNER_FILE`]) names `user_id`, or the slot holds no state at all (a
/// backup restored onto an install with nothing in it). The check and the write are one hold of
/// [`mls_bin_write_lock`], the lock the account switch moves the slot under, so the slot cannot change
/// owner between them.
///
/// Round 4 of the review of #2919: a move a previous process cut part-way is FINISHED first, the way
/// every sign-in finishes it, and one that cannot be finished refuses the write; a slot that could
/// not be examined refuses it too; and a write into an empty slot RECORDS `user_id` as its owner, so
/// the same account's next write is not refused over a state nobody owns.
///
/// **WHY THE ACCOUNT IS CHECKED HERE AND NOT ONLY BY THE CALLER.** The slot belongs to whichever
/// account signed in last. A write from a page still holding the previous account's bytes - a late
/// checkpoint, a restore - would otherwise seal account A's state over account B's, the loss the
/// per-account slot exists to prevent. Refused, nothing is written and the slot is untouched.
pub(crate) fn write_account_mls_state(
    data_dir: &std::path::Path,
    user_id: &str,
    data: &[u8],
) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    // A foreground write proves the foreground is alive: refresh the guard so background engines
    // refrain from writing in parallel (C1/FCM3).
    mark_foreground_active();
    let _guard = mls_bin_write_lock()
        .lock()
        .map_err(|_| "mls_bin write lock poisoned".to_string())?;
    account_state_write_held(data_dir, user_id, data).map_err(|refused| {
        log::error!("[MLS] save_mls_state refused: {refused}");
        refused.to_string()
    })
}

/// [`write_account_mls_state`]'s check and write, the caller holding [`mls_bin_write_lock`].
fn account_state_write_held(
    data_dir: &std::path::Path,
    user_id: &str,
    data: &[u8],
) -> Result<(), AccountStateWriteRefused> {
    if let Some(refusal) =
        crate::commands::mls_account_state::settle_moves_for_slot_write_held(data_dir, user_id)
    {
        log::error!("[MLS] save_mls_state: a cut move could not be finished - {refusal}");
        return Err(AccountStateWriteRefused::MoveUnfinished(refusal));
    }
    let owner = read_mls_state_owner(data_dir).map_err(AccountStateWriteRefused::Io)?;
    let holds_state = crate::commands::mls_account_state::slot_holds_state(data_dir)
        .map_err(AccountStateWriteRefused::Io)?;
    if holds_state && owner.as_deref() != Some(user_id) {
        log::warn!(
            "[MLS] save_mls_state: the slot holds a state owned by {} - not this account's",
            if owner.is_some() {
                "another account"
            } else {
                "no proven account"
            }
        );
        return Err(AccountStateWriteRefused::NotThisAccountsSlot);
    }
    log::debug!(
        "[MLS] save_mls_state: the slot is this account's (holds state: {holds_state}) - writing"
    );
    // THE OWNER FIRST, the order `initialiser_mls` writes them in: a crash in between leaves a record
    // beside the previous (empty) slot, never this account's bytes with no record naming them.
    if owner.as_deref() != Some(user_id) {
        record_mls_state_owner(data_dir, user_id).map_err(AccountStateWriteRefused::Io)?;
    }
    write_slot_mls_bin(&data_dir.join("mls.bin"), data).map_err(AccountStateWriteRefused::Io)
}

/// What a resume reload did, and WHY when it did nothing - a TYPE, because the caller must act
/// differently on each refusal and a `bool` made two of them look identical.
///
/// `LiveAhead` is the one with an obligation: the live manager holds a ratchet advance the file
/// does not, so the caller persists the live state (otherwise the NEXT resume refuses again and a
/// background engine starts from a file that is already behind). The other three owe nothing.
#[derive(serde::Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ReloadOutcome {
    /// `mls.bin` was installed over the live manager.
    Reloaded,
    /// No `mls.bin` yet - nothing to reload.
    NothingOnDisk,
    /// The snapshot would move a live group to a LOWER epoch; the live state is kept.
    EpochRegression,
    /// The live manager sent, burnt or decrypted a frame no checkpoint holds; the live state is
    /// kept and must be persisted.
    LiveAhead,
}

/// C2: reloads `mls.bin` from disk into the in-memory foreground manager, under the global lock,
/// and marks the foreground active. Called on foreground return BEFORE any operation: while in the
/// background a JNI engine (Welcome/send/worker) may have advanced `mls.bin`; without this reload
/// the hot manager is stale and its next persist would OVERWRITE the background advance
/// (lost-update -> SecretReuse + epoch regression). Returns a [`ReloadOutcome`]: installed, or the reason it was not. Callers are mobile-only (no background engine on desktop).
#[tauri::command]
pub(crate) async fn recharger_mls_au_resume(
    user_id: String,
    device_id: String,
    device_key_b64: String,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<ReloadOutcome, String> {
    // Mark active BEFORE reading: any in-flight background write completes (lock) and subsequent
    // ones give up -> the read below picks up the latest background advance.
    mark_foreground_active();
    let manager_state = state.mls_manager.clone();
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let path = data_dir.join("mls.bin");
        // THE MANAGER LOCK IS TAKEN FIRST AND HELD ACROSS THE READ, THE DECRYPT AND THE INSTALL,
        // BECAUSE READ-THEN-INSTALL IS ONE OPERATION AND WAS WRITTEN AS TWO.
        //
        // Until 2026-09-08 the file was read under `mls_bin_write_lock`, that lock was dropped, and
        // the manager lock was taken only to install. `mark_foreground_active()` above was what
        // guarded the gap - and it guards against BACKGROUND JNI engines, which is not who races
        // here. `generer_key_packages_et_persister` is a FOREGROUND command: it holds the manager
        // lock while it mints, and writes `mls.bin` at the end of that same critical section. So a
        // mint that begins after the read and ends before the install is invisible to every guard
        // on this path, and the snapshot installed over it is missing exactly the bundles the mint
        // produced - which the server already holds, because publishing follows the mint.
        //
        // MEASURED ON THE Mi 9T, 2026-09-08 18:02:04-18:02:14, deliberately provoked by resuming
        // during a ten-package mint:
        //
        //   18:02:04.730  thread 15666  generer_key_packages_et_persister start count=10
        //   18:02:08.926  thread 15669  load_or_create ... KeyPackage 2928x   <- read, mid-mint
        //   18:02:09.571  thread 15666  generer ... done state_bytes=10423737 <- mint persists
        //   18:02:09.592  thread 15669  [RESUME] reload DROPS KEY MATERIAL - 11 ... live=2939, loading=2928
        //   18:02:09.599  thread 15669  [RESUME] foreground manager reloaded  <- stale snapshot wins
        //   18:02:14.429                REFUSED to purge 10/50 prekey(s) this session published itself
        //
        // AND THE TWO PATHS TOOK THE TWO LOCKS IN OPPOSITE ORDERS, which is the same defect seen
        // from the other side. The mint is `mls_manager` then `mls_bin_write_lock` (the latter
        // inside `write_mls_state_blob`); this function was `mls_bin_write_lock` then `mls_manager`.
        // It escaped deadlock only by releasing the first before taking the second - and that
        // release IS the window. Taking them in the mint's order removes the inversion and the
        // window in one move: a mint in flight makes this wait and then read the file it wrote, and
        // a reload in flight makes the mint wait and then mint into the manager just installed.
        // There is no interleaving left to reconcile afterwards, which is why this is an ordering
        // change and not a retry.
        //
        // THE COST IS THE DECRYPT, AND IT IS THE POINT. The manager is now unavailable for the
        // ~600 ms a 10 MB `mls.bin` takes to load, where before it was unavailable only for the
        // install. That is not a regression to be minimised: an MLS mutation running against a
        // manager that is about to be replaced is the defect, so excluding it is the fix.
        //
        // AND THE CHECKPOINT ORDER BEFORE BOTH (2026-10-13). A checkpoint now releases the manager
        // once it has exported, and the export clears `has_unsaved_ratchet_advance`: between that
        // export and its write, the live manager says it is not ahead of a file that is still
        // behind it. Waiting for the checkpoint's own lock is what keeps this read after its write
        // (`foreground_checkpoint_lock`, which also fixes the order of the three locks).
        reload_in_checkpoint_order(&manager_state, &path, &user_id, &device_id, &device_key_b64)
    })
    .await
    .map_err(|e| e.to_string())?
    // THE HAND-OFF ENDS ONLY WHEN THE RELOAD ANSWERED: what ran while it held is said by name now. A
    // reload that failed keeps counting, so the retry still names every leak of the absence.
    .inspect(|_| {
        crate::concurrency::end_hand_off("resume reload");
    })
}

/// The resume reload's critical section, in the lock order the comment above sets out: the
/// checkpoint ordering lock, then the manager, then (inside [`reload_into`]) the file lock.
///
/// A function rather than inline so the ORDER is what the tests exercise: taking the manager without
/// the ordering lock first compiles, works whenever no checkpoint is mid-write, and reads a file the
/// in-flight checkpoint is about to replace while the live ratchet flag says nothing is owed.
fn reload_in_checkpoint_order(
    manager_state: &std::sync::Mutex<Option<MlsManager>>,
    path: &std::path::Path,
    user_id: &str,
    device_id: &str,
    device_key_b64: &str,
) -> Result<ReloadOutcome, String> {
    let _ordered = foreground_checkpoint_lock();
    let mut live = manager_state
        .lock()
        .map_err(|_| "Failed to lock state".to_string())?;
    reload_into(&mut live, path, user_id, device_id, device_key_b64)
}

/// Reads `mls.bin`, grades it against the live manager and installs it - all while the caller holds
/// the manager lock, WHICH IS WHAT THE FIRST ARGUMENT IS FOR.
///
/// **THE ORDERING IS IN THE SIGNATURE BECAUSE A COMMENT IS NOT A GUARANTEE.** The defect this
/// function was extracted to close was a read taken outside the manager lock and an install taken
/// inside it, with a foreground mint fitting between the two. Fixing the sequence in place would
/// leave the next caller free to make the same mistake, and the mistake is invisible at the call
/// site: both orders compile and both work whenever nothing interleaves. Taking `&mut Option<MlsManager>`
/// makes the lock a PRECONDITION OF CALLING - the only way to obtain one is to hold the guard - so
/// the read cannot be hoisted out of the critical section without the borrow checker objecting.
///
/// It also makes the logic testable without Tauri: an `Option<MlsManager>` and a path are the whole
/// input, where the command needs an `AppHandle`, a `State` and a runtime.
fn reload_into(
    live: &mut Option<MlsManager>,
    path: &std::path::Path,
    user_id: &str,
    device_id: &str,
    device_key_b64: &str,
) -> Result<ReloadOutcome, String> {
    // A RESUME RELOAD REFRESHES A LIVE MANAGER AND NEVER INSTALLS ONE. With the slot empty - never
    // initialised, or ended by a sign-out or a failed install (`end_native_session`) - installing the
    // file here would bring a manager back without `initialiser_mls`: no cached key, no owner record,
    // and after a sign-out the previous account's state. Refused with the typed code instead.
    if live.is_none() {
        log::warn!(
            "[RESUME] reload refused - no MLS session is installed in this process ({})",
            crate::state::MLS_MANAGER_ABSENT
        );
        return Err(crate::state::manager_absent_error());
    }
    // THE LIVE MANAGER IS ASKED FIRST WHETHER IT IS AHEAD OF THE FILE, before the file is even read.
    //
    // A frame this process sent, burnt or decrypted since the last serialisation moved a ratchet
    // GENERATION inside an epoch, and the newest `mls.bin` does not hold it. `reload_is_monotonic`
    // below grades epochs and accepts that snapshot, which installs a secret tree behind the live
    // one: measured on the Mi 9T 2026-09-08 09:53:16, generations 45 and 46 - already read - were
    // derived AGAIN 112 ms after the reload and the engine accepted them. A frame read twice is a
    // frame dropped once (the second read overwrites the first), and the next send re-issues a
    // generation the peers consumed.
    //
    // THE ANSWER IS READ HERE, UNDER THE MANAGER LOCK THE CALLER HOLDS, because that is the only
    // place a message arriving between "check" and "swap" cannot exist. The check this replaces
    // lived in the WebView and counted SENDS only: a receive moved nothing it could see, and a
    // frame decrypted after it ran was still overwritten. The reload is REFUSED rather than merged
    // (the background advance it exists to rescue is lost to a persist of the live state, as it
    // already was for a send): the caller persists the live state, which closes the gap for good.
    if live
        .as_ref()
        .is_some_and(MlsManager::has_unsaved_ratchet_advance)
    {
        log::warn!(
            "[RESUME] reload REFUSED - the live manager holds a ratchet advance (a send or a decrypted frame) that no checkpoint has captured; installing mls.bin would put the secret tree BACK. The caller must persist the live state."
        );
        if let Some(current) = live.as_ref() {
            // A file that does not open under the session key is TYPED back (`MLS_RELOAD_UNREADABLE`),
            // exactly as the epoch-regression path types it below: no retry changes the key, so the
            // WebView reopens the session at the PIN gate instead of refusing and reloading for ever.
            report_what_keeping_the_live_state_loses(
                current,
                path,
                user_id,
                device_id,
                device_key_b64,
            )?;
        }
        return Ok(ReloadOutcome::LiveAhead);
    }
    // Read the file UNDER the write lock too (never read while a JNI engine writes). Released
    // before the decrypt; the manager lock above is what now spans the whole operation.
    //
    // THE GENERATION IS READ IN THE SAME HOLD AS THE BYTES: it is the token the live manager will
    // descend from once it has graded this file (installed it, or kept itself over it), and the
    // foreground checkpoint's compare-and-swap refuses a write over any other
    // ([`crate::concurrency::write_foreground_checkpoint_held`]). A background write landing after
    // this read moves the slot past it, and the next checkpoint is refused instead of erasing it.
    let (bytes, read_generation) = {
        let _guard = mls_bin_write_lock()
            .lock()
            .map_err(|_| "mls_bin write lock poisoned".to_string())?;
        let generation = crate::concurrency::slot_generation_held();
        match std::fs::read(path) {
            Ok(b) => (Some(b), generation),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (None, generation),
            Err(e) => return Err(format!("read mls.bin: {e}")),
        }
    };
    let Some(bytes) = bytes else {
        // No file: there is nothing to have missed, and the live state's first write creates it.
        crate::concurrency::foreground_adopts_slot_generation(
            read_generation,
            "the resume reload found no mls.bin",
        );
        log::debug!("[RESUME] mls.bin absent - nothing to reload (C2)");
        return Ok(ReloadOutcome::NothingOnDisk);
    };
    // A KEY THAT DOES NOT OPEN THE FILE IS TYPED, because no retry changes it: the WebView reopens
    // the session at the PIN gate instead of retrying the reload on every touch.
    let unreadable = crate::state::MLS_RELOAD_UNREADABLE;
    let key = mls_core::crypto::decode_base64_to_32_bytes(device_key_b64)
        .map_err(|e| format!("{unreadable}: invalid device_key_b64: {e}"))?;
    let candidate = MlsManager::load_with_key(user_id, device_id, Some(bytes), &key)
        .map_err(|e| format!("{unreadable}: reload mls.bin: {e}"))?;
    // Epoch-monotonic reload guard (C2): a snapshot must never regress a live group's epoch.
    // If the live manager already holds a group at a higher epoch than the reloaded candidate
    // (e.g. a stale mls.bin), keep the live state rather than clobber it. [[C2]]
    if let Some(current) = live.as_ref() {
        if !current.reload_is_monotonic(&candidate) {
            log::warn!(
                "[RESUME] reload refused - mls.bin would regress a live group epoch, keeping live state (C2)"
            );
            report_what_a_live_persist_erases(current, &candidate);
            if let Some(dir) = path.parent() {
                report_background_stages(dir, current);
            }
            // The file was read and graded, and the live state is kept over it: the next checkpoint
            // may replace it, knowing what it erases (reported above).
            crate::concurrency::foreground_adopts_over_unread_writes(
                read_generation,
                "the resume reload graded mls.bin and kept the live state over it (epoch regression)",
                &current.get_known_groups(),
            );
            return Ok(ReloadOutcome::EpochRegression);
        }
        // THE GUARD ABOVE GRADES ON GROUP EPOCHS, AND KEY MATERIAL IS NOT A GROUP EPOCH.
        //
        // A snapshot written before a prekey mint holds every group at the same epoch, so it
        // passes `reload_is_monotonic` unchanged and installs a keystore missing the fifty
        // bundles this device published seconds earlier. `key_package_a_clef_privee` then
        // answers `false` about the device's own fresh mints, and that is precisely the
        // observation `reconcilePublishedKeyPackages` reads as "the server holds an orphan"
        // before purging the pool - the loop in `docs/wiki/backlog.md` whose cause is open.
        //
        // IT ACCUSES AND DOES NOT REFUSE, AND THE REASON IS THE WHOLE POINT. Refusing would
        // keep the live manager, and this reload exists to pick up what a background JNI engine
        // advanced while the app was away. That advance is often a RATCHET GENERATION rather
        // than an epoch - a decrypted application message moves no epoch at all - so a refusal
        // grading on key packages would silently drop exactly the background work the reload
        // was written to rescue, trading a known defect for an unmeasured one.
        //
        // So the loss is NAMED rather than prevented: a correct mechanism with no report is
        // found by hand, a day late, and this line is what turns the open cause into a reading
        // instead of an inference.
        //
        // AND IT COMPARED CARDINALITIES UNTIL 2026-09-08, WHICH IS NOT THE QUESTION. `cand <
        // live` accuses a candidate holding FEWER bundles and waves through one holding the same
        // number - so a reload that drops six and a mint that adds six is invisible to the very
        // detector written for it. That is not hypothetical: measured on the Mi 9T that day,
        // `reconcilePublishedKeyPackages` printed `REFUSED to purge 6/50 prekey(s) this session
        // published itself` on two consecutive reconnections - six of the device's own mints
        // unbacked by the installed keystore - and this line did not print once. The downstream
        // symptom was visible and its cause was silent, which is exactly the shape that had the
        // backlog entry calling candidate 2 unobserved for two days.
        //
        // A COLUMN IS ONLY EVIDENCE FOR THE QUESTION IT WAS WRITTEN TO ANSWER: "how many" cannot
        // answer "which ones". The comparison is now a SET DIFFERENCE over the storage keys, so
        // what is reported is the bundles the live manager holds and the candidate does not -
        // a substitution included - and the two cardinalities go in the line beside it, because
        // `lost=6 live=50 loading=50` and `lost=6 live=50 loading=44` are different accidents.
        match (current.key_package_keys(), candidate.key_package_keys()) {
            (Ok(live), Ok(cand)) => {
                let lost = live.difference(&cand).count();
                if lost > 0 {
                    log::error!(
                        "[RESUME] reload DROPS KEY MATERIAL - {} key package bundle(s) the live                              keystore holds are ABSENT from the mls.bin being loaded (live={},                              loading={}; equal totals mean a SUBSTITUTION, not a shrink). Every group is                              at or ahead of its live epoch, so the epoch guard cannot see this. The lost                              bundles are packages this device may have PUBLISHED, and the reconciliation                              will read them back as server orphans and purge the pool (see backlog: the                              prekey purge loop). Accepted anyway - see the comment above for why refusing                              would be worse.",
                        lost,
                        live.len(),
                        cand.len()
                    );
                }
            }
            (Err(e), _) | (_, Err(e)) => log::warn!(
                "[RESUME] key material could not be enumerated across this reload ({e}) - the                      epoch guard still held, but nothing checked whether key packages were dropped."
            ),
        }
    }
    if let Some(dir) = path.parent() {
        report_background_stages(dir, &candidate);
    }
    // THE APP'S LEDGERS STAY THE LIVE ONES (`mls_core::app_ledgers`): the file holds them as the last
    // write left them, and the app may have staged newer ones into the live manager since. Sound
    // only because both guards above held - the file is at or ahead of every live ratchet.
    let mut candidate = candidate;
    if let Some(current) = live.as_ref() {
        candidate.adopt_app_ledgers(current);
    }
    *live = Some(candidate);
    crate::concurrency::foreground_adopts_slot_generation(
        read_generation,
        "the resume reload installed mls.bin",
    );
    crate::concurrency::set_live_ahead_of_file(false, "the resume reload installed the file");
    log::debug!("[RESUME] foreground manager reloaded from mls.bin (C2)");
    Ok(ReloadOutcome::Reloaded)
}

/// Foreground heartbeat: refreshes the guard while the WebView is visible AND a foreground manager
/// is loaded (`heartbeat_foreground_guard`: at the PIN gate there is nothing to protect). As long as
/// it stays fresh, background JNI engines give up their `mls.bin` writes (C1/FCM3).
#[tauri::command]
pub(crate) fn mls_foreground_heartbeat() {
    crate::concurrency::heartbeat_foreground_guard();
}

/// Releases the foreground guard (moving to the background): immediately allows JNI engines to
/// write `mls.bin`. The guard would expire anyway after FOREGROUND_GRACE_MS; this speeds up the
/// clean case (`hidden` event received) so background delivery is not delayed.
#[tauri::command(async)]
pub(crate) fn pause_mls_foreground(state: tauri::State<'_, AppState>) {
    // The flag is copied from the manager's own fact before the guard drops, so a checkpoint that
    // failed before its export still keeps the background writers out.
    crate::concurrency::release_foreground_over(&state.mls_manager);
    // The leave's order is export, THEN this: from here a foreground command that advances state is
    // a leak (`note_foreground_advance`), named at the resume reload.
    #[cfg(any(target_os = "android", target_os = "ios"))]
    crate::concurrency::mark_handed_off();
}

/// The memo of background Welcomes the server refused as stale, keyed by the digest of `mls.bin`
/// (`mobile/background.rs`). It describes `mls.bin`, so it leaves with it.
pub(crate) const STALE_WELCOME_LEDGER_FILE: &str = "welcome_request_stale.json";

/// A push key-group join's staged post-join state beside `mls.bin` (`mobile/key_group_join.rs`). It
/// holds that state's epoch secrets, so it leaves with `mls.bin`. Named here, not in the module that
/// writes it, because that module is not compiled on desktop and this sweep is.
pub(crate) const STAGED_KEY_GROUP_JOIN_FILE: &str = "mls.bin.keygroup-join";

/// The ledger of key-group joins the push service attempted (`mobile/key_group_join.rs`). Its
/// `joined` entries name groups installed in THIS `mls.bin`, which the next start writes into the
/// registry - so it leaves with `mls.bin`, or the next account to sign in would adopt them.
pub(crate) const KEY_GROUP_PUSH_JOIN_LEDGER_FILE: &str = "key_group_push_joins.json";

/// The background Welcome stages written into `mls.bin` and not yet settled by the engine that wrote
/// them (`mobile/background.rs`): `{groupId: {"baseEpoch"}}`. The foreground's next load reports
/// each against the state it then holds ([`report_background_stages`]), so a stage left to the
/// foreground is either seen settled or seen GONE - never silently lost. It describes `mls.bin`, so it
/// leaves with it.
pub(crate) const BACKGROUND_STAGES_FILE: &str = "background_stages.json";

/// The groups a background Welcome JOINED into `mls.bin` while the app was shut
/// (`mobile/background.rs`, `note_background_join`): `{groupId: true}`. The app takes and clears it
/// once per start (`take_background_joins`), so a conversation joined with no page running is owed
/// its register like one joined by the page (`registerOwed.ts`). It describes `mls.bin`, so it
/// leaves with it.
pub(crate) const BACKGROUND_JOINS_FILE: &str = "background_joins.json";

/// Runs `edit` on the JSON-object ledger `file_name` beside `mls.bin`, under the process-wide
/// `mls.bin` write lock (every FCM thread shares that process), writing it back by rename when
/// `edit` says it changed. An absent or unparsable ledger reads as empty, and the unparsable one is
/// said. The caller must NOT hold the write lock.
pub(crate) fn with_json_ledger<R>(
    data_dir: &std::path::Path,
    file_name: &str,
    edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> (R, bool),
) -> Result<R, String> {
    let _guard = mls_bin_write_lock()
        .lock()
        .map_err(|_| "mls_bin write lock poisoned".to_string())?;
    edit_json_ledger_held(data_dir, file_name, edit)
}

/// [`with_json_ledger`] for a caller that ALREADY HOLDS [`mls_bin_write_lock`] - the background
/// Welcome, which notes its stage under the same hold as the `mls.bin` write that stages it.
pub(crate) fn edit_json_ledger_held<R>(
    data_dir: &std::path::Path,
    file_name: &str,
    edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> (R, bool),
) -> Result<R, String> {
    let path = data_dir.join(file_name);
    let mut map = match std::fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(serde_json::Value::Object(m)) => m,
            _ => {
                log::warn!("[MLS] ledger {file_name} unparsable - read as empty");
                serde_json::Map::new()
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Map::new(),
        Err(e) => return Err(format!("read {file_name}: {e}")),
    };
    let (result, changed) = edit(&mut map);
    if changed {
        let tmp = data_dir.join(format!("{file_name}.tmp"));
        std::fs::write(&tmp, serde_json::Value::Object(map).to_string())
            .map_err(|e| format!("write {file_name}: {e}"))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("rename {file_name}: {e}"))?;
    }
    Ok(result)
}

/// What [`report_background_stages`] found, one count per verdict.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StagesReport {
    pub found: usize,
    pub merged: usize,
    pub absent: usize,
}

/// Reports every background Welcome stage the ledger names against `held`, the state this
/// foreground now keeps, and forgets them: FOUND (its staged commit and record are there - the
/// foreground settles it by resubmission), ALREADY MERGED (the group is past its base), or ABSENT
/// (said at ERROR: an Add the server may hold is not on this device, and the replay recovers it).
/// Returns what was reported.
pub(crate) fn report_background_stages(
    data_dir: &std::path::Path,
    held: &MlsManager,
) -> StagesReport {
    stages_reported(with_json_ledger(data_dir, BACKGROUND_STAGES_FILE, |map| {
        report_stages_in(map, held)
    }))
}

/// [`report_background_stages`] for a caller that ALREADY HOLDS [`mls_bin_write_lock`] - the sign-in's
/// install, which reports them in the same hold as its claim check, so a sign-in whose session ended
/// while it loaded never clears the next account's ledger (round 4 of the review of #2919).
pub(crate) fn report_background_stages_held(
    data_dir: &std::path::Path,
    held: &MlsManager,
) -> StagesReport {
    stages_reported(edit_json_ledger_held(
        data_dir,
        BACKGROUND_STAGES_FILE,
        |map| report_stages_in(map, held),
    ))
}

/// The report of a stage ledger that could not be read: nothing, accused.
fn stages_reported(reported: Result<StagesReport, String>) -> StagesReport {
    reported.unwrap_or_else(|e| {
        log::error!("[MLS] background stage ledger unreadable ({e}) - its stages are not reported");
        StagesReport::default()
    })
}

/// [`report_background_stages`]'s verdicts on the ledger `map`, which it empties.
fn report_stages_in(
    map: &mut serde_json::Map<String, serde_json::Value>,
    held: &MlsManager,
) -> (StagesReport, bool) {
    use mls_core::pending_submission::PendingSubmissionRead;
    {
        let mut report = StagesReport::default();
        if map.is_empty() {
            return (report, false);
        }
        for (group_id, entry) in map.iter() {
            let short: String = group_id.chars().take(8).collect();
            let base = entry.get("baseEpoch").and_then(serde_json::Value::as_u64);
            let found = matches!(
                held.pending_submission(group_id),
                PendingSubmissionRead::Recorded(ref r) if Some(r.base_epoch) == base
            );
            if found {
                report.found += 1;
                log::info!(
                    "[MLS] background stage of group={short} (base {base:?}) found in the loaded state - settled by resubmission"
                );
                continue;
            }
            match (held.get_epoch(group_id), base) {
                (Ok(epoch), Some(b)) if epoch > b => {
                    report.merged += 1;
                    log::info!(
                        "[MLS] background stage of group={short} (base {b}) already merged (epoch {epoch})"
                    );
                }
                (epoch, _) => {
                    report.absent += 1;
                    log::error!(
                        "[MLS] background stage of group={short} (base {base:?}) is ABSENT from the state this foreground keeps (epoch {:?}) - an Add the server may hold is not on this device; the replay recovers it",
                        epoch.ok()
                    );
                }
            }
        }
        map.clear();
        (report, true)
    }
}

/// What persisting `live` over the file `candidate` was read from ERASES, said at ERROR before the
/// persist: the groups whose file copy holds a staged commit the live one does not, and the groups
/// the file holds at a later epoch (or holds and the live one does not). Counts and group prefixes
/// only. Returns the two counts.
pub(crate) fn report_what_a_live_persist_erases(
    live: &MlsManager,
    candidate: &MlsManager,
) -> (usize, usize) {
    let short = |g: &String| g.chars().take(8).collect::<String>();
    let mut staged = Vec::new();
    let mut later = Vec::new();
    for group_id in candidate.get_known_groups() {
        if matches!(candidate.has_pending_commit(&group_id), Ok(true))
            && !matches!(live.has_pending_commit(&group_id), Ok(true))
        {
            staged.push(short(&group_id));
        }
        match (candidate.get_epoch(&group_id), live.get_epoch(&group_id)) {
            (Ok(file), Ok(kept)) if file > kept => later.push(short(&group_id)),
            (Ok(_), Err(_)) => later.push(short(&group_id)),
            _ => {}
        }
    }
    if !staged.is_empty() || !later.is_empty() {
        log::error!(
            "[RESUME] persisting the live state ERASES what mls.bin holds beyond it: {} staged commit(s) {:?}, {} group(s) at a later epoch {:?}",
            staged.len(),
            staged,
            later.len(),
            later
        );
    }
    (staged.len(), later.len())
}

/// The reports a refused reload owes before the live state is persisted over `path`: what the file
/// holds beyond the live state ([`report_what_a_live_persist_erases`]), and the background stages
/// the live state does not hold ([`report_background_stages`]). It reads and decrypts the file,
/// which only a refused reload pays. A failure to read is said, and nothing else is affected.
///
/// **THE FILE IS READ WHETHER OR NOT A STAGE IS NOTED.** The stages ledger names only the background
/// Welcome's stages; other background writers - a Welcome received in the background joining a new
/// group (`process_welcome_background_with_key`) - write `mls.bin` with no stage noted (that join is
/// noted only for the app's register ask, `BACKGROUND_JOINS_FILE`), and the persist erases them just
/// the same. Returns the counts of [`report_what_a_live_persist_erases`], `None` when there is no
/// file or it could not be read (said, and the checkpoint stays refused until a reload reads it), and
/// `Err(MLS_RELOAD_UNREADABLE: ...)` when the key does not decode or the file does not open under it:
/// no retry changes that, so the caller types it back to the WebView like the epoch-regression path.
fn report_what_keeping_the_live_state_loses(
    current: &MlsManager,
    path: &std::path::Path,
    user_id: &str,
    device_id: &str,
    device_key_b64: &str,
) -> Result<Option<(usize, usize)>, String> {
    let (bytes, generation) = {
        let Ok(_guard) = mls_bin_write_lock().lock() else {
            log::error!(
                "[RESUME] mls_bin write lock poisoned - what the persist erases is not reported"
            );
            return Ok(None);
        };
        let generation = crate::concurrency::slot_generation_held();
        match std::fs::read(path) {
            Ok(b) => (b, generation),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                // NO FILE: nothing on disk to erase, whatever the generation (the same answer as the
                // reload's `NothingOnDisk`, which adopts plainly too), and the live state's first
                // write creates it.
                crate::concurrency::foreground_adopts_slot_generation(
                    generation,
                    "the refused resume reload found no mls.bin (live-ahead)",
                );
                return Ok(None);
            }
            Err(e) => {
                log::error!(
                    "[RESUME] mls.bin unreadable ({e}) - what the persist erases is not reported"
                );
                return Ok(None);
            }
        }
    };
    let unreadable = crate::state::MLS_RELOAD_UNREADABLE;
    let candidate = mls_core::crypto::decode_base64_to_32_bytes(device_key_b64)
        .map_err(|e| format!("{unreadable}: invalid device_key_b64: {e}"))
        .and_then(|key| {
            MlsManager::load_with_key(user_id, device_id, Some(bytes), &key)
                .map_err(|e| format!("{unreadable}: reload mls.bin: {e}"))
        });
    let erased = match candidate {
        Ok(candidate) => {
            // THE FILE HAS NOW BEEN READ AND OPENED: the live state that is persisted over it is
            // persisted knowing what it erases, which is all a compare-and-swap can ask of a state
            // that cannot be merged into the file's (a per-group reconcile is a heal, refused by
            // WP-CHECKPOINT-CAS). A read or a decrypt that FAILED adopts nothing: the checkpoint is
            // then refused and the next reload reads again. The generation is the one read WITH the
            // bytes, and a file that moved since the manager last read it is said at ERROR.
            crate::concurrency::foreground_adopts_over_unread_writes(
                generation,
                "the refused resume reload read and opened mls.bin (live-ahead)",
                &current.get_known_groups(),
            );
            Some(report_what_a_live_persist_erases(current, &candidate))
        }
        Err(e) => {
            log::error!(
                "[RESUME] mls.bin does not open under the session key ({e}) - nothing is adopted, and the failure is typed back so the session reopens at the PIN gate"
            );
            return Err(e);
        }
    };
    if let Some(dir) = path.parent() {
        report_background_stages(dir, current);
    }
    Ok(erased)
}

/// Removes `mls.bin`, its owner record ([`MLS_STATE_OWNER_FILE`] - an owner left beside no state would
/// name an account this install no longer holds anything of), and the ledgers and push-join files
/// built from it - no epoch secret outlives the state it belongs to.
///
/// **THE CALLER HOLDS [`mls_bin_write_lock`]**, and the one caller is the teardown
/// ([`crate::concurrency::end_native_session`]), which empties the live manager in the SAME hold: a
/// command waiting on the manager then finds `None`, never the previous account's manager over no file.
pub(crate) fn remove_mls_state_held(data_dir: &std::path::Path) -> Result<(), String> {
    log::debug!("[MLS] removing mls.bin and what was built from it");
    // `mls.bin` GOES AFTER WHAT WAS BUILT FROM IT: the staged join and the ledgers describe it, so a
    // sweep that fails part-way leaves the state intact and the next reset finishes the job - never
    // staged epoch secrets, or a memo about a digest, beside no state...
    // ...and the owner record AFTER it: a failed removal of `mls.bin` leaves the state with the
    // record naming whose it is, never a state nobody is named for.
    // UNDER THE `mls.bin` WRITE LOCK (the caller's): a background Welcome writes its stage and notes
    // it under one hold of that lock, so the sweep removes both or neither - never a ledger it
    // re-creates after.
    for name in mls_state_file_names() {
        let path = data_dir.join(&name);
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("remove {name}: {e}"))?;
        }
    }
    Ok(())
}

/// The files that make up ONE account's MLS state at the top of `{app_data_dir}`: `mls.bin`, its owner
/// record ([`MLS_STATE_OWNER_FILE`]), and the ledgers and push-join files built from it, with the
/// temporaries an interrupted write of each leaves.
///
/// **ONE LIST FOR THE TWO THINGS DONE TO A STATE AS A WHOLE**: the reset removes it
/// ([`remove_mls_state_held`]) and an account switch parks it aside under its owner
/// (`mls_account_state.rs`). Two copies would drift, and a file one of them forgets is a ledger left
/// describing the next account's state.
///
/// **THE ORDER IS LOAD-BEARING**: what was built from `mls.bin` first, then `mls.bin`, then its owner
/// record LAST - a removal or a move cut part-way leaves the state WITH the record naming whose it
/// is, never staged epoch secrets beside no state, nor a state nobody is named for.
pub(crate) fn mls_state_file_names() -> Vec<String> {
    let mut names = Vec::with_capacity(14);
    for built_from_it in [
        STALE_WELCOME_LEDGER_FILE,
        STAGED_KEY_GROUP_JOIN_FILE,
        KEY_GROUP_PUSH_JOIN_LEDGER_FILE,
        BACKGROUND_STAGES_FILE,
        BACKGROUND_JOINS_FILE,
    ] {
        names.push(built_from_it.to_string());
        names.push(format!("{built_from_it}.tmp"));
    }
    // The temporary an interrupted `write_mls_bin_atomically` leaves (review of #2919): a copy of
    // the account's state, which must neither outlive a reset nor stay behind in the next account's
    // slot.
    names.push("mls.bin.tmp".to_string());
    names.push("mls.bin".to_string());
    names.push(MLS_STATE_OWNER_FILE.to_string());
    names.push(format!("{MLS_STATE_OWNER_FILE}.tmp"));
    names
}

/// The file beside `mls.bin` naming the account whose state it is.
///
/// **`mls.bin` IS ONE FILE PER INSTALL, AND NOTHING IN IT SAYS WHOSE IT IS WITHOUT OPENING IT.** When
/// account B signs in on a phone that holds account A's state, B's key cannot open A's blob, and the
/// gate used to read that exactly like a PIN rotated elsewhere or a damaged state - and offered the
/// reset, which deletes A's state. With this record the gate can say "another account's messages are
/// here" and withhold the reset (`TauriMlsService._initImpl`, `device_holds_other_account`).
///
/// Written by [`record_mls_state_owner`] in two places only: when `initialiser_mls` installs a state
/// it LOADED or created for that account - the credential check in `load_or_create` is what proves
/// the state is that account's - and when `save_mls_state` writes an account's own bytes into a slot
/// that held NO state (a backup restore; round 4 of the review of #2919), where there is no other
/// account's state for the record to misattribute.
pub(crate) const MLS_STATE_OWNER_FILE: &str = "mls.owner";

/// Records `user_id` as the owner of `mls.bin` ([`MLS_STATE_OWNER_FILE`]). Atomic (tmp + rename), so a
/// reader sees the old owner or the new one, never a torn name. Skipped when it already says so.
///
/// Takes no lock: its two callers, the sign-in's install and `save_mls_state`, call it inside their
/// own hold of [`mls_bin_write_lock`].
pub(crate) fn record_mls_state_owner(
    data_dir: &std::path::Path,
    user_id: &str,
) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let path = data_dir.join(MLS_STATE_OWNER_FILE);
    if std::fs::read_to_string(&path).ok().as_deref() == Some(user_id) {
        return Ok(());
    }
    let tmp = data_dir.join(format!("{MLS_STATE_OWNER_FILE}.tmp"));
    std::fs::write(&tmp, user_id).map_err(|e| format!("write {MLS_STATE_OWNER_FILE}.tmp: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("rename {MLS_STATE_OWNER_FILE}: {e}"))?;
    log::info!("[MLS] mls.bin owner recorded");
    Ok(())
}

/// The account `mls.bin` was last opened for ([`MLS_STATE_OWNER_FILE`]), `None` when nothing was
/// ever recorded - an install whose state predates the record, or a first install. `None` is
/// ABSENCE OF PROOF and the frontend treats it so: it never claims the state is another account's.
/// A record that exists and could not be READ rejects (round 5 of the review of #2919): read as `None`,
/// another account's state looked unproven, and the gate offered the reset that deletes it.
#[tauri::command]
pub(crate) fn mls_state_owner(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    read_mls_state_owner(&data_dir)
}

/// [`mls_state_owner`] minus the `AppHandle`, testable on a real directory. Three answers, like
/// [`state_file_absent`]: an owner, no record (`Ok(None)`: absent, or an empty file - the trace of a
/// write cut short), and a record that could not be read (`Err`), which every caller REFUSES on.
pub(crate) fn read_mls_state_owner(data_dir: &std::path::Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(data_dir.join(MLS_STATE_OWNER_FILE)) {
        Ok(owner) if !owner.is_empty() => Ok(Some(owner)),
        Ok(_) => {
            log::warn!("[MLS] {MLS_STATE_OWNER_FILE} is empty - read as no owner recorded");
            Ok(None)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => {
            log::error!(
                "[MLS] read {MLS_STATE_OWNER_FILE}: {e} - whose state this is is NOT known"
            );
            Err(format!("read {MLS_STATE_OWNER_FILE}: {e}"))
        }
    }
}

/// The path of `user_id`'s `mls.bin` on this install, `None` when the account has none here
/// ([`crate::commands::mls_account_state::account_state_file`]); `Err` when the data directory or the
/// parked states could not be read.
///
/// **EVERY QUERY ABOUT "THE SAVED STATE" TAKES ITS ACCOUNT** (owner, 2026-11-02): an install keeps
/// one state per account, so "is there a state" without a subject answered for whichever account
/// used the install last - and a fresh start decided on that answer sealed a new state over it.
fn account_state_path(
    app: &tauri::AppHandle,
    user_id: &str,
) -> Result<Option<std::path::PathBuf>, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir: {e}"))?;
    crate::commands::mls_account_state::account_state_file(&data_dir, user_id)
}

/// Reads `user_id`'s `mls.bin` and returns its encrypted contents, `None` when the account has none
/// on this install.
///
/// THE LOGIN NEVER CALLS THIS, and the reason is a measurement: `initialiser_mls` reads the file
/// itself. Until 2026-09-15 the FRONTEND read the bytes through this command and handed them straight
/// back - 8 MB across the IPC bridge twice, as a JSON array of per-byte numbers. Measured on a
/// Pixel 6a: 29 074 883 characters of JSON per crossing, 908 ms of main thread warm, and a 2 731 ms
/// block on a cold launch that the fingerprint prompt waited out.
///
/// STILL NEEDED, AND BY EXACTLY ONE FLOW: old-PIN recovery hands the blob to `openLocalStateWithKey`,
/// which re-seals it in the frontend. Nothing that only wants to know whether a state exists calls
/// it - that is what [`mls_state_size`] answers.
///
/// A STATE THAT CANNOT BE LOCATED OR READ IS A REFUSAL, NEVER "NONE" (round 11 of the review of
/// #2919): an unsettled PIN reset or an unfinished move arrives TYPED (`StateLoadRefusal`, as
/// [`mls_state_size`] answers it), so recovery shows the gate that names it rather than "no local
/// state to recover".
#[tauri::command]
pub(crate) fn load_mls_state(
    app: tauri::AppHandle,
    user_id: String,
) -> Result<Option<Vec<u8>>, mls_core::StateLoadRefusal> {
    log::debug!("[MLS] load_mls_state for the signing-in account");
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| mls_core::StateLoadRefusal::from(format!("app_data_dir: {e}")))?;
    let located = crate::commands::mls_account_state::account_state_file_typed(&data_dir, &user_id);
    let path = match located {
        Ok(Some(path)) => path,
        Ok(None) => return Ok(None),
        Err(refusal) => {
            refusal.log("load_mls_state: the account's state is not read");
            return Err(refusal.into());
        }
    };
    match std::fs::read(&path) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => {
            log::error!("[MLS] load_mls_state: mls.bin could not be read: {e}");
            Err(mls_core::StateLoadRefusal::from(format!(
                "read mls.bin: {e}"
            )))
        }
    }
}

/// Whether `mls.bin` at `path` is PROVABLY absent: `Ok(true)` when the file does not exist or is
/// empty, `Ok(false)` when it holds bytes, `Err` when the filesystem could not say.
///
/// THE ALLOWLIST OF A DESTRUCTIVE DECISION. A device whose id survived but whose state did not
/// re-enrols under a new id and retires the old one; only a state KNOWN to be gone may start that.
/// [`mls_state_size`] answers 0 on an unreadable directory too, which is right for "is there
/// something to load" and wrong for this, so the error stays an error here.
pub(crate) fn state_file_absent(path: &std::path::Path) -> Result<bool, String> {
    match std::fs::metadata(path) {
        Ok(m) => Ok(m.len() == 0),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(format!("stat mls.bin: {e}")),
    }
}

/// The frontend's view of [`state_file_absent`] for `user_id`'s `mls.bin` on this install. An
/// account with no state here is provably absent; a parked state that could not be located is an
/// `Err`, never a "gone" that would start a re-enrolment.
#[tauri::command]
pub(crate) fn mls_state_absent(app: tauri::AppHandle, user_id: String) -> Result<bool, String> {
    let absent = match account_state_path(&app, &user_id)? {
        Some(path) => state_file_absent(&path),
        None => Ok(true),
    };
    log::debug!("[MLS] the account's mls.bin provably absent: {absent:?}");
    absent
}

/// The SIZE of `user_id`'s `mls.bin` on this install, 0 when it has none.
///
/// "Is there a saved state" is a question three call sites asked by loading the whole file: the
/// login path, which then handed the bytes straight back to Rust, and two that only tested them
/// for truthiness. It is one `metadata()` syscall, and a number that crosses the bridge as a
/// number.
///
/// **AN ANSWER NOBODY HAS IS AN ERROR, NEVER A 0** (round 4 of the review of #2919): a state that
/// could not be located or examined rejects, because a 0 is "no state" and a login that believed it
/// would start fresh. The size is read under [`mls_bin_write_lock`], in the same hold that located the
/// file, so a switch cannot move it between the two.
#[tauri::command]
///
/// It rejects like `initialiser_mls`, with a `{ code, message }` (round 5): an unfinished move of
/// this account's own state is `SLOT_MOVE_UNFINISHED`, so the login - which asks this FIRST - reaches
/// the same typed gate the sign-in would have.
pub(crate) fn mls_state_size(
    app: tauri::AppHandle,
    user_id: String,
) -> Result<u64, mls_core::StateLoadRefusal> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| mls_core::StateLoadRefusal::from(format!("app_data_dir: {e}")))?;
    let size = crate::commands::mls_account_state::account_state_size(&data_dir, &user_id);
    match &size {
        Ok(n) => log::debug!("[MLS] mls_state_size: {n} bytes"),
        Err(refusal) => refusal.log("mls_state_size: the account's state is not measured"),
    }
    size.map_err(mls_core::StateLoadRefusal::from)
}

/// Entries at the top of `{app_data_dir}` that this must NOT empty wholesale, for one of three
/// reasons: they belong to a framework, Canari only owns part of what is inside (`files` and
/// `shared_prefs`, both emptied selectively below - and a first draft of this constant omitted
/// those two, which deleted Firebase's installation id and left both prefix lists dead code), or the
/// entry is an order a reset would move backwards (`share_epoch`).
///
/// Everything else at that level is deleted, so the default for a file added tomorrow is ERASED.
/// The filter this replaced kept only `*.db`, which is why a device revoked on 2026-08-28 was
/// measured still holding `graine_seeds.json` - the seeds the background service decrypts push
/// payloads with - plus `channel_keys.json`, `push_context.json`, `fcm_token.txt` and
/// `session-meta.json`. None of them carries the one extension the filter could see, and every
/// one of them was added AFTER it: a wipe whose default is SURVIVE is wrong the day the next file
/// lands, and nothing tells you.
///
/// `app_webview` is the store the RUNNING WebView reads out of and `no_backup` holds
/// WorkManager's live database. Deleting either from under its owner is the process-killing
/// mistake that already cost this wipe every step after its first; they are cleared through
/// their own APIs instead - the WebView stores by `deviceReset.ts`, measured empty the same day.
const KEPT_AT_TOP_LEVEL: &[&str] = &[
    "app_textures",
    "app_webview",
    "cache",
    "code_cache",
    "databases",
    "lib",
    "no_backup",
    // The sign-out's two push marks (`push_registration.rs`). A revoked device is wiped right after
    // its sign-out wrote them, and the wipe must not undo the sign-out: without them the deletion
    // of the OS push token is no longer owed, and a push that still arrives is no longer dropped.
    crate::commands::push_registration::SIGNED_OUT_FILE,
    crate::commands::push_registration::DELETION_OWED_FILE,
    // And the notifications' erase it owes: the wipe empties the app's files, never what the system
    // holds as shortcuts and donated interactions.
    crate::commands::push_registration::NOTIFICATION_ERASE_OWED_FILE,
    // Shared with Firebase - emptied by prefix, not wholesale.
    "files",
    "shared_prefs",
    // The share EPOCH is an ORDER that never moves back (`commands/handoff.rs`): reset to 0 here, a
    // share captured before the wipe - on iOS, stamped from the App Group copy this wipe never
    // reaches - would read as NEWER than the current session and be offered to the next account.
    // It names no account and holds no secret.
    "share_epoch",
];

/// Names inside `{app_data_dir}/files`, a directory Canari SHARES with Firebase, that are ours.
/// `avatar_<hash>.jpg` is written by `CanariFirebaseMessagingService` so a notification can show
/// a face: cached photographs of real people, which is exactly what a revocation must not leave.
const OUR_FILES_PREFIXES: &[&str] = &["avatar_"];

/// Names inside `{app_data_dir}/shared_prefs` that are ours. `keystore_aliases.xml` is spelled
/// out because it carries no `canari_` prefix: it maps the MLS device-key aliases, so leaving it
/// behind leaves a revoked device the index of its own keys.
const OUR_PREFS_PREFIXES: &[&str] = &["canari_", "keystore_aliases"];

/// Erases every trace of the account this device held, natively.
///
/// Pairs with the WebView half in `deviceReset.ts`: this owns the native app data directory,
/// that one owns the stores inside the engine. Both are best-effort by design, so a single
/// unremovable entry must not abandon the rest - each failure is logged and carried, and the
/// error returned at the end names how many there were.
///
/// THE MLS SESSION ENDS FIRST, IN THE SAME HOLD AS THE SWEEP OF ITS STATE
/// ([`crate::concurrency::end_native_session`]): a wipe that removed `mls.bin` under a live manager
/// would leave the next checkpoint free to write it back.
#[tauri::command]
pub(crate) async fn clear_app_data(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let manager_state = state.mls_manager.clone();
    let device_key_state = state.device_key.clone();
    // Off the async runtime: the teardown may wait for an in-flight checkpoint.
    tauri::async_runtime::spawn_blocking(move || {
        let ended = crate::concurrency::end_native_session(
            &manager_state,
            &device_key_state,
            Some(&data_dir),
            "clear_app_data",
        )
        .map(|_| ());
        wipe_native_app_data(&data_dir, ended)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The file half of [`clear_app_data`], after the session ended (`ended` is that teardown's result,
/// carried so a sweep failure is returned with the rest rather than abandoning it).
fn wipe_native_app_data(
    data_dir: &std::path::Path,
    ended: Result<(), String>,
) -> Result<(), String> {
    let wiped = match (ended, wipe_app_data(data_dir)) {
        (Ok(()), w) => w,
        (Err(e), Ok(())) => Err(e),
        (Err(e), Err(w)) => Err(format!("{e}; {w}")),
    };
    // The mirrored names, the share and the seed mirror also live in the iOS App Group container,
    // which the walk above never reaches ([`wipe_app_group`]). Same policy as the account deletion:
    // no container is logged at ERROR and returned, after everything else was removed.
    #[cfg(target_os = "ios")]
    {
        // `wipe_app_group` locks `graine_seeds.lock` in the App Group: an app suspended holding a
        // shared-container lock is killed (`0xdead10cc`, `app_group::BackgroundTime`).
        let _background = crate::app_group::BackgroundTime::begin(c"canari-factory-wipe");
        let group = crate::app_group::app_group_dir().and_then(|g| wipe_app_group(&g));
        if let Err(e) = group {
            log::error!("[RESET] the App Group was not entirely wiped: {e}");
            return match wiped {
                Ok(()) => Err(e),
                Err(w) => Err(format!("{w}; {e}")),
            };
        }
    }
    wiped
}

/// The App Group half of the factory wipe: the names copy, the share the Share Extension left there
/// (its manifest and its copies, which no sign-out reaches if nobody signed in - `app_group_share`),
/// and the Graine seed mirror, the iPhone's ONLY copy since channel-encryption section 27 (no
/// lifecycle copy replaces it any more, so left here it would outlive the wipe). Every part is
/// attempted; the failures are joined.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn wipe_app_group(group: &std::path::Path) -> Result<(), String> {
    let mut failures = Vec::new();
    if let Err(e) = wipe_group_names(group) {
        failures.push(e);
    }
    if let Err(e) = crate::commands::app_group_share::wipe_group_share(group) {
        failures.push(e);
    }
    match crate::commands::push::remove_graine_mirror(group) {
        Ok(had) => log::info!("[RESET] App Group seed mirror: removed={had}"),
        Err(e) => {
            log::error!("[RESET] the App Group seed mirror was not removed: {e}");
            failures.push(e);
        }
    }
    let (mut removed, mut kept) = (0usize, 0usize);
    remove_superseded(group, &mut removed, &mut kept);
    log::info!("[RESET] App Group quarantine: {removed} removed, {kept} kept by a failure");
    if kept > 0 {
        failures.push("the App Group quarantine was not removed".to_string());
    }
    if let Err(e) = wipe_group_remainder(group) {
        failures.push(e);
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(failures.join("; "))
    }
}

/// What a factory wipe leaves in the App Group STORE (`app_group::app_group_dir`, the `store`
/// directory the app and its extensions share - not the container root, which holds the OS's own
/// files): the lock the seed mirror's writers take (deleting it under a writer would let two of them
/// hold "the" lock). The store's backup flag is an attribute of the directory itself, and the
/// sign-out mark the opening reads lives in the app's data directory, so neither is an entry here.
/// A total wipe names what SURVIVES and deletes the rest ([durable rules](docs/wiki/durable-rules.md)):
/// every file an extension starts keeping later is then covered without a second list to forget.
#[cfg(any(target_os = "ios", test))]
const GROUP_KEPT_AT_TOP_LEVEL: [&str; 1] = ["graine_seeds.lock"];

/// The remainder of the App Group store wipe: every top-level entry of `group` that is not in
/// [`GROUP_KEPT_AT_TOP_LEVEL`] (the account files `push_context.json` with its bearer, the wake
/// cache, the outbox and watermark files, the device-notice ledger, the donation ledger...). Every
/// entry is attempted; a failure is logged and counted.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn wipe_group_remainder(group: &std::path::Path) -> Result<(), String> {
    log::debug!(
        "[RESET] App Group remainder: sweeping what the store holds beyond the named copies"
    );
    let (mut removed, mut failures) = (0usize, 0usize);
    let entries = match std::fs::read_dir(group) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => {
            log::error!("[RESET] the App Group store could not be read: {e}");
            return Err("the App Group store could not be read".to_string());
        }
    };
    for entry in entries {
        let path = match entry {
            Ok(e) => e.path(),
            Err(e) => {
                log::error!("[RESET] an App Group entry was unreadable: {e}");
                failures += 1;
                continue;
            }
        };
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        if GROUP_KEPT_AT_TOP_LEVEL.contains(&name.as_str()) {
            log::debug!("[RESET] App Group: leaving {name} to its owner");
        } else {
            remove_entry(&path, &mut removed, &mut failures);
        }
    }
    log::info!("[RESET] App Group remainder: {removed} removed, {failures} failed");
    if failures == 0 {
        Ok(())
    } else {
        Err("the App Group remainder could not be entirely removed".to_string())
    }
}

/// Removes the App Group copies of `display_names.json`, `conversation_nicknames.json` and `seen_posts.json`. A factory
/// wipe forgets every account, so unlike the account deletion it is owner-agnostic. Only those
/// named files: the rest of the container is [`wipe_group_remainder`]'s.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) fn wipe_group_names(group: &std::path::Path) -> Result<(), String> {
    let (mut removed, mut failures) = (0usize, 0usize);
    remove_entry(
        &group.join(crate::commands::display_names::DISPLAY_NAMES_FILE),
        &mut removed,
        &mut failures,
    );
    // The nicknames copy is the same kind of mirror, read by the same extension.
    remove_entry(
        &group.join(crate::commands::conversation_nicknames::CONVERSATION_NICKNAMES_FILE),
        &mut removed,
        &mut failures,
    );
    // The group names copy (sealed names, slice B), read by the same extension.
    remove_entry(
        &group.join(crate::commands::group_names::GROUP_NAMES_FILE),
        &mut removed,
        &mut failures,
    );
    // The scratch file a killed write of that copy leaves holds names too.
    remove_entry(
        &group.join(crate::commands::group_names::GROUP_NAMES_TMP_FILE),
        &mut removed,
        &mut failures,
    );
    // The salon names copy (sealed community state, E2c) and its scratch file, read by the extension.
    remove_entry(
        &group.join(crate::commands::channel_names::CHANNEL_NAMES_FILE),
        &mut removed,
        &mut failures,
    );
    remove_entry(
        &group.join(crate::commands::channel_names::CHANNEL_NAMES_TMP_FILE),
        &mut removed,
        &mut failures,
    );
    // The record of the posts this device displayed (a campus trend for one shows nothing).
    remove_entry(
        &group.join(crate::commands::seen_posts::SEEN_POSTS_FILE),
        &mut removed,
        &mut failures,
    );
    log::info!("[RESET] App Group names copy: {removed} removed, {failures} failed");
    if failures == 0 {
        Ok(())
    } else {
        Err("the App Group names copy could not be removed".to_string())
    }
}

/// The whole of `clear_app_data` minus the `AppHandle`, so it can be tested against a real
/// directory. A wipe is the one operation whose bug is invisible until someone reads the disk.
pub(crate) fn wipe_app_data(data_dir: &std::path::Path) -> Result<(), String> {
    if !data_dir.exists() {
        log::debug!("[RESET] no native app data directory - nothing to wipe");
        return Ok(());
    }
    let mut removed = 0usize;
    let mut failures = 0usize;

    match std::fs::read_dir(data_dir) {
        Ok(entries) => {
            for entry in entries {
                let entry = match entry {
                    Ok(e) => e,
                    Err(e) => {
                        log::warn!("[RESET] unreadable entry in the app data directory: {e}");
                        failures += 1;
                        continue;
                    }
                };
                let path = entry.path();
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or_default()
                    .to_string();
                if KEPT_AT_TOP_LEVEL.contains(&name.as_str()) {
                    log::debug!("[RESET] leaving {name} to its owner");
                    continue;
                }
                remove_entry(&path, &mut removed, &mut failures);
            }
        }
        Err(e) => return Err(format!("read the app data directory: {e}")),
    }

    wipe_by_prefix(
        &data_dir.join("files"),
        OUR_FILES_PREFIXES,
        &mut removed,
        &mut failures,
    );
    wipe_by_prefix(
        &data_dir.join("shared_prefs"),
        OUR_PREFS_PREFIXES,
        &mut removed,
        &mut failures,
    );

    log::info!("[RESET] native wipe removed {removed} entries, {failures} failed");
    if failures == 0 {
        Ok(())
    } else {
        Err(format!("{failures} native entries could not be removed"))
    }
}

/// The directory `tauri-plugin-sql` opens `sqlite:<name>` under, resolved the SAME way it does.
///
/// tauri-plugin-sql 2.4 to 2.7 (`wrapper.rs`, `DbPool::connect`, re-read at 2.7.0) joins the file
/// name onto `app.path().app_config_dir()` - NOT `app_data_dir()`. The two are one directory on
/// Windows and macOS and differ on Linux (`~/.config` vs `~/.local/share`), so a delete under
/// `app_data_dir()` "removed 0 files" there and reported success while the database stayed.
/// Re-read that function before changing this one, and on every bump of the plugin.
fn sql_plugin_db_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_config_dir().map_err(|e| e.to_string())
}

/// Deletes ONE account's local message database - `canari_<userId>.db` and its WAL/SHM side files -
/// and nothing else: not `mls.bin` (one file per install, which may belong to another account), not
/// another account's database. The account-deletion path calls it after closing the SQLite handle.
///
/// `expect_database` is set when the caller KNOWS the database exists (a store was open for that
/// account in this run): finding no file then is a failure, not "nothing to do". Returns how many
/// files were removed.
#[tauri::command]
pub(crate) fn delete_user_database(
    app: tauri::AppHandle,
    user_id: String,
    expect_database: bool,
) -> Result<usize, String> {
    let db_dir = sql_plugin_db_dir(&app)?;
    remove_user_database(&db_dir, &user_id, expect_database)
}

/// Whether `user_id` may name a database file: `[A-Za-z0-9_.@-]`, 1 to 255 characters - the SAME
/// allowlist as the frontend's `isWipeableAccountId` (`accountLocalKeys.ts`).
///
/// The id is the MiConnect `sub`, which may be a UUID, a hash, a username or an email, hence `.` and
/// `@`. A path separator is what could make "this account's database" name something else, and it is
/// outside the set; `..` inside `canari_<id>.db` is an ordinary file name, never a parent.
pub(crate) fn is_wipeable_account_id(user_id: &str) -> bool {
    !user_id.is_empty()
        && user_id.len() <= 255
        && user_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '@'))
}

/// The whole of `delete_user_database` minus the `AppHandle`, so it runs against a real directory.
///
/// An id outside the allowlist is REFUSED rather than sanitised: a sanitised id names another file.
pub(crate) fn remove_user_database(
    db_dir: &std::path::Path,
    user_id: &str,
    expect_database: bool,
) -> Result<usize, String> {
    if !is_wipeable_account_id(user_id) {
        log::error!("[DEL-LOCAL] refusing a user id outside the allowlist");
        return Err("invalid user id".to_string());
    }
    let main_existed = db_dir.join(format!("canari_{user_id}.db")).exists();
    let mut removed = 0usize;
    let mut failures = 0usize;
    for suffix in ["", "-wal", "-shm"] {
        let path = db_dir.join(format!("canari_{user_id}.db{suffix}"));
        remove_entry(&path, &mut removed, &mut failures);
    }
    log::info!(
        "[DEL-LOCAL] removed {removed} database file(s) under {}, {failures} failed",
        db_dir.display()
    );
    if failures > 0 {
        return Err(format!("{failures} database file(s) could not be removed"));
    }
    if expect_database && !main_existed {
        log::error!(
            "[DEL-LOCAL] a database was expected under {} and none was there - nothing removed",
            db_dir.display()
        );
        return Err("no database where the SQL plugin keeps it".to_string());
    }
    Ok(removed)
}

/// Deletes the entries of `dir` whose name starts with one of `prefixes`, for the two
/// directories Canari shares with a framework and therefore cannot empty wholesale.
fn wipe_by_prefix(
    dir: &std::path::Path,
    prefixes: &[&str],
    removed: &mut usize,
    failures: &mut usize,
) {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return,
        Err(e) => {
            log::warn!("[RESET] read {}: {e}", loggable_path(dir));
            *failures += 1;
            return;
        }
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        if prefixes.iter().any(|p| name.starts_with(p)) {
            remove_entry(&path, removed, failures);
        }
    }
}

/// Removes one file or directory tree, counting the outcome. Logs at a level that ACCUSES on
/// failure: what a wipe leaves behind is only ever found by reading the disk afterwards.
/// How a path is named in a log or an error: one in the iOS App Group is named relative to its
/// label (`backup_exclusion::name_in_group`) - its absolute path carries the container's id; any
/// other is shown whole.
pub(crate) fn loggable_path(path: &std::path::Path) -> String {
    #[cfg(target_os = "ios")]
    if let Some(name) = crate::app_group::store_opening()
        .and_then(|opening| crate::backup_exclusion::name_in_group(path, &opening.path))
    {
        return name;
    }
    path.display().to_string()
}

pub(crate) fn remove_entry(path: &std::path::Path, removed: &mut usize, failures: &mut usize) {
    let result = if path.is_dir() {
        std::fs::remove_dir_all(path)
    } else {
        std::fs::remove_file(path)
    };
    match result {
        Ok(()) => *removed += 1,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => {
            log::error!("[RESET] could not remove {}: {e}", loggable_path(path));
            *failures += 1;
        }
    }
}

/// Removes the App Group store's quarantine (`backup_exclusion::SUPERSEDED_DIR`): the copies a
/// conflict after a downgrade displaced belong to the account that was signed in, so a sign-out
/// and the factory wipe take them with the rest of the App Group's files. `store` is the App Group
/// store (`app_group::app_group_dir`).
#[cfg(any(target_os = "ios", test))]
pub(crate) fn remove_superseded(
    store: &std::path::Path,
    removed: &mut usize,
    failures: &mut usize,
) {
    remove_entry(
        &store.join(crate::backup_exclusion::SUPERSEDED_DIR),
        removed,
        failures,
    );
}

/// Stores a boolean flag in {app_data_dir}/native_flags.json.
/// Used to persist UI flags (e.g. biometric enrollment) outside the WebView
/// storage layer, which MIUI and other aggressive OEMs may clear between sessions.
#[tauri::command]
pub(crate) fn set_native_flag(
    key: String,
    value: bool,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let path = data_dir.join("native_flags.json");
    let mut flags: serde_json::Map<String, serde_json::Value> = if path.exists() {
        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        serde_json::from_slice(&bytes).unwrap_or_default()
    } else {
        serde_json::Map::new()
    };
    flags.insert(key, serde_json::Value::Bool(value));
    std::fs::write(&path, serde_json::Value::Object(flags).to_string()).map_err(|e| e.to_string())
}

/// Removes one flag from `native_flags.json`, deleting the file when nothing is left in it.
///
/// `set_native_flag(key, false)` says the same thing to every READER - `get_native_flags` cannot
/// tell an absent key from a `false` one - but not on disk, and that difference is load-bearing
/// exactly once. The device wipe runs `BiometricService.forget` as its LAST step, by a rule and a
/// guard test, which is AFTER `clear_app_data`: a flag written there re-creates the file the wipe
/// had just deleted, and a criterion reading the disk then has to carve out an exception for it.
/// Exceptions in a wipe's criterion are how this one stayed broken twice.
#[tauri::command]
pub(crate) fn remove_native_flag(key: String, app: tauri::AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    remove_flag(&data_dir, &key)
}

/// `remove_native_flag` minus the `AppHandle`, so the file it must NOT recreate can be tested.
fn remove_flag(data_dir: &std::path::Path, key: &str) -> Result<(), String> {
    let path = data_dir.join("native_flags.json");
    if !path.exists() {
        log::debug!("[Flags] no native_flags.json - {key} is already absent");
        return Ok(());
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let mut flags: serde_json::Map<String, serde_json::Value> =
        serde_json::from_slice(&bytes).unwrap_or_default();
    if flags.remove(key).is_none() {
        return Ok(());
    }
    if flags.is_empty() {
        log::debug!("[Flags] {key} was the last flag - removing native_flags.json");
        std::fs::remove_file(&path).map_err(|e| e.to_string())
    } else {
        std::fs::write(&path, serde_json::Value::Object(flags).to_string())
            .map_err(|e| e.to_string())
    }
}

/// Name of the file `CanariApplication.onCreate` (Kotlin) writes the installing package
/// name into. Cross-process contract with the Android side - pinned by
/// `frontend/src/lib/mobile/installerPackageContract.test.ts`, which is the only thing
/// standing between a rename here and a reader that silently finds nothing.
const INSTALLER_PACKAGE_FILE: &str = "installer_package.txt";

/// Reads the package that installed this app, as recorded by the Android side at startup
/// (`com.android.vending` for Google Play, something else or empty for a sideload).
///
/// The frontend needs this because the Play build and the GitHub APK carry DIFFERENT
/// signatures - neither can install over the other - so the update destination depends on
/// how this install actually arrived. Returns `None` off Android, and whenever the file is
/// missing or empty; the caller decides what an unknown source means.
#[tauri::command]
pub(crate) fn get_installer_package(app: tauri::AppHandle) -> Option<String> {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[Installer] app_data_dir() failed: {e}");
            return None;
        }
    };
    let path = data_dir.join(INSTALLER_PACKAGE_FILE);
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) => {
            log::debug!("[Installer] {INSTALLER_PACKAGE_FILE} unreadable: {e}");
            return None;
        }
    };
    let installer = raw.trim();
    if installer.is_empty() {
        log::debug!("[Installer] no installing package recorded (sideload or adb install)");
        return None;
    }
    log::debug!("[Installer] installing package: {installer}");
    Some(installer.to_string())
}

/// Bucketed disk usage of `{app_data_dir}`, for the Settings storage panel (WP-DEVICESTORAGE-1).
#[derive(serde::Serialize)]
pub(crate) struct LocalStorageUsage {
    /// The local message database: `canari_<userId>.db` plus its WAL/SHM side files, counted by
    /// substring rather than by extension. Those side files can hold a meaningful fraction of
    /// what SQLite has on disk while a write-ahead log is active, so a size REPORT that matched
    /// only `.db` would understate the total - which is exactly the reading `clear_app_data` used
    /// to make when it DELETED by extension, and how `mls_pending.db-wal` outlived a wipe.
    messages_bytes: u64,
    /// `mls.bin` - the MLS encryption state. Reported separately and must NEVER be offered as
    /// part of a "clear cache" action: it is identity and key material, not a cache.
    encryption_state_bytes: u64,
    /// Everything else in the app data directory (outbox mirror, FCM cache, push context, native
    /// flags, the installer-package marker) - individually tiny, lumped together on purpose
    /// rather than growing this struct one field per file.
    other_bytes: u64,
}

/// Walks `{app_data_dir}` once and buckets every file's size. Read-only - pairs with the
/// JS-side Cache Storage measurement (media/avatar/logo caches), which this command knows
/// nothing about since those live inside the WebView, not the native app data directory.
#[tauri::command]
pub(crate) fn get_local_storage_usage(app: tauri::AppHandle) -> Result<LocalStorageUsage, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut usage = LocalStorageUsage {
        messages_bytes: 0,
        encryption_state_bytes: 0,
        other_bytes: 0,
    };
    if !data_dir.exists() {
        return Ok(usage);
    }
    for entry in std::fs::read_dir(&data_dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if name == "mls.bin" {
            usage.encryption_state_bytes += size;
        } else if name.starts_with("canari_") && name.contains(".db") {
            usage.messages_bytes += size;
        } else {
            usage.other_bytes += size;
        }
    }
    Ok(usage)
}

/// Reads all boolean flags from {app_data_dir}/native_flags.json.
/// Returns an empty object if the file does not exist yet.
#[tauri::command]
pub(crate) fn get_native_flags(app: tauri::AppHandle) -> serde_json::Value {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[Flags] app_data_dir() failed: {e}");
            return serde_json::Value::Object(serde_json::Map::new());
        }
    };
    let path = data_dir.join("native_flags.json");
    if !path.exists() {
        return serde_json::Value::Object(serde_json::Map::new());
    }
    let Ok(bytes) = std::fs::read(&path) else {
        return serde_json::Value::Object(serde_json::Map::new());
    };
    serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Object(serde_json::Map::new()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// THE LEAVE'S RELEASE IS `release_foreground_over`, never a bare `mark_foreground_inactive`: only
    /// the former copies the manager's own flag into the mirror, so a checkpoint that failed before its
    /// export still refuses the background writers. WHY A SOURCE READ: the command needs a Tauri
    /// `State`, which a unit test cannot build; the behaviour of the call is tested in `concurrency.rs`.
    #[test]
    fn pause_mls_foreground_releases_through_the_flag_copying_release() {
        let source = include_str!("storage.rs");
        let from = source
            .find("fn pause_mls_foreground(")
            .expect("the command exists");
        let body = &source[from..source[from..].find("\n}\n").map(|i| from + i).unwrap()];
        assert!(body.contains("release_foreground_over(&state.mls_manager)"));
        assert!(!body.contains("mark_foreground_inactive()"));
    }
    use std::path::{Path, PathBuf};

    /// [`remove_mls_state_held`] under the lock its one caller holds - what it removes, on a real
    /// directory, without the process-wide teardown (`end_native_session` has its own tests).
    fn sweep_held(dir: &Path) -> Result<(), String> {
        let _guard = mls_bin_write_lock().lock().unwrap();
        remove_mls_state_held(dir)
    }

    /// Only a missing or empty file is "absent"; a file with bytes is not.
    #[test]
    fn state_file_absent_is_true_only_for_a_missing_or_empty_file() {
        let dir = std::env::temp_dir().join(format!("canari-absent-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("mls.bin");
        let _ = std::fs::remove_file(&path);
        assert_eq!(state_file_absent(&path), Ok(true));
        std::fs::write(&path, b"").unwrap();
        assert_eq!(state_file_absent(&path), Ok(true));
        std::fs::write(&path, b"x").unwrap();
        assert_eq!(state_file_absent(&path), Ok(false));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// A device key that is 32 bytes, base64, and constant - the reload takes it as text.
    const DEV_KEY_B64: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

    /// Writes `manager`'s encrypted state to `path`, the way a mint's final step does.
    fn persist(manager: &MlsManager, path: &Path) {
        let key = mls_core::crypto::decode_base64_to_32_bytes(DEV_KEY_B64).unwrap();
        std::fs::write(path, manager.save_encrypted_with_key(&key).unwrap()).unwrap();
    }

    /// A REFUSED RELOAD STILL SAYS WHAT IT ERASES WHEN NO STAGE IS NOTED: a Welcome received in the
    /// background joins a group with nothing in the stages ledger, and the live persist erases it
    /// just the same. The file is read and the group it holds beyond the live state is counted.
    #[test]
    fn what_a_refused_reload_erases_is_reported_with_an_empty_stages_ledger() {
        let dir = std::env::temp_dir().join(format!("canari-erases-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("mls.bin");
        let live = MlsManager::load_or_create("erases-user", "dev-e", None).unwrap();
        let mut file_copy = MlsManager::load_or_create("erases-user", "dev-e", None).unwrap();
        file_copy
            .create_group("g-joined-in-background".into())
            .unwrap();
        persist(&file_copy, &path);
        assert!(!dir.join(BACKGROUND_STAGES_FILE).exists());

        let erased = report_what_keeping_the_live_state_loses(
            &live,
            &path,
            "erases-user",
            "dev-e",
            DEV_KEY_B64,
        );

        assert_eq!(
            erased,
            Ok(Some((0, 1))),
            "the group the file holds beyond the live state is reported"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE RACE OF 2026-09-08, AS THE ONE PROPERTY THAT WOULD HAVE PREVENTED IT.
    ///
    /// The defect was not that the reload installed a stale snapshot - given a stale snapshot it is
    /// still correct to install it and accuse, and that is tested in `mls-core`. The defect was that
    /// the snapshot was READ before the manager lock was taken, so a mint holding that lock could
    /// finish, persist, and still be overwritten by bytes read before it began. Ten bundles the
    /// server already held were erased from the keystore that way, on the Mi 9T, at 18:02:09.
    ///
    /// **WHAT THIS TEST DOES AND DOES NOT GUARD, STATED PLAINLY.** It would NOT have caught the
    /// original defect, and claiming otherwise would be worth less than saying so: the mistake lived
    /// in the CALLER's sequencing, and a unit test cannot observe which of two locks a caller takes
    /// first. That half is now a compile-time property instead - `reload_into` is unreachable
    /// without a `&mut Option<MlsManager>`, and the only source of one is the held guard.
    ///
    /// What this pins is the half that makes the compile-time property worth anything: the bytes are
    /// fetched INSIDE the guarded call, so whatever `mls.bin` holds at the moment of the call is what
    /// wins. Move the read back into the command - reading first and passing bytes in, which is
    /// exactly how the defect was written - and the signature changes, this test stops compiling, and
    /// the regression is refused at the door rather than measured on a phone six weeks later.
    /// A RESUME RELOAD NEVER INSTALLS A MANAGER INTO AN EMPTY SLOT. After a sign-out ended the session,
    /// a resume used to load `mls.bin` straight into the slot - a manager with no `initialiser_mls`,
    /// no cached key, and after a sign-out the previous account's state. It is the typed refusal now,
    /// and the slot stays empty.
    #[test]
    fn a_resume_reload_into_an_empty_slot_is_refused_and_installs_nothing() {
        let dir = temp_dir("resume-empty");
        let path = dir.join("mls.bin");
        persist(
            &MlsManager::load_or_create("u-resume-empty", "d1", None).unwrap(),
            &path,
        );
        let mut live: Option<MlsManager> = None;

        let refused = reload_into(&mut live, &path, "u-resume-empty", "d1", DEV_KEY_B64)
            .err()
            .unwrap();

        assert!(
            refused.starts_with(crate::state::MLS_MANAGER_ABSENT),
            "{refused}"
        );
        assert!(
            live.is_none(),
            "a resume brought a manager back without a sign-in"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A SAVED STATE THIS SESSION'S KEY DOES NOT OPEN IS TYPED (review of #4249): the WebView sends
    /// the session to the PIN gate on the code instead of retrying the reload on every touch, and the
    /// live manager is left as it was.
    #[test]
    fn a_resume_reload_that_cannot_open_the_file_says_so_with_its_code() {
        let dir = temp_dir("resume-unreadable");
        let path = dir.join("mls.bin");
        persist(
            &MlsManager::load_or_create("u-resume-unreadable", "d1", None).unwrap(),
            &path,
        );
        let mut live = Some(MlsManager::load_or_create("u-resume-unreadable", "d1", None).unwrap());
        let other_key = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

        let refused = reload_into(&mut live, &path, "u-resume-unreadable", "d1", other_key)
            .err()
            .unwrap();

        assert!(
            refused.starts_with(crate::state::MLS_RELOAD_UNREADABLE),
            "{refused}"
        );
        assert!(live.is_some(), "the live manager was taken out of its slot");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn the_snapshot_is_read_when_the_call_is_made_so_a_completed_mint_cannot_be_overwritten() {
        let dir = temp_dir("resume-read");
        let path = dir.join("mls.bin");

        // The state as it stood before the mint, persisted first - the bytes the old code read.
        let before = MlsManager::load_or_create("u-resume", "d1", None).unwrap();
        persist(&before, &path);
        let stale_keys = before.key_package_keys().unwrap();

        // The mint, completing while the reload would have been in flight: same device, twelve new
        // bundles, persisted over the same file.
        let key = mls_core::crypto::decode_base64_to_32_bytes(DEV_KEY_B64).unwrap();
        let minted =
            MlsManager::load_with_key("u-resume", "d1", Some(std::fs::read(&path).unwrap()), &key)
                .unwrap();
        minted.generate_key_packages(12).unwrap();
        persist(&minted, &path);
        let minted_keys = minted.key_package_keys().unwrap();
        assert!(
            minted_keys.len() > stale_keys.len(),
            "the fixture must actually add key material"
        );

        let mut live: Option<MlsManager> = Some(before);
        let reloaded = reload_into(&mut live, &path, "u-resume", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(
            reloaded,
            ReloadOutcome::Reloaded,
            "a present mls.bin must reload"
        );

        let installed = live.as_ref().unwrap().key_package_keys().unwrap();
        let lost: Vec<_> = minted_keys.difference(&installed).collect();
        assert!(
            lost.is_empty(),
            "{} bundle(s) the completed mint persisted are absent from the installed keystore -              the snapshot was read before the call rather than during it",
            lost.len()
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A RESUME RELOAD KEEPS THE APP'S LEDGERS THE LIVE MANAGER HOLDS (KILL-2, 2026-10-26).
    ///
    /// The app staged a newer seen-ciphertext ledger into the live manager after `mls.bin` was last
    /// written. The file is installed - nothing is ahead in a ratchet - and without the carry-over
    /// the next write would put the older ledger back on disk under the same ratchets.
    #[test]
    fn a_reload_keeps_the_ledgers_the_app_staged_into_the_live_manager() {
        let dir = temp_dir("resume-ledgers");
        let path = dir.join("mls.bin");
        let mut live_manager = MlsManager::load_or_create("u-resume-ledgers", "d1", None).unwrap();
        live_manager.apply_app_ledgers([("seen:g".to_string(), Some("old".to_string()))]);
        persist(&live_manager, &path);
        live_manager.apply_app_ledgers([("seen:g".to_string(), Some("new".to_string()))]);

        let mut live: Option<MlsManager> = Some(live_manager);
        let outcome = reload_into(&mut live, &path, "u-resume-ledgers", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::Reloaded);
        assert_eq!(
            live.as_ref()
                .unwrap()
                .app_ledgers()
                .get("seen:g")
                .map(String::as_str),
            Some("new")
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE RECEIVE HALF OF THE RESUME REWIND (RESUME-B-1), AT THE COMMAND'S OWN SEAM.
    ///
    /// The live manager read a frame after `mls.bin` was written. The file holds every group at the
    /// same epoch, so the epoch guard accepts it - and installing it would let the spent generation
    /// decrypt a second time. The reload must refuse with `LiveAhead` (so the caller persists), keep
    /// the live ratchet, and after that persist a reload is allowed again.
    #[test]
    fn a_reload_is_refused_while_the_live_manager_holds_an_unsaved_receive() {
        let dir = temp_dir("resume-ahead");
        let path = dir.join("mls.bin");
        let gid = "g-resume-ahead";

        let mut alice = MlsManager::load_or_create("u-ra-alice", "d1", None).unwrap();
        let mut bob = MlsManager::load_or_create("u-ra-bob", "d1", None).unwrap();
        alice.create_group(gid.to_string()).unwrap();
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(welcome.as_deref().unwrap(), Some(&tree))
            .unwrap();
        // The checkpoint on disk, then a frame read AFTER it.
        persist(&bob, &path);
        let frame = alice
            .send_message(gid, b"read after the checkpoint")
            .unwrap();
        bob.process_incoming_message(gid, &frame).unwrap();

        let mut live: Option<MlsManager> = Some(bob);
        let outcome = reload_into(&mut live, &path, "u-ra-bob", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::LiveAhead);
        assert!(
            live.as_mut()
                .unwrap()
                .process_incoming_message(gid, &frame)
                .is_err(),
            "the live ratchet must still know it spent that generation"
        );

        // The caller's obligation: persist the live state. Then a reload is safe and proceeds.
        persist(live.as_ref().unwrap(), &path);
        let outcome = reload_into(&mut live, &path, "u-ra-bob", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::Reloaded);
        assert!(
            live.as_mut()
                .unwrap()
                .process_incoming_message(gid, &frame)
                .is_err(),
            "the installed snapshot holds the spent generation"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A GROUP CREATED AFTER THE LAST WRITE IS NEVER INSTALLED OVER (#4966 round 3).
    ///
    /// The live manager holds a group (a distribution group whose base is already public) that no
    /// checkpoint wrote; `mls.bin` is from before it. A creation is not a ratchet advance, so the
    /// ratchet guard says nothing - the EPOCH guard is what refuses: a live group absent from the
    /// candidate reads as a regression, the live state is kept, and the page persists it. This is the
    /// fact that lets the hand-off's reload stay as it is: it cannot install a file older than a
    /// structural change the live manager holds.
    #[test]
    fn a_reload_never_installs_a_file_without_a_group_the_live_manager_created() {
        let dir = temp_dir("resume-created-group");
        let path = dir.join("mls.bin");
        let mut live_manager = MlsManager::load_or_create("u-created", "d1", None).unwrap();
        persist(&live_manager, &path);
        live_manager.create_group("g-created".to_string()).unwrap();

        let mut live: Option<MlsManager> = Some(live_manager);
        let outcome = reload_into(&mut live, &path, "u-created", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::EpochRegression);
        assert!(
            live.as_ref().unwrap().get_epoch("g-created").is_ok(),
            "the live manager keeps the group it created"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE RESUME RELOAD WAITS FOR A CHECKPOINT THAT HAS EXPORTED BUT NOT WRITTEN (2026-10-13).
    ///
    /// The checkpoint releases the manager after its export, and the export cleared the ratchet
    /// flag: in that window the live manager says it is NOT ahead of `mls.bin`, while the file is
    /// still the one from before the frame. A reload taking only the manager lock would install that
    /// file and let the spent generation decrypt a second time. Taking the checkpoint's ordering lock
    /// first makes it wait for the write and read the file that holds the frame.
    #[test]
    fn a_resume_reload_waits_for_a_checkpoint_that_has_exported_but_not_written() {
        let _s = crate::concurrency::test_support::serialise();
        let dir = temp_dir("resume-mid-checkpoint");
        let path = dir.join("mls.bin");
        let (mut alice, mut bob, gid) = crate::concurrency::test_support::joined_pair("resume-mid");
        persist(&bob, &path); // the file from BEFORE the frame
        let frame = alice
            .send_message(&gid, b"read before the checkpoint")
            .unwrap();
        bob.process_incoming_message(&gid, &frame).unwrap();

        let live = std::sync::Arc::new(std::sync::Mutex::new(Some(bob)));
        let key = mls_core::crypto::decode_base64_to_32_bytes(DEV_KEY_B64).unwrap();
        let (in_write_tx, in_write_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
        let checkpoint = {
            let live = live.clone();
            let path = path.clone();
            std::thread::spawn(move || {
                crate::concurrency::checkpoint_live_manager(&live, &key, |sealed| {
                    in_write_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    crate::concurrency::write_slot_mls_bin(&path, sealed).map_err(Into::into)
                })
            })
        };
        in_write_rx
            .recv()
            .expect("the checkpoint reached its write");

        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let reload = {
            let live = live.clone();
            let path = path.clone();
            std::thread::spawn(move || {
                let outcome =
                    reload_in_checkpoint_order(&live, &path, "resume-mid-bob", "d1", DEV_KEY_B64);
                done_tx.send(()).unwrap();
                outcome
            })
        };
        assert!(
            done_rx
                .recv_timeout(std::time::Duration::from_millis(300))
                .is_err(),
            "the reload ran while the checkpoint was still writing - it read the file from before the frame"
        );

        release_tx.send(()).unwrap();
        checkpoint.join().unwrap().unwrap();
        assert_eq!(reload.join().unwrap().unwrap(), ReloadOutcome::Reloaded);
        assert!(
            live.lock()
                .unwrap()
                .as_mut()
                .unwrap()
                .process_incoming_message(&gid, &frame)
                .is_err(),
            "the installed state must hold the generation the frame spent"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-wipe-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn file(dir: &Path, rel: &str) {
        let path = dir.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    /// ROUND 3 OF THE REVIEW OF #2919: `save_mls_state` writes only into its own account's slot. An
    /// empty slot takes any account's state (a restore); a slot whose owner names the writer is
    /// overwritten; a slot holding another account's state, or a state of no proven owner, is
    /// refused and left byte for byte.
    #[test]
    fn save_mls_state_writes_only_its_own_accounts_slot() {
        let dir = temp_dir("save-own-slot");

        // No state: the write lands, whoever asks, and RECORDS its account (round 4): the same
        // account's next write - a restore followed by a checkpoint - is not refused.
        account_state_write_held(&dir, "user-a", b"state-a").unwrap();
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a");
        assert_eq!(
            read_mls_state_owner(&dir).unwrap().as_deref(),
            Some("user-a")
        );
        account_state_write_held(&dir, "user-a", b"state-a2").unwrap();
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a2");

        // A state of no proven owner is not overwritten.
        std::fs::remove_file(dir.join(MLS_STATE_OWNER_FILE)).unwrap();
        assert_eq!(
            account_state_write_held(&dir, "user-a", b"state-a2b"),
            Err(AccountStateWriteRefused::NotThisAccountsSlot)
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a2");

        // Owned by A: A's write lands, B's is refused and changes nothing.
        record_mls_state_owner(&dir, "user-a").unwrap();
        account_state_write_held(&dir, "user-a", b"state-a3").unwrap();
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a3");
        assert_eq!(
            account_state_write_held(&dir, "user-b", b"state-b"),
            Err(AccountStateWriteRefused::NotThisAccountsSlot)
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a3");

        // An empty mls.bin (a write cut short) is no state: the write lands, and B now owns it.
        std::fs::write(dir.join("mls.bin"), b"").unwrap();
        account_state_write_held(&dir, "user-b", b"state-b").unwrap();
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-b");
        assert_eq!(
            read_mls_state_owner(&dir).unwrap().as_deref(),
            Some("user-b")
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 5 (M1): an owner record that exists and cannot be read is no answer - an `Err`, never
    /// "no owner" - and a write is refused on it.
    #[test]
    fn an_unreadable_owner_record_is_an_error_and_refuses_the_write() {
        let dir = temp_dir("owner-unreadable");
        std::fs::write(dir.join("mls.bin"), b"state-a").unwrap();
        // A directory where the record should be: reading it fails, on every platform.
        std::fs::create_dir_all(dir.join(MLS_STATE_OWNER_FILE)).unwrap();
        assert!(read_mls_state_owner(&dir).is_err());
        assert!(matches!(
            account_state_write_held(&dir, "user-b", b"state-b"),
            Err(AccountStateWriteRefused::Io(_))
        ));
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 4 OF THE REVIEW OF #2919 (L3): a park a previous process cut part-way is FINISHED before
    /// a write - a backup restored into the slot after a crash mid-park no longer lands beside part
    /// of another account's state, nor leaves the install refusing every sign-in for ever.
    #[test]
    fn save_mls_state_finishes_a_cut_park_before_it_writes() {
        let dir = temp_dir("save-after-cut-park");
        // Account A's state in the slot, and a park of it started (its journal directory created)
        // when the process died.
        record_mls_state_owner(&dir, "user-a").unwrap();
        std::fs::write(dir.join("mls.bin"), b"state-a").unwrap();
        let journal = crate::commands::mls_account_state::start_park_for_test(&dir, "user-a");
        assert!(journal.exists());

        // B restores a backup: the park finishes first (A's state leaves the slot whole), then B's
        // bytes land in the empty slot under B's name.
        account_state_write_held(&dir, "user-b", b"state-b").unwrap();
        assert!(!journal.exists(), "the cut park was finished");
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-b");
        assert_eq!(
            read_mls_state_owner(&dir).unwrap().as_deref(),
            Some("user-b")
        );
        let parked_a =
            crate::commands::mls_account_state::account_state_file(&dir, "user-a").unwrap();
        assert_eq!(std::fs::read(parked_a.unwrap()).unwrap(), b"state-a");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE A -> B -> A RECORD (backlog "switching accounts on one iPhone"). The owner beside
    /// `mls.bin` is what lets B's gate say "another account's messages are here" instead of offering
    /// the reset that deletes them: it must name the LAST account a state was opened for, read back
    /// absent as `None` (absence of proof, never a claim), and leave with the state it describes.
    #[test]
    fn the_owner_beside_mls_bin_names_the_last_account_and_leaves_with_the_state() {
        let dir = temp_dir("mls-owner");
        assert_eq!(
            read_mls_state_owner(&dir).unwrap(),
            None,
            "no record on a first install"
        );

        record_mls_state_owner(&dir, "user-a").unwrap();
        assert_eq!(
            read_mls_state_owner(&dir).unwrap().as_deref(),
            Some("user-a")
        );
        // Re-recording the same owner is a no-op, and a new one replaces it whole (tmp + rename).
        record_mls_state_owner(&dir, "user-a").unwrap();
        record_mls_state_owner(&dir, "user-b").unwrap();
        assert_eq!(
            read_mls_state_owner(&dir).unwrap().as_deref(),
            Some("user-b")
        );
        assert!(
            !dir.join(format!("{MLS_STATE_OWNER_FILE}.tmp")).exists(),
            "the temporary file must not survive the rename"
        );

        // An empty record is not an owner.
        std::fs::write(dir.join(MLS_STATE_OWNER_FILE), b"").unwrap();
        assert_eq!(read_mls_state_owner(&dir).unwrap(), None);

        // The reset deletes the state AND the record: an owner left beside no state would withhold
        // a later reset over nothing.
        record_mls_state_owner(&dir, "user-a").unwrap();
        file(&dir, "mls.bin");
        sweep_held(&dir).unwrap();
        assert!(!dir.join("mls.bin").exists());
        assert_eq!(read_mls_state_owner(&dir).unwrap(), None);
        // And it is idempotent on an install that holds neither.
        sweep_held(&dir).unwrap();

        // A background Welcome's stale memo goes with the state it was built from.
        file(&dir, "mls.bin");
        file(&dir, "welcome_request_stale.json");
        file(&dir, "welcome_request_stale.json.tmp");
        file(&dir, "unrelated.json");
        sweep_held(&dir).unwrap();
        assert!(!dir.join("welcome_request_stale.json").exists());
        assert!(
            !dir.join("welcome_request_stale.json.tmp").exists(),
            "a ledger write cut before its rename leaves its tmp, which describes the same state"
        );
        assert!(
            dir.join("unrelated.json").exists(),
            "only what belongs to mls.bin"
        );

        // A push key-group join's staged state and its ledger go too: the stage holds epoch
        // secrets, and the ledger's `joined` entries would be adopted by the next account's start.
        file(&dir, "mls.bin");
        file(&dir, "mls.bin.keygroup-join");
        file(&dir, "mls.bin.keygroup-join.tmp");
        file(&dir, "key_group_push_joins.json");
        file(&dir, "key_group_push_joins.json.tmp");
        sweep_held(&dir).unwrap();
        for gone in [
            "mls.bin",
            "mls.bin.keygroup-join",
            "mls.bin.keygroup-join.tmp",
            "key_group_push_joins.json",
            "key_group_push_joins.json.tmp",
        ] {
            assert!(!dir.join(gone).exists(), "{gone} outlived the sign-out");
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    /// `mls.bin` GOES AFTER THE LEDGER: a sweep that fails part-way leaves the state it was
    /// sweeping intact, never a memo about a digest beside no state.
    #[test]
    fn a_sweep_that_fails_part_way_leaves_mls_bin_in_place() {
        let dir = temp_dir("mls-sweep-order");
        file(&dir, "mls.bin");
        record_mls_state_owner(&dir, "user-a").unwrap();
        // A ledger name that cannot be removed as a file: the sweep fails on it.
        std::fs::create_dir_all(dir.join("welcome_request_stale.json")).unwrap();

        assert!(sweep_held(&dir).is_err());
        assert!(
            dir.join("mls.bin").exists(),
            "the state outlives a sweep that did not finish"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE OWNER RECORD GOES AFTER `mls.bin`: a removal of `mls.bin` that fails leaves the state
    /// WITH its owner, never a state nobody is named for - which the gate would read like any
    /// other account's. Its temporary goes too.
    #[test]
    fn a_failed_mls_bin_removal_keeps_the_owner_record() {
        let dir = temp_dir("mls-owner-order");
        record_mls_state_owner(&dir, "user-a").unwrap();
        // A `mls.bin` that cannot be removed as a file.
        std::fs::create_dir_all(dir.join("mls.bin")).unwrap();
        file(&dir, "welcome_request_stale.json");

        assert!(sweep_held(&dir).is_err());
        assert_eq!(
            read_mls_state_owner(&dir).unwrap().as_deref(),
            Some("user-a")
        );
        assert!(
            !dir.join("welcome_request_stale.json").exists(),
            "what was built from mls.bin still goes before it"
        );

        std::fs::remove_dir_all(dir.join("mls.bin")).unwrap();
        file(&dir, "mls.bin");
        file(&dir, &format!("{MLS_STATE_OWNER_FILE}.tmp"));
        sweep_held(&dir).unwrap();
        assert_eq!(read_mls_state_owner(&dir).unwrap(), None);
        assert!(!dir.join(format!("{MLS_STATE_OWNER_FILE}.tmp")).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The measurement of 2026-08-28, as a test: a revoked device kept its Graine seeds, its
    /// channel keys, its push session and its FCM token, because none of them ends in `.db`.
    /// Against the extension filter this replaced, exactly ONE of these names disappeared.
    #[test]
    fn erases_what_a_revocation_must_not_leave() {
        let dir = temp_dir("revoked");
        for name in [
            "graine_seeds.json",
            "channel_keys.json",
            "push_context.json",
            "session-meta.json",
            "oidc-state.json",
            "fcm_token.txt",
            "keystore_ok.flag",
            "native_flags.json",
            "installer_package.txt",
            "mls.bin",
            "mls_pending.db",
            "mls_pending.db-wal",
            "mls_pending.db-shm",
            "canari_user.db",
        ] {
            file(&dir, name);
        }
        file(&dir, "logs/app.log");

        wipe_app_data(&dir).unwrap();

        let left: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert!(left.is_empty(), "the wipe left {left:?}");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The other half of the same rule: a wipe that deletes the store its own engine is reading
    /// out of kills the process, and every step after it becomes collateral.
    #[test]
    fn leaves_the_stores_their_owners_are_still_reading() {
        let dir = temp_dir("owners");
        file(&dir, "app_webview/Default/Local Storage/leveldb/CURRENT");
        file(&dir, "no_backup/androidx.work.workdb");
        file(&dir, "cache/WebView/blob");
        file(&dir, "code_cache/x");
        file(&dir, "app_textures/x");
        file(&dir, "databases/x");
        file(&dir, "graine_seeds.json");

        wipe_app_data(&dir).unwrap();

        assert!(dir
            .join("app_webview/Default/Local Storage/leveldb/CURRENT")
            .exists());
        assert!(dir.join("no_backup/androidx.work.workdb").exists());
        assert!(dir.join("cache/WebView/blob").exists());
        assert!(dir.join("code_cache/x").exists());
        assert!(dir.join("app_textures/x").exists());
        assert!(dir.join("databases/x").exists());
        assert!(!dir.join("graine_seeds.json").exists(), "ours was kept");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The share epoch survives a wipe: a counter that restarted at 0 would make every share captured
    /// before it look current again.
    #[test]
    fn keeps_the_share_epoch_which_never_moves_back() {
        let dir = temp_dir("share-epoch");
        file(&dir, "share_epoch");
        file(&dir, "pending_share.json");

        wipe_app_data(&dir).unwrap();

        assert!(dir.join("share_epoch").exists(), "the epoch was reset");
        assert!(
            !dir.join("pending_share.json").exists(),
            "a waiting share survived"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A revoked device is signed out and then wiped. The wipe keeps the sign-out's two push marks:
    /// the OS token deletion stays owed until the native side completes it, and a push that still
    /// arrives stays dropped until a new registration is answered.
    #[test]
    fn keeps_the_marks_a_sign_out_wrote_for_the_push_registration() {
        use crate::commands::push_registration::{
            DELETION_OWED_FILE, NOTIFICATION_ERASE_OWED_FILE, SIGNED_OUT_FILE,
        };
        let dir = temp_dir("push-marks");
        file(&dir, SIGNED_OUT_FILE);
        file(&dir, DELETION_OWED_FILE);
        file(&dir, NOTIFICATION_ERASE_OWED_FILE);
        file(&dir, "push_context.json");

        wipe_app_data(&dir).unwrap();

        assert!(
            dir.join(SIGNED_OUT_FILE).exists(),
            "the signed-out mark was wiped"
        );
        assert!(
            dir.join(DELETION_OWED_FILE).exists(),
            "the owed deletion was wiped"
        );
        assert!(
            dir.join(NOTIFICATION_ERASE_OWED_FILE).exists(),
            "the owed erase was wiped"
        );
        assert!(!dir.join("push_context.json").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// `files/` and `shared_prefs/` are shared with Firebase, so they are the two directories
    /// this cannot empty wholesale - and the two where a prefix list can go stale silently.
    #[test]
    fn empties_only_our_share_of_the_two_shared_directories() {
        let dir = temp_dir("shared");
        file(&dir, "files/avatar_deadbeef.jpg");
        file(&dir, "files/PersistedInstallation.W0RFRkFVTFRd.json");
        file(&dir, "files/generatefid.lock");
        file(&dir, "shared_prefs/keystore_aliases.xml");
        file(&dir, "shared_prefs/canari_push_prefs.xml");
        file(&dir, "shared_prefs/canari_notif_ids.xml");
        file(&dir, "shared_prefs/com.google.android.gms.appid.xml");
        file(&dir, "shared_prefs/WebViewChromiumPrefs.xml");

        wipe_app_data(&dir).unwrap();

        assert!(
            !dir.join("files/avatar_deadbeef.jpg").exists(),
            "a cached face survived"
        );
        assert!(
            !dir.join("shared_prefs/keystore_aliases.xml").exists(),
            "the alias index survived"
        );
        assert!(!dir.join("shared_prefs/canari_push_prefs.xml").exists());
        assert!(!dir.join("shared_prefs/canari_notif_ids.xml").exists());
        assert!(dir
            .join("files/PersistedInstallation.W0RFRkFVTFRd.json")
            .exists());
        assert!(dir.join("files/generatefid.lock").exists());
        assert!(dir
            .join("shared_prefs/com.google.android.gms.appid.xml")
            .exists());
        assert!(dir.join("shared_prefs/WebViewChromiumPrefs.xml").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The reason `remove_native_flag` exists rather than `set_native_flag(key, false)`: the wipe's
    /// LAST step must not put back the file the wipe deleted.
    #[test]
    fn removing_the_last_flag_removes_the_file() {
        let dir = temp_dir("flags");
        let path = dir.join("native_flags.json");
        std::fs::write(&path, br#"{"biometricConfigured":true}"#).unwrap();

        remove_flag(&dir, "biometricConfigured").unwrap();

        assert!(!path.exists(), "the file survived its last flag");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The factory wipe reaches the iOS App Group copy of the mirrored names, whoever owns it, and
    /// nothing else in that container.
    #[test]
    fn the_wipe_removes_the_app_group_names_copy_and_only_that() {
        let group = temp_dir("group-names");
        std::fs::write(
            group.join(crate::commands::display_names::DISPLAY_NAMES_FILE),
            br#"{"userId":"someone","names":{}}"#,
        )
        .unwrap();
        std::fs::write(
            group.join(crate::commands::conversation_nicknames::CONVERSATION_NICKNAMES_FILE),
            br#"{"userId":"someone","scopes":{}}"#,
        )
        .unwrap();
        std::fs::write(
            group.join(crate::commands::seen_posts::SEEN_POSTS_FILE),
            br#"{"userId":"someone","posts":{}}"#,
        )
        .unwrap();
        std::fs::write(group.join("push_context.json"), b"{}").unwrap();
        std::fs::write(
            group.join(crate::commands::group_names::GROUP_NAMES_TMP_FILE),
            b"leftover",
        )
        .unwrap();
        std::fs::write(
            group.join(crate::commands::channel_names::CHANNEL_NAMES_FILE),
            br#"{"userId":"someone","salons":""}"#,
        )
        .unwrap();
        std::fs::write(
            group.join(crate::commands::channel_names::CHANNEL_NAMES_TMP_FILE),
            b"leftover",
        )
        .unwrap();
        wipe_group_names(&group).unwrap();
        assert!(!group
            .join(crate::commands::channel_names::CHANNEL_NAMES_FILE)
            .exists());
        assert!(!group
            .join(crate::commands::channel_names::CHANNEL_NAMES_TMP_FILE)
            .exists());
        assert!(!group
            .join(crate::commands::group_names::GROUP_NAMES_TMP_FILE)
            .exists());
        assert!(!group
            .join(crate::commands::seen_posts::SEEN_POSTS_FILE)
            .exists());
        assert!(!group
            .join(crate::commands::display_names::DISPLAY_NAMES_FILE)
            .exists());
        assert!(!group
            .join(crate::commands::conversation_nicknames::CONVERSATION_NICKNAMES_FILE)
            .exists());
        assert!(group.join("push_context.json").exists());
        // Nothing to remove is a success, not a failure.
        wipe_group_names(&group).unwrap();
        std::fs::remove_dir_all(&group).ok();
    }

    /// The factory wipe takes the App Group's seed mirror too: since channel-encryption section 27 it
    /// is the iPhone's ONLY copy, and no lifecycle copy replaces it any more - left there, every seed
    /// of the wiped install would outlive the wipe. Taken under the writers' lock, which stays.
    #[test]
    fn the_wipe_removes_the_app_group_seed_mirror() {
        let group = temp_dir("group-seeds");
        std::fs::write(group.join("graine_seeds.json"), b"CNSEAL1-sealed").unwrap();
        std::fs::write(group.join("push_context.json"), b"{}").unwrap();

        wipe_app_group(&group).unwrap();

        assert!(!group.join("graine_seeds.json").exists());
        assert!(group.join("graine_seeds.lock").exists());
        assert!(!group.join("push_context.json").exists());
        // Nothing to remove is a success, not a failure.
        wipe_app_group(&group).unwrap();
        std::fs::remove_dir_all(&group).ok();
    }

    /// The factory wipe empties the App Group container but for what it names as surviving: the
    /// account files the deletion sweeps there (the bearer-carrying context, the wake cache, the
    /// outbox), the device-notice ledger and a file nobody listed all go; the seed mirror's lock stays. Mutation: drop the call to
    /// `wipe_group_remainder` and the first assertions fail.
    #[test]
    fn the_wipe_empties_the_app_group_but_for_what_it_names() {
        let group = temp_dir("group-remainder");
        for name in [
            "push_context.json",
            "fcm_message_cache.ndjson",
            "outbox_pending.ndjson",
            "message_donations_owner",
            "a_file_added_after_this_wipe_was_written",
        ] {
            std::fs::write(group.join(name), b"x").unwrap();
        }
        std::fs::create_dir_all(group.join("device_notices/acct")).unwrap();
        std::fs::write(group.join("device_notices/acct/n"), b"x").unwrap();
        std::fs::write(group.join("graine_seeds.lock"), b"").unwrap();

        wipe_app_group(&group).unwrap();

        for gone in [
            "push_context.json",
            "fcm_message_cache.ndjson",
            "outbox_pending.ndjson",
            "message_donations_owner",
            "a_file_added_after_this_wipe_was_written",
            "device_notices",
        ] {
            assert!(!group.join(gone).exists(), "{gone} survived the wipe");
        }
        assert!(
            group.join("graine_seeds.lock").exists(),
            "the seed lock was wrongly removed"
        );
        wipe_app_group(&group).unwrap();
        std::fs::remove_dir_all(&group).ok();
    }

    /// The factory wipe takes the store's quarantine too: what a conflict after a downgrade
    /// displaced is the wiped install's data like the rest.
    #[test]
    fn the_wipe_removes_the_stores_quarantine() {
        let group = temp_dir("group-quarantine");
        let quarantine = group.join(crate::backup_exclusion::SUPERSEDED_DIR);
        std::fs::create_dir_all(quarantine.join("shared_inbox")).unwrap();
        std::fs::write(quarantine.join("graine_seeds.json"), b"v1").unwrap();

        wipe_app_group(&group).unwrap();

        assert!(!quarantine.exists());
        wipe_app_group(&group).unwrap();
        std::fs::remove_dir_all(&group).ok();
    }

    /// And it must not take the OTHER flags with it - `biometricPromptDismissed` lives in the same
    /// file and is written by a different call site.
    #[test]
    fn removing_one_flag_keeps_the_others() {
        let dir = temp_dir("flags-kept");
        let path = dir.join("native_flags.json");
        std::fs::write(
            &path,
            br#"{"biometricConfigured":true,"biometricPromptDismissed":true}"#,
        )
        .unwrap();

        remove_flag(&dir, "biometricConfigured").unwrap();

        let left: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            left["biometricPromptDismissed"],
            serde_json::Value::Bool(true)
        );
        assert!(left.get("biometricConfigured").is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A wipe that already deleted the file calls this anyway, and it must not recreate it.
    #[test]
    fn removing_a_flag_from_nothing_creates_nothing() {
        let dir = temp_dir("flags-gone");
        remove_flag(&dir, "biometricConfigured").unwrap();
        assert!(!dir.join("native_flags.json").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A fresh install has neither directory, and a wipe with nothing to do is not a failure -
    /// `deviceReset.ts` runs this on the login page, where there may never have been an account.
    #[test]
    fn nothing_to_wipe_is_not_a_failure() {
        let dir = temp_dir("empty");
        wipe_app_data(&dir).unwrap();
        wipe_app_data(&dir.join("never-existed")).unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A deletion removes THAT account's database and its side files, and leaves another account's
    /// database and the per-install `mls.bin` exactly where they were.
    #[test]
    fn remove_user_database_touches_only_that_account() {
        let dir = std::env::temp_dir().join(format!("canari_del_local_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for f in [
            "canari_a.db",
            "canari_a.db-wal",
            "canari_a.db-shm",
            "canari_b.db",
            "canari_b.db-wal",
            "mls.bin",
        ] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        assert_eq!(remove_user_database(&dir, "a", true).unwrap(), 3);
        assert!(!dir.join("canari_a.db").exists());
        assert!(!dir.join("canari_a.db-wal").exists());
        assert!(dir.join("canari_b.db").exists());
        assert!(dir.join("canari_b.db-wal").exists());
        assert!(dir.join("mls.bin").exists());
        // Idempotent when nothing is expected: a resumed wipe finds nothing and succeeds.
        assert_eq!(remove_user_database(&dir, "a", false).unwrap(), 0);
        // But nothing where a database was KNOWN to exist is the wrong directory: a failure.
        assert!(remove_user_database(&dir, "a", true).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A MiConnect subject may be an email or carry dots: accepted, and only its own file goes.
    #[test]
    fn remove_user_database_accepts_an_email_like_id() {
        let dir =
            std::env::temp_dir().join(format!("canari_del_local_mail_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for f in ["canari_a.b@x.fr.db", "canari_a.db", "canari_b@x.fr.db"] {
            std::fs::write(dir.join(f), b"x").unwrap();
        }
        assert_eq!(remove_user_database(&dir, "a.b@x.fr", true).unwrap(), 1);
        assert!(!dir.join("canari_a.b@x.fr.db").exists());
        assert!(dir.join("canari_a.db").exists());
        assert!(dir.join("canari_b@x.fr.db").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An id that could leave the app data directory is refused, never sanitised.
    #[test]
    fn remove_user_database_refuses_a_path_like_id() {
        let dir = std::env::temp_dir();
        for bad in ["", "../x", "a/b", "a\\b", "a:b", "a b"] {
            assert!(remove_user_database(&dir, bad, false).is_err(), "{bad:?}");
        }
        assert!(remove_user_database(&dir, &"a".repeat(256), false).is_err());
    }

    // ---- the foreground checkpoint's compare-and-swap, as the resume reload adopts its token ----

    /// ANOTHER WRITER OF THE SLOT (a background engine), through the one door every writer uses: it
    /// moves the slot's generation, which a bare `std::fs::write` (the `persist` helper above) does not.
    fn another_writer_persists(manager: &MlsManager, path: &Path) {
        let key = mls_core::crypto::decode_base64_to_32_bytes(DEV_KEY_B64).unwrap();
        let sealed = manager.save_encrypted_with_key(&key).unwrap();
        let _guard = mls_bin_write_lock().lock().unwrap();
        write_slot_mls_bin(path, &sealed).unwrap();
    }

    /// The page's own checkpoint of `manager`, as `write_mls_state_blob` writes it.
    fn page_checkpoint(
        manager: &MlsManager,
        path: &Path,
    ) -> Result<(), crate::concurrency::SlotWriteError> {
        let key = mls_core::crypto::decode_base64_to_32_bytes(DEV_KEY_B64).unwrap();
        let sealed = manager.save_encrypted_with_key(&key).unwrap();
        let _guard = mls_bin_write_lock().lock().unwrap();
        crate::concurrency::write_foreground_checkpoint_held(path, &sealed)
    }

    fn is_stale<T: std::fmt::Debug>(r: Result<T, crate::concurrency::SlotWriteError>) -> bool {
        matches!(r, Err(crate::concurrency::SlotWriteError::Stale(_)))
    }

    /// A RELOAD ADOPTS THE GENERATION IT READ. A write by another writer after it is refused at the
    /// page's next checkpoint, the file keeps what the engine wrote, and only the next reload lets the
    /// page write again - two writers with interleaved generations, through the real reload.
    #[test]
    fn a_reload_adopts_the_generation_it_read_and_a_later_engine_write_refuses_the_checkpoint() {
        let dir = temp_dir("cas-reload");
        let path = dir.join("mls.bin");
        let mut manager = MlsManager::load_or_create("u-cas-reload", "d1", None).unwrap();
        manager.create_group("g-cas-reload".to_string()).unwrap();

        // The engine wrote a file the page never read.
        another_writer_persists(&manager, &path);
        let engine_bytes = std::fs::read(&path).unwrap();
        assert!(
            is_stale(page_checkpoint(&manager, &path)),
            "the page descends from no generation of this file yet"
        );
        assert_eq!(
            std::fs::read(&path).unwrap(),
            engine_bytes,
            "nothing was written"
        );

        let mut live = Some(manager);
        let outcome = reload_into(&mut live, &path, "u-cas-reload", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::Reloaded);
        page_checkpoint(live.as_ref().unwrap(), &path).expect("the reload read this generation");
        page_checkpoint(live.as_ref().unwrap(), &path)
            .expect("and the page's own write is its own");

        // Interleaved: the engine writes again; the page is refused again, then reads, then writes.
        another_writer_persists(live.as_ref().unwrap(), &path);
        assert!(is_stale(page_checkpoint(live.as_ref().unwrap(), &path)));
        let outcome = reload_into(&mut live, &path, "u-cas-reload", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::Reloaded);
        page_checkpoint(live.as_ref().unwrap(), &path).expect("re-read, so it lands");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE CASE THE ENTRY NAMES: the resume reload is refused (`LiveAhead`) and the live state is
    /// persisted over a file a background engine wrote. The persist is refused UNTIL the reload has read
    /// that file; the refused reload reads and grades it (what it erases is reported), adopts its
    /// generation, and the persist then lands. A SECOND engine write after that is refused again.
    #[test]
    fn a_live_ahead_persist_lands_only_over_a_file_the_reload_has_read() {
        let dir = temp_dir("cas-live-ahead");
        let path = dir.join("mls.bin");
        let gid = "g-cas-live-ahead";
        let mut alice = MlsManager::load_or_create("u-cla-alice", "d1", None).unwrap();
        let mut bob = MlsManager::load_or_create("u-cla-bob", "d1", None).unwrap();
        alice.create_group(gid.to_string()).unwrap();
        let kp = bob.generate_key_package().unwrap();
        let (_, welcome, _, _) = alice.add_members_bulk(gid, &[&kp]).unwrap();
        alice.merge_pending_commit_for(gid).unwrap();
        let tree = alice.export_ratchet_tree_for(gid).unwrap();
        bob.process_welcome(welcome.as_deref().unwrap(), Some(&tree))
            .unwrap();
        // The file an engine wrote, then a frame the live manager read AFTER it.
        another_writer_persists(&bob, &path);
        let frame = alice.send_message(gid, b"read by the page only").unwrap();
        bob.process_incoming_message(gid, &frame).unwrap();
        let engine_bytes = std::fs::read(&path).unwrap();

        assert!(
            is_stale(page_checkpoint(&bob, &path)),
            "before the reload has read the file, the persist would be a blind write"
        );
        assert_eq!(std::fs::read(&path).unwrap(), engine_bytes);
        // The export of the refused attempt cleared the flag; the real checkpoint raises it again on a
        // failed write (`restore_ratchet_flag_after_failed_write`), and so does this test.
        bob.restore_unsaved_ratchet_advance();

        let mut live = Some(bob);
        let outcome = reload_into(&mut live, &path, "u-cla-bob", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::LiveAhead);
        page_checkpoint(live.as_ref().unwrap(), &path)
            .expect("the refused reload READ the file and graded it: the persist it obliges lands");
        assert_ne!(std::fs::read(&path).unwrap(), engine_bytes);

        another_writer_persists(live.as_ref().unwrap(), &path);
        assert!(
            is_stale(page_checkpoint(live.as_ref().unwrap(), &path)),
            "an engine write after that read is refused again"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A DECRYPT THAT FAILS ADOPTS NOTHING (the wiki's "a read that failed adopts nothing" holds for the
    /// refused reload's report too): the live-ahead report reads bytes that do not open under the key,
    /// so the generation stays unread and the checkpoint stays refused. Fails if the adoption happens
    /// before the bytes are opened.
    #[test]
    fn a_live_ahead_report_over_bytes_that_do_not_open_adopts_nothing() {
        let dir = temp_dir("cas-live-ahead-undecryptable");
        let path = dir.join("mls.bin");
        let (mut alice, bob, gid) = crate::concurrency::test_support::joined_pair("cas-undecrypt");
        another_writer_persists(&bob, &path);
        let frame = alice.send_message(&gid, b"read by the page only").unwrap();
        let mut bob = bob;
        bob.process_incoming_message(&gid, &frame).unwrap();
        let wrong_key = "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
        let erased = report_what_keeping_the_live_state_loses(
            &bob,
            &path,
            "cas-undecrypt-bob",
            "d1",
            wrong_key,
        );
        let refused = erased.expect_err("the file does not open under another key");
        assert!(
            refused.starts_with(crate::state::MLS_RELOAD_UNREADABLE),
            "typed back to the WebView, never a silent loop: {refused}"
        );
        bob.restore_unsaved_ratchet_advance();
        assert!(
            is_stale(page_checkpoint(&bob, &path)),
            "unopened bytes were not read: the persist is still a blind write"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE WIRING OF THE ERROR: both reload branches that KEEP the live state over a file (epoch
    /// regression, live-ahead) go through `foreground_adopts_over_unread_writes`, so an engine write the
    /// live manager never read is said. Reverting either call site to a plain adoption leaves nothing
    /// said and fails here; a reload that read the generation it already descended from says nothing.
    #[test]
    fn both_branches_that_keep_the_live_state_say_the_writes_they_never_read() {
        // Epoch regression after an engine write the live manager never read.
        let dir = temp_dir("cas-wiring-regression");
        let path = dir.join("mls.bin");
        let mut live_manager = MlsManager::load_or_create("u-cas-wire-r", "d1", None).unwrap();
        crate::concurrency::foreground_adopts_current_slot("test: the manager read the slot");
        another_writer_persists(&live_manager, &path);
        live_manager
            .create_group("g-cas-wire-regress".to_string())
            .unwrap();
        let _ = crate::concurrency::take_unread_report_for_test();
        let mut live = Some(live_manager);
        let outcome = reload_into(&mut live, &path, "u-cas-wire-r", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::EpochRegression);
        let said = crate::concurrency::take_unread_report_for_test()
            .expect("the epoch-regression adoption said the write it never read");
        assert!(said.contains("over 1 write(s)"), "{said}");
        assert!(said.contains("epoch regression"), "{said}");
        std::fs::remove_dir_all(&dir).ok();

        // Live-ahead after an engine write the live manager never read.
        let dir = temp_dir("cas-wiring-live-ahead");
        let path = dir.join("mls.bin");
        let (mut alice, bob, gid) = crate::concurrency::test_support::joined_pair("cas-wire-la");
        crate::concurrency::foreground_adopts_current_slot("test: the manager read the slot");
        another_writer_persists(&bob, &path);
        let frame = alice.send_message(&gid, b"read by the page only").unwrap();
        let mut bob = bob;
        bob.process_incoming_message(&gid, &frame).unwrap();
        let _ = crate::concurrency::take_unread_report_for_test();
        let mut live = Some(bob);
        let outcome = reload_into(&mut live, &path, "cas-wire-la-bob", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::LiveAhead);
        let said = crate::concurrency::take_unread_report_for_test()
            .expect("the live-ahead adoption said the write it never read");
        assert!(said.contains("over 1 write(s)"), "{said}");
        assert!(said.contains("live-ahead"), "{said}");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A LIVE-AHEAD RELOAD OVER A FILE THAT DOES NOT OPEN UNDER THE SESSION KEY is typed back
    /// (`MLS_RELOAD_UNREADABLE`), as the epoch-regression path types it: refusing and reloading for
    /// ever was the alternative. Nothing is adopted.
    #[test]
    fn a_live_ahead_reload_over_an_unopenable_file_is_typed_unreadable() {
        let dir = temp_dir("cas-live-ahead-typed");
        let path = dir.join("mls.bin");
        let (mut alice, bob, gid) = crate::concurrency::test_support::joined_pair("cas-la-typed");
        another_writer_persists(&bob, &path);
        let frame = alice.send_message(&gid, b"read by the page only").unwrap();
        let mut bob = bob;
        bob.process_incoming_message(&gid, &frame).unwrap();
        let mut live = Some(bob);
        let wrong_key = "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
        let refused = reload_into(&mut live, &path, "cas-la-typed-bob", "d1", wrong_key)
            .expect_err("typed, so the session reopens at the PIN gate");
        assert!(
            refused.starts_with(crate::state::MLS_RELOAD_UNREADABLE),
            "{refused}"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A MISSING FILE IS ONE ANSWER ON BOTH PATHS: the plain reload (`NothingOnDisk`) and the refused
    /// reload's report both adopt the generation without an ERROR, because nothing is on disk to erase.
    #[test]
    fn a_missing_file_is_adopted_the_same_way_by_both_reload_paths() {
        let dir = temp_dir("cas-missing");
        let path = dir.join("mls.bin");
        let manager = MlsManager::load_or_create("u-cas-missing", "d1", None).unwrap();
        let _ = crate::concurrency::take_unread_report_for_test();
        let erased = report_what_keeping_the_live_state_loses(
            &manager,
            &path,
            "u-cas-missing",
            "d1",
            DEV_KEY_B64,
        );
        assert_eq!(erased, Ok(None));
        assert!(crate::concurrency::take_unread_report_for_test().is_none());
        let mut live = Some(manager);
        let outcome = reload_into(&mut live, &path, "u-cas-missing", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::NothingOnDisk);
        assert!(crate::concurrency::take_unread_report_for_test().is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An EPOCH REGRESSION keeps the live state over the file after reading it, so the live state's
    /// next checkpoint lands; before that read it was refused.
    #[test]
    fn an_epoch_regression_reload_adopts_the_generation_it_graded() {
        let dir = temp_dir("cas-regression");
        let path = dir.join("mls.bin");
        let mut live_manager = MlsManager::load_or_create("u-cas-regress", "d1", None).unwrap();
        another_writer_persists(&live_manager, &path);
        live_manager
            .create_group("g-cas-regress".to_string())
            .unwrap();
        assert!(is_stale(page_checkpoint(&live_manager, &path)));

        let mut live = Some(live_manager);
        let outcome = reload_into(&mut live, &path, "u-cas-regress", "d1", DEV_KEY_B64).unwrap();
        assert_eq!(outcome, ReloadOutcome::EpochRegression);
        page_checkpoint(live.as_ref().unwrap(), &path).expect("graded, so the persist lands");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A reload that could not READ the file adopts nothing: it errors, and the checkpoint stays
    /// refused instead of writing over bytes nobody read.
    #[test]
    fn a_reload_that_cannot_open_the_file_adopts_nothing() {
        let dir = temp_dir("cas-unreadable");
        let path = dir.join("mls.bin");
        let manager = MlsManager::load_or_create("u-cas-unreadable", "d1", None).unwrap();
        another_writer_persists(&manager, &path);
        let mut live = Some(manager);
        let wrong_key = "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
        let refused = reload_into(&mut live, &path, "u-cas-unreadable", "d1", wrong_key);
        assert!(refused.is_err(), "the file does not open under another key");
        assert!(is_stale(page_checkpoint(live.as_ref().unwrap(), &path)));
        std::fs::remove_dir_all(&dir).ok();
    }
}
