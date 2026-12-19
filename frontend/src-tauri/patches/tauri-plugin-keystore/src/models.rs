use serde::{Deserialize, Serialize};

/// Request to store a raw 32-byte key in the platform keystore.
/// `key_bytes` is base64-encoded.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreKeyBytesRequest {
    pub alias: String,
    pub key_bytes: String,
}

/// Localized text for the system biometric sheet raised by [`GetKeyBytesRequest`].
///
/// The plugin has no locale of its own - it runs in a native process that never sees the app's
/// Paraglide catalogue - so every string is supplied by the caller. Each field is optional and the
/// native side falls back to its own French literal: a missing translation must degrade to the
/// previous wording, never to a failed unlock.
///
/// Platform split: Android's `BiometricPrompt` shows `title`, `subtitle` and `cancel_title`; iOS
/// shows `reason` (`LAContext.localizedReason`) and `cancel_title`
/// (`localizedCancelTitle`).
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BiometricPromptText {
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub cancel_title: Option<String>,
    pub reason: Option<String>,
}

/// Request to retrieve a raw 32-byte key from the platform keystore.
///
/// Reading the key raises a biometric sheet, so the request carries the text for it.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetKeyBytesRequest {
    pub alias: String,
    /// Flattened onto the wire, so the native side reads `title`/`subtitle`/`cancelTitle`/`reason`
    /// as plain siblings of `alias` - one less nesting level to keep in step across four languages.
    #[serde(flatten)]
    pub prompt: BiometricPromptText,
}

/// Request to retrieve a raw key WITHOUT a biometric sheet - so, unlike [`GetKeyBytesRequest`], no
/// prompt text. Answered by the same [`GetKeyBytesResponse`].
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetKeyBytesUnattendedRequest {
    pub alias: String,
}

/// Response from retrieving a raw key. `key_bytes` is base64-encoded,
/// or `None` if no key was found for the alias.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetKeyBytesResponse {
    pub key_bytes: Option<String>,
}

/// Request to delete a raw key from the platform keystore.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteKeyBytesRequest {
    pub alias: String,
}

/// Request asking whether a raw key exists for an alias.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HasKeyBytesRequest {
    pub alias: String,
}

/// Response of the existence check. `present` is false when the alias holds nothing.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HasKeyBytesResponse {
    pub present: bool,
}

/// Request to write a PRESENCE-BOUND key (the referents' VSS key, `bound_key.rs` in the app): a key
/// the platform releases only behind the user - Android's Keystore refuses to use its wrapping key
/// before the sheet, iOS's Secure Enclave the item. Android raises the sheet to WRITE it too, so the
/// request carries its text; iOS ignores it.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreBoundKeyRequest {
    pub alias: String,
    pub key_bytes: String,
    #[serde(flatten)]
    pub prompt: BiometricPromptText,
}

/// Request to read a presence-bound key behind the sheet. Answered by [`GetKeyBytesResponse`], whose
/// `None` means PROVEN gone and nothing else.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GetBoundKeyRequest {
    pub alias: String,
    #[serde(flatten)]
    pub prompt: BiometricPromptText,
}

/// Request naming a presence-bound entry, to probe or delete it. A probe is answered by
/// [`HasKeyBytesResponse`], read with no sheet and without decrypting anything.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundKeyAliasRequest {
    pub alias: String,
}
