use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::models::*;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_keystore);

// initializes the Kotlin or Swift plugin classes
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<Keystore<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.tauri.keystore", "KeystorePlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_keystore)?;
    Ok(Keystore(handle))
}

/// Access to the keystore APIs.
pub struct Keystore<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Keystore<R> {
    /// Store a raw 32-byte key (base64-encoded) in the platform keystore.
    /// Triggers biometric authentication on mobile before writing.
    pub fn store_key_bytes(&self, payload: StoreKeyBytesRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("storeKeyBytes", payload)
            .map_err(Into::into)
    }

    /// Retrieve a raw 32-byte key by alias. Returns `None` if not found.
    /// Triggers biometric authentication on mobile before returning.
    pub fn get_key_bytes(&self, payload: GetKeyBytesRequest) -> crate::Result<GetKeyBytesResponse> {
        self.0
            .run_mobile_plugin("getKeyBytes", payload)
            .map_err(Into::into)
    }

    /// Retrieve a raw 32-byte key by alias WITHOUT a biometric sheet. Returns `None` if not found.
    ///
    /// Rust-only on purpose: it is not a `#[command]` and not in the ACL, so no JS can reach it.
    /// Android reads the same key `get_key_bytes` does; iOS reads the background item
    /// (`mls_bg_key_`), because its primary item is bound to `.userPresence` by the Secure Enclave.
    pub fn get_key_bytes_unattended(
        &self,
        payload: GetKeyBytesUnattendedRequest,
    ) -> crate::Result<GetKeyBytesResponse> {
        self.0
            .run_mobile_plugin("getKeyBytesUnattended", payload)
            .map_err(Into::into)
    }

    /// Delete a raw key by alias from the platform keystore.
    pub fn delete_key_bytes(&self, payload: DeleteKeyBytesRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("deleteKeyBytes", payload)
            .map_err(Into::into)
    }

    /// Write a PRESENCE-BOUND key: no unattended copy exists of it anywhere. Raises the sheet on
    /// Android (the wrapping key encrypts only behind it). Rust-only, like every bound-key call: not a
    /// `#[command]`, not in the ACL, so no JS can reach it.
    pub fn store_bound_key(&self, payload: StoreBoundKeyRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("storeBoundKey", payload)
            .map_err(Into::into)
    }

    /// Read a presence-bound key behind the sheet. `None` means PROVEN gone.
    pub fn get_bound_key(&self, payload: GetBoundKeyRequest) -> crate::Result<GetKeyBytesResponse> {
        self.0
            .run_mobile_plugin("getBoundKey", payload)
            .map_err(Into::into)
    }

    /// Whether a presence-bound entry is there, with no sheet and without decrypting it.
    pub fn probe_bound_key(
        &self,
        payload: BoundKeyAliasRequest,
    ) -> crate::Result<HasKeyBytesResponse> {
        self.0
            .run_mobile_plugin("probeBoundKey", payload)
            .map_err(Into::into)
    }

    /// Delete a presence-bound entry. Nothing there is no error.
    pub fn delete_bound_key(&self, payload: BoundKeyAliasRequest) -> crate::Result<()> {
        self.0
            .run_mobile_plugin("deleteBoundKey", payload)
            .map_err(Into::into)
    }

    /// Report whether a raw key exists for an alias, WITHOUT reading it.
    /// Never triggers a biometric prompt - it is the pre-check that decides whether
    /// offering biometric unlock makes sense at all.
    pub fn has_key_bytes(&self, payload: HasKeyBytesRequest) -> crate::Result<HasKeyBytesResponse> {
        self.0
            .run_mobile_plugin("hasKeyBytes", payload)
            .map_err(Into::into)
    }
}
