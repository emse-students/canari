//! A referent's PC: the device secret wrapped at rest under what a passkey computes.
//!
//! Design: `docs/wiki/protocols/vss-referent-pc.md` ("The device key on a PC"). The browser keeps
//! only the WRAPPED blob; the wrapping key is derived from the authenticator's PRF output at every
//! entry, so without the authenticator the blob is noise. The secret is the same 32 random bytes a
//! phone keeps, so [`super::referent::device_keys`] derives the one device from it on every build.
//!
//! Frozen per label (`canari-vss-web-v1`): the wire is a version byte, a 96-bit random nonce and
//! the AES-256-GCM ciphertext with its tag. The PRF output and the secret never leave this module as
//! bytes: the caller gets keys, a blob, or a refusal.

use openmls_rust_crypto::RustCrypto;
use openmls_traits::crypto::OpenMlsCrypto;
use openmls_traits::types::{AeadType, HashType};
use zeroize::{Zeroize, Zeroizing};

use super::VssError;
use super::codec::{labelled, put_lp};
use super::keys::{Secret32, VssKeys, random};
use super::referent::device_keys;

/// The PRF input the browser asks the authenticator to evaluate: ONE input per purpose (this one is
/// the wrap), so a later purpose of the same passkey (the pairing secret of slice 4) gets another
/// output and no two uses share a key.
pub const PC_PRF_INPUT: &[u8] = b"canari-vss-web-v1/wrap";
/// The HKDF salt of the wrapping key.
const HKDF_SALT: &[u8] = b"canari-vss-web-v1";
const WRAP_LABEL: &[u8] = b"canari-vss-web-wrap-v1";
const VERSION: u8 = 1;
const NONCE_BYTES: usize = 12;
const TAG_BYTES: usize = 16;
/// The wire of a wrapped 32-byte secret: no other length parses.
pub const BLOB_BYTES: usize = 1 + NONCE_BYTES + 32 + TAG_BYTES;

/// The AES-256 key derived from one PRF output (32 bytes, as WebAuthn computes it).
fn wrap_key(prf: &[u8]) -> Result<Secret32, VssError> {
    if prf.len() != 32 {
        log::error!("[VSS] a PRF output is not 32 bytes - refused");
        return Err(VssError::Malformed);
    }
    let crypto = RustCrypto::default();
    let fail = |e| {
        log::error!("[VSS] PC wrapping key derivation failed: {e:?}");
        VssError::Malformed
    };
    let prk = crypto
        .hkdf_extract(HashType::Sha2_256, HKDF_SALT, prf)
        .map_err(fail)?;
    let out = crypto
        .hkdf_expand(HashType::Sha2_256, prk.as_slice(), b"wrap", 32)
        .map_err(fail)?;
    Ok(Zeroizing::new(
        out.as_slice().try_into().expect("HKDF gave 32 bytes"),
    ))
}

/// What the tag also covers: the label, the version, the passkey's credential id and the ACCOUNT, so a
/// blob moved under another passkey's record or another account's record does not open, even under
/// the same PRF output (a confused deputy between two accounts of one browser).
fn aad(context: &Context) -> Vec<u8> {
    let mut out = labelled(WRAP_LABEL);
    out.push(VERSION);
    put_lp(&mut out, context.credential);
    put_lp(&mut out, context.account.as_bytes());
    out
}

/// What a wrapped blob is bound to.
#[derive(Clone, Copy)]
pub struct Context<'a> {
    /// The passkey's credential id.
    pub credential: &'a [u8],
    /// The signed-in account the device belongs to.
    pub account: &'a str,
}

/// Wraps `secret` under `prf`, bound to `context`.
fn wrap(prf: &[u8], context: &Context, secret: &Secret32) -> Result<Vec<u8>, VssError> {
    let key = wrap_key(prf)?;
    let nonce = random::<NONCE_BYTES>()?;
    let sealed = RustCrypto::default()
        .aead_encrypt(
            AeadType::Aes256Gcm,
            key.as_slice(),
            secret.as_slice(),
            &nonce,
            &aad(context),
        )
        .map_err(|e| {
            log::error!("[VSS] the PC secret could not be wrapped: {e:?}");
            VssError::Malformed
        })?;
    let mut blob = Vec::with_capacity(BLOB_BYTES);
    blob.push(VERSION);
    blob.extend_from_slice(&nonce);
    blob.extend_from_slice(&sealed);
    Ok(blob)
}

/// Opens a blob. [`VssError::Refused`] when the PRF output, the context or a byte is not the one it was
/// wrapped with (the AEAD cannot tell which, and says so as one answer).
fn unwrap(prf: &[u8], context: &Context, blob: &[u8]) -> Result<Secret32, VssError> {
    if blob.len() != BLOB_BYTES || blob[0] != VERSION {
        log::warn!(
            "[VSS] a PC blob of {} bytes is not one this build wrote",
            blob.len()
        );
        return Err(VssError::Malformed);
    }
    let key = wrap_key(prf)?;
    let (nonce, sealed) = blob[1..].split_at(NONCE_BYTES);
    let plain = Zeroizing::new(
        RustCrypto::default()
            .aead_decrypt(
                AeadType::Aes256Gcm,
                key.as_slice(),
                sealed,
                nonce,
                &aad(context),
            )
            .map_err(|e| {
                log::warn!("[VSS] the PC blob did not open: {e:?}");
                VssError::Refused
            })?,
    );
    plain
        .as_slice()
        .try_into()
        .map(Zeroizing::new)
        .map_err(|_| VssError::Malformed)
}

/// A PC's device secret while the space is open.
///
/// **Closed means zeroed**: [`PcKey::close`] overwrites the secret in place and nothing reads it
/// after, so "the space is closed" is a fact of memory, never a flag a caller may forget to honour.
/// `Drop` zeroes it too (the field is `Zeroizing`).
pub struct PcKey {
    secret: Secret32,
    open: bool,
    blob: Vec<u8>,
}

impl PcKey {
    /// Draws a new device secret and wraps it under `prf`; `context` binds the blob to a passkey and an account.
    pub fn create(prf: &[u8], context: &Context) -> Result<Self, VssError> {
        log::debug!("[VSS] PcKey::create");
        let secret: Secret32 = Zeroizing::new(random()?);
        let blob = wrap(prf, context, &secret)?;
        Ok(Self {
            secret,
            open: true,
            blob,
        })
    }

    /// Opens a stored blob with the PRF output of an assertion.
    pub fn open(prf: &[u8], context: &Context, blob: &[u8]) -> Result<Self, VssError> {
        log::debug!("[VSS] PcKey::open");
        let secret = unwrap(prf, context, blob)?;
        Ok(Self {
            secret,
            open: true,
            blob: blob.to_vec(),
        })
    }

    /// The wrapped secret, safe to store: noise without the authenticator.
    pub fn blob(&self) -> &[u8] {
        &self.blob
    }

    /// Whether the secret is still held.
    pub fn is_open(&self) -> bool {
        self.open
    }

    /// The device's keys, `None` once closed.
    pub fn keys(&self) -> Option<Result<VssKeys, VssError>> {
        if !self.open {
            log::warn!("[VSS] the PC key was asked for after it closed");
            return None;
        }
        Some(device_keys(&self.secret))
    }

    /// Zeroes the secret. Idempotent.
    pub fn close(&mut self) {
        log::debug!(
            // log-safe: a boolean, whether the key was open, never the secret
            "[VSS] PcKey::close (was open: {})",
            self.open
        );
        self.secret.zeroize();
        self.open = false;
    }

    #[cfg(test)]
    fn secret_bytes(&self) -> [u8; 32] {
        *self.secret
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PRF: [u8; 32] = [3; 32];
    const CRED: &[u8] = b"credential-one";
    const CTX: Context = Context {
        credential: CRED,
        account: "account-a",
    };

    #[test]
    fn a_wrapped_secret_opens_only_with_the_same_prf_and_context() {
        let made = PcKey::create(&PRF, &CTX).unwrap();
        assert_eq!(made.blob().len(), BLOB_BYTES);
        let again = PcKey::open(&PRF, &CTX, made.blob()).unwrap();
        assert_eq!(again.secret_bytes(), made.secret_bytes());
        assert_eq!(
            again.keys().unwrap().unwrap().id(),
            made.keys().unwrap().unwrap().id()
        );
        // A second authenticator computes another PRF output: it opens nothing.
        assert_eq!(
            PcKey::open(&[4; 32], &CTX, made.blob()).err(),
            Some(VssError::Refused)
        );
        // The blob moved under another passkey's record does not open either.
        assert_eq!(
            PcKey::open(
                &PRF,
                &Context {
                    credential: b"credential-two",
                    account: "account-a"
                },
                made.blob()
            )
            .err(),
            Some(VssError::Refused)
        );
    }

    /// Frozen: the PRF input the authenticator evaluates. Once slice 4 ships, a change is a new label.
    #[test]
    fn the_prf_input_is_frozen() {
        assert_eq!(PC_PRF_INPUT, b"canari-vss-web-v1/wrap");
        assert_eq!(HKDF_SALT, b"canari-vss-web-v1");
    }

    #[test]
    fn a_blob_moved_to_another_account_does_not_open_even_under_the_same_prf() {
        let made = PcKey::create(&PRF, &CTX).unwrap();
        let other = Context {
            credential: CRED,
            account: "account-b",
        };
        assert_eq!(
            PcKey::open(&PRF, &other, made.blob()).err(),
            Some(VssError::Refused)
        );
    }

    #[test]
    fn an_altered_or_foreign_blob_is_refused() {
        let made = PcKey::create(&PRF, &CTX).unwrap();
        for at in 0..BLOB_BYTES {
            let mut blob = made.blob().to_vec();
            blob[at] ^= 1;
            assert!(PcKey::open(&PRF, &CTX, &blob).is_err(), "byte {at} altered");
        }
        assert_eq!(
            PcKey::open(&PRF, &CTX, &made.blob()[1..]).err(),
            Some(VssError::Malformed)
        );
        assert_eq!(
            PcKey::open(&PRF[1..], &CTX, made.blob()).err(),
            Some(VssError::Malformed)
        );
        assert_eq!(
            PcKey::create(&PRF[..31], &CTX).err(),
            Some(VssError::Malformed)
        );
    }

    #[test]
    fn two_wraps_of_one_secret_never_share_a_nonce() {
        let secret: Secret32 = Zeroizing::new([9; 32]);
        let a = wrap(&PRF, &CTX, &secret).unwrap();
        let b = wrap(&PRF, &CTX, &secret).unwrap();
        assert_ne!(a[1..1 + NONCE_BYTES], b[1..1 + NONCE_BYTES]);
    }

    #[test]
    fn closing_zeroes_the_secret_and_stops_the_keys() {
        let mut key = PcKey::create(&PRF, &CTX).unwrap();
        assert_ne!(key.secret_bytes(), [0; 32]);
        assert!(key.keys().is_some());
        key.close();
        assert!(!key.is_open());
        assert_eq!(key.secret_bytes(), [0; 32]);
        assert!(key.keys().is_none());
        key.close(); // idempotent
        assert!(key.keys().is_none());
    }

    /// Frozen: the blob is rebuilt by hand from the design (the label, the HKDF info, the AAD
    /// layout, the nonce position), so a change of any of them is a new label.
    #[test]
    fn the_blob_layout_is_the_one_the_design_names() {
        let secret: Secret32 = Zeroizing::new([7; 32]);
        let blob = wrap(&PRF, &CTX, &secret).unwrap();
        // Re-derive by hand the key the design names, so the test does not read the code under test.
        let crypto = RustCrypto::default();
        let prk = crypto
            .hkdf_extract(HashType::Sha2_256, b"canari-vss-web-v1", &PRF)
            .unwrap();
        let key = crypto
            .hkdf_expand(HashType::Sha2_256, prk.as_slice(), b"wrap", 32)
            .unwrap();
        let mut aad = Vec::new();
        aad.extend_from_slice(&(b"canari-vss-web-wrap-v1".len() as u32).to_be_bytes());
        aad.extend_from_slice(b"canari-vss-web-wrap-v1");
        aad.push(1);
        aad.extend_from_slice(&(CRED.len() as u32).to_be_bytes());
        aad.extend_from_slice(CRED);
        aad.extend_from_slice(&("account-a".len() as u32).to_be_bytes());
        aad.extend_from_slice(b"account-a");
        let plain = crypto
            .aead_decrypt(
                AeadType::Aes256Gcm,
                key.as_slice(),
                &blob[13..],
                &blob[1..13],
                &aad,
            )
            .unwrap();
        assert_eq!(plain, [7; 32]);
        assert_eq!(blob[0], 1);
    }
}
