use openmls_traits::OpenMlsProvider;

use crate::MlsError;
use crate::security;
use crate::state::MlsManager;

impl MlsManager {
    // --- F. CHIFFREMENT / DÉCHIFFREMENT (Helper) ---

    /// Seals a plain CBOR MLS snapshot with a pre-derived 32-byte key (ChaCha20-Poly1305 direct, no
    /// Argon2id) and frames it: `[MAGIC || 1 || key fingerprint (8)] [nonce (12) || ciphertext]`
    /// ([`crate::state_blob::frame_v1`]).
    ///
    /// **THE ONE NATIVE AND WASM WRITER OF A STATE BLOB, AND IT FRAMES SINCE 2026-10-17 (step 2).**
    /// The reader shipped first in `v0.18.18` and `minClientVersion` (1.0.3) is past it, so every
    /// admitted build reads what this writes. The header is what lets a load that fails say WHY: a
    /// fingerprint naming another key is a PIN rotated elsewhere, one naming the key in hand over a tag
    /// that fails is alteration. **Downgrade: a build older than `v0.18.18` reads this as a nonce and
    /// reports the state unopenable - do not roll a client back past it.**
    pub fn encrypt_state_blob_with_key(
        plain_state: &[u8],
        key: &[u8; 32],
    ) -> Result<Vec<u8>, MlsError> {
        let sealed = security::encrypt_blob(key, plain_state)
            .map_err(|s| MlsError::OpenMls(format!("encrypt_state_blob_with_key: {}", s)))?;
        Ok(crate::state_blob::frame_v1(key, &sealed))
    }

    /// Serialises this state and seals it through [`Self::encrypt_state_blob_with_key`], so every
    /// save carries the same framed shape. Used by the foreground commands and by the background push
    /// handlers (Android JNI / iOS FFI) that hold the raw device key from `push_context.json`.
    pub fn save_encrypted_with_key(&self, key: &[u8; 32]) -> Result<Vec<u8>, MlsError> {
        let plain_state = self.save_state()?;
        Self::encrypt_state_blob_with_key(&plain_state, key)
    }

    // --- Keystore-aware loading ---

    /// Load the MLS manager. When `device_key_b64` is provided, the key is decoded from base64
    /// and used directly for decryption (no Argon2id).
    ///
    /// When `device_key_b64` is `None` (biometric mode), the key is retrieved from the platform
    /// keystore (under alias `mls_device_key_{user_id}_{device_id}`) and used directly.
    pub fn load_encrypted_with_keystore(
        user_id: &str,
        device_id: &str,
        encrypted_blob: Option<Vec<u8>>,
        device_key_b64: Option<String>,
        keystore: &dyn crate::keystore::DeviceKeyStore,
    ) -> Result<Self, MlsError> {
        let key = Self::resolve_at_rest_key(
            user_id,
            device_id,
            encrypted_blob.as_deref(),
            device_key_b64,
            keystore,
        )?;
        Self::load_with_key(user_id, device_id, encrypted_blob, &key)
    }

    /// Resolve the 32-byte at-rest key for this device, from the caller's base64 key when it has
    /// one, otherwise from the platform keystore (alias `mls_device_key_{user_id}_{device_id}`).
    ///
    /// Split out of [`Self::load_encrypted_with_keystore`] so a caller can resolve ONCE per
    /// session and reuse the result. That matters on the biometric path: the key never reaches
    /// the JS layer there, so every later save arrives with no key, and re-resolving would fire
    /// one `retrieve_device_key` BiometricPrompt per save instead of one per session.
    pub fn resolve_at_rest_key(
        user_id: &str,
        device_id: &str,
        encrypted_blob: Option<&[u8]>,
        device_key_b64: Option<String>,
        keystore: &dyn crate::keystore::DeviceKeyStore,
    ) -> Result<[u8; 32], MlsError> {
        let alias = format!("mls_device_key_{user_id}_{device_id}");

        // Path B: device_key_b64 provided (C3 first login or C4/C5 with PinVault).
        // Decode the base64 key directly - no Argon2id needed.
        if let Some(key_b64) = device_key_b64 {
            return decode_base64_to_32_bytes(&key_b64)
                .map_err(|e| MlsError::OpenMls(format!("invalid device_key_b64: {e}")));
        }

        // Path A (no device_key_b64 - biometric mode): retrieve key from platform keystore.
        let read = keystore.read_device_key(&alias);
        if read == crate::keystore::DeviceKeyRead::PromptDismissed {
            return Err(MlsError::KeystorePromptDismissed(
                "the biometric sheet was dismissed".into(),
            ));
        }
        if read == crate::keystore::DeviceKeyRead::ReadFailed {
            return Err(MlsError::KeystoreReadFailed(
                "the keystore read failed (lockout, hardware or decrypt error)".into(),
            ));
        }
        if let crate::keystore::DeviceKeyRead::Found(key) = read {
            // Quick validation: can the key actually decrypt the blob?
            // If not (PIN changed, blob re-encrypted with a new key), delete the
            // stale keystore entry so the user is prompted for the new PIN.
            // THROUGH THE SAME PARSER AS THE REAL READ, or this probe answers a different question
            // from the load it is meant to predict: on a framed blob a bare `len() >= 12` hands the
            // header to the cipher as a nonce, the tag fails, and a PERFECTLY GOOD keystore key is
            // deleted - a self-inflicted "your PIN was changed" on the next launch.
            let key_valid = match encrypted_blob {
                Some(blob) => match crate::state_blob::parse(blob) {
                    Ok(crate::state_blob::Framed::Legacy(body)) => {
                        crate::security::decrypt_blob(&key, body).is_ok()
                    }
                    Ok(crate::state_blob::Framed::V1 {
                        key_fingerprint, ..
                    })
                    | Ok(crate::state_blob::Framed::V2 {
                        key_fingerprint, ..
                    }) => key_fingerprint == crate::state_blob::key_fingerprint(&key),
                    // Unreadable framing is not evidence about the KEY, and this probe's only power
                    // is to delete one. Keep it and let the load report the real reason.
                    Err(_) => true,
                },
                None => true, // No blob yet (first launch) - key is valid by definition.
            };
            if key_valid {
                return Ok(key);
            }
            // Stale key - delete it. The delete may be REFUSED (the app's at-rest guard keeps an entry
            // that holds a hardware-held key), so the line says what actually happened.
            match keystore.delete_device_key(&alias) {
                Ok(()) => log::warn!("[MLS] Keystore key failed to decrypt blob - key deleted."),
                Err(e) => log::warn!(
                    "[MLS] Keystore key failed to decrypt blob - its delete was refused, entry kept: {e}"
                ),
            }
        }

        // No device_key_b64 and no keystore key - nothing we can do.
        Err(MlsError::KeystoreKeyUnavailable(
            "no keystore key and no device_key_b64 provided".into(),
        ))
    }

    /// Load using a pre-derived 32-byte key (no Argon2id needed).
    ///
    /// Reads every shape [`crate::state_blob::parse`] knows: the legacy `[nonce (12) || ciphertext]`
    /// (ChaCha20-Poly1305 under the key itself), the framed v1 (same cipher, behind a header) and
    /// the framed v2 the web writes (AES-256-GCM under a key derived from this one).
    pub fn load_with_key(
        user_id: &str,
        device_id: &str,
        encrypted_blob: Option<Vec<u8>>,
        key: &[u8; 32],
    ) -> Result<Self, MlsError> {
        let decrypted_state = match encrypted_blob {
            Some(blob) => Some(Self::open_state_blob(&blob, key)?),
            None => None,
        };

        Self::load_or_create(user_id, device_id, decrypted_state)
    }

    /// The push paths' READ-ONLY load: the state sealed in `blob` under `key`, with every group and
    /// secret and WITHOUT the stored key packages (`StorageView::WithoutKeyPackages`), which a push
    /// never reads - only a Welcome consumes one, and these paths process none.
    ///
    /// Two copies of the state fewer than [`Self::load_with_key`]: `blob` is BORROWED (the iOS
    /// notification extension hands over a memory-mapped file, the Android service its own array),
    /// and the key packages are dropped as they are read instead of being built into the keystore.
    /// Measured cause (iPhone 12, 2026-12-01): a 31 MB `mls.bin`, 11 600 of whose entries were key
    /// packages, got the extension killed at its 65 MB jetsam limit in the `decrypt` stage of every
    /// push - one copy in Swift, one `to_vec` here, one plaintext, one keystore.
    ///
    /// The manager it returns REFUSES to be written (`MlsError::PartialStateNotWritable`): these
    /// paths never persist, and that is now enforced rather than promised.
    pub fn load_for_push(
        user_id: &str,
        device_id: &str,
        blob: &[u8],
        key: &[u8; 32],
    ) -> Result<Self, MlsError> {
        let plain = Self::open_state_blob(blob, key)?;
        Self::load_or_create_viewed(
            user_id,
            device_id,
            Some(plain),
            crate::state::StorageView::WithoutKeyPackages,
        )
    }

    /// Opens a sealed state blob under a pre-derived 32-byte key (no Argon2id needed) - the ONE
    /// reader of every shape [`crate::state_blob::parse`] knows: the legacy `[nonce (12) || ciphertext]`
    /// (ChaCha20-Poly1305 under the key itself), the framed v1 (same cipher, behind a header) and
    /// the framed v2 the web writes (AES-256-GCM under a key derived from this one).
    fn open_state_blob(blob: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, MlsError> {
        // THE LENGTH FLOORS AND THE SHAPE DECISION BOTH LIVE IN `state_blob::parse`, because
        // three readers used to make them independently with a bare `len() >= 12` - and that
        // test passes for a framed blob carrying four bytes of body.
        // THE DISCRIMINATOR, AND IT IS CHECKED BEFORE THE CIPHER RATHER THAN AFTER IT - in both
        // framed versions, by the same function. A failed AEAD tag cannot say whether the key
        // was wrong or the bytes were altered; the fingerprint answers the first question on its
        // own, so asking it first is the difference between "your PIN was changed on another
        // device" being a fact and being a guess. *Never learn by failing what a fact could have
        // told you.*
        let require_this_key = |fp: [u8; crate::state_blob::FINGERPRINT_LEN]| {
            if fp != crate::state_blob::key_fingerprint(key) {
                return Err(MlsError::StateSealedUnderAnotherKey(
                    "the state's header names a different device key, so the PIN was rotated \
                     on another device and the OLD one opens this state"
                        .into(),
                ));
            }
            Ok(())
        };
        let plain = match crate::state_blob::parse(blob)? {
            crate::state_blob::Framed::Legacy(body) => crate::security::decrypt_blob(key, body)
                .map_err(|s| MlsError::StateUndecryptable(s.to_string()))?,
            // What `encrypt_state_blob_with_key` writes. A tag that fails HERE has already passed
            // the fingerprint, so the key is the one that sealed it and the bytes were altered.
            crate::state_blob::Framed::V1 {
                key_fingerprint,
                sealed,
            } => {
                require_this_key(key_fingerprint)?;
                crate::security::decrypt_blob(key, sealed).map_err(|s| {
                    MlsError::StateAltered(format!(
                        "v1 tag did not verify under the key its header names - the blob was \
                         altered: {s}"
                    ))
                })?
            }
            // Written by the web client's WebCrypto seal only; read here on every target
            // because a `.canari` backup carries it to a phone.
            crate::state_blob::Framed::V2 {
                key_fingerprint,
                header,
                sealed,
            } => {
                require_this_key(key_fingerprint)?;
                crate::state_blob::open_v2(key, header, sealed)?
            }
        };
        Ok(plain)
    }

    // --- G. EXPORT SECRET (WebRTC / Call) ---

    pub fn export_secret(
        &self,
        group_id: &str,
        label: &str,
        context: &[u8],
        key_len: usize,
    ) -> Result<Vec<u8>, MlsError> {
        self.export_secret_at_epoch(group_id, label, context, key_len)
            .map(|(secret, _epoch)| secret)
    }

    /// [`Self::export_secret`] plus the epoch the secret was exported AT, read from the same group
    /// state in the same borrow: the pair cannot straddle a commit, which a separate epoch read
    /// beside an export cannot promise (a call key is labelled by this epoch, so a wrong label is a
    /// key sealed under the wrong id).
    pub fn export_secret_at_epoch(
        &self,
        group_id: &str,
        label: &str,
        context: &[u8],
        key_len: usize,
    ) -> Result<(Vec<u8>, u64), MlsError> {
        let group = self
            .groups
            .get(group_id)
            .ok_or(MlsError::GroupNotFound(group_id.to_string()))?;

        let secret = group
            .export_secret(self.provider.crypto(), label, context, key_len)
            .map_err(|e| MlsError::OpenMls(format!("Export secret error: {:?}", e)))?;
        Ok((secret, group.epoch().as_u64()))
    }
}

/// Decodes a base64-encoded string into a 32-byte array.
/// Used to convert `deviceKeyB64` from the frontend into a raw key for ChaCha20-Poly1305.
pub fn decode_base64_to_32_bytes(b64: &str) -> Result<[u8; 32], String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("base64 decode failed: {e}"))?;
    if bytes.len() != 32 {
        return Err(format!(
            "deviceKeyB64 must decode to 32 bytes, got {}",
            bytes.len()
        ));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Ok(key)
}
