//! THE PRESENCE-BOUND KEY PATH: a secret the phone releases only behind the user, for the referents'
//! VSS key (`commands/vss.rs`) - never the messaging keys, whose background reads need an unattended
//! copy (`keystore_bridge.rs`).
//!
//! Android keeps it under an AES key the Keystore refuses to use before the sheet (auth-bound, one
//! operation, through a `CryptoObject`); iOS as one Keychain item `.userPresence` +
//! `WhenPasscodeSetThisDeviceOnly`, with no background copy. So a copy of the app's files, or a phone
//! unlocked once since boot, opens nothing (docs/wiki/vss-referents-space.md, "The device key").
//!
//! `KEY_NOT_WRAPPED` IS GONE HERE, unlike on the shared path (`keystore_bridge.rs`, where it is its own
//! answer and never "absent", since the at-rest key it guards may be the only copy): a bound entry is
//! minted under its OWN fresh wrapping key, then written behind the sheet, so a wrapping key with
//! nothing beside it is a write that never finished - no secret was ever held under it.
//!
//! THERE IS NO UNATTENDED READ HERE. "Gone" and "cannot read now" are told by the plugin's own answers,
//! typed at the throw: a resolved `null` is gone, `KEY_NOT_WRAPPED` a key never finished (gone too), a
//! dismissed sheet `PROMPT_DISMISSED`, a phone that cannot hold such a key `BOUND_KEY_UNAVAILABLE`, and
//! every other refusal unreadable - which nothing may destroy anything on.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use tauri::Runtime;
use tauri_plugin_keystore::{
    BiometricPromptText, BoundKeyAliasRequest, GetBoundKeyRequest, KeystoreExt,
    StoreBoundKeyRequest,
};

use crate::keystore_bridge::{PluginRejection, KEY_NOT_WRAPPED, PROMPT_DISMISSED};

/// The rejection code both plugins answer for "this phone cannot hold a presence-bound key" (no
/// passcode or secure lock screen; on Android before 11, no strong biometric). Kept in step with
/// `KeystorePlugin.kt` and `KeystorePlugin.swift`.
pub(crate) const BOUND_KEY_UNAVAILABLE: &str = "BOUND_KEY_UNAVAILABLE";

/// What a read behind the sheet answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BoundRead {
    Found([u8; 32]),
    /// The user closed the sheet: the key is there, it was not asked for.
    Dismissed,
    /// PROVEN gone: the platform said it holds no such key, or one never finished.
    Gone,
    /// The platform could not answer (a lockout, a locked keychain): the key may well be there.
    Unreadable,
    /// This phone can no longer raise a sheet the key opens to (Android 10 and older: every
    /// fingerprint removed). The key is there; enrolling one again opens it.
    Unavailable,
}

/// What a probe (no sheet, nothing decrypted) answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BoundProbe {
    Present,
    /// Nothing usable: no entry, or one never finished - a write may take its place.
    Absent,
    Unreadable,
}

/// Why a write did not happen.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum BoundWriteError {
    /// This phone cannot hold a presence-bound key: the user must set a lock screen first.
    Unavailable,
    /// Android raises the sheet to write; the user closed it.
    Dismissed,
    Failed(String),
}

/// A read's answer, from the plugin's. Only a resolved `null` and [`KEY_NOT_WRAPPED`] are gone.
fn read_outcome(plugin: Result<Option<String>, PluginRejection>) -> BoundRead {
    let b64 = match plugin {
        Ok(Some(b64)) => b64,
        Ok(None) => return BoundRead::Gone,
        Err(r) if r.code.as_deref() == Some(PROMPT_DISMISSED) => {
            log::info!("[BOUND_KEY] the sheet was dismissed - the key was not read");
            return BoundRead::Dismissed;
        }
        Err(r) if r.code.as_deref() == Some(BOUND_KEY_UNAVAILABLE) => {
            log::warn!("[BOUND_KEY] no sheet this key opens to can be raised on this phone now");
            return BoundRead::Unavailable;
        }
        Err(r) if r.code.as_deref() == Some(KEY_NOT_WRAPPED) => {
            log::warn!("[BOUND_KEY] a wrapping key with no wrapped key beside it: never finished");
            return BoundRead::Gone;
        }
        Err(r) => {
            let e = r.message;
            log::warn!("[BOUND_KEY] the key could not be read now: {e}");
            return BoundRead::Unreadable;
        }
    };
    match STANDARD
        .decode(b64.trim())
        .ok()
        .and_then(|b| <[u8; 32]>::try_from(b).ok())
    {
        Some(key) => BoundRead::Found(key),
        None => {
            log::error!("[BOUND_KEY] the entry read is not a 32-byte key");
            BoundRead::Unreadable
        }
    }
}

/// A probe's answer, from the plugin's.
fn probe_outcome(plugin: Result<bool, PluginRejection>) -> BoundProbe {
    match plugin {
        Ok(true) => BoundProbe::Present,
        Ok(false) => BoundProbe::Absent,
        Err(r) if r.code.as_deref() == Some(KEY_NOT_WRAPPED) => BoundProbe::Absent,
        Err(r) => {
            let e = r.message;
            log::warn!("[BOUND_KEY] the probe could not answer: {e}");
            BoundProbe::Unreadable
        }
    }
}

/// A write's answer, from the plugin's.
fn store_outcome(plugin: Result<(), PluginRejection>) -> Result<(), BoundWriteError> {
    match plugin {
        Ok(()) => Ok(()),
        Err(r) if r.code.as_deref() == Some(BOUND_KEY_UNAVAILABLE) => {
            log::info!("[BOUND_KEY] this phone cannot hold a presence-bound key");
            Err(BoundWriteError::Unavailable)
        }
        Err(r) if r.code.as_deref() == Some(PROMPT_DISMISSED) => {
            log::info!("[BOUND_KEY] the sheet was dismissed - the key was not written");
            Err(BoundWriteError::Dismissed)
        }
        Err(r) => {
            let e = r.message;
            log::error!("[BOUND_KEY] the key could not be written: {e}");
            Err(BoundWriteError::Failed(e))
        }
    }
}

/// The presence-bound path, with the text of the sheet its reads (and Android's writes) raise.
pub(crate) struct BoundKeyStore<R: Runtime> {
    app: tauri::AppHandle<R>,
    prompt: BiometricPromptText,
}

impl<R: Runtime> BoundKeyStore<R> {
    pub(crate) fn new(app: tauri::AppHandle<R>, prompt: BiometricPromptText) -> Self {
        Self { app, prompt }
    }

    /// Writes `key` as the alias's ONE entry, replacing any.
    pub(crate) fn store(&self, key: &[u8; 32], alias: &str) -> Result<(), BoundWriteError> {
        log::debug!("[BOUND_KEY] store");
        store_outcome(
            self.app
                .keystore()
                .store_bound_key(StoreBoundKeyRequest {
                    alias: alias.to_string(),
                    key_bytes: STANDARD.encode(key),
                    prompt: self.prompt.clone(),
                })
                .map_err(|e| PluginRejection::of(&e)),
        )
    }

    /// Reads the alias's key behind the sheet.
    pub(crate) fn read(&self, alias: &str) -> BoundRead {
        log::debug!("[BOUND_KEY] read");
        read_outcome(
            self.app
                .keystore()
                .get_bound_key(GetBoundKeyRequest {
                    alias: alias.to_string(),
                    prompt: self.prompt.clone(),
                })
                .map(|resp| resp.key_bytes)
                .map_err(|e| PluginRejection::of(&e)),
        )
    }

    /// Whether the alias holds a key, with no sheet and nothing decrypted.
    pub(crate) fn probe(&self, alias: &str) -> BoundProbe {
        log::debug!("[BOUND_KEY] probe");
        probe_outcome(
            self.app
                .keystore()
                .probe_bound_key(BoundKeyAliasRequest {
                    alias: alias.to_string(),
                })
                .map(|resp| resp.present)
                .map_err(|e| PluginRejection::of(&e)),
        )
    }

    /// Deletes the alias's entry. Nothing there is no error.
    pub(crate) fn delete(&self, alias: &str) -> Result<(), String> {
        log::debug!("[BOUND_KEY] delete");
        self.app
            .keystore()
            .delete_bound_key(BoundKeyAliasRequest {
                alias: alias.to_string(),
            })
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const K: [u8; 32] = [7u8; 32];

    fn rejected(code: Option<&str>, message: &str) -> PluginRejection {
        PluginRejection {
            code: code.map(str::to_string),
            message: message.to_string(),
        }
    }

    /// Only the platform's own "nothing here" is gone; a refusal it did not name is unreadable, so no
    /// lockout can offer a referent the wipe of a key that is still there.
    #[test]
    fn only_a_null_or_an_unfinished_key_is_gone() {
        assert_eq!(
            read_outcome(Ok(Some(STANDARD.encode(K)))),
            BoundRead::Found(K)
        );
        assert_eq!(read_outcome(Ok(None)), BoundRead::Gone);
        assert_eq!(
            read_outcome(Err(rejected(Some(KEY_NOT_WRAPPED), "x"))),
            BoundRead::Gone
        );
        assert_eq!(
            read_outcome(Err(rejected(Some(PROMPT_DISMISSED), "x"))),
            BoundRead::Dismissed
        );
        assert_eq!(
            read_outcome(Err(rejected(Some(BOUND_KEY_UNAVAILABLE), "x"))),
            BoundRead::Unavailable
        );
        assert_eq!(
            read_outcome(Err(rejected(None, "OSStatus -25293"))),
            BoundRead::Unreadable
        );
        assert_eq!(
            read_outcome(Ok(Some("not base64!".into()))),
            BoundRead::Unreadable
        );
        let short = STANDARD.encode([1u8; 16]);
        assert_eq!(read_outcome(Ok(Some(short))), BoundRead::Unreadable);
    }

    /// A code decides, never a message that happens to spell one.
    #[test]
    fn the_codes_are_read_and_the_messages_are_not() {
        assert_eq!(
            read_outcome(Err(rejected(Some("OTHER"), PROMPT_DISMISSED))),
            BoundRead::Unreadable
        );
        assert_eq!(
            probe_outcome(Err(rejected(None, KEY_NOT_WRAPPED))),
            BoundProbe::Unreadable
        );
        assert_eq!(
            store_outcome(Err(rejected(None, BOUND_KEY_UNAVAILABLE))),
            Err(BoundWriteError::Failed(BOUND_KEY_UNAVAILABLE.to_string()))
        );
    }

    #[test]
    fn a_probe_says_present_absent_or_cannot_say() {
        assert_eq!(probe_outcome(Ok(true)), BoundProbe::Present);
        assert_eq!(probe_outcome(Ok(false)), BoundProbe::Absent);
        assert_eq!(
            probe_outcome(Err(rejected(Some(KEY_NOT_WRAPPED), "x"))),
            BoundProbe::Absent
        );
        assert_eq!(
            probe_outcome(Err(rejected(None, "OSStatus -34018"))),
            BoundProbe::Unreadable
        );
    }

    #[test]
    fn a_write_tells_a_phone_that_cannot_hold_one_from_a_closed_sheet() {
        assert_eq!(store_outcome(Ok(())), Ok(()));
        assert_eq!(
            store_outcome(Err(rejected(Some(BOUND_KEY_UNAVAILABLE), "x"))),
            Err(BoundWriteError::Unavailable)
        );
        assert_eq!(
            store_outcome(Err(rejected(Some(PROMPT_DISMISSED), "x"))),
            Err(BoundWriteError::Dismissed)
        );
    }
}
