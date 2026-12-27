use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::models::*;

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> crate::Result<Keystore<R>> {
    Ok(Keystore(app.clone()))
}

/// Access to the keystore APIs.
pub struct Keystore<R: Runtime>(AppHandle<R>);

impl<R: Runtime> Keystore<R> {
    /// Store a raw key (base64-encoded) in the OS keyring under a namespaced alias.
    pub fn store_key_bytes(&self, payload: StoreKeyBytesRequest) -> crate::Result<()> {
        let entry = keyring::Entry::new("fr.emse.canari", &format!("mls_key_{}", payload.alias))?;
        entry.set_password(&payload.key_bytes)?;
        Ok(())
    }

    /// Retrieve a raw key from the OS keyring. Returns `None` if not found.
    pub fn get_key_bytes(&self, payload: GetKeyBytesRequest) -> crate::Result<GetKeyBytesResponse> {
        let entry = keyring::Entry::new("fr.emse.canari", &format!("mls_key_{}", payload.alias))?;
        match entry.get_password() {
            Ok(key_bytes) => Ok(GetKeyBytesResponse {
                key_bytes: Some(key_bytes),
            }),
            Err(keyring::Error::NoEntry) => Ok(GetKeyBytesResponse { key_bytes: None }),
            Err(e) => Err(e.into()),
        }
    }

    /// Same read as [`Self::get_key_bytes`]: the OS keyring raises no biometric sheet, so there is no
    /// prompt to skip. Present so the bridge compiles to one shape on every target.
    pub fn get_key_bytes_unattended(
        &self,
        payload: GetKeyBytesUnattendedRequest,
    ) -> crate::Result<GetKeyBytesResponse> {
        self.get_key_bytes(GetKeyBytesRequest {
            alias: payload.alias,
            prompt: BiometricPromptText::default(),
        })
    }

    /// Delete a raw key from the OS keyring. Does not error if the entry doesn't exist.
    pub fn delete_key_bytes(&self, payload: DeleteKeyBytesRequest) -> crate::Result<()> {
        let entry = keyring::Entry::new("fr.emse.canari", &format!("mls_key_{}", payload.alias))?;
        let _ = entry.delete_credential();
        Ok(())
    }

    /// A presence-bound key, on a DEBUG desktop build only (`vss.rs` mints none in a release): the OS
    /// keyring under its own namespace. The keyring raises no sheet, so this binds nothing - it is the
    /// one shape the bridge compiles to on every target, and no release ever writes through it.
    pub fn store_bound_key(&self, payload: StoreBoundKeyRequest) -> crate::Result<()> {
        bound_entry(&payload.alias)?.set_password(&payload.key_bytes)?;
        Ok(())
    }

    /// Reads the debug desktop's bound entry. `None` only for no entry.
    pub fn get_bound_key(&self, payload: GetBoundKeyRequest) -> crate::Result<GetKeyBytesResponse> {
        match bound_entry(&payload.alias)?.get_password() {
            Ok(key_bytes) => Ok(GetKeyBytesResponse {
                key_bytes: Some(key_bytes),
            }),
            Err(keyring::Error::NoEntry) => Ok(GetKeyBytesResponse { key_bytes: None }),
            Err(e) => Err(e.into()),
        }
    }

    /// Whether the debug desktop's bound entry is there.
    pub fn probe_bound_key(
        &self,
        payload: BoundKeyAliasRequest,
    ) -> crate::Result<HasKeyBytesResponse> {
        match bound_entry(&payload.alias)?.get_password() {
            Ok(_) => Ok(HasKeyBytesResponse { present: true }),
            Err(keyring::Error::NoEntry) => Ok(HasKeyBytesResponse { present: false }),
            Err(e) => Err(e.into()),
        }
    }

    /// Deletes the debug desktop's bound entry. Nothing there is no error.
    pub fn delete_bound_key(&self, payload: BoundKeyAliasRequest) -> crate::Result<()> {
        match bound_entry(&payload.alias)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Report whether a raw key exists for an alias. A missing entry is `present: false`,
    /// never an error - the caller uses this to decide whether to offer biometric unlock.
    pub fn has_key_bytes(&self, payload: HasKeyBytesRequest) -> crate::Result<HasKeyBytesResponse> {
        let entry = keyring::Entry::new("fr.emse.canari", &format!("mls_key_{}", payload.alias))?;
        match entry.get_password() {
            Ok(_) => Ok(HasKeyBytesResponse { present: true }),
            Err(keyring::Error::NoEntry) => Ok(HasKeyBytesResponse { present: false }),
            Err(e) => Err(e.into()),
        }
    }
}

/// The keyring entry of a presence-bound key, apart from the shared path's `mls_key_` entries.
/// REFUSED in a release build: a desktop keyring releases it to anything running as the user, so it
/// is no presence-bound key at all, and only a debug build may stand one in (the caller refuses too).
fn bound_entry(alias: &str) -> crate::Result<keyring::Entry> {
    if !cfg!(debug_assertions) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "no presence-bound key on a release desktop build",
        )
        .into());
    }
    Ok(keyring::Entry::new(
        "fr.emse.canari",
        &format!("bound_key_{alias}"),
    )?)
}

#[cfg(test)]
mod tests {
    /// THE DESKTOP KEYRING IS A REAL STORE, NOT keyring's in-memory mock. keyring 3 has no default
    /// backend: a target that names none (Windows and Linux before the desktop app) silently builds
    /// the mock, whose `set_password` succeeds and whose next `Entry::new` finds nothing - an MLS key
    /// lost on every launch. A second `Entry` for the same service and user must read what the first
    /// wrote. Windows only: the Credential Manager is always there; a CI Linux box has no Secret
    /// Service session, so that leg is read on a real desktop (docs/wiki/desktop-app.md).
    #[cfg(windows)]
    #[test]
    fn a_second_entry_reads_what_the_first_wrote() {
        let user = format!("test_roundtrip_{}", std::process::id());
        let first = keyring::Entry::new("fr.emse.canari.test", &user).expect("entry");
        first.set_password("cGF5bG9hZA==").expect("set");
        let second = keyring::Entry::new("fr.emse.canari.test", &user).expect("entry");
        let read = second.get_password();
        let _ = second.delete_credential();
        assert_eq!(read.expect("a real store keeps the secret"), "cGF5bG9hZA==");
    }
}
