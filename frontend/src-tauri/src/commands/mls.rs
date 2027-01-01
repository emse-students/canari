//! MLS Tauri commands: initialisation, groups, encryption, decryption.

use crate::concurrency::{
    checkpoint_live_manager, checkpoint_live_manager_with_change, write_mls_state_blob,
    ForegroundCritical,
};
use crate::keystore_bridge::PluginDeviceKeyStore;
use crate::state::{
    decrypt_messages_batch, AppState, BatchDecryptItem, DecryptedFrame, KeyPackageBatchResult,
    PendingDb,
};
use mls_core::pending_submission::PendingSubmissionRead;
use mls_core::{DecryptErrorKind, MlsManager, StateLoadRefusal};
use std::sync::Mutex;

/// The two situational inputs of [`initialiser_mls`], grouped so the command keeps a workable
/// arity. Every field is optional and the whole struct defaults, so a frontend that sends nothing
/// still initialises - neither input is required for a normal login.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct InitMlsOptions {
    /// One-shot migration path for `mls.bin` files written before v0.11.0, sealed in the Argon2id
    /// envelope `[salt (16) || nonce (12) || ciphertext]` keyed on the raw PIN. Nothing ever
    /// rewrote them, so on the first v0.11.x launch they fail to decrypt exactly like a snapshot
    /// sealed with another device's key. When it is supplied and the normal load fails, the legacy
    /// envelope is tried once; on success the snapshot is re-sealed under the device key and
    /// written back, so the conversion happens at most once per install.
    pub legacy_pin: Option<String>,
    /// Localized text for the sheet that biometric mode raises. This is the only command that can
    /// supply it: the native keystore plugin has no access to the app's message catalogue, and the
    /// frontend is the only layer that knows the active locale.
    pub biometric_prompt: Option<tauri_plugin_keystore::BiometricPromptText>,
    /// READ `mls.bin` HERE INSTEAD OF BEING HANDED IT, and the reason this flag exists rather than
    /// being inferred: an absent `encrypted_state` already means something, and it means FIRST
    /// INSTALL - the load below then fresh-starts, which rotates the device identity. "There is no
    /// state" and "the state is on disk, not in this argument" are two different facts and a
    /// missing array cannot carry both, so the caller states which one it means.
    pub state_on_disk: Option<bool>,
    /// Biometric mode only: read the keystore key WITHOUT a biometric sheet. Set by the frontend
    /// when the user's unlock cadence is "every 12h" and a prompted unlock happened inside that
    /// window - see `biometricCadence.ts`, which owns that decision. Absent means prompt, as before.
    pub unattended_key_read: Option<bool>,
    /// A FRESH START THAT KNOWINGLY REPLACES THE SLOT'S STATE: the device identity rotation, after this
    /// account's state failed to open under a cause no PIN repairs. Every other fresh start is refused
    /// over a slot that holds a state (`fresh_start_refusal`), because the caller decided "no state"
    /// on an answer that did not see it - so the one that means to replace it says so.
    pub replaces_unopened_state: Option<bool>,
}

/// Initialises the MLS manager for this session and caches its at-rest key.
///
/// **IT REJECTS WITH A [`StateLoadRefusal`] - `{ code, message }` - AND NEVER WITH A SENTENCE.** The
/// code is decided on the `MlsError` variant (`state_load_code`): a verdict about the saved bytes
/// (`STATE_ALTERED`, `STATE_KEY_MISMATCH`, `STATE_UNDECRYPTABLE`, `IDENTITY_MISMATCH`), an empty
/// keystore (`KEYSTORE_KEY_UNAVAILABLE`), or `null` for anything untyped. `TauriMlsService` turns it
/// into a typed error at the invoke boundary, so no frontend code reads a recovery out of `message`.
/// No older native build has to be understood: the app EMBEDS its frontend, so both halves ship
/// together.
#[tauri::command]
pub(crate) async fn initialiser_mls(
    app: tauri::AppHandle,
    user_id: String,
    device_id: String,
    device_key_b64: String,
    encrypted_state: Option<Vec<u8>>,
    opts: Option<InitMlsOptions>,
    state: tauri::State<'_, AppState>,
) -> Result<String, StateLoadRefusal> {
    let opts = opts.unwrap_or_default();
    let legacy_pin = opts.legacy_pin;
    let state_on_disk = opts.state_on_disk;
    let manager_state = state.mls_manager.clone();
    let device_key_state = state.device_key.clone();
    let keystore = PluginDeviceKeyStore::new(app.clone())
        .with_prompt(opts.biometric_prompt.unwrap_or_default())
        .unattended(opts.unattended_key_read == Some(true));

    // Empty device_key_b64 → biometric mode: the keystore holds the device key directly.
    // resolve_at_rest_key then takes Path A (retrieve_device_key), which triggers a single
    // BiometricPrompt on Android/iOS.
    let key_b64_opt = if device_key_b64.is_empty() {
        None
    } else {
        Some(device_key_b64)
    };
    let replaces_unopened_state = opts.replaces_unopened_state == Some(true);
    tauri::async_runtime::spawn_blocking(move || {
        let data_dir = tauri::Manager::path(&app)
            .app_data_dir()
            .map_err(|e| StateLoadRefusal::from(e.to_string()))?;
        // FIRST, BEFORE ANYTHING CAN FAIL: every exit that does not reach `install` - an `Err`, a
        // panic - ends the native session THIS ATTEMPT ESTABLISHED when the guard drops, so a failed
        // sign-in never leaves a manager or key installed, nor this process marked warm over no
        // manager. An attempt refused before its selection established nothing and ends nothing:
        // the session it was refused for is another sign-in's.
        let install = InstallGuard::new(manager_state, device_key_state);
        let request = SignIn {
            data_dir: &data_dir,
            user_id: &user_id,
            encrypted_state,
            state_on_disk,
            replaces_unopened_state,
        };
        sign_in(install, request, |encrypted_state, claim| {
            // Resolve the key explicitly instead of letting the loader do it internally: the
            // resolved key is cached below so later saves in this session (which arrive with an
            // empty device_key_b64 in biometric mode) never have to prompt again.
            let key = MlsManager::resolve_at_rest_key(
                &user_id,
                &device_id,
                encrypted_state.as_deref(),
                key_b64_opt,
                &keystore,
            )
            .map_err(StateLoadRefusal::from)?;
            let manager = load_state_with_key(
                &data_dir,
                claim,
                (&user_id, &device_id),
                encrypted_state,
                legacy_pin.as_deref(),
                &key,
            )?;
            Ok((manager, key))
        })
    })
    .await
    .map_err(|e| StateLoadRefusal::from(e.to_string()))?
}

/// Ends the native MLS session when an [`initialiser_mls`] attempt is dropped without installing - an
/// `Err` from any step, or a panic - so a failed install leaves the slot EMPTY BY CONSTRUCTION rather
/// than by a reset each error branch must remember.
///
/// **WHY A FAILED INSTALL ENDS THE SESSION RATHER THAN KEEPING THE ONE BEFORE IT.** The slot is
/// process-wide and a sign-out on a phone is an in-app navigation: when account B's install fails
/// (another account's state, a refused key), what the slot still held was account A's manager and
/// key, and a later command could act on A's state under B's session.
///
/// **IT ENDS ONLY THE SESSION THIS ATTEMPT ESTABLISHED** (review of #2919): the session is the one its
/// selection claimed ([`crate::concurrency::SessionClaim`]). An attempt refused before or by its
/// selection - "a foreground MLS session is still open" - holds no claim, and ending the session then
/// cleared ANOTHER sign-in's warm mark while its manager loaded, letting a background engine write
/// under it and a third selection switch the slot under it. A claim a later selection superseded
/// ends nothing either.
/// What one `initialiser_mls` asks of the slot, its arguments resolved.
struct SignIn<'a> {
    data_dir: &'a std::path::Path,
    user_id: &'a str,
    /// Bytes the caller supplied (the old-PIN recovery, the migration retry), or `None`.
    encrypted_state: Option<Vec<u8>>,
    /// `Some(true)`: the state is on disk and read here rather than handed over.
    state_on_disk: Option<bool>,
    /// The rotation's fresh start, which replaces the state that did not open
    /// ([`InitMlsOptions::replaces_unopened_state`]).
    replaces_unopened_state: bool,
}

/// THE WHOLE OF `initialiser_mls` THAT TOUCHES THE SLOT, in order: the selection (which claims the
/// session), the fresh-start guard, the claimed read of `mls.bin`, the `load` (the key resolution and
/// the decrypt, handed in so a test drives this exact sequence with the slowness of a biometric sheet
/// or an Argon2 in the middle), and the install. Every write a sign-in makes into the slot - the
/// legacy re-seal inside `load`, the owner record and the background-stage report inside
/// [`InstallGuard::install`] - happens under [`crate::concurrency::while_claim_current`], so a sign-in
/// whose session was ended while it loaded writes NOTHING (round 4 of the review of #2919: it wrote
/// its owner over the next account's slot and cleared that account's stage ledger).
fn sign_in(
    mut install: InstallGuard,
    request: SignIn<'_>,
    load: impl FnOnce(
        Option<Vec<u8>>,
        crate::concurrency::SessionClaim,
    ) -> Result<(MlsManager, [u8; 32]), StateLoadRefusal>,
) -> Result<String, StateLoadRefusal> {
    let SignIn {
        data_dir,
        user_id,
        encrypted_state,
        state_on_disk,
        replaces_unopened_state,
    } = request;
    // EVERY REFUSAL IS HANDED TO THE GUARD BEFORE IT PROPAGATES, so the guard knows WHY it did not
    // install and an expected one (a cancelled biometric sheet) is not logged as a failure.
    let attempt = |install: &mut InstallGuard| -> Result<(MlsManager, [u8; 32]), StateLoadRefusal> {
        // THE SLOT IS GIVEN TO THIS ACCOUNT BEFORE ANYTHING READS OR SEALS IT, ON EVERY PATH
        // (`mls_account_state.rs`): the previous account's state is parked under the account its
        // owner record names and this account's own parked state comes back - renamed, never
        // rewritten. A refusal stops the sign-in with nothing moved and nothing written; an
        // unfinished move is typed (`SLOT_MOVE_UNFINISHED`), anything else carries a `null` code.
        // The process is marked warm in the selection's own hold, and the claim that hold returns
        // is what every later step of THIS sign-in is checked against.
        let selection = install.select(data_dir, user_id)?;
        let claim = install.claimed()?;
        // A FRESH START OVER A SAVED STATE IS REFUSED, whatever the selection (round 4): the caller
        // chose "no state" on an answer that did not see it. Only the rotation says it replaces one.
        if let Some(refusal) = crate::commands::mls_account_state::fresh_start_refusal(
            selection,
            encrypted_state.is_none() && state_on_disk != Some(true),
            replaces_unopened_state,
            data_dir,
        ) {
            log::error!("[MLS] fresh start refused, nothing sealed: {refusal}");
            return Err(StateLoadRefusal::from(refusal));
        }
        // THE BLOB NEVER HAS TO CROSS THE BRIDGE - see `read_mls_state_blob` for what it cost when it
        // did. `state_on_disk` is only honoured when the caller supplied no bytes. EITHER WAY THE
        // FOREGROUND IS MARKED BEFORE ANY BYTES ARE TRUSTED, and the read happens under the write
        // lock, both only while THIS sign-in's session is current.
        let encrypted_state = match (encrypted_state, state_on_disk) {
            (None, Some(true)) => crate::concurrency::foreground_load_mls_bin_claimed(
                &data_dir.join("mls.bin"),
                claim,
            )?,
            (supplied, _) => {
                crate::concurrency::foreground_claims_supplied_state(claim)
                    .map_err(|e| e.to_string())?;
                supplied
            }
        };
        install.starts_fresh = encrypted_state.is_none();
        load(encrypted_state, claim)
    };
    match attempt(&mut install) {
        Ok((manager, key)) => {
            install.install(manager, key)?;
            Ok("MLS Initialized".into())
        }
        Err(refusal) => {
            install.refused(&refusal);
            Err(refusal)
        }
    }
}

struct InstallGuard {
    manager_state: std::sync::Arc<Mutex<Option<MlsManager>>>,
    device_key_state: std::sync::Arc<Mutex<Option<[u8; 32]>>>,
    outcome: InstallOutcome,
    /// The session this attempt's selection claimed, `None` until [`InstallGuard::select`] succeeds.
    claim: Option<crate::concurrency::SessionClaim>,
    /// The data directory and the account the selection gave the slot to - where the install records
    /// the owner and reports the background stages.
    selected: Option<(std::path::PathBuf, String)>,
    /// This attempt loaded no state: its manager is a FRESH one, whose install requires the slot to
    /// be still empty.
    starts_fresh: bool,
}

/// How an [`initialiser_mls`] attempt ended, as [`InstallGuard`] knows it when it drops - a TYPE, so
/// the level of its line is decided on why the install did not happen, never on a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum InstallOutcome {
    /// Nothing was handed over: an `Err` that skipped [`InstallGuard::refused`], or a panic. A real
    /// failure, accused.
    Unreported,
    /// The one success exit.
    Installed,
    /// Biometric mode found no key - a cancelled or refused sheet, a wiped entry. EXPECTED: the
    /// frontend hands the user to the PIN modal, so it is no failure and does not warn.
    NoKeystoreKey,
    /// The saved state is framed under another device key (`STATE_KEY_MISMATCH`) - the PIN was
    /// changed on another device. EXPECTED: the frontend offers the old-PIN recovery, so it does not
    /// warn either.
    SealedUnderAnotherKey,
    /// Any other refusal: a verdict on the saved bytes or an untyped failure. Accused.
    Refused,
}

impl InstallGuard {
    fn new(
        manager_state: std::sync::Arc<Mutex<Option<MlsManager>>>,
        device_key_state: std::sync::Arc<Mutex<Option<[u8; 32]>>>,
    ) -> Self {
        Self {
            manager_state,
            device_key_state,
            outcome: InstallOutcome::Unreported,
            claim: None,
            selected: None,
            starts_fresh: false,
        }
    }

    /// Gives the slot to `user_id` ([`crate::commands::mls_account_state::select_account_state`])
    /// and keeps the session claim the selection returns: from here on, a failure of this attempt
    /// ends that session, and before it nothing does.
    fn select(
        &mut self,
        data_dir: &std::path::Path,
        user_id: &str,
    ) -> Result<
        crate::commands::mls_account_state::Selection,
        crate::commands::mls_account_state::SelectionRefused,
    > {
        let (selection, claim) =
            crate::commands::mls_account_state::select_account_state(data_dir, user_id)?;
        self.claim = Some(claim);
        self.selected = Some((data_dir.to_path_buf(), user_id.to_string()));
        Ok(selection)
    }

    /// Records why this attempt will not install, before its refusal propagates: the code decides
    /// the drop's level ([`StateLoadRefusal::is_keystore_key_unavailable`],
    /// [`StateLoadRefusal::is_sealed_under_another_key`]), never its message.
    fn refused(&mut self, refusal: &StateLoadRefusal) {
        self.outcome = if refusal.is_keystore_key_unavailable()
            || refusal.is_keystore_prompt_dismissed()
            || refusal.is_keystore_read_failed()
        {
            InstallOutcome::NoKeystoreKey
        } else if refusal.is_sealed_under_another_key() {
            InstallOutcome::SealedUnderAnotherKey
        } else {
            InstallOutcome::Refused
        };
    }

    /// The session this attempt's selection claimed - every step after the selection needs it.
    fn claimed(&self) -> Result<crate::concurrency::SessionClaim, String> {
        self.claim
            .ok_or_else(|| "initialiser_mls reached its load without a selection".to_string())
    }

    /// Installs `manager` and its at-rest `key` - the one success exit. The key is written while the
    /// manager mutex is held, the order [`crate::concurrency::end_native_session`] takes them in.
    ///
    /// **ONLY WHILE THIS ATTEMPT'S SESSION IS STILL THE CURRENT ONE** (round 3 of the review of #2919):
    /// under the manager mutex, the device-key mutex and then [`crate::concurrency::mls_bin_write_lock`],
    /// the order every teardown takes them in, the claim is checked and the warm mark re-asserted in
    /// the same hold as the install ([`crate::concurrency::while_claim_current`]). A sign-in whose
    /// session a sign-out or another sign-in's failure ended while it loaded is REFUSED and its manager
    /// dropped: installed, it would be a live manager over a cleared warm mark, which a later
    /// selection would switch the slot under.
    ///
    /// **AND THE SIGN-IN'S TWO WRITES INTO THE SLOT ARE IN THAT SAME HOLD** (round 4 of the review of
    /// #2919): the owner record - the state is now proven to be this account's, `load_or_create`
    /// refused it otherwise - and the report of the background stages a Welcome left. Run outside it,
    /// a sign-in ended while it loaded wrote its owner over the NEXT account's slot and cleared that
    /// account's stage ledger. **THE OWNER RECORD IS LOAD-BEARING** (the switch parks by it, a push
    /// join is bound by it, `save_mls_state` writes by it), so a failure to write it fails the install.
    ///
    /// **AND ONLY OVER THE SLOT IT LOADED** (round 5): in the same hold, the slot's owner record must
    /// not name another account, and a FRESH start's slot must still hold no state. A write that
    /// reached the slot while this sign-in loaded - a backup restored by `save_mls_state` into the
    /// empty slot, which records its own account - would otherwise have its owner overwritten here
    /// and its bytes overwritten by this manager's first checkpoint. Refused, nothing is written.
    fn install(mut self, manager: MlsManager, key: [u8; 32]) -> Result<(), StateLoadRefusal> {
        let claim = self.claimed()?;
        let (data_dir, user_id) = self
            .selected
            .clone()
            .ok_or_else(|| "initialiser_mls reached its install without a selection".to_string())?;
        let starts_fresh = self.starts_fresh;
        let installed = {
            let mut slot = self
                .manager_state
                .lock()
                .map_err(|_| "Failed to lock state".to_string())?;
            let mut cached_key = self
                .device_key_state
                .lock()
                .map_err(|_| "Failed to lock device key".to_string())?;
            crate::concurrency::while_claim_current(claim, || -> Result<(), StateLoadRefusal> {
                let owner = crate::commands::storage::read_mls_state_owner(&data_dir)?;
                if owner.as_deref().is_some_and(|owner| owner != user_id) {
                    log::error!(
                        "[MLS] the slot's owner record names another account since this sign-in selected it - not installed"
                    );
                    return Err("the slot changed hands while this sign-in loaded"
                        .to_string()
                        .into());
                }
                if starts_fresh && crate::commands::mls_account_state::slot_holds_state(&data_dir)?
                {
                    log::error!(
                        "[MLS] a state was written into the slot while this fresh start loaded - not installed, nothing sealed over it"
                    );
                    return Err(
                        "a state was written into the slot while this sign-in loaded"
                            .to_string()
                            .into(),
                    );
                }
                crate::commands::storage::record_mls_state_owner(&data_dir, &user_id).map_err(
                    |e| {
                        log::error!(
                            "[MLS] initialiser_mls NOT installed: the owner of mls.bin could not be recorded ({e}) - the manager is dropped"
                        );
                        StateLoadRefusal::slot_owner_unrecorded(e)
                    },
                )?;
                // The fact that decides whether a state of unproven owner is ever offered to this
                // account (round 8 of the review of #2919). Its loss costs only that offer - the
                // account's own state is located by its owner record - so it is accused, not fatal.
                if let Err(e) = crate::commands::mls_account_state::record_account_opened_held(
                    &data_dir, &user_id,
                ) {
                    log::error!("[MLS] the account's opened marker was not written: {e}");
                }
                // A stage a background Welcome left in mls.bin is reported against what was loaded.
                crate::commands::storage::report_background_stages_held(&data_dir, &manager);
                *cached_key = Some(key);
                *slot = Some(manager);
                Ok(())
            })
        };
        match installed {
            Err(superseded) => {
                log::error!(
                    "[MLS] initialiser_mls NOT installed: {superseded} - the manager is dropped, nothing of this sign-in was written"
                );
                return Err(superseded.to_string().into());
            }
            Ok(Err(refusal)) => return Err(refusal),
            Ok(Ok(())) => {}
        }
        self.outcome = InstallOutcome::Installed;
        log::debug!("[MLS] manager and at-rest key installed");
        Ok(())
    }
}

impl Drop for InstallGuard {
    fn drop(&mut self) {
        if self.outcome == InstallOutcome::Installed {
            return;
        }
        let Some(claim) = self.claim else {
            // Refused before or by the selection: this attempt marked nothing warm and installed
            // nothing, so there is no session of ITS to end - and the one that refused it is
            // another sign-in's, which ending would leave loading under no warm mark.
            log::debug!(
                "[MLS] initialiser_mls did not install a manager ({:?}) and established no session - nothing ended",
                self.outcome
            );
            return;
        };
        match self.outcome {
            InstallOutcome::Installed => return,
            InstallOutcome::NoKeystoreKey => log::debug!(
                "[MLS] initialiser_mls found no keystore key (the PIN modal is next) - ending the native session so no previous one stays installed"
            ),
            InstallOutcome::SealedUnderAnotherKey => log::debug!(
                "[MLS] initialiser_mls found the state sealed under another device key (the old-PIN recovery is next) - ending the native session so no previous one stays installed"
            ),
            InstallOutcome::Unreported | InstallOutcome::Refused => log::warn!(
                "[MLS] initialiser_mls did not install a manager ({:?}) - ending the native session so no previous one stays installed",
                self.outcome
            ),
        }
        if let Err(e) = crate::concurrency::end_native_session_claimed(
            &self.manager_state,
            &self.device_key_state,
            claim,
            "failed initialiser_mls",
        ) {
            log::error!("[MLS] the teardown after a failed initialiser_mls failed: {e}");
        }
    }
}

/// Ends this process's native MLS session - the ONE teardown command, reached through the frontend's
/// one helper (`endNativeMlsSession`) at a sign-out, an account switch, a failed sign-in and a state
/// reset. With `sweep_state`, `mls.bin` and every file built from it go in the SAME hold
/// ([`crate::concurrency::end_native_session`]); without it they stay, because a sign-out keeps the
/// local state for the account's next sign-in.
#[tauri::command]
pub(crate) async fn terminer_session_mls(
    reason: String,
    sweep_state: bool,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), String> {
    let manager_state = state.mls_manager.clone();
    let device_key_state = state.device_key.clone();
    let data_dir = if sweep_state {
        Some(
            tauri::Manager::path(&app)
                .app_data_dir()
                .map_err(|e| e.to_string())?,
        )
    } else {
        None
    };
    // Off the async runtime: the teardown may wait for an in-flight checkpoint.
    tauri::async_runtime::spawn_blocking(move || {
        crate::concurrency::end_native_session(
            &manager_state,
            &device_key_state,
            data_dir.as_deref(),
            &reason,
        )
        .map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The load of a sign-in once its key is resolved: the state under `key`, and - when that fails and
/// the caller holds the PIN - the pre-v0.11.0 envelope re-sealed under `key`, written into the slot
/// ONLY ONCE IT LOADED AS THIS ACCOUNT (round 7 of the review of #2919: a legacy blob the PIN opens
/// may be ANOTHER account's under the same PIN - an unproven state offered to this one - and writing
/// it first rewrote that account's state under this account's key, for good).
fn load_state_with_key(
    data_dir: &std::path::Path,
    claim: crate::concurrency::SessionClaim,
    (user_id, device_id): (&str, &str),
    encrypted_state: Option<Vec<u8>>,
    legacy_pin: Option<&str>,
    key: &[u8; 32],
) -> Result<MlsManager, StateLoadRefusal> {
    let e = match MlsManager::load_with_key(user_id, device_id, encrypted_state.clone(), key) {
        Ok(manager) => return Ok(manager),
        Err(e) => e,
    };
    let resealed = match (&encrypted_state, legacy_pin) {
        (Some(blob), Some(pin)) => reseal_legacy_state_blob(blob, pin, key),
        _ => None,
    };
    let Some(resealed) = resealed else {
        let refusal = StateLoadRefusal::from(e);
        // OPENED UNDER THIS ACCOUNT'S OWN KEY: the device key derives from the account id, the PIN and
        // the salt (the hardware-held key is the account's keystore entry), so a state it opens was
        // sealed by THIS account - and an identity mismatch can only be its own older device id.
        if refusal.is_identity_mismatch() {
            unproven_verdict(
                data_dir,
                claim,
                user_id,
                UnprovenVerdict::OwnUnderAnotherDevice,
            );
        }
        return Err(refusal);
    };
    let manager = load_resealed_legacy_state(data_dir, claim, &resealed, |bytes| {
        MlsManager::load_with_key(user_id, device_id, Some(bytes), key)
    })
    .inspect_err(|refusal| {
        // OPENED BY THE PIN ALONE: a legacy envelope is sealed under Argon2(PIN, salt), which says
        // nothing of the account - another account with the same PIN opens it too. An identity
        // mismatch is then not proof of whose it is, but it is proof it is not THIS sign-in's: set
        // aside for the next account it is offered to.
        if refusal.is_identity_mismatch() {
            unproven_verdict(data_dir, claim, user_id, UnprovenVerdict::NotThisSignIns);
        }
    })?
    .ok_or_else(|| StateLoadRefusal::from(e))?;
    log::info!("[MLS] Pre-v0.11.0 mls.bin re-sealed under the device key.");
    Ok(manager)
}

/// What an `IDENTITY_MISMATCH` proves about a state of UNPROVEN owner (round 8 of the review of #2919),
/// decided by WHICH KEY opened it - never by reading the identity out of the message.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnprovenVerdict {
    /// The account's own key opened it: it is this account's, under an older device id. Its owner is
    /// recorded, so the identity rotation the frontend answers with replaces it as the account's own
    /// (`fresh_start_refusal` allows that only over `Selection::AlreadyInSlot`) - never stranded.
    OwnUnderAnotherDevice,
    /// The PIN alone opened it (a legacy envelope): it is not this sign-in's, whose it is unknown. Put
    /// back aside under the next name, offered to the next account a state has opened for here.
    NotThisSignIns,
}

/// Applies an [`UnprovenVerdict`] to the slot - only when it still holds a state NO owner record names
/// (an account's own state already has its record), and only while this sign-in's session is current.
fn unproven_verdict(
    data_dir: &std::path::Path,
    claim: crate::concurrency::SessionClaim,
    user_id: &str,
    verdict: UnprovenVerdict,
) {
    let applied = crate::concurrency::while_claim_current(claim, || -> Result<bool, String> {
        if crate::commands::storage::read_mls_state_owner(data_dir)?.is_some()
            || !crate::commands::mls_account_state::slot_holds_state(data_dir)?
        {
            return Ok(false);
        }
        match verdict {
            UnprovenVerdict::OwnUnderAnotherDevice => {
                crate::commands::storage::record_mls_state_owner(data_dir, user_id)?;
                log::warn!(
                    "[MLS] the unproven state opened under this account's key with an older device id - it is this account's, recorded as such"
                );
            }
            UnprovenVerdict::NotThisSignIns => {
                crate::commands::mls_account_state::return_unproven_aside_held(data_dir)?;
            }
        }
        Ok(true)
    });
    match applied {
        Ok(Ok(_)) => {}
        Ok(Err(e)) => log::error!("[MLS] the verdict on the unproven state was not applied: {e}"),
        Err(superseded) => {
            log::error!("[MLS] the verdict on the unproven state was not applied: {superseded}")
        }
    }
}

/// Opens a pre-v0.11.0 `mls.bin` (Argon2id, `[salt (16) || nonce (12) || ciphertext]`) with `pin`
/// and returns it sealed under `key` - WRITING NOTHING. The caller loads the result first and only
/// then persists it ([`load_resealed_legacy_state`], round 7 of the review of #2919: a blob the PIN
/// opens may be another account's under the same PIN, and was rewritten before its load refused it).
///
/// Returns `None` when the blob is not that envelope or `pin` does not open it - the caller then
/// keeps the original load error and falls back to recovery.
fn reseal_legacy_state_blob(blob: &[u8], pin: &str, key: &[u8; 32]) -> Option<Vec<u8>> {
    if blob.len() < 16 + 12 {
        return None;
    }
    let (salt, sealed) = blob.split_at(16);
    let legacy_key = mls_core::security::derive_key_from_pin_owned(pin.to_string(), salt).ok()?;
    let plain = mls_core::security::decrypt_blob(&legacy_key, sealed).ok()?;

    MlsManager::encrypt_state_blob_with_key(&plain, key)
        .map_err(|e| log::error!("[MLS] Re-sealing the legacy snapshot failed: {e}"))
        .ok()
}

/// LOADS a legacy snapshot re-sealed by [`reseal_legacy_state_blob`] and, only once it loaded as
/// this account, writes it into the slot. `Err` is the load's refusal, the slot untouched; `Ok(None)`
/// a load that succeeded and a write that did not (the caller keeps its original error, as before).
///
/// The write is here rather than left to the opportunistic save on the JS side: a snapshot left in
/// the legacy envelope replays the migration on every launch, and any failure in between resurfaces
/// as a bogus "PIN changed on another device". It happens ONLY while the sign-in's session is
/// current ([`crate::concurrency::while_claim_current`]): a sign-in ended while it loaded writes
/// nothing into a slot that may be another account's by now (round 4 of the review of #2919).
fn load_resealed_legacy_state(
    data_dir: &std::path::Path,
    claim: crate::concurrency::SessionClaim,
    resealed: &[u8],
    load: impl FnOnce(Vec<u8>) -> Result<MlsManager, mls_core::MlsError>,
) -> Result<Option<MlsManager>, StateLoadRefusal> {
    let manager = load(resealed.to_vec()).map_err(|e| {
        log::warn!("[MLS] the re-sealed legacy snapshot did not load - nothing written: {e}");
        StateLoadRefusal::from(e)
    })?;
    let path = data_dir.join("mls.bin");
    match crate::concurrency::while_claim_current(claim, || {
        crate::concurrency::write_slot_mls_bin(&path, resealed).inspect(|()| {
            // This sign-in wrote the new generation itself: its manager descends from it.
            crate::concurrency::foreground_adopts_current_slot(
                "the sign-in re-sealed a legacy state",
            );
        })
    }) {
        Ok(Ok(())) => Ok(Some(manager)),
        Ok(Err(e)) => {
            log::error!("[MLS] Persisting the re-sealed snapshot failed: {e}");
            Ok(None)
        }
        Err(superseded) => {
            log::error!("[MLS] the re-sealed snapshot is NOT written: {superseded}");
            Ok(None)
        }
    }
}

/// Resolve the at-rest key for a save: the caller's base64 key when it supplied one, otherwise
/// the key `initialiser_mls` cached for this session.
///
/// The JS layer passes an empty string on the biometric path, where it never holds the key.
fn session_at_rest_key(
    device_key_b64: &str,
    cached: &Mutex<Option<[u8; 32]>>,
) -> Result<[u8; 32], String> {
    if !device_key_b64.is_empty() {
        return mls_core::crypto::decode_base64_to_32_bytes(device_key_b64)
            .map_err(|e| format!("invalid device_key_b64: {e}"));
    }
    (*cached
        .lock()
        .map_err(|_| "Failed to lock device key".to_string())?)
    .ok_or_else(crate::state::manager_absent_error)
}

/// Returns the at-rest key [`initialiser_mls`] cached for this session, base64-encoded, or `None`
/// when no session has been initialised yet.
///
/// Biometric mode is the only caller. There the frontend calls `initialiser_mls` with an empty
/// `device_key_b64` and never learns the key - but the key seals more than `mls.bin`: locally
/// stored messages are AES-256-GCM blobs encrypted **in JS** (`db/sqlite.ts`) under that same key.
/// Without it every stored row fails to decrypt and every new row fails to be written, silently,
/// for the whole session.
///
/// Handing the cached copy back costs no second prompt, which reading the keystore again would.
/// It is also not a new exposure: on the PIN and vault paths `deriveDeviceKeyB64` produces this
/// exact key in the WebView to begin with - biometric mode was the one path where the frontend
/// was missing something it needs.
#[tauri::command]
pub(crate) async fn recuperer_cle_session_mls(
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    use base64::Engine;
    let cached = *state
        .device_key
        .lock()
        .map_err(|_| "Failed to lock device key".to_string())?;
    Ok(cached.map(|key| base64::engine::general_purpose::STANDARD.encode(key)))
}

/// Encrypts the live MLS state, writes `mls.bin`, and returns THE NUMBER OF BYTES WRITTEN.
///
/// IT RETURNS A LENGTH AND NOT THE BLOB, AND THAT IS THE WHOLE POINT OF THIS DOCBLOCK. This command
/// exists because handing the snapshot back to JS so that JS could write it cost a `number[]`
/// marshalling of the entire state - 2.0 s of a 3.7 s checkpoint on a Mi 9T, measured 2026-08-14.
/// The duplicate WRITE was removed then; the marshalling was not, because the command kept
/// returning `Vec<u8>`, which Tauri serialises as a JSON array of one number per byte. A 7.8 MB
/// snapshot crossed the bridge as ~7.8 million JSON integers on every checkpoint and once more in
/// front of the first screen, and **all four native call sites discarded it** - the return type was
/// web's meaning of `saveState` (where the bytes ARE the persistence, because IndexedDB still has
/// to be handed them) leaking into a platform that had already written the file.
///
/// The length is kept rather than nothing because a write that reports no size is a write nothing
/// can sanity-check, and eight bytes is not a cost.
///
/// `ledgers` are the app's staged ledger changes (`mls_core::app_ledgers`), applied to the live
/// manager BEFORE the export, so this write - and every later one, whoever makes it - carries them
/// in the same file as the ratchets they describe. Applied even when the write below fails: the live
/// manager is where they belong, and the next write of it takes them.
#[tauri::command]
pub(crate) async fn sauvegarder_mls_et_persister(
    device_key_b64: String,
    ledgers: Option<std::collections::HashMap<String, Option<String>>>,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<usize, String> {
    crate::concurrency::note_foreground_advance("sauvegarder_mls_et_persister");
    let manager_state = state.mls_manager.clone();
    let device_key_state = state.device_key.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // HELD ACROSS THE SERIALISE, NOT JUST THE WRITE. `save_encrypted_with_key` cost 48 s on a
        // Mi 9T; `write_mls_state_blob` is the first thing that refreshes the heartbeat deadline,
        // so without this the guard lapses mid-checkpoint on a backgrounded app and a background
        // engine writes back the state it loaded BEFORE this one started (see `concurrency.rs`).
        let _checkpoint = ForegroundCritical::enter();
        if let Some(changes) = ledgers.filter(|c| !c.is_empty()) {
            let mut lock = manager_state
                .lock()
                .map_err(|_| "Failed to lock state".to_string())?;
            let manager = lock
                .as_mut()
                .ok_or_else(|| "MLS Manager not initialized".to_string())?;
            manager.apply_app_ledgers(changes);
        }
        let key = session_at_rest_key(&device_key_b64, &device_key_state)?;
        // The manager lock spans the export only; the seal and the write run on the copy, in
        // checkpoint order - see `checkpoint_live_manager` for what that freed and what it kept.
        checkpoint_live_manager(&manager_state, &key, |sealed| {
            write_mls_state_blob(&app, sealed)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `kind_parts` (`["group"]` or `["direct", a, b]`) is given for a CONVERSATION: signed into the group
/// context once the marker gate is open, ignored while it is shut. A key group passes none.
#[tauri::command]
pub(crate) fn creer_groupe(
    group_id: String,
    kind_parts: Option<Vec<String>>,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("creer_groupe");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;

    // The gate is read inside mls-core BEFORE the kind is parsed: shut, this is `create_group`.
    match kind_parts {
        Some(parts) => manager.create_group_of_kind_parts(group_id, &parts),
        None => manager.create_group(group_id),
    }
    .map_err(|e| e.to_string())
}

/// Forgets the kind this device holds for a group that ended for good, never for a heal's forget
/// (`MlsManager::release_held_kind`).
#[tauri::command]
pub(crate) fn liberer_type_de_conversation(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("liberer_type_de_conversation");
    log::debug!(
        "liberer_type_de_conversation: group={}",
        group_id.get(..8).unwrap_or(&group_id)
    );
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager.release_held_kind(&group_id);
    Ok(())
}

/// What the signed group context says the conversation is: `[]` (a legacy group), `["group"]`,
/// `["direct", a, b]` or `["unreadable"]`.
#[tauri::command]
pub(crate) fn lire_type_de_conversation(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<Vec<String>, String> {
    log::debug!(
        "lire_type_de_conversation: group={}",
        group_id.get(..8).unwrap_or(&group_id)
    );
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;

    manager
        .conversation_kind_of(&group_id)
        .map(|r| r.to_parts())
        .map_err(|e| {
            log::error!(
                "lire_type_de_conversation failed: group={} err={}",
                group_id.get(..8).unwrap_or(&group_id),
                e
            );
            e.to_string()
        })
}

/// The app's staged ledger changes as both checkpoint bridges hand them over (`stateLedgers.ts`).
type StagedLedgers = Option<std::collections::HashMap<String, Option<String>>>;

/// Drops the private bundles for key packages the SERVER reported deleting, and checkpoints.
///
/// The list is always what the purge returned and never one this side derived: a row the purge
/// removed was still in the pool, which is the same as never having been handed out, while a row
/// absent for any other reason may be absent because a peer is about to send the Welcome built on
/// it. See `MlsManager::forget_key_packages`.
///
/// PERSISTS, because this is the only caller whose whole purpose is to make the state smaller. A
/// reclaim that is not written back is reclaimed again next session and never actually shrinks
/// `mls.bin` - which is the file the 3051-bundle measurement was taken on.
///
/// IT IS A CHECKPOINT (TAB-3b, 2026-12-05): the app calls it from inside its checkpoint body
/// (`checkpointWithChange`), behind the rows-before-ratchet holds, and hands it the staged `ledgers`,
/// which ride this write - see [`forget_and_checkpoint`]. So it ALWAYS writes, even when nothing was
/// forgotten: the app declares the ledgers it handed over durable once this answers.
#[tauri::command]
pub(crate) async fn oublier_key_packages(
    device_key_b64: String,
    key_packages: Vec<Vec<u8>>,
    ledgers: StagedLedgers,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<usize, String> {
    crate::concurrency::note_foreground_advance("oublier_key_packages");
    let manager_state = state.mls_manager.clone();
    let device_key_state = state.device_key.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Held across the serialise, as every foreground checkpoint does (`sauvegarder_mls_et_persister`).
        let _checkpoint = ForegroundCritical::enter();
        let key = session_at_rest_key(&device_key_b64, &device_key_state)?;
        forget_and_checkpoint(&manager_state, &key_packages, ledgers, &key, |sealed| {
            write_mls_state_blob(&app, sealed)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// [`oublier_key_packages`]'s checkpoint: the staged ledgers applied and the bundles forgotten under
/// the manager lock, then ONE export, sealed and written off it
/// ([`checkpoint_live_manager_with_change`]) - so the seen marks it carries describe exactly the
/// ratchets it makes durable, and a cold start after it re-reads them both. The ledgers stay applied
/// when the write fails, as the plain checkpoint leaves them: the live manager is where they belong,
/// and the next write of it takes them (the app restages them too). A forget is not undone on a
/// failed write: the bundles it dropped are still in the file on disk, the side a failure leaves.
fn forget_and_checkpoint(
    manager_state: &Mutex<Option<MlsManager>>,
    key_packages: &[Vec<u8>],
    ledgers: StagedLedgers,
    key: &[u8; 32],
    write: impl FnOnce(&[u8]) -> Result<(), crate::concurrency::SlotWriteError>,
) -> Result<usize, String> {
    let (forgotten, _) = checkpoint_live_manager_with_change(
        manager_state,
        key,
        |manager| {
            if let Some(changes) = ledgers.filter(|c| !c.is_empty()) {
                manager.apply_app_ledgers(changes);
            }
            let outcome = manager
                .forget_key_packages(key_packages)
                .map_err(|e| e.to_string())?;
            log::info!(
                "oublier_key_packages: {} forgotten, {} not held, {} unreadable",
                outcome.forgotten,
                outcome.not_held,
                outcome.unreadable
            );
            Ok(outcome.forgotten)
        },
        |_, _| {},
        write,
    )
    .map_err(crate::state::checkpoint_failure_error)?;
    Ok(forgotten)
}

/// The last-resort key package this state already holds, if it still has half its lifetime left -
/// READ ONLY. The key package round asks it first when the pool is full: a held package is
/// republished and nothing is minted or written, which is the ordinary round
/// (`TauriMlsService.generateKeyPackageImpl`, the web's `heldLastResortKeyPackage`). `None` means
/// the round must mint, through [`generer_key_packages_et_persister`].
///
/// **WHY A HELD PACKAGE IS ON DISK.** Only a mint puts one in the live manager, and a mint is undone
/// when its write fails ([`mint_and_checkpoint`]): a last-resort this answers was written by the round
/// that minted it. Before that undo existed, a failed write left the package live and unwritten, this
/// answered it, and it was published with no private half on disk.
#[tauri::command]
pub(crate) async fn last_resort_tenu(
    state: tauri::State<'_, AppState>,
) -> Result<Option<crate::state::DatedKeyPackagePayload>, String> {
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ordered = crate::concurrency::foreground_checkpoint_lock();
        let held = held_last_resort_in_order(&ordered, &manager_state, unix_now_secs()?)?;
        log::debug!("last_resort_tenu: held={}", held.is_some());
        Ok::<_, String>(held.map(Into::into))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// [`last_resort_tenu`]'s read, IN CHECKPOINT ORDER: the ordering lock, then the manager.
///
/// THE ORDERING LOCK IS WHAT MAKES THE ANSWER DURABLE (re-review of #4461). A mint releases the
/// manager lock after its export and seals and writes off it, for seconds on a large state; read
/// under the manager lock alone, this would answer a last-resort minted and NOT yet written, an
/// overlapping round would publish it, and a failed write (which takes it back) or a kill would
/// leave peers a package with no private half. The mint holds the ordering lock until its write
/// landed or was undone, so this waits for that.
///
/// `_ordered` is the proof the caller took the ordering lock first: the order is in the signature.
fn held_last_resort_in_order(
    _ordered: &crate::concurrency::CheckpointOrdered,
    manager_state: &Mutex<Option<MlsManager>>,
    now_secs: u64,
) -> Result<Option<mls_core::DatedKeyPackage>, String> {
    let lock = manager_state
        .lock()
        .map_err(|_| "Failed to lock state".to_string())?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .existing_last_resort_key_package(now_secs)
        .map_err(|e| e.to_string())
}

/// Seconds since the UNIX epoch, for the key-package lifetimes.
fn unix_now_secs() -> Result<u64, String> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|e| format!("System clock is before the UNIX epoch: {e}"))
}

#[tauri::command]
pub(crate) async fn key_package_a_clef_privee(
    key_package_bytes: Vec<u8>,
    state: tauri::State<'_, AppState>,
) -> Result<bool, String> {
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = manager_state
            .lock()
            .map_err(|_| "Failed to lock state".to_string())?;
        let manager = crate::state::live_manager(&lock)?;
        let has_private = manager
            .key_package_has_private(&key_package_bytes)
            .map_err(|e| e.to_string())?;
        Ok::<bool, String>(has_private)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether a public key package lists the conversation-kind type: false for a pre-phase-1 package
/// the server may still hold, which the one-time pool remint retires.
#[tauri::command]
pub(crate) async fn key_package_annonce_le_type_de_conversation(
    key_package_bytes: Vec<u8>,
    state: tauri::State<'_, AppState>,
) -> Result<bool, String> {
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = manager_state
            .lock()
            .map_err(|_| "Failed to lock state".to_string())?;
        let manager = crate::state::live_manager(&lock)?;
        manager
            .key_package_lists_conversation_kind(&key_package_bytes)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Mints a key package round - the last-resort fallback (republished while valid) and `count`
/// one-time packages - and checkpoints the state that holds their private halves.
///
/// IT IS A CHECKPOINT (TAB-3b, 2026-12-05): the app calls it from inside its checkpoint body
/// (`checkpointWithChange`), behind the rows-before-ratchet holds, and hands it the staged `ledgers`,
/// which ride this write - see [`mint_and_checkpoint`]. So it ALWAYS writes. The round that would
/// mint nothing (a full pool, a valid last-resort) never reaches it: the app asks
/// [`last_resort_tenu`] first and republishes what it answers.
///
/// THE MINT AND THE WRITE STAY ONE CRITICAL SECTION. Split into a mutation and a later checkpoint, a
/// resume reload between the two would install a `mls.bin` without the bundles just minted
/// (`recharger_mls_au_resume`, measured on the Mi 9T 2026-09-08), and they would be published with no
/// private half anywhere.
#[tauri::command]
pub(crate) async fn generer_key_packages_et_persister(
    device_key_b64: String,
    count: usize,
    ledgers: StagedLedgers,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<KeyPackageBatchResult, String> {
    crate::concurrency::note_foreground_advance("generer_key_packages_et_persister");
    let manager_state = state.mls_manager.clone();
    let device_key_state = state.device_key.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // ENTERED BEFORE THE MINT, NOT BEFORE THE WRITE. The bundles exist in this engine's storage
        // from `generate_key_packages` onwards and are only durable after the write; a background
        // engine writing back its older blob anywhere in between deletes fifty private keys whose
        // public halves this device is about to publish (see `concurrency.rs`).
        let _checkpoint = ForegroundCritical::enter();
        let key = session_at_rest_key(&device_key_b64, &device_key_state)?;
        mint_and_checkpoint(
            &manager_state,
            count,
            ledgers,
            unix_now_secs()?,
            &key,
            |sealed| write_mls_state_blob(&app, sealed),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// [`generer_key_packages_et_persister`]'s critical section, on a manager the caller holds locked:
/// the staged ledgers applied, the round minted, and the state written - ONE export, so the seen
/// marks it carries describe exactly the ratchets it makes durable, and the private halves are on
/// disk before any public half is published.
fn mint_and_checkpoint(
    manager_state: &Mutex<Option<MlsManager>>,
    count: usize,
    ledgers: StagedLedgers,
    now_secs: u64,
    key: &[u8; 32],
    write: impl FnOnce(&[u8]) -> Result<(), crate::concurrency::SlotWriteError>,
) -> Result<KeyPackageBatchResult, String> {
    log::debug!(
        "generer_key_packages_et_persister start count={} (batch native path)",
        count
    );
    let (round, state_bytes) = checkpoint_live_manager_with_change(
        manager_state,
        key,
        |manager| {
            if let Some(changes) = ledgers.filter(|c| !c.is_empty()) {
                manager.apply_app_ledgers(changes);
            }
            mint_round(manager, count, now_secs)
        },
        |manager, round: &MintedRound| {
            // THE WRITE FAILED: nothing this round minted may stay visible. A last-resort left in the
            // live manager would be answered by `last_resort_tenu` to the next round and published
            // with no private half on disk.
            let minted = round.minted_publics();
            match manager.forget_key_packages(&minted) {
                Ok(outcome) => log::warn!(
                    "generer_key_packages_et_persister: the write failed - the {} bundle(s) this round minted are taken back ({} forgotten), so no later round publishes one",
                    minted.len(),
                    outcome.forgotten
                ),
                Err(e) => log::error!(
                    "generer_key_packages_et_persister: the write failed AND the bundles it minted could not be taken back ({e}) - a later round may publish a package whose private half is not on disk"
                ),
            }
        },
        write,
    )
    .map_err(crate::state::checkpoint_failure_error)?;
    log::debug!(
        "generer_key_packages_et_persister done count={} state_bytes={}",
        count,
        state_bytes
    );
    Ok(KeyPackageBatchResult {
        fallback: round.fallback.into(),
        pool_packages: round.pool.into_iter().map(Into::into).collect(),
    })
}

/// What one round put in the live manager: the fallback (republished or minted) and the pool.
struct MintedRound {
    fallback: mls_core::DatedKeyPackage,
    minted_fallback: bool,
    pool: Vec<mls_core::DatedKeyPackage>,
}

impl MintedRound {
    /// The public halves this round MINTED - the ones a failed write must take back. A republished
    /// last-resort is not among them: an earlier round wrote it.
    fn minted_publics(&self) -> Vec<Vec<u8>> {
        let mut publics: Vec<Vec<u8>> = self.pool.iter().map(|kp| kp.public.clone()).collect();
        if self.minted_fallback {
            publics.push(self.fallback.public.clone());
        }
        publics
    }
}

/// Mints a round into `manager`. A pool that fails to mint takes back the last-resort this call just
/// minted before returning the error, so nothing undurable stays behind (see [`mint_and_checkpoint`]).
fn mint_round(
    manager: &mut MlsManager,
    count: usize,
    now_secs: u64,
) -> Result<MintedRound, String> {
    // The STATIC fallback, and it is last-resort because the delivery service serves this one
    // package to every peer that finds the pool empty (`resolveKeyPackagePayloadForDevice`).
    // An ordinary KeyPackage's private bundle dies with the first Welcome built on it, so the
    // second peer to be served it could never join - see `mls-core/tests/last_resort_key_package.rs`.
    //
    // REPUBLISHED, NOT REMINTED, and the old behaviour was unbounded. This minted a fresh one on
    // EVERY connection while the pool beside it is topped up incrementally (`needed = 50 -
    // existing`, so nothing is minted when the pool is full). The asymmetry had no reason behind
    // it: reuse is the entire meaning of the extension, which is why the server can serve the
    // same package to every peer. Each remint wrote a ~2 364-byte bundle nothing deletes for 84
    // days, to replace one that was still perfectly good - 269 of them on the Mi 9T measured on
    // 2026-09-09, 9% of a 3051-bundle keystore.
    //
    // Rotation is now a property of the package: `existing_last_resort_key_package` returns
    // `None` once no held package has HALF its lifetime left, and only then does this mint -
    // every 42 days rather than every time the socket comes back, and early enough that the row
    // the server serves never dies before its device's next round (2026-12-03).
    let (fallback, minted_fallback) = match manager
        .existing_last_resort_key_package(now_secs)
        .map_err(|e| e.to_string())?
    {
        Some(held) => {
            log::debug!("generer_key_packages_et_persister: republishing the held last-resort");
            (held, false)
        }
        None => {
            log::info!(
                "generer_key_packages_et_persister: no valid last-resort held - minting one"
            );
            let minted = manager
                .generate_last_resort_key_package()
                .map_err(|e| e.to_string())?;
            (minted, true)
        }
    };
    let pool = if count > 0 {
        match manager.generate_key_packages(count) {
            Ok(pool) => pool,
            Err(e) => {
                if minted_fallback {
                    if let Err(e2) =
                        manager.forget_key_packages(std::slice::from_ref(&fallback.public))
                    {
                        log::error!(
                            "generer_key_packages_et_persister: the pool failed to mint ({e}) AND the last-resort just minted could not be taken back ({e2})"
                        );
                    }
                }
                return Err(e.to_string());
            }
        }
    } else {
        Vec::new()
    };
    Ok(MintedRound {
        fallback,
        minted_fallback,
        pool,
    })
}

#[tauri::command]
pub(crate) fn oublier_groupe(
    group_id: String,
    // u64: same width as the source epoch (Tauri serializes it as a JSON number on the JS side). [[S4]]
    min_epoch: u64,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("oublier_groupe");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager.forget_group(&group_id, min_epoch);
    Ok(())
}

/// Every ledger the live state carries (`mls_core::app_ledgers`), read once by the app after the
/// state opens - they arrive with the state, so nothing else needs to be read back.
#[tauri::command]
pub(crate) fn lire_ledgers_mls(
    state: tauri::State<AppState>,
) -> Result<std::collections::HashMap<String, String>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = lock.as_ref().ok_or("MLS Manager not initialized")?;
    Ok(manager.app_ledgers().clone())
}

#[tauri::command]
pub(crate) fn lister_groupes(state: tauri::State<AppState>) -> Result<Vec<String>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager.get_known_groups())
}

/// WHAT THE `KeyPackage` LABEL IN THE COMPOSITION LINE IS MADE OF - the breakdown a COUNT cannot give.
///
/// Expired debt, superseded fallbacks and a revoked pool stack into one number and are reclaimed by
/// three different mechanisms, so a count names no remedy. This is the native twin of
/// `WasmMlsClient::key_package_census`, and the two are called from the SAME line of `sessionAuth`.
///
/// **IT IS A COMMAND RATHER THAN A LINE IN `initialiser_mls`, AND THAT IS THE WHOLE POINT.** It used
/// to be a `log::info!` inside `load_or_create`, which put an O(pool) walk that deserialises every
/// stored bundle in front of the first screen: 24.5 ms against 12.9 ms at a 1000-package pool,
/// measured on the workstation 2026-09-17 - half of a cold load. Web already called its own census after
/// `MLS ready` for exactly that reason. Now both do.
///
/// Returns the line rather than logging it, so the ONE place that decides where a diagnostic is
/// printed stays the caller - the same shape as the wasm side.
#[tauri::command]
pub(crate) fn recenser_key_packages(state: tauri::State<AppState>) -> Result<String, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager.key_package_census_summary())
}

/// Whether this device is still a member of the group (false once a Remove commit naming it was
/// applied). See `MlsManager::is_group_active`: the fact that makes an eviction knowable at the
/// commit rather than at the refused send.
///
/// **ASYNC, SO A WAIT FOR THE MANAGER PARKS A RUST THREAD AND NOT THE WEBVIEW.** As a plain `fn` it
/// ran inside Android's JavaScript bridge call and froze the screen for whatever held the lock -
/// 2.8-3.2 s per call during a rejoin on the Mi 9T (2026-10-13). No caller can tell the two apart:
/// every one `await`s the answer, which reaches JS asynchronously either way, and the answer is the
/// state at the moment the lock is taken - inside the interval between the call and its result in
/// both shapes, which is all a reader that resumes after an `await` could ever rely on.
#[tauri::command]
pub(crate) async fn groupe_actif(
    group_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<bool, String> {
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = manager_state
            .lock()
            .map_err(|_| "Failed to lock state".to_string())?;
        let manager = crate::state::live_manager(&lock)?;
        manager
            .is_group_active(&group_id)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The group's current epoch. Async for the reason [`groupe_actif`] is; its callers already order
/// concurrent readings themselves (`TauriMlsService`'s cache stamps), so none relies on FIFO.
#[tauri::command]
pub(crate) async fn obtenir_epoch(
    group_id: String,
    state: tauri::State<'_, AppState>,
) -> Result<u64, String> {
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = manager_state
            .lock()
            .map_err(|_| "Failed to lock state".to_string())?;
        let manager = crate::state::live_manager(&lock)?;
        // u64: no truncation; Tauri serializes it as a JSON number (exact <= 2^53, never reached). [[S4]]
        manager.get_epoch(&group_id).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What [`ajouter_membres_bulk`] hands back: the staged commit, the Welcome (none when nobody was
/// added), the added leaf indices, the key packages skipped, and the external-join base.
type StagedBulkAdd = (
    Vec<u8>,
    Option<Vec<u8>>,
    Vec<u32>,
    Vec<mls_core::SkippedKeyPackage>,
    Vec<u8>,
);

/// `expected_identities[i]` is the `userId:deviceId` `key_packages_bytes[i]` was fetched for: a
/// package naming another device, or the right one under a key this device never pinned for it, is
/// skipped (`identity-mismatch`, `signature-key-changed` - see `mls_core::device_trust`).
#[tauri::command]
pub(crate) fn ajouter_membres_bulk(
    group_id: String,
    key_packages_bytes: Vec<Vec<u8>>,
    expected_identities: Vec<String>,
    intent: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<StagedBulkAdd, String> {
    crate::concurrency::note_foreground_advance("ajouter_membres_bulk");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;

    // Stage-only (C7-A): the commit is NOT merged here. The caller validates it server-side then
    // calls confirmer_commit (accepted) / annuler_commit (rejected), and reads the post-merge
    // ratchet tree via exporter_ratchet_tree.
    let refs: Vec<&[u8]> = key_packages_bytes.iter().map(|v| v.as_slice()).collect();
    // The fifth element is the external-join base for the epoch the commit creates: submitted WITH
    // the commit by the caller, never published on its own (COMM-22). Recorded with `intent` in
    // this same call, under this same lock: no checkpoint holds the staged commit without it.
    let expected: Vec<&str> = expected_identities.iter().map(String::as_str).collect();
    let (record, skipped) = manager
        .add_members_recorded(&group_id, &refs, &expected, intent)
        .map_err(|e| e.to_string())?;
    let welcome = (!record.welcome.is_empty()).then_some(record.welcome);
    Ok((
        record.commit,
        welcome,
        record.added_indices,
        skipped,
        record.group_info,
    ))
}

/// Stages ONE commit that removes the device `identity`'s leaf and adds it back from `key_package`
/// (the repair of a device whose leaf is still in the tree), without merging (C7-A). Returns
/// `(commit, welcome, group_info)` - see `MlsManager::replace_device_with_base`. Recorded with
/// `intent` in this same call, under this same lock (`MlsManager::replace_device_recorded`).
#[tauri::command]
pub(crate) fn remplacer_appareil(
    group_id: String,
    identity: String,
    key_package: Vec<u8>,
    intent: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<mls_core::ReplaceDeviceResult, String> {
    crate::concurrency::note_foreground_advance("remplacer_appareil");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    let record = manager
        .replace_device_recorded(&group_id, &identity, &key_package, intent)
        .map_err(|e| e.to_string())?;
    Ok((record.commit, record.welcome, record.group_info))
}

/// Whether `key_package` may be added as `expected_identity` (`userId:deviceId`), without staging
/// anything: `"first-sight"` / `"pinned"` when it may, otherwise the skip reason's wire name. Asked
/// BEFORE a re-add removes the device's stale leaf - see `MlsManager::vet_key_package`.
#[tauri::command]
pub(crate) fn verifier_key_package(
    key_package: Vec<u8>,
    expected_identity: String,
    state: tauri::State<AppState>,
) -> Result<String, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager
        .vet_key_package(&key_package, &expected_identity)
        .to_string())
}

/// The identity of the leaf of `group_id` carrying `key_package`'s signature key, or `None` - who
/// holds the key an Add was refused as a duplicate of. See `MlsManager::leaf_holding_key_of`.
#[tauri::command]
pub(crate) fn feuille_portant_cle(
    group_id: String,
    key_package: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<Option<String>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .leaf_holding_key_of(&group_id, &key_package)
        .map_err(|e| e.to_string())
}

/// The pin of `user_id:device_id` (`{ keys, anchored, reaffirmations }`, keys as byte arrays), or
/// `None` for a device never seen (unverified, never forged) - see
/// `MlsManager::pinned_signature_keys`.
#[tauri::command]
pub(crate) fn cles_signature_epinglees(
    user_id: String,
    device_id: String,
    state: tauri::State<AppState>,
) -> Result<Option<mls_core::device_trust::PinView>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager.pinned_signature_keys(&user_id, &device_id))
}

/// The epochs at which this device saw `user_id` leave `group_id`'s tree, oldest first - see
/// `MlsManager::removal_epochs`.
#[tauri::command]
pub(crate) fn epoques_departs(
    group_id: String,
    user_id: String,
    state: tauri::State<AppState>,
) -> Result<Vec<u64>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager.removal_epochs(&group_id, &user_id))
}

/// What this device can prove, alone, about `user_id` having been a member of `group_id` - see
/// `MlsManager::membership_evidence`. Serialised `{ firstSeenEpoch, watchedFromEpoch }`, as the WASM
/// binding writes it.
#[tauri::command]
pub(crate) fn preuves_appartenance(
    group_id: String,
    user_id: String,
    state: tauri::State<AppState>,
) -> Result<mls_core::MembershipEvidence, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager.membership_evidence(&group_id, &user_id))
}

/// Every device event recorded since the last call, and forgets them - see
/// `mls_core::device_trust::DeviceEvent`. Serialised with the field names the WASM binding uses.
#[tauri::command]
pub(crate) fn prendre_evenements_appareils(
    state: tauri::State<AppState>,
) -> Result<Vec<mls_core::DeviceEvent>, String> {
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    Ok(manager.take_device_events())
}

#[tauri::command]
pub(crate) fn trailer_welcome(
    welcome_bytes: Vec<u8>,
    ratchet_tree_bytes: Option<Vec<u8>>,
    state: tauri::State<AppState>,
) -> Result<String, String> {
    crate::concurrency::note_foreground_advance("trailer_welcome");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;

    manager
        .process_welcome(&welcome_bytes, ratchet_tree_bytes.as_deref())
        .map_err(|e| {
            log::error!(
                "[WELCOME] Erreur critique lors du traitement du Welcome MLS: {:?}",
                e
            );
            e.to_string()
        })
}

/// What `envoyer_message_bytes` did with a frame: SEALED, with its author's signature appended
/// (`mls_core::authorship`) and the encoded proof the sender keeps on its own copy - the same proof
/// its peers receive, so a history bundle it later writes carries it - or REFUSED because the group
/// holds a staged commit nobody has settled: a TYPE, which the WebView maps to the settle that
/// answers it.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum Scellement {
    Sealed(crate::state::AuthoredFramePayload),
    CommitPending,
}

/// Seals `message_bytes` for `group_id` - UNLESS the group holds a staged commit.
///
/// **THE STATE DECIDES, NOT AN INDEX.** openmls seals at epoch N while a commit to N+1 is pending,
/// and the server may already hold that commit (a background Welcome whose answer this device never
/// read, installed by a resume reload). The WebView keeps an index of such groups, but an index can
/// lag the state it describes - a reload swaps the manager under it - so the refusal is read here,
/// under the manager lock, from the manager the frame would be sealed with.
#[tauri::command]
pub(crate) fn envoyer_message_bytes(
    group_id: String,
    message_bytes: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<Scellement, String> {
    crate::concurrency::note_foreground_advance("envoyer_message_bytes");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    seal_unless_commit_pending(manager, &group_id, &message_bytes)
}

/// [`envoyer_message_bytes`] minus the Tauri state, so the refusal is tested on a real manager.
pub(crate) fn seal_unless_commit_pending(
    manager: &mut MlsManager,
    group_id: &str,
    message_bytes: &[u8],
) -> Result<Scellement, String> {
    if matches!(manager.has_pending_commit(group_id), Ok(true)) {
        log::warn!(
            "[MLS] send REFUSED in group={} - it holds a staged commit not yet settled",
            group_id.chars().take(8).collect::<String>()
        );
        return Ok(Scellement::CommitPending);
    }
    manager
        .send_authored_message(group_id, message_bytes)
        .map(|frame| Scellement::Sealed(frame.into()))
        .map_err(|e| {
            log::error!("[AUTHORSHIP] authored send failed for {group_id}: {e}");
            e.to_string()
        })
}

/// Hands over the fork findings recorded since the last call (`mls_core::fork_check`).
#[tauri::command]
pub(crate) fn prendre_constats_fork(
    state: tauri::State<AppState>,
) -> Result<Vec<crate::state::ForkFindingPayload>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager
        .take_fork_findings()
        .into_iter()
        .map(Into::into)
        .collect())
}

/// Advances the send ratchet by `count` generations without emitting anything, repairing an
/// `mls.bin` restored behind frames this device had already sent. ONE invoke for the whole burn:
/// a per-generation crossing would marshal a discarded ciphertext back over IPC every time.
/// See `MlsManager::skip_send_generations` for why it encrypts and why over-shooting is safe.
#[tauri::command]
pub(crate) fn skip_send_generations(
    group_id: String,
    count: u32,
    state: tauri::State<AppState>,
) -> Result<u32, String> {
    crate::concurrency::note_foreground_advance("skip_send_generations");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;

    manager
        .skip_send_generations(&group_id, count)
        .map_err(|e| e.to_string())
}

/// Every leaf identity (`userId:deviceId`) currently in the group's ratchet tree.
///
/// The tree is the only authority on who can READ a group. The delivery service's membership rows
/// answer who it will ROUTE to - a different question, and one a community's key-distribution group
/// has no rows for at all - so a reconciliation deciding whether a leaf still belongs reads this.
#[tauri::command]
pub(crate) fn lister_identites_membres(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<Vec<String>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;

    manager.member_identities(&group_id).map_err(|e| {
        log::error!(
            "lister_identites_membres failed: group={} err={}",
            group_id,
            e
        );
        e.to_string()
    })
}

/// Classifies `group_id` for the admission rule (`mls_core::admission`): `closed` for a conversation,
/// `open` for a community or salon key group, whose members enter by external commit by design.
/// The caller checkpoints the state after it, like every mutation. Rejects any other name.
#[tauri::command]
pub(crate) fn definir_politique_admission(
    group_id: String,
    policy: String,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("definir_politique_admission");
    let policy = mls_core::AdmissionPolicy::parse(&policy)
        .ok_or_else(|| format!("unknown admission policy '{policy}'"))?;
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = lock.as_mut().ok_or("MLS Manager not initialized")?;
    manager.set_admission_policy(&group_id, policy);
    Ok(())
}

#[tauri::command]
pub(crate) fn retirer_membres(
    group_id: String,
    user_ids: Vec<String>,
    intent: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<mls_core::StagedRemovalResult, String> {
    crate::concurrency::note_foreground_advance("retirer_membres");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;

    let id_slices: Vec<&str> = user_ids.iter().map(|s| s.as_str()).collect();
    manager
        .remove_members_for_users_recorded(&group_id, &id_slices, intent)
        .map(|r| (r.commit, r.group_info))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn retirer_membres_par_appareil(
    group_id: String,
    device_identities: Vec<String>,
    intent: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<mls_core::StagedRemovalResult, String> {
    crate::concurrency::note_foreground_advance("retirer_membres_par_appareil");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;

    let id_slices: Vec<&str> = device_identities.iter().map(|s| s.as_str()).collect();
    manager
        .remove_members_for_devices_recorded(&group_id, &id_slices, intent)
        .map(|r| (r.commit, r.group_info))
        .map_err(|e| e.to_string())
}

/// Stages a refresh of this device's own leaf in `group_id` (`MlsManager::stage_self_update_recorded`):
/// an empty commit with a path and no proposal, recorded with `intent` in the same call. Merged by
/// `confirmer_commit` or cleared by `annuler_commit` on the server's answer, like every other staged
/// commit.
#[tauri::command]
pub(crate) fn rafraichir_feuille(
    group_id: String,
    intent: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<mls_core::StagedSelfUpdateResult, String> {
    crate::concurrency::note_foreground_advance("rafraichir_feuille");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager
        .stage_self_update_recorded(&group_id, intent)
        .map(|r| (r.commit, r.group_info))
        .map_err(|e| e.to_string())
}

/// When this device's leaf in `group_id` was minted (Unix seconds), or `None` once a commit
/// replaced it (`MlsManager::own_leaf_minted_at`).
#[tauri::command]
pub(crate) fn date_feuille(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<Option<u64>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .own_leaf_minted_at(&group_id)
        .map_err(|e| e.to_string())
}

/// The HPKE encryption key of this device's leaf in `group_id`, which names the leaf, or `None`
/// when the tree holds none (`MlsManager::own_leaf_encryption_key`).
#[tauri::command]
pub(crate) fn cle_feuille(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<Option<Vec<u8>>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .own_leaf_encryption_key(&group_id)
        .map_err(|e| e.to_string())
}

/// Whether this device's current context in `group_id` is the one the served base `group_info`
/// describes (`MlsManager::own_context_matches_base`) - the fork gate of the periodic refresh.
#[tauri::command]
pub(crate) fn contexte_correspond_base(
    group_id: String,
    group_info: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<bool, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .own_context_matches_base(&group_id, &group_info)
        .map_err(|e| e.to_string())
}

/// The record of a staged commit, as `soumission_en_attente` hands it to TypeScript: the same
/// three answers, in the same order, as the WASM binding's array.
#[derive(serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum SoumissionLue {
    None,
    Unreadable,
    #[serde(rename_all = "camelCase")]
    Recorded {
        intent: Vec<u8>,
        base_epoch: u64,
        commit: Vec<u8>,
        group_info: Vec<u8>,
        welcome: Option<Vec<u8>>,
        added_indices: Vec<u32>,
    },
}

/// The record of `group_id`'s staged commit (`MlsManager::pending_submission`).
#[tauri::command]
pub(crate) fn soumission_en_attente(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<SoumissionLue, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(match manager.pending_submission(&group_id) {
        PendingSubmissionRead::None => SoumissionLue::None,
        PendingSubmissionRead::Unreadable => SoumissionLue::Unreadable,
        PendingSubmissionRead::Recorded(r) => SoumissionLue::Recorded {
            intent: r.intent,
            base_epoch: r.base_epoch,
            commit: r.commit,
            group_info: r.group_info,
            welcome: (!r.welcome.is_empty()).then_some(r.welcome),
            added_indices: r.added_indices,
        },
    })
}

/// Every group holding a staged commit (`MlsManager::groups_with_pending_commit`).
#[tauri::command]
pub(crate) fn groupes_commit_en_attente(
    state: tauri::State<AppState>,
) -> Result<Vec<String>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager.groups_with_pending_commit())
}

/// Merges `group_id`'s accepted Add and, in the same call, records its Welcome as owed to
/// `recipients` (`MlsManager::merge_pending_commit_owing_welcome`).
#[tauri::command]
pub(crate) fn confirmer_commit_welcome_du(
    group_id: String,
    recipients: Vec<String>,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("confirmer_commit_welcome_du");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager
        .merge_pending_commit_owing_welcome(&group_id, recipients)
        .map_err(|e| e.to_string())
}

/// One owed Welcome, as `welcomes_dus` hands it to TypeScript.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WelcomeDu {
    group_id: String,
    welcome: Vec<u8>,
    ratchet_tree: Vec<u8>,
    recipients: Vec<String>,
}

/// Every Welcome still owed (`MlsManager::owed_welcomes`).
#[tauri::command]
pub(crate) fn welcomes_dus(state: tauri::State<AppState>) -> Result<Vec<WelcomeDu>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    Ok(manager
        .owed_welcomes()
        .into_iter()
        .map(|w| WelcomeDu {
            group_id: w.group_id,
            welcome: w.welcome,
            ratchet_tree: w.ratchet_tree,
            recipients: w.recipients,
        })
        .collect())
}

/// `recipient` was answered for `welcome` in `group_id` (`MlsManager::welcome_delivered`).
#[tauri::command]
pub(crate) fn welcome_remis(
    group_id: String,
    recipient: String,
    welcome: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("welcome_remis");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager.welcome_delivered(&group_id, &recipient, &welcome);
    Ok(())
}

/// Confirms (merges) a *staged* commit (ADD or REMOVE) AFTER the server accepts it
/// (`validateCommit`). Advances the local epoch. Counterpart of `annuler_commit`. [[C7]] Option A:
/// validate-then-merge, never a local fork on rejection (unified ADD+REMOVE regime).
///
/// Does NOT persist: the caller chains `persistMlsStateAfterMutation` (which holds the device key,
/// retrieved from the session-level keystore) as for any other mutation - same merge->persist
/// window as before.
#[tauri::command]
pub(crate) fn confirmer_commit(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("confirmer_commit");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager
        .merge_pending_commit_for(&group_id)
        .map_err(|e| e.to_string())
}

/// Clears a *staged* commit (ADD or REMOVE) when the server REJECTS it. The local epoch stays
/// unchanged (no fork). No persistence: `mls.bin` is already at the pre-stage state. [[C7]]
#[tauri::command]
pub(crate) fn annuler_commit(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<(), String> {
    crate::concurrency::note_foreground_advance("annuler_commit");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager
        .clear_pending_commit_for(&group_id)
        .map_err(|e| e.to_string())
}

/// Exports the group's ratchet tree from the CURRENT state (post-merge) for the Welcome. For an
/// ADD, call it AFTER `confirmer_commit` (the new member joins at epoch N+1). [[C7]]
#[tauri::command]
pub(crate) fn exporter_ratchet_tree(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<Vec<u8>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .export_ratchet_tree_for(&group_id)
        .map_err(|e| e.to_string())
}

/// Exports a self-contained GroupInfo (tree included) for `group_id`, to be stored server-side and
/// served to authorized members joining via an external commit (`rejoindre_par_commit_externe`).
#[tauri::command]
pub(crate) fn exporter_group_info(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<Vec<u8>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .export_group_info(&group_id)
        .map_err(|e| e.to_string())
}

/// What an external commit built on this GroupInfo would bring in - `own-leaf`, `further-device`
/// or `no-leaf-of-user` (`MlsManager::external_join_standing`).
#[tauri::command]
pub(crate) async fn mls_external_join_standing(
    group_info_bytes: Vec<u8>,
    state: tauri::State<'_, AppState>,
) -> Result<String, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = lock.as_ref().ok_or("MLS Manager not initialized")?;
    manager
        .external_join_standing(&group_info_bytes)
        .map(|standing| standing.as_str().to_string())
        .map_err(|e| e.to_string())
}

/// Every leaf identity (`userId:deviceId`) of the tree a served GroupInfo carries, in leaf order,
/// read before any commit is built (`MlsManager::external_join_tree_identities`).
#[tauri::command]
pub(crate) async fn mls_external_join_tree_identities(
    group_info_bytes: Vec<u8>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = lock.as_ref().ok_or("MLS Manager not initialized")?;
    manager
        .external_join_tree_identities(&group_info_bytes)
        .map_err(|e| e.to_string())
}

/// Joins a group via an external commit built from a served GroupInfo. The returned group is at
/// epoch N+1 with the commit *staged*: the caller submits the commit for epoch validation
/// server-side (against the GroupInfo's base epoch), then `confirmer_commit` if accepted, or
/// `oublier_groupe` + retry with a fresher GroupInfo if rejected (an external commit cannot be
/// rolled back). Returns (group_id, commit).
#[tauri::command]
pub(crate) fn rejoindre_par_commit_externe(
    group_info_bytes: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<(String, Vec<u8>), String> {
    crate::concurrency::note_foreground_advance("rejoindre_par_commit_externe");
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    manager
        .join_by_external_commit(&group_info_bytes)
        .map_err(|e| e.to_string())
}

/// Dechiffre un message MLS entrant.
/// If decryption fails with "Process error:" (Sender Ratchet gap: the received generation is
/// higher than the expected one), the message is stored in SQLite via PendingDb and the command
/// returns Err("GAP_QUEUED:<group_id>") so the frontend knows it must fetch the missing messages.
#[tauri::command]
pub(crate) async fn recevoir_message_bytes(
    group_id: String,
    message_bytes: Vec<u8>,
    keep_as: Option<String>,
    state: tauri::State<'_, AppState>,
    pending_db: tauri::State<'_, PendingDb>,
) -> Result<Option<DecryptedFrame>, String> {
    crate::concurrency::note_foreground_advance("recevoir_message_bytes");
    // Chantier 1 : detection proactive de l'epoch gap AVANT tout dechiffrement.
    // The epoch is cleartext in the MLS header -> no ratchet key consumed.
    // The MutexGuard is released in the inner block BEFORE any .await.
    let epoch_gap: Option<(u64, u64)> = {
        let lock = state
            .mls_manager
            .lock()
            .map_err(|_| "Failed to lock state")?;
        match lock.as_ref() {
            // ONE COPY of the question (`MlsManager::frame_epoch_ahead`), which leaves an evicted
            // group's frame to MLS (`Evicted`) instead of queueing it for a resync that cannot come.
            Some(manager) => manager.frame_epoch_ahead(&group_id, &message_bytes),
            None => None,
        }
        // lock is released here - no await has happened yet
    };
    if let Some((msg_ep, group_ep)) = epoch_gap {
        log::warn!(
            "[GAP] Epoch gap detecte AVANT dechiffrement : \
             msg_epoch={} > group_epoch={} pour group={}. \
             Mise en attente et declenchement de la resync.",
            msg_ep,
            group_ep,
            group_id
        );
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as i64;
        let id = format!("{}-epoch-{}", group_id, ts);
        let insert_result = sqlx::query(
            "INSERT OR IGNORE INTO pending_mls_messages \
             (id, group_id, ciphertext, created_at, is_ready) VALUES (?, ?, ?, ?, 0)",
        )
        .bind(&id)
        .bind(&group_id)
        .bind(message_bytes.as_slice())
        .bind(ts)
        .execute(&*pending_db.0)
        .await;
        match insert_result {
            Ok(_) => (),
            Err(db_e) => {
                log::error!("[GAP] DB insert (epoch pre-check) failed: {}", db_e);
                return Err(format!("GAP_DB_INSERT_FAILED:{}:{}", group_id, db_e));
            }
        }
        return Err(format!(
            "GAP_QUEUED:{}:msg_epoch={}:group_epoch={}",
            group_id, msg_ep, group_ep
        ));
    }

    // Acquire + release the Mutex BEFORE any async operation, to avoid deadlocks with
    // std::sync::Mutex (non-Send across await points).
    let result = {
        let mut lock = state
            .mls_manager
            .lock()
            .map_err(|_| "Failed to lock state")?;
        let manager = crate::state::live_manager_mut(&mut lock)?;
        // A KEY-GROUP frame keeps its plaintext UNDER THIS LOCK, in the same mutation that spends
        // its generation: a checkpoint takes the same lock, so no export can hold the advance
        // without the plaintext (mls-desync-prevention section 11).
        match keep_as.as_deref() {
            Some(key) => manager.process_incoming_message_kept(&group_id, &message_bytes, key),
            None => manager.process_incoming_message_with_sender(&group_id, &message_bytes),
        }
    };

    match result {
        Ok(val) => Ok(val.map(DecryptedFrame::from)),
        Err(e) => {
            let err_str = e.to_string();
            // Classification centralisee cote mls-core (source unique du string-matching). [[S5]]
            let kind = e.decrypt_kind();

            // SEVERITY IS THE CLASSIFICATION'S TO REPORT, NOT THE BARE FACT THAT A DECRYPT RETURNED
            // `Err`. Every arm below already logs the conclusion it reached, and this line sat above
            // all of them at `error!` - so an own frame re-offered by a replay, or a generation the
            // ratchet has already consumed, each announced an application ERROR on the phone, where
            // logs are hardest to read, every single time the protocol worked as specified. An error
            // that fires on the normal path is one its reader learns to skip. Only what NOTHING has
            // explained keeps `error!`.
            if matches!(
                kind,
                DecryptErrorKind::Other | DecryptErrorKind::Unrecoverable
            ) {
                log::error!(
                    "recevoir_message_bytes failed: group={} err={}",
                    group_id,
                    err_str
                );
            } else {
                log::debug!(
                    "recevoir_message_bytes classified: group={} kind={:?} err={}",
                    group_id,
                    kind,
                    err_str
                );
            }

            match kind {
                // Corruption detected by mls-core -> unrecoverable state, trigger a re-bootstrap.
                DecryptErrorKind::Unrecoverable => Err(format!("UNRECOVERABLE:{}", group_id)),

                // SecretReuseError = this message's ratchet key was already consumed. Unlike a
                // FUTURE generation gap, it will NEVER decrypt: queueing it in SQLite would loop
                // forever. It is NOT necessarily a duplicate, and this used to answer Ok(None),
                // which said "nothing to show" and lost the distinction: a sender whose ratchet
                // rewound (WP-LOSS-1, WP-MULTITAB-1) encrypts a NEW message at a generation the
                // receiver already consumed, and it read here exactly like a second delivery of one
                // already displayed. The error is surfaced instead, so the shared frontend
                // classifier can compare the frame against the ones it has processed and, when it
                // has never seen this one, ask the sender to send it again. The frontend still
                // ACKs; only the diagnosis changes. Parity with the web WASM path, which reaches
                // the same classifier through its own thrown error.
                DecryptErrorKind::SecretReuse => {
                    log::debug!(
                        "[DUP] SecretReuseError group={} - already-consumed generation, handing the classification to the frontend",
                        group_id
                    );
                    Err(format!(
                        "SecretReuseError: already-consumed generation in group {}",
                        group_id
                    ))
                }

                // The generation is beyond what OpenMLS will derive forward: this device missed too
                // many of that sender's frames. Deliberately NOT queued in SQLite - it can never
                // decrypt, so a retry row is dead weight forever, exactly as for SecretReuse. The
                // error is surfaced verbatim so the shared frontend classifier recognises
                // `TooDistantInTheFuture` and escalates to a re-Welcome, which is the only thing
                // that resets the ratchets. It used to reach the frontend as a plain `GAP_QUEUED`,
                // which ran a commit replay that applied nothing, declared the gap healed, and ACKed
                // the message off the server (WP-PENDING-2).
                DecryptErrorKind::GenerationTooFarAhead => {
                    log::warn!(
                        "[GAP] Generation too far ahead for group={} - unrecoverable locally, escalating to the frontend",
                        group_id
                    );
                    Err(err_str)
                }

                // A frame this device itself encrypted, handed back by a replay of its own mailbox.
                // NOT queued, for the reason the two arms above are not: no retry can decrypt what
                // MLS forbids us to decrypt. Until this arm existed the string fell through to
                // `SenderRatchetGap` below, so every own frame cost a row in `pending_mls_messages`
                // and three drain attempts before the sweeper removed it. Surfaced verbatim so the
                // frontend classifier answers `own-message` and ACKs - nothing is lost, the sender's
                // optimistic render wrote this message already (WP-ECHO-1).
                DecryptErrorKind::OwnMessage => Err(err_str),

                // `SenderRatchetGap` = a generic OpenMLS "Process error:" at our epoch, read as a
                // ratchet gap; `EpochGap` = a frame naming a LATER epoch (typed at the throw). Both
                // are closed by a catch-up -> queued in SQLite for retry.
                DecryptErrorKind::SenderRatchetGap | DecryptErrorKind::EpochGap => {
                    log::warn!(
                        "[GAP] {:?} for group={} - message queued in SQLite",
                        kind,
                        group_id
                    );
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_nanos() as i64;
                    let id = format!("{}-gen-{}", group_id, ts);
                    let insert_result = sqlx::query(
                        "INSERT OR IGNORE INTO pending_mls_messages \
                         (id, group_id, ciphertext, created_at, is_ready) VALUES (?, ?, ?, ?, 0)",
                    )
                    .bind(&id)
                    .bind(&group_id)
                    .bind(message_bytes.as_slice())
                    .bind(ts)
                    .execute(&*pending_db.0)
                    .await;
                    if let Err(db_e) = insert_result {
                        log::error!("[GAP] DB store failed: {}", db_e);
                        return Err(format!("GAP_DB_INSERT_FAILED:{}:{}", group_id, db_e));
                    }
                    // Embed the original OpenMLS error so the frontend can log it.
                    Err(format!("GAP_QUEUED:{}:{}", group_id, err_str))
                }

                // An application frame from an epoch whose secrets we no longer hold. Not queued in
                // SQLite, for the same reason as the two arms above: no retry can decrypt it, so a
                // row here is dead weight forever. Surfaced verbatim so the shared frontend
                // classifier reaches the same policy it applies to a consumed generation - a LOST
                // frame, and an id-addressed history diff, which is the only thing that recovers a
                // message a member still holds in its durable store.
                DecryptErrorKind::PastEpochApplication => {
                    log::warn!(
                        "[GAP] Past-epoch application frame for group={} - unreadable locally, escalating to the frontend",
                        group_id
                    );
                    Err(err_str)
                }

                // A FRAME FOR A GROUP THIS DEVICE HAS BEEN REMOVED FROM. Never queued: a row here
                // would be retried against a group whose Remove commit retired our leaf, which no
                // attempt can change. Surfaced verbatim so the shared frontend classifier reaches
                // the ONE policy that separates this from every other permanent kind above - ACK
                // and retire, and specifically NO recovery. The out-of-sync answer this used to
                // fall into asks to be re-added to a group we were deliberately removed from, and
                // the commit request behind it can only ever be refused.
                DecryptErrorKind::Evicted => {
                    log::warn!(
                        "[EVICT] Frame for group={} arrived after this device was evicted - handing the classification to the frontend, no repair is owed",
                        group_id
                    );
                    Err(err_str)
                }

                // REFUSED AT EXACTLY ITS OWN EPOCH. Never queued, for the reason the arms above
                // are not: a retry reads the same immutable epoch state and is refused again, so
                // the row is dead weight until the sweeper reaches it. Surfaced verbatim, and the
                // loop it closes is on the OTHER side of the boundary - on the web an
                // unacknowledged frame comes back on every single connection, for ever.
                DecryptErrorKind::SameEpochRefusal => {
                    log::warn!(
                        "[MLS] Same-epoch refusal for group={} - unreadable for good however often it is retried, escalating to the frontend",
                        group_id
                    );
                    Err(err_str)
                }

                DecryptErrorKind::Other => Err(err_str),
            }
        }
    }
}

/// Decrypts a page of MLS ciphertexts in one IPC crossing (ratchet order preserved).
#[tauri::command]
pub(crate) async fn recevoir_messages_batch(
    group_id: String,
    messages: Vec<Vec<u8>>,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<BatchDecryptItem>, String> {
    crate::concurrency::note_foreground_advance("recevoir_messages_batch");
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut lock = manager_state
            .lock()
            .map_err(|_| "Failed to lock state".to_string())?;
        let manager = crate::state::live_manager_mut(&mut lock)?;
        log::debug!(
            "recevoir_messages_batch group={} count={}",
            group_id,
            messages.len()
        );
        Ok::<Vec<BatchDecryptItem>, String>(decrypt_messages_batch(manager, &group_id, &messages))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn exporter_secret(
    group_id: String,
    label: String,
    context: Option<Vec<u8>>,
    key_len: usize,
    state: tauri::State<AppState>,
) -> Result<Vec<u8>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;

    manager
        .export_secret(
            &group_id,
            &label,
            context.as_deref().unwrap_or(&[]),
            key_len,
        )
        .map_err(|e| e.to_string())
}

/// What [`exporter_secret_at_epoch`] answers: the secret and the epoch it was exported at.
#[derive(serde::Serialize)]
pub(crate) struct ExportAtEpoch {
    secret: Vec<u8>,
    /// u64 serialises as an exact JSON number (epochs never approach 2^53).
    epoch: u64,
}

/// [`exporter_secret`] plus the epoch it ran at, read from the same manager state under the same
/// lock: the pair cannot straddle a commit, unlike an `obtenir_epoch` beside an export.
///
/// ASYNC, ON THE BLOCKING POOL: a group call probes with this command on every group event, and the
/// manager mutex can be held by a batch decrypt for seconds; a sync command would park the main
/// thread (the UI) behind that lock, like the other heavy MLS commands it now matches.
#[tauri::command]
pub(crate) async fn exporter_secret_at_epoch(
    group_id: String,
    label: String,
    context: Option<Vec<u8>>,
    key_len: usize,
    state: tauri::State<'_, AppState>,
) -> Result<ExportAtEpoch, String> {
    log::debug!("[CALL_KEY] exporter_secret_at_epoch for group {group_id}");
    let manager_state = state.mls_manager.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lock = manager_state
            .lock()
            .map_err(|_| "Failed to lock state".to_string())?;
        let manager = crate::state::live_manager(&lock)?;

        manager
            .export_secret_at_epoch(
                &group_id,
                &label,
                context.as_deref().unwrap_or(&[]),
                key_len,
            )
            .map(|(secret, epoch)| ExportAtEpoch { secret, epoch })
            .map_err(|e| {
                log::debug!("[CALL_KEY] export at epoch refused: {e}");
                e.to_string()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Stores the new deviceKeyB64 straight into the keystore after a PIN change.
/// The derivation (PBKDF2-SHA256, see `$lib/crypto/deviceKey.ts`) already happened on the frontend.
///
/// Decodes the base64 into 32 bytes and stores them under the alias
/// `mls_device_key_{user_id}_{device_id}`. A refused write is RETURNED, never swallowed: a PIN change
/// awaits this before it moves any data (`pointUnattendedUnlockAt`), and the frontend types the
/// refusal as the `keystore` stage of the change.
#[tauri::command]
pub(crate) async fn actualiser_cle_keystore_avec_devicekey(
    device_key_b64: String,
    user_id: String,
    device_id: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let alias = crate::commands::at_rest_key::device_key_alias(&user_id, &device_id);
    let keystore = PluginDeviceKeyStore::new(app.clone());

    let key_bytes = mls_core::crypto::decode_base64_to_32_bytes(&device_key_b64)
        .map_err(|e| format!("invalid device_key_b64: {e}"))?;

    // Through the at-rest guard, and READ BACK (`store_guarded`): a guard refusal is RETURNED, not
    // skipped - the caller (a key change) must not move data while the unattended unlock points
    // elsewhere - and so is a write the platform did not keep.
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        keystore
            .store_guarded(&key_bytes, &alias)
            .map(|_| ())
            .map_err(|e| {
                log::warn!("[DEVICEKEY_CHANGE] The keystore did not take the key: {e}");
                e.to_string()
            })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A new v2 session's Ed25519 pair (channel-encryption §21), from `mls_core::graine_signature`.
///
/// Stateless: the secret is returned to the caller, which seals it into the session's encrypted
/// blob - no Rust state holds it, so nothing here outlives the call.
#[derive(serde::Serialize)]
pub(crate) struct GraineSessionKeyPairDto {
    secret: Vec<u8>,
    public: Vec<u8>,
}

#[tauri::command]
pub(crate) fn graine_session_keypair() -> Result<GraineSessionKeyPairDto, String> {
    log::debug!("[GRAINE_SIG] graine_session_keypair");
    let pair =
        mls_core::graine_signature::new_session_keypair().map_err(|e| e.code().to_string())?;
    Ok(GraineSessionKeyPairDto {
        secret: pair.secret.to_vec(),
        public: pair.public,
    })
}

/// Signs a v2 message's `H || nonce || ciphertext` with its session secret. The error is the
/// engine's CODE (`GraineSignatureError::code`), which the frontend classifies on.
#[tauri::command]
pub(crate) fn graine_sign_with_session_key(
    secret: Vec<u8>,
    message: Vec<u8>,
) -> Result<Vec<u8>, String> {
    mls_core::graine_signature::sign_with_session_key(&secret, &message)
        .map_err(|e| e.code().to_string())
}

/// Verifies a session's or a device's signature; answers `valid` or the refusal's code, never an
/// error, since a signature that does not verify is an answer and not a failure of the call.
#[tauri::command]
pub(crate) fn graine_verify_signature(
    public_key: Vec<u8>,
    message: Vec<u8>,
    signature: Vec<u8>,
) -> String {
    match mls_core::graine_signature::verify_graine_signature(&public_key, &message, &signature) {
        Ok(()) => "valid".to_string(),
        Err(e) => e.code().to_string(),
    }
}

/// Verifies a whole page's signatures in ONE crossing of the bridge (F7, `community-open-budget.md`).
///
/// `packed_b64` is `packGraineSignatureChecks`'s buffer as ONE base64 string: not a raw invoke body
/// (Android delivers every argument as JSON, see `store_avatar_mirror`) and not a number array (one
/// JSON number per byte, built on the WebView's main thread). The answer is one verdict per check, in
/// order, each what `graine_verify_signature` answers for it. An `Err` means the packing itself was
/// broken - a contract fault, never a verdict about a row.
///
/// `async` + `spawn_blocking`: a page is a few hundred verifications, which a synchronous command
/// would run on the main thread.
#[tauri::command]
pub(crate) async fn graine_verify_signatures(packed_b64: String) -> Result<Vec<String>, String> {
    use base64::Engine;
    let packed = base64::engine::general_purpose::STANDARD
        .decode(&packed_b64)
        .map_err(|e| {
            log::error!(
                "[GRAINE_SIG] signature batch of {} chars is not base64, nothing verified: {e}",
                packed_b64.len()
            );
            format!("packed batch is not base64: {e}")
        })?;
    tauri::async_runtime::spawn_blocking(move || {
        mls_core::graine_signature::verify_packed_graine_signatures(&packed)
            .map(|verdicts| verdicts.into_iter().map(str::to_string).collect())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| {
        log::error!("[GRAINE_SIG] signature batch task failed: {e}");
        e.to_string()
    })?
}

/// A fresh X25519 pair for ONE history ask (`mls_core::history_seal`), both halves base64.
///
/// Stateless, like the Graine session pair: the asking page keeps the secret beside its open ask,
/// in memory, and nothing native holds it after the call.
#[derive(serde::Serialize)]
pub(crate) struct HistoryAnswerKeyPairDto {
    secret: String,
    public: String,
}

#[tauri::command]
pub(crate) fn history_answer_keypair() -> Result<HistoryAnswerKeyPairDto, String> {
    use base64::Engine;
    log::debug!("[HISTORY_SEAL] history_answer_keypair");
    let pair =
        mls_core::history_seal::history_answer_keypair().map_err(|e| e.code().to_string())?;
    let b64 = base64::engine::general_purpose::STANDARD;
    Ok(HistoryAnswerKeyPairDto {
        secret: b64.encode(pair.secret.as_slice()),
        public: b64.encode(&pair.public),
    })
}

/// Decodes one base64 argument of the history seal commands, naming the field on a contract break.
fn history_seal_arg(field: &str, b64: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| {
            log::error!(
                "[HISTORY_SEAL] an argument of {} chars is not base64 - nothing sealed or opened",
                b64.len()
            );
            format!("{field} is not base64: {e}")
        })
}

/// Seals a history answer's content to the asker's key, bound to `aad`, every value base64 (a chunk
/// is up to 200 messages: one string crosses the bridge, never a number per byte). The error is the
/// engine's CODE (`HistorySealError::code`), which the frontend classifies on.
///
/// `async` + `spawn_blocking`: a chunk can be a few hundred kilobytes, which a synchronous command
/// would seal on the main thread.
#[tauri::command]
pub(crate) async fn seal_history_answer(
    public_key_b64: String,
    aad_b64: String,
    plaintext_b64: String,
) -> Result<String, String> {
    use base64::Engine;
    let public = history_seal_arg("public key", &public_key_b64)?;
    let aad = history_seal_arg("aad", &aad_b64)?;
    let plaintext = history_seal_arg("plaintext", &plaintext_b64)?;
    tauri::async_runtime::spawn_blocking(move || {
        mls_core::history_seal::seal_history_answer(&public, &aad, &plaintext)
            .map(|sealed| base64::engine::general_purpose::STANDARD.encode(sealed))
            .map_err(|e| e.code().to_string())
    })
    .await
    .map_err(|e| {
        log::error!("[HISTORY_SEAL] seal task failed: {e}");
        e.to_string()
    })?
}

/// Opens a sealed history answer with the ask's secret; base64 in and out like
/// [`seal_history_answer`]. The error is the engine's CODE.
#[tauri::command]
pub(crate) async fn open_history_answer(
    secret_b64: String,
    aad_b64: String,
    sealed_b64: String,
) -> Result<String, String> {
    use base64::Engine;
    // WRAPPED BEFORE ANYTHING CAN FAIL: an argument below that is not base64 returns early, and the
    // secret's string is then zeroized on drop rather than freed with the bytes still in it.
    let mut secret_b64 = mls_core::history_seal::Zeroizing::new(secret_b64);
    let aad = history_seal_arg("aad", &aad_b64)?;
    let sealed = history_seal_arg("sealed", &sealed_b64)?;
    // The secret is handed to mls-core still base64, its buffer MOVED out (no copy): it decodes and
    // zeroizes both the string and the bytes (`open_history_answer_with_b64_secret`).
    let secret_b64 = std::mem::take(&mut *secret_b64);
    tauri::async_runtime::spawn_blocking(move || {
        mls_core::history_seal::open_history_answer_with_b64_secret(secret_b64, &aad, &sealed)
            .map(|plain| base64::engine::general_purpose::STANDARD.encode(plain))
            .map_err(|e| e.code().to_string())
    })
    .await
    .map_err(|e| {
        log::error!("[HISTORY_SEAL] open task failed: {e}");
        e.to_string()
    })?
}

/// Signs a v2 session ENDORSEMENT with this device's MLS credential key.
#[tauri::command]
pub(crate) fn graine_sign_with_device_credential(
    message: Vec<u8>,
    state: tauri::State<AppState>,
) -> Result<Vec<u8>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .sign_with_device_credential(&message)
        .map_err(|e| e.to_string())
}

/// The clean run covering `group_id`'s current epoch, for Graine's outbound rotation
/// (`mls-core/src/graine_run.rs`). Read under the manager lock, from the same manager that seals the
/// next distribution frame.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GraineRunDto {
    run_id: String,
    epoch: u64,
    epoch_fingerprint: String,
}

#[tauri::command]
pub(crate) fn graine_run(
    group_id: String,
    state: tauri::State<AppState>,
) -> Result<GraineRunDto, String> {
    let mut lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager_mut(&mut lock)?;
    let reading = manager.graine_run(&group_id).map_err(|e| e.to_string())?;
    Ok(GraineRunDto {
        run_id: reading.run_id,
        epoch: reading.epoch,
        epoch_fingerprint: reading.epoch_fingerprint,
    })
}

/// The signature key the tree of `group_id` holds for the leaf `identity`, or `None` when no leaf
/// carries it (channel-encryption section 21: what a v2 endorsement is checked against).
#[tauri::command]
pub(crate) fn graine_member_signature_key(
    group_id: String,
    identity: String,
    state: tauri::State<AppState>,
) -> Result<Option<Vec<u8>>, String> {
    let lock = state
        .mls_manager
        .lock()
        .map_err(|_| "Failed to lock state")?;
    let manager = crate::state::live_manager(&lock)?;
    manager
        .member_signature_key(&group_id, &identity)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::concurrency::test_support::serialise;
    use std::sync::Arc;

    const KEY_A: [u8; 32] = [1u8; 32];
    const KEY_B: [u8; 32] = [2u8; 32];

    type Slot = Arc<Mutex<Option<MlsManager>>>;
    type KeySlot = Arc<Mutex<Option<[u8; 32]>>>;

    /// A fresh directory standing for `app_data_dir`.
    fn data_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-guard-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// An attempt for `user` whose selection succeeded on `dir`: from here its failure ends ITS
    /// session. Starts the process cold.
    fn selected_attempt(
        manager: &Slot,
        key: &KeySlot,
        dir: &std::path::Path,
        user: &str,
    ) -> InstallGuard {
        crate::concurrency::forget_live_manager_for_test();
        let mut install = InstallGuard::new(manager.clone(), key.clone());
        install.select(dir, user).unwrap();
        install
    }

    /// Account A's session, installed as a successful `initialiser_mls` leaves it.
    fn slot_of_account_a() -> (Slot, KeySlot) {
        let manager = Arc::new(Mutex::new(None));
        let key = Arc::new(Mutex::new(None));
        let dir = data_dir("account-a");
        selected_attempt(&manager, &key, &dir, "guard-a")
            .install(
                MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                KEY_A,
            )
            .unwrap();
        std::fs::remove_dir_all(&dir).ok();
        (manager, key)
    }

    /// THE FAILED SIGN-IN OF ANOTHER ACCOUNT: B's install fails (here, an `Err` before `install`),
    /// and A's manager and key must not stay behind - `Some` used to be written on success only, so
    /// the failure left A's session installed under B's.
    #[test]
    fn a_failed_install_leaves_the_slot_empty_and_the_key_cleared() {
        let _s = serialise();
        let (manager, key) = slot_of_account_a();
        assert!(
            manager.lock().unwrap().is_some(),
            "precondition: A is installed"
        );

        let dir = data_dir("failed");
        let attempt = || -> Result<(), String> {
            let _install = selected_attempt(&manager, &key, &dir, "guard-b");
            Err("the saved state is another account's".to_string())
        };
        assert!(attempt().is_err());
        assert!(!crate::concurrency::live_manager_in_process());
        std::fs::remove_dir_all(&dir).ok();

        assert!(
            manager.lock().unwrap().is_none(),
            "A's manager outlived B's failed install"
        );
        assert!(
            key.lock().unwrap().is_none(),
            "A's key outlived B's failed install"
        );
    }

    /// A REFUSED BIOMETRIC SHEET AND AN OLD-PIN STATE ARE EXPECTED OUTCOMES, AND THE GUARD KNOWS THEM
    /// BY CODE: `NoKeystoreKey` and `SealedUnderAnotherKey` (debug lines, not warnings), any other
    /// refusal - a text naming either code included - stays `Refused`, and either way the session is
    /// still ended.
    #[test]
    fn a_keystore_refusal_is_recorded_as_expected_and_still_ends_the_session() {
        let _s = serialise();
        let no_key = StateLoadRefusal::from(mls_core::MlsError::KeystoreKeyUnavailable(
            "sheet cancelled".into(),
        ));
        let old_pin = StateLoadRefusal::from(mls_core::MlsError::StateSealedUnderAnotherKey(
            "header names another key".into(),
        ));
        let old_pin_in_prose = StateLoadRefusal::from("STATE_KEY_MISMATCH: a sentence".to_string());
        let altered = StateLoadRefusal::from(mls_core::MlsError::StateAltered("tag".into()));
        let untyped = StateLoadRefusal::from("KEYSTORE_KEY_UNAVAILABLE: a sentence".to_string());
        let read_failed =
            StateLoadRefusal::from(mls_core::MlsError::KeystoreReadFailed("lockout".into()));
        let read_failed_in_prose =
            StateLoadRefusal::from("KEYSTORE_READ_FAILED: a sentence".to_string());
        for (refusal, expected) in [
            (no_key, InstallOutcome::NoKeystoreKey),
            (read_failed, InstallOutcome::NoKeystoreKey),
            (read_failed_in_prose, InstallOutcome::Refused),
            (old_pin, InstallOutcome::SealedUnderAnotherKey),
            (old_pin_in_prose, InstallOutcome::Refused),
            (altered, InstallOutcome::Refused),
            (untyped, InstallOutcome::Refused),
        ] {
            let (manager, key) = slot_of_account_a();
            let dir = data_dir("keystore");
            let mut install = selected_attempt(&manager, &key, &dir, "guard-b");
            install.refused(&refusal);
            assert_eq!(install.outcome, expected, "{refusal:?}");
            drop(install);
            assert!(manager.lock().unwrap().is_none(), "{refusal:?}");
            assert!(key.lock().unwrap().is_none(), "{refusal:?}");
        }
    }

    /// A panic inside the install is a failed install too: the guard drops while unwinding.
    #[test]
    fn a_panicking_install_leaves_the_slot_empty() {
        let _s = serialise();
        let (manager, key) = slot_of_account_a();
        let dir = data_dir("panic");
        let (m, k, d) = (manager.clone(), key.clone(), dir.clone());
        let panicked = std::panic::catch_unwind(move || {
            let _install = selected_attempt(&m, &k, &d, "guard-b");
            panic!("the load exploded");
        });
        assert!(panicked.is_err());
        std::fs::remove_dir_all(&dir).ok();
        assert!(manager.lock().unwrap_or_else(|e| e.into_inner()).is_none());
        assert!(key.lock().unwrap_or_else(|e| e.into_inner()).is_none());
    }

    /// F1 of the re-review of #2919, THROUGH THE GUARD: a sign-in refused because another one is
    /// loading must not end THAT one. Before, the refused attempt's guard cleared the warm mark of the
    /// sign-in in flight, so a background engine could write under its loading manager and a third
    /// selection could switch the slot under it.
    #[test]
    fn a_sign_in_refused_by_a_loading_one_does_not_end_it() {
        let _s = serialise();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("interleaved");

        // A's sign-in has selected the slot and is loading.
        let a = selected_attempt(&manager, &key, &dir, "guard-a");
        // B's sign-in is refused by the selection, and its guard drops.
        let mut b = InstallGuard::new(manager.clone(), key.clone());
        assert!(b.select(&dir, "guard-b").is_err());
        b.refused(&StateLoadRefusal::from(
            "a foreground MLS session is still open".to_string(),
        ));
        drop(b);
        assert!(
            crate::concurrency::live_manager_in_process(),
            "B's refused attempt ended A's sign-in in flight"
        );
        // A third account is therefore still refused, with nothing moved.
        let mut c = InstallGuard::new(manager.clone(), key.clone());
        assert!(c.select(&dir, "guard-c").is_err());
        drop(c);
        assert!(crate::concurrency::live_manager_in_process());

        // A's own failure ends A's session.
        drop(a);
        assert!(!crate::concurrency::live_manager_in_process());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A claim a later selection superseded ends nothing: two sign-ins of ONE account (the slot is
    /// its own, so both select), the first fails after the second claimed the process.
    #[test]
    fn a_superseded_claim_ends_nothing() {
        let _s = serialise();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("superseded");
        std::fs::write(
            dir.join(crate::commands::storage::MLS_STATE_OWNER_FILE),
            "guard-a",
        )
        .unwrap();
        std::fs::write(dir.join("mls.bin"), b"A").unwrap();

        let first = selected_attempt(&manager, &key, &dir, "guard-a");
        let mut second = InstallGuard::new(manager.clone(), key.clone());
        second.select(&dir, "guard-a").unwrap();
        second
            .install(
                MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                KEY_A,
            )
            .unwrap();
        drop(first);
        assert!(
            manager.lock().unwrap().is_some(),
            "the superseded attempt dropped the session the later one installed"
        );
        assert_eq!(*key.lock().unwrap(), Some(KEY_A));
        assert!(crate::concurrency::live_manager_in_process());

        // ROUND 3, THE REVERSE ORDER: the LATER attempt fails first and its teardown ends the session
        // (the mark cleared, the generation moved on) - the earlier one must then not install a live
        // manager over the cleared mark.
        crate::concurrency::end_native_session(&manager, &key, None, "test sign-out").unwrap();
        let earlier = selected_attempt(&manager, &key, &dir, "guard-a");
        let mut later = InstallGuard::new(manager.clone(), key.clone());
        later.select(&dir, "guard-a").unwrap();
        later.refused(&StateLoadRefusal::from(
            mls_core::MlsError::KeystoreKeyUnavailable("sheet cancelled".into()),
        ));
        drop(later);
        assert!(!crate::concurrency::live_manager_in_process());
        assert!(earlier
            .install(
                MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                KEY_A,
            )
            .is_err());
        assert!(
            manager.lock().unwrap().is_none(),
            "a manager installed by a session that had ended"
        );
        assert!(key.lock().unwrap().is_none());
        assert!(!crate::concurrency::live_manager_in_process());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The request of a sign-in with no state handed over and none on disk - a first install.
    fn first_sign_in<'a>(dir: &'a std::path::Path, user: &'a str) -> SignIn<'a> {
        SignIn {
            data_dir: dir,
            user_id: user,
            encrypted_state: None,
            state_on_disk: None,
            replaces_unopened_state: false,
        }
    }

    /// A pre-v0.11.0 `mls.bin` of `user`, sealed under `pin` as `encrypt_with_pin` did.
    fn legacy_state_of(user: &str, pin: &str) -> Vec<u8> {
        let plain = MlsManager::load_or_create(user, "d9", None)
            .unwrap()
            .save_state()
            .unwrap();
        let salt = mls_core::security::generate_salt().unwrap();
        let pin_key =
            mls_core::security::derive_key_from_pin_owned(pin.to_string(), &salt).unwrap();
        let mut blob = salt.to_vec();
        blob.extend(mls_core::security::encrypt_blob(&pin_key, &plain).unwrap());
        blob
    }

    /// What a successful install records for `user` on `dir`: an account a state has opened for.
    fn known(dir: &std::path::Path, user: &str) {
        let _guard = crate::concurrency::mls_bin_write_lock().lock().unwrap();
        crate::commands::mls_account_state::record_account_opened_held(dir, user).unwrap();
    }

    /// The sign-in of an account a state has opened for here, its load the command's own
    /// ([`load_state_with_key`]) with the PIN that opens the legacy envelope.
    fn legacy_sign_in(
        dir: &std::path::Path,
        user: &str,
        manager: &Slot,
        key: &KeySlot,
    ) -> Result<String, StateLoadRefusal> {
        sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            SignIn {
                data_dir: dir,
                user_id: user,
                encrypted_state: None,
                state_on_disk: Some(true),
                replaces_unopened_state: false,
            },
            |state, claim| {
                load_state_with_key(dir, claim, (user, "d9"), state, Some("1234"), &KEY_A)
                    .map(|m| (m, KEY_A))
            },
        )
    }

    /// ROUND 7 (M1): a legacy state of unproven owner that the account's PIN OPENS but that carries
    /// ANOTHER identity is NEVER rewritten under this account's key - the re-seal is written only once
    /// it loaded as this account. It is put back aside byte for byte, for its owner. The account's
    /// OWN legacy state still migrates.
    #[test]
    fn a_legacy_state_of_another_identity_is_never_rewritten() {
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));

        let dir = data_dir("legacy-other-identity");
        known(&dir, "guard-a");
        let other = legacy_state_of("guard-other", "1234");
        std::fs::write(dir.join("mls.bin"), &other).unwrap();
        let refusal = legacy_sign_in(&dir, "guard-a", &manager, &key).unwrap_err();
        assert!(refusal.is_identity_mismatch(), "{refusal:?}");
        assert!(manager.lock().unwrap().is_none());
        assert!(
            !dir.join("mls.bin").exists(),
            "put back aside, the slot free"
        );
        assert_eq!(
            std::fs::read(
                dir.join("mls_accounts")
                    .join("unproven.residue-0")
                    .join("mls.bin")
            )
            .unwrap(),
            other,
            "the other identity's legacy state was rewritten"
        );
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();

        let dir = data_dir("legacy-own-identity");
        known(&dir, "guard-a");
        let own = legacy_state_of("guard-a", "1234");
        std::fs::write(dir.join("mls.bin"), &own).unwrap();
        legacy_sign_in(&dir, "guard-a", &manager, &key).unwrap();
        let written = std::fs::read(dir.join("mls.bin")).unwrap();
        assert_ne!(written, own, "the account's own legacy state is re-sealed");
        crate::concurrency::end_native_session(&manager, &key, None, "test: done").unwrap();
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 8 (M-1), THROUGH THE COMMAND'S OWN SEQUENCE: a sign-in whose load FAILS records nothing,
    /// so B, refused once, is still not offered A's unproven state at its retry; B's first SUCCESSFUL
    /// install records it.
    #[test]
    fn only_an_installed_state_makes_an_account_known_here() {
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("known-only-once-installed");
        known(&dir, "guard-a");
        let marker_of = |user: &str| {
            let _guard = crate::concurrency::mls_bin_write_lock().lock().unwrap();
            crate::commands::mls_account_state::account_known_here_held(&dir, user).unwrap()
        };

        let refused = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-b"),
            |_, _| {
                Err(StateLoadRefusal::from(
                    "test: the load is refused".to_string(),
                ))
            },
        );
        assert!(refused.is_err());
        assert!(
            !marker_of("guard-b"),
            "a refused sign-in made its account known"
        );
        crate::concurrency::forget_live_manager_for_test();

        sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-b"),
            |_, _| {
                Ok((
                    MlsManager::load_or_create("guard-b", "d1", None).unwrap(),
                    KEY_A,
                ))
            },
        )
        .unwrap();
        assert!(marker_of("guard-b"));
        crate::concurrency::end_native_session(&manager, &key, None, "test: done").unwrap();
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 8 (L-3): an unproven state the account's OWN key opens with an older device id is the
    /// account's - its owner is recorded, so the identity rotation replaces it as its own instead of
    /// it being set aside where nothing collects it.
    #[test]
    fn an_unproven_state_of_the_account_under_an_older_device_is_recognised_as_its_own() {
        use crate::commands::storage::MLS_STATE_OWNER_FILE;
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("own-older-device");
        known(&dir, "guard-a");
        let plain = MlsManager::load_or_create("guard-a", "d-old", None)
            .unwrap()
            .save_state()
            .unwrap();
        let sealed = MlsManager::encrypt_state_blob_with_key(&plain, &KEY_A).unwrap();
        std::fs::write(dir.join("mls.bin"), &sealed).unwrap();

        let refusal = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            SignIn {
                data_dir: &dir,
                user_id: "guard-a",
                encrypted_state: None,
                state_on_disk: Some(true),
                replaces_unopened_state: false,
            },
            |state, claim| {
                load_state_with_key(&dir, claim, ("guard-a", "d-new"), state, None, &KEY_A)
                    .map(|m| (m, KEY_A))
            },
        )
        .unwrap_err();
        assert!(refusal.is_identity_mismatch(), "{refusal:?}");
        assert_eq!(
            std::fs::read_to_string(dir.join(MLS_STATE_OWNER_FILE)).unwrap(),
            "guard-a"
        );
        assert_eq!(
            std::fs::read(dir.join("mls.bin")).unwrap(),
            sealed,
            "left in place"
        );
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 4 (H1), THROUGH THE COMMAND'S OWN SEQUENCE: account A's sign-in is in its load (a
    /// biometric sheet, an Argon2) when the page reloads, another sign-in's failure ends the process
    /// session from the page (an UNCLAIMED end), and account B signs in and takes the slot. A's load
    /// then finishes: it writes NOTHING - not its owner over B's slot, not the clearing of B's stage
    /// ledger - and installs nothing.
    #[test]
    fn a_sign_in_ended_while_it_loaded_writes_nothing_into_the_slot() {
        use crate::commands::storage::{BACKGROUND_STAGES_FILE, MLS_STATE_OWNER_FILE};
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("ended-while-loading");
        let stages = r#"{"group-b":{"baseEpoch":1}}"#;

        let result = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-a"),
            |_, _| {
                crate::concurrency::end_native_session(&manager, &key, None, "test: unclaimed end")
                    .unwrap();
                let _session_of_b =
                    crate::commands::mls_account_state::select_account_state(&dir, "guard-b")
                        .unwrap();
                std::fs::write(dir.join(MLS_STATE_OWNER_FILE), "guard-b").unwrap();
                std::fs::write(dir.join("mls.bin"), b"state-b").unwrap();
                std::fs::write(dir.join(BACKGROUND_STAGES_FILE), stages).unwrap();
                Ok((
                    MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                    KEY_A,
                ))
            },
        );

        assert!(
            result.is_err(),
            "a sign-in whose session ended must not install"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join(MLS_STATE_OWNER_FILE)).unwrap(),
            "guard-b",
            "the ended sign-in wrote its owner over the next account's slot"
        );
        assert_eq!(
            std::fs::read_to_string(dir.join(BACKGROUND_STAGES_FILE)).unwrap(),
            stages,
            "the ended sign-in cleared the next account's stage ledger"
        );
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-b");
        assert!(manager.lock().unwrap().is_none());
        assert!(key.lock().unwrap().is_none());
        assert!(
            crate::concurrency::live_manager_in_process(),
            "B's session, which the ended attempt does not own, is left open"
        );
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 4 (H1), THROUGH THE COMMAND'S OWN SEQUENCE: a sign-in refused AT ITS SELECTION because
    /// another one is loading ends nothing BY ITSELF - the loading one then installs, its owner
    /// recorded. What this pins is the command: the full login flow, on a failed login, DOES end the
    /// process session afterwards, unclaimed (`mlsHolder` `client reset`, pinned at the login level by
    /// `signOutDuringLogin.test.ts`) - deliberately, it is what clears an orphan's installed manager,
    /// and an attempt it ends writes nothing (`a_sign_in_ended_while_it_loaded_writes_nothing_into_the_slot`).
    #[test]
    fn a_sign_in_refused_at_its_selection_does_not_end_the_loading_one() {
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("refused-at-selection");
        let (loading_tx, loading_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();

        let loading = {
            let (manager, key, dir) = (manager.clone(), key.clone(), dir.clone());
            std::thread::spawn(move || {
                sign_in(
                    InstallGuard::new(manager, key),
                    first_sign_in(&dir, "guard-a"),
                    |_, _| {
                        loading_tx.send(()).unwrap();
                        release_rx.recv().unwrap();
                        Ok((
                            MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                            KEY_A,
                        ))
                    },
                )
            })
        };
        loading_rx.recv().unwrap();

        let refused = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-b"),
            |_, _| panic!("a sign-in refused at its selection must never load"),
        )
        .unwrap_err();
        assert!(!refused.is_slot_move_unfinished());
        assert!(
            crate::concurrency::live_manager_in_process(),
            "the refused sign-in ended the loading one's session"
        );

        release_tx.send(()).unwrap();
        loading.join().unwrap().unwrap();
        assert!(manager.lock().unwrap().is_some());
        assert_eq!(*key.lock().unwrap(), Some(KEY_A));
        assert_eq!(
            crate::commands::storage::read_mls_state_owner(&dir)
                .unwrap()
                .as_deref(),
            Some("guard-a")
        );
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 5 (L4): a backup restored into the EMPTY slot while a fresh sign-in of another account
    /// loads (`save_mls_state`, which records its own account) is neither re-owned nor sealed over: the
    /// fresh sign-in's install is refused and writes nothing.
    #[test]
    fn a_fresh_start_is_not_installed_over_a_state_written_while_it_loaded() {
        use crate::commands::storage::MLS_STATE_OWNER_FILE;
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("restored-while-fresh");

        let refused = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-a"),
            |_, _| {
                crate::commands::storage::write_account_mls_state(&dir, "guard-b", b"restored-b")
                    .unwrap();
                Ok((
                    MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                    KEY_A,
                ))
            },
        )
        .unwrap_err();

        assert!(!refused.is_slot_owner_unrecorded());
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"restored-b");
        assert_eq!(
            std::fs::read_to_string(dir.join(MLS_STATE_OWNER_FILE)).unwrap(),
            "guard-b"
        );
        assert!(manager.lock().unwrap().is_none());
        assert!(!crate::concurrency::live_manager_in_process());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 5 (L2): an owner record that cannot be WRITTEN fails the install with its own code - the
    /// gate says the device's storage is the cause, not "unknown" on every retry - and installs nothing.
    #[test]
    fn an_owner_record_that_cannot_be_written_fails_the_install_with_its_own_code() {
        use crate::commands::storage::MLS_STATE_OWNER_FILE;
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("owner-unwritable");
        // A directory where the record's temporary file goes: the write fails, the read does not.
        std::fs::create_dir_all(dir.join(format!("{MLS_STATE_OWNER_FILE}.tmp"))).unwrap();

        let refused = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-a"),
            |_, _| {
                Ok((
                    MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                    KEY_A,
                ))
            },
        )
        .unwrap_err();

        assert!(refused.is_slot_owner_unrecorded());
        assert!(manager.lock().unwrap().is_none());
        assert!(key.lock().unwrap().is_none());
        assert!(!crate::concurrency::live_manager_in_process());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 4 (L3): a move that cannot be finished refuses the sign-in with the TYPED code the gate
    /// answers (`SLOT_MOVE_UNFINISHED`), and ends nothing.
    #[test]
    fn an_unfinished_move_refuses_the_sign_in_with_its_own_code() {
        use crate::commands::storage::MLS_STATE_OWNER_FILE;
        let _s = serialise();
        crate::concurrency::forget_live_manager_for_test();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("unfinished-move");
        // A's park cut with a non-empty mls.bin at both ends: it cannot be finished.
        std::fs::write(dir.join(MLS_STATE_OWNER_FILE), "guard-a").unwrap();
        std::fs::write(dir.join("mls.bin"), b"state-a").unwrap();
        let journal = crate::commands::mls_account_state::start_park_for_test(&dir, "guard-a");
        std::fs::write(journal.join("mls.bin"), b"state-a-older").unwrap();

        let refused = sign_in(
            InstallGuard::new(manager.clone(), key.clone()),
            first_sign_in(&dir, "guard-b"),
            |_, _| panic!("a sign-in refused at its selection must never load"),
        )
        .unwrap_err();
        assert!(refused.is_slot_move_unfinished());
        assert!(!crate::concurrency::live_manager_in_process());
        assert_eq!(std::fs::read(dir.join("mls.bin")).unwrap(), b"state-a");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// ROUND 3: A SIGN-OUT DURING A LOAD ends the loading sign-in's session. Its read of `mls.bin`
    /// and its install are refused afterwards, nothing is installed, the mark stays clear, and its
    /// own failure ends nothing more.
    #[test]
    fn a_sign_out_during_a_load_refuses_the_install() {
        let _s = serialise();
        let manager: Slot = Arc::new(Mutex::new(None));
        let key: KeySlot = Arc::new(Mutex::new(None));
        let dir = data_dir("sign-out-during-load");
        let loading = selected_attempt(&manager, &key, &dir, "guard-a");
        let claim = loading.claimed().unwrap();

        crate::concurrency::end_native_session(&manager, &key, None, "test sign-out").unwrap();

        assert!(
            crate::concurrency::foreground_load_mls_bin_claimed(&dir.join("mls.bin"), claim)
                .is_err()
        );
        assert!(!crate::concurrency::live_manager_in_process());
        assert!(loading
            .install(
                MlsManager::load_or_create("guard-a", "d1", None).unwrap(),
                KEY_A,
            )
            .is_err());
        assert!(manager.lock().unwrap().is_none());
        assert!(key.lock().unwrap().is_none());
        assert!(!crate::concurrency::live_manager_in_process());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The success exit replaces the slot and the key, and does not end the session it installed.
    #[test]
    fn a_successful_install_replaces_the_slot_and_the_key() {
        let _s = serialise();
        let (manager, key) = slot_of_account_a();
        let dir = data_dir("success");
        selected_attempt(&manager, &key, &dir, "guard-b")
            .install(
                MlsManager::load_or_create("guard-b", "d1", None).unwrap(),
                KEY_B,
            )
            .unwrap();
        assert!(manager.lock().unwrap().is_some());
        assert_eq!(*key.lock().unwrap(), Some(KEY_B));
        assert!(crate::concurrency::live_manager_in_process());
        crate::concurrency::forget_live_manager_for_test();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A save with no key of its own and none cached is the typed refusal, not a sentence.
    #[test]
    fn a_save_with_no_session_key_is_refused_with_the_typed_code() {
        let refused = session_at_rest_key("", &Mutex::new(None)).err().unwrap();
        assert!(
            refused.starts_with(crate::state::MLS_MANAGER_ABSENT),
            "{refused}"
        );
    }
}

#[cfg(test)]
mod state_load_refusal_tests {
    //! `initialiser_mls` rejects with [`StateLoadRefusal`], and `TauriMlsService` builds its typed
    //! error from the serialized `code` field ALONE. These pin that field per variant, on the very
    //! JSON the IPC bridge carries - a reworded message must change nothing here.

    use mls_core::{MlsError, MlsManager, NoopDeviceKeyStore, StateLoadRefusal};

    const USER: &str = "11111111-1111-4111-8111-111111111111";
    const DEVICE: &str = "tauri-test-device";

    /// The JSON the invoke rejection carries, as the WebView receives it.
    fn wire(refusal: StateLoadRefusal) -> serde_json::Value {
        serde_json::to_value(refusal).expect("a refusal always serializes")
    }

    #[test]
    fn every_typed_variant_crosses_the_bridge_with_its_code_as_a_field() {
        let cases = [
            (MlsError::StateAltered("x".into()), "STATE_ALTERED"),
            (
                MlsError::StateSealedUnderAnotherKey("x".into()),
                "STATE_KEY_MISMATCH",
            ),
            (
                MlsError::StateUndecryptable("x".into()),
                "STATE_UNDECRYPTABLE",
            ),
            (
                MlsError::StateIdentityMismatch("x".into()),
                "IDENTITY_MISMATCH",
            ),
            (
                MlsError::KeystoreKeyUnavailable("x".into()),
                "KEYSTORE_KEY_UNAVAILABLE",
            ),
        ];
        for (err, code) in cases {
            // The message is the variant's detail alone: the code crosses as its own field, and a
            // message that led with it too was printed twice once typed (`STATE_ALTERED: STATE_ALTERED`).
            assert_eq!(
                wire(StateLoadRefusal::from(err)),
                serde_json::json!({ "code": code, "message": "x" }),
            );
        }
    }

    #[test]
    fn an_untyped_failure_crosses_with_a_null_code_whatever_its_text_says() {
        // A message that NAMES a verdict proves nothing: the code is decided on the variant.
        for err in [
            MlsError::OpenMls("STATE_ALTERED appears in this text".into()),
            MlsError::InvalidData,
        ] {
            assert_eq!(
                wire(StateLoadRefusal::from(err))["code"],
                serde_json::Value::Null
            );
        }
        let lock = StateLoadRefusal::from("STATE_KEY_MISMATCH: Failed to lock state".to_string());
        assert_eq!(wire(lock)["code"], serde_json::Value::Null);
    }

    #[test]
    fn real_bytes_answer_their_code_through_the_commands_error_type() {
        let key = [9u8; 32];
        let manager = MlsManager::load_or_create(USER, DEVICE, None).expect("make");
        let framed = manager.save_encrypted_with_key(&key).expect("seal");

        let mut altered = framed.clone();
        let last = altered.len() - 1;
        altered[last] ^= 1;
        let err = MlsManager::load_with_key(USER, DEVICE, Some(altered), &key)
            .map(|_| ())
            .expect_err("an altered state must not load");
        assert_eq!(wire(err.into())["code"], "STATE_ALTERED");

        let err = MlsManager::load_with_key(USER, DEVICE, Some(framed.clone()), &[8u8; 32])
            .map(|_| ())
            .expect_err("another key must be refused");
        assert_eq!(wire(err.into())["code"], "STATE_KEY_MISMATCH");

        let err = MlsManager::load_with_key(USER, "another-device", Some(framed.clone()), &key)
            .map(|_| ())
            .expect_err("another device's state must be refused");
        assert_eq!(wire(err.into())["code"], "IDENTITY_MISMATCH");

        let err =
            MlsManager::resolve_at_rest_key(USER, DEVICE, Some(&framed), None, &NoopDeviceKeyStore)
                .expect_err("no key in hand and none in the keystore");
        assert_eq!(wire(err.into())["code"], "KEYSTORE_KEY_UNAVAILABLE");
    }
}

/// THE KEY-PACKAGE WRITERS ARE CHECKPOINTS (TAB-3b, 2026-12-05): a cold start after one must read
/// back the seen marks the app handed it beside the ratchet advance it made durable. Before, both
/// commands exported the live manager with no ledgers, so a kill after one and before the next plain
/// checkpoint left the advance on disk and its marks nowhere - and the next replay accused frames
/// this device had read of being lost for good.
#[cfg(test)]
mod key_package_checkpoint_tests {
    use super::*;
    use crate::concurrency::test_support::serialise;
    use std::collections::HashMap;

    const KEY: [u8; 32] = [7u8; 32];
    const USER: &str = "kp-ckpt-user";
    const DEVICE: &str = "kp-ckpt-device";
    const SEEN: &str = "seen:g-kp";

    type Slot = Mutex<Option<MlsManager>>;

    /// A live slot whose send ratchet in `g-kp` moved since its last export - the advance a mark
    /// describes.
    fn advanced_manager() -> Slot {
        let mut manager = MlsManager::load_or_create(USER, DEVICE, None).expect("make");
        manager.create_group("g-kp".into()).expect("group");
        manager.send_message("g-kp", b"read here").expect("send");
        assert!(manager.has_unsaved_ratchet_advance());
        Mutex::new(Some(manager))
    }

    /// Reads the live manager in `slot`.
    fn live<R>(slot: &Slot, read: impl FnOnce(&MlsManager) -> R) -> R {
        read(slot.lock().unwrap().as_ref().unwrap())
    }

    /// What `last_resort_tenu` answers about the live manager.
    fn held_last_resort(slot: &Slot) -> Option<Vec<u8>> {
        live(slot, |m| {
            m.existing_last_resort_key_package(unix_now_secs().unwrap())
                .unwrap()
                .map(|kp| kp.public)
        })
    }

    fn mark() -> StagedLedgers {
        Some(HashMap::from([(
            SEEN.to_string(),
            Some("[\"fp-1\"]".to_string()),
        )]))
    }

    /// The cold start: what the write left on disk, opened as the next launch opens it.
    fn cold_start(sealed: &[u8]) -> MlsManager {
        MlsManager::load_with_key(USER, DEVICE, Some(sealed.to_vec()), &KEY).expect("reopen")
    }

    #[test]
    fn a_cold_start_after_a_mint_reads_the_marks_and_the_private_halves_it_wrote() {
        let _s = serialise();
        let manager = advanced_manager();
        let mut disk = Vec::new();
        let batch = mint_and_checkpoint(&manager, 3, mark(), unix_now_secs().unwrap(), &KEY, |s| {
            disk = s.to_vec();
            Ok(())
        })
        .expect("mint");
        assert_eq!(batch.pool_packages.len(), 3);
        assert!(
            !live(&manager, MlsManager::has_unsaved_ratchet_advance),
            "the advance is on disk"
        );

        let reopened = cold_start(&disk);
        assert_eq!(
            reopened.app_ledgers().get(SEEN).map(String::as_str),
            Some("[\"fp-1\"]")
        );
        for kp in &batch.pool_packages {
            assert!(reopened.key_package_has_private(&kp.public).unwrap());
        }
        assert!(reopened
            .key_package_has_private(&batch.fallback.public)
            .unwrap());
    }

    #[test]
    fn a_cold_start_after_a_forget_reads_the_marks_it_was_handed() {
        let _s = serialise();
        let manager = advanced_manager();
        let pool = live(&manager, |m| m.generate_key_packages(2).expect("pool"));
        let publics: Vec<Vec<u8>> = pool.iter().map(|kp| kp.public.clone()).collect();
        let mut disk = Vec::new();
        let forgotten = forget_and_checkpoint(&manager, &publics, mark(), &KEY, |s| {
            disk = s.to_vec();
            Ok(())
        })
        .expect("forget");
        assert_eq!(forgotten, 2);

        let reopened = cold_start(&disk);
        assert_eq!(
            reopened.app_ledgers().get(SEEN).map(String::as_str),
            Some("[\"fp-1\"]")
        );
        assert!(!reopened.key_package_has_private(&publics[0]).unwrap());
    }

    // The app declares the ledgers it handed over durable once the command answers: a forget that
    // found nothing to drop must still have written them.
    #[test]
    fn a_forget_that_drops_nothing_still_writes_the_marks() {
        let _s = serialise();
        let manager = advanced_manager();
        let mut disk = Vec::new();
        let forgotten = forget_and_checkpoint(&manager, &[], mark(), &KEY, |s| {
            disk = s.to_vec();
            Ok(())
        })
        .expect("forget");
        assert_eq!(forgotten, 0);
        assert!(!disk.is_empty(), "a checkpoint always writes");
        assert!(cold_start(&disk).app_ledgers().contains_key(SEEN));
    }

    // A write that failed keeps the marks in the live manager (the next write of it takes them), and
    // re-raises the ratchet flag so a resume reload refuses the older file.
    #[test]
    fn a_failed_write_keeps_the_marks_live_and_the_advance_unsaved() {
        let _s = serialise();
        let manager = advanced_manager();
        let refused =
            mint_and_checkpoint(&manager, 1, mark(), unix_now_secs().unwrap(), &KEY, |_| {
                Err("disk full".into())
            });
        assert!(refused.is_err());
        assert!(live(&manager, |m| m.app_ledgers().contains_key(SEEN)));
        assert!(live(&manager, MlsManager::has_unsaved_ratchet_advance));
    }

    // MUST-FIX of the review of #4461: a mint whose write failed takes back what it minted, or the
    // next round finds the unwritten last-resort (`last_resort_tenu`) and publishes a package whose
    // private half a kill or a resume reload loses.
    #[test]
    fn a_failed_write_takes_back_every_bundle_it_minted() {
        let _s = serialise();
        let manager = advanced_manager();
        assert_eq!(
            held_last_resort(&manager),
            None,
            "precondition: nothing held"
        );
        let mut seen: Vec<Vec<u8>> = Vec::new();
        let refused =
            mint_and_checkpoint(&manager, 2, None, unix_now_secs().unwrap(), &KEY, |_| {
                Err("disk full".into())
            });
        assert!(refused.is_err());
        assert_eq!(
            held_last_resort(&manager),
            None,
            "the next round must mint again, not republish an unwritten last-resort"
        );
        live(&manager, |m| {
            seen.extend(m.key_package_keys().unwrap());
        });
        assert!(
            seen.is_empty(),
            "no minted bundle stays in the live manager"
        );
    }

    // The older, DURABLE last-resort survives a failed round: only what the round minted is taken back.
    #[test]
    fn a_failed_write_keeps_the_durable_last_resort_it_republished() {
        let _s = serialise();
        let manager = advanced_manager();
        let first =
            mint_and_checkpoint(
                &manager,
                0,
                None,
                unix_now_secs().unwrap(),
                &KEY,
                |_| Ok(()),
            )
            .expect("first round");
        let refused =
            mint_and_checkpoint(&manager, 3, None, unix_now_secs().unwrap(), &KEY, |_| {
                Err("disk full".into())
            });
        assert!(refused.is_err());
        assert_eq!(
            held_last_resort(&manager),
            Some(first.fallback.public.clone())
        );
        assert_eq!(live(&manager, |m| m.key_package_keys().unwrap().len()), 1);
    }

    // What `last_resort_tenu` answers after a round that landed: the package that round wrote.
    #[test]
    fn the_held_last_resort_is_the_one_a_landed_round_wrote() {
        let _s = serialise();
        let manager = advanced_manager();
        let mut disk = Vec::new();
        let round = mint_and_checkpoint(&manager, 0, None, unix_now_secs().unwrap(), &KEY, |s| {
            disk = s.to_vec();
            Ok(())
        })
        .expect("round");
        assert_eq!(
            held_last_resort(&manager),
            Some(round.fallback.public.clone())
        );
        let reopened = cold_start(&disk);
        assert_eq!(
            reopened
                .existing_last_resort_key_package(unix_now_secs().unwrap())
                .unwrap()
                .map(|kp| kp.public),
            Some(round.fallback.public)
        );
    }

    // MUST-FIX A of the re-review of #4461: the reader behind `last_resort_tenu` must hold the ordering
    // lock (its signature demands the proof), and a mint holds that lock through its seal and write -
    // so the reader can only run once the write landed or was undone. Asserted on the lock itself,
    // with no clock: inside the write the lock is taken; once the failed mint returned, the reader
    // takes it and finds the last-resort taken back.
    #[test]
    fn the_held_last_resort_is_read_only_after_the_mint_write_settles() {
        let _s = serialise();
        let manager = advanced_manager();
        let mut ordering_free_in_write = None;
        let refused =
            mint_and_checkpoint(&manager, 0, None, unix_now_secs().unwrap(), &KEY, |_| {
                ordering_free_in_write = Some(crate::concurrency::checkpoint_ordering_is_free());
                Err("disk full".into())
            });
        assert!(refused.is_err());
        assert_eq!(
            ordering_free_in_write,
            Some(false),
            "the mint released the ordering lock before its write settled - a reader could answer an unwritten last-resort"
        );

        let ordered = crate::concurrency::foreground_checkpoint_lock();
        assert_eq!(
            held_last_resort_in_order(&ordered, &manager, unix_now_secs().unwrap())
                .unwrap()
                .map(|kp| kp.public),
            None,
            "the failed write took the last-resort back before any reader could see it"
        );
    }

    // SHOULD-FIX C: only a checkpoint that failed at its export, seal or write carries the code the
    // app reads as `KeyPackageRoundNotWrittenError`; a refusal before it keeps its own string.
    #[test]
    fn only_a_failed_write_carries_the_not_written_code() {
        let _s = serialise();
        let manager = advanced_manager();
        let failed = mint_and_checkpoint(&manager, 1, None, unix_now_secs().unwrap(), &KEY, |_| {
            Err("disk full".into())
        })
        .err()
        .unwrap();
        assert!(failed.starts_with("MLS_STATE_NOT_WRITTEN: "), "{failed}");

        let absent: Mutex<Option<MlsManager>> = Mutex::new(None);
        let refused =
            mint_and_checkpoint(&absent, 1, None, unix_now_secs().unwrap(), &KEY, |_| Ok(()))
                .err()
                .unwrap();
        assert!(refused.starts_with("MLS_MANAGER_ABSENT: "), "{refused}");
        let refused = forget_and_checkpoint(&absent, &[], None, &KEY, |_| Ok(()))
            .err()
            .unwrap();
        assert!(!refused.contains("MLS_STATE_NOT_WRITTEN"), "{refused}");
    }
}
