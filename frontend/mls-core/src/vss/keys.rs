//! The keys of the VSS scheme and everything sealed with them.

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{Key, XChaCha20Poly1305, XNonce};
use ed25519_dalek::{Signer, SigningKey};
use openmls_rust_crypto::RustCrypto;
use openmls_traits::crypto::OpenMlsCrypto;
use openmls_traits::random::OpenMlsRand;
use openmls_traits::types::HashType;
use zeroize::Zeroizing;

use super::VssError;
use super::codec::{Bytes32, Reader, labelled, put_lp, put_u32, sha256};
use super::xwing;
use crate::graine_signature::verify_graine_signature;

/// A secret of 32 bytes, wiped on drop.
pub type Secret32 = Zeroizing<[u8; 32]>;
/// An Ed25519 signature.
pub type Signature = [u8; 64];
/// XChaCha20-Poly1305's nonce: long enough to be drawn at random without a counter.
pub const NONCE_BYTES: usize = 24;

/// The ONE suite this build seals with and opens: X-Wing ([`xwing::DRAFT`]), HKDF-SHA-256 and
/// XChaCha20-Poly1305. It leads every seal and every carried sealing key; any other id is refused with
/// [`VssError::UnknownSuite`], never opened another way. The classical suite (HPKE over X25519) had no
/// id, only existed under the `-v1` labels, and was removed: nothing real was ever sealed with it.
pub const SEAL_SUITE: u8 = 1;
/// A sealing public key: the X-Wing encapsulation key.
pub type SealingKey = xwing::EncapsulationKey;
/// A carried sealing key: the suite id, then the key.
pub const SEALING_KEY_BYTES: usize = 1 + xwing::PUBLIC_BYTES;
/// A key sealed to one reader: the suite id, the KEM ciphertext, the 32-byte key and its tag. No other
/// size parses, so no entry but a text can be made large.
pub const SEAL_BYTES: usize = 1 + xwing::CIPHERTEXT_BYTES + 32 + 16;
pub type Seal = [u8; SEAL_BYTES];
const SEAL_LABEL: &[u8] = b"canari-vss-seal-v2";

/// The HKDF salt of a seal: the label, then the suite id, so that no other suite can derive this key.
fn seal_salt() -> Vec<u8> {
    [SEAL_LABEL, &[SEAL_SUITE]].concat()
}
const KEY_LABEL: &[u8] = b"canari-vss-key-v1";

/// Random bytes from the platform.
pub fn random<const N: usize>() -> Result<[u8; N], VssError> {
    RustCrypto::default().random_array().map_err(|e| {
        log::error!("[VSS] no randomness: {e:?}");
        VssError::Randomness
    })
}

/// The X25519 points nothing can be sealed to: every shared secret with them is zero, and HPKE refuses it.
/// One such key in the list of readers would stop every report, so the log refuses it at the door. The
/// top bit of a key means nothing and is ignored, as the curve does.
pub(super) const DEAD_POINTS: [&str; 7] = [
    "0000000000000000000000000000000000000000000000000000000000000000",
    "0100000000000000000000000000000000000000000000000000000000000000",
    "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
    "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
    "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "edffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
    "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
];

/// Whether nothing may be sealed to this public key: its ML-KEM half fails FIPS 203's check (every
/// encapsulation would refuse it, and stop every report), or its X25519 half is a point of small order
/// (the seal would rest on ML-KEM alone: a downgrade of the hybrid). The server mirrors both
/// (`vss-codec.ts`, `isDeadKey`).
pub fn is_dead(key: &SealingKey) -> bool {
    let mut point = xwing::x25519_half(key);
    point[31] &= 0x7f;
    let text: String = point.iter().map(|b| format!("{b:02x}")).collect();
    DEAD_POINTS.contains(&text.as_str()) || !xwing::is_valid_mlkem_half(key)
}

/// Appends a sealing key with its suite id.
pub fn put_sealing_key(out: &mut Vec<u8>, key: &SealingKey) {
    out.push(SEAL_SUITE);
    out.extend_from_slice(key);
}

/// Reads [`put_sealing_key`]; an id this build does not know stops the reading.
pub fn read_sealing_key(r: &mut Reader) -> Result<SealingKey, VssError> {
    let suite = r.u8()?;
    if suite != SEAL_SUITE {
        log::warn!("[VSS] a sealing key of suite {suite} is not one this build knows");
        return Err(VssError::UnknownSuite);
    }
    r.array()
}

/// Reads a seal, refusing a suite id this build does not know.
pub fn read_seal(r: &mut Reader) -> Result<Seal, VssError> {
    let seal: Seal = r.array()?;
    if seal[0] != SEAL_SUITE {
        log::warn!(
            "[VSS] a seal of suite {} is not one this build knows",
            seal[0]
        );
        return Err(VssError::UnknownSuite);
    }
    Ok(seal)
}

/// A signing pair and a sealing pair: a referent's device, or a depositor for one dossier. The
/// signing public key is the holder's id.
pub struct VssKeys {
    sign_seed: Secret32,
    sign_public: Bytes32,
    /// The X-Wing decapsulation key, a 32-byte seed.
    seal_seed: Secret32,
    seal_public: Box<SealingKey>,
}

impl VssKeys {
    /// Mints the keys of a referent's device.
    pub fn generate() -> Result<Self, VssError> {
        let seed = Zeroizing::new(random()?);
        let seal_seed = Zeroizing::new(random::<32>()?);
        Self::from_secrets(seed, seal_seed)
    }

    /// Rebuilds the pairs from their two secrets: the stored form of a device's keys, and the output
    /// of a follow-up code.
    pub fn from_secrets(sign_seed: Secret32, seal_seed: Secret32) -> Result<Self, VssError> {
        let sign_public = SigningKey::from_bytes(&sign_seed)
            .verifying_key()
            .to_bytes();
        let seal_public = Box::new(xwing::public_key(&seal_seed));
        Ok(Self {
            sign_seed,
            sign_public,
            seal_seed,
            seal_public,
        })
    }

    /// The holder's id.
    pub fn id(&self) -> Bytes32 {
        self.sign_public
    }

    /// The key others seal to.
    pub fn sealing_public(&self) -> SealingKey {
        *self.seal_public
    }

    /// Signs bytes the caller has labelled.
    pub fn sign(&self, message: &[u8]) -> Signature {
        SigningKey::from_bytes(&self.sign_seed)
            .sign(message)
            .to_bytes()
    }
}

/// Whether `signature` is `public`'s over `message` (strict verification).
pub fn verifies(public: &Bytes32, message: &[u8], signature: &[u8]) -> bool {
    verify_graine_signature(public, message, signature).is_ok()
}

// ---------------------------------------------------------------------------------------------
// The follow-up code
// ---------------------------------------------------------------------------------------------

/// Crockford's symbols: 32 for the value, five more for the check symbol alone.
const SYMBOLS: &[u8; 37] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ*~$=U";
/// 26 symbols of 5 bits.
const CODE_SYMBOLS: usize = 26;
const CODE_BYTES: usize = 17;
const CODE_SALT: &[u8] = b"canari-vss-code-v1";

/// A depositor's code: 130 random bits. It opens the dossier, so it is never sent, sealed or logged.
pub struct FollowUpCode(Zeroizing<[u8; CODE_BYTES]>);

/// Everything a follow-up code gives.
pub struct DepositorSecrets {
    /// Names the dossier to the server.
    pub locator: [u8; 16],
    /// Proves the code to the server, which stores [`DepositorSecrets::token_hash`] alone.
    pub access_token: Secret32,
    pub keys: VssKeys,
}

impl DepositorSecrets {
    /// What the server keeps of the access token.
    pub fn token_hash(&self) -> Bytes32 {
        sha256(self.access_token.as_slice())
    }
}

impl FollowUpCode {
    /// Draws a new code.
    pub fn generate() -> Result<Self, VssError> {
        let mut bytes = Zeroizing::new(random::<CODE_BYTES>()?);
        // 130 bits, left-aligned in 136: the last six are zero, so a code has one byte form.
        bytes[CODE_BYTES - 1] &= 0b1100_0000;
        Ok(Self(bytes))
    }

    /// The 5-bit symbol values, most significant first.
    fn values(&self) -> Zeroizing<[u8; CODE_SYMBOLS]> {
        let mut out = Zeroizing::new([0u8; CODE_SYMBOLS]);
        for (i, slot) in out.iter_mut().enumerate() {
            for bit in 0..5 {
                let at = i * 5 + bit;
                let set = (self.0[at / 8] >> (7 - at % 8)) & 1;
                *slot = (*slot << 1) | set;
            }
        }
        out
    }

    fn check_symbol(values: &[u8]) -> u8 {
        let sum = values
            .iter()
            .fold(0u32, |acc, v| (acc * 32 + u32::from(*v)) % 37);
        SYMBOLS[sum as usize]
    }

    /// The text shown to the depositor: 26 symbols and the check symbol, in groups.
    pub fn to_text(&self) -> Zeroizing<String> {
        let values = self.values();
        let mut out = Zeroizing::new(String::with_capacity(34));
        for (i, v) in values.iter().enumerate() {
            if i > 0 && i % 4 == 0 {
                out.push('-');
            }
            out.push(char::from(SYMBOLS[usize::from(*v)]));
        }
        out.push(char::from(Self::check_symbol(values.as_slice())));
        out
    }

    /// Reads a typed code: any case, any spacing, `O` as 0, `I` and `L` as 1.
    pub fn parse(text: &str) -> Result<Self, VssError> {
        let mut symbols = Zeroizing::new(Vec::with_capacity(CODE_SYMBOLS + 1));
        for c in text.chars() {
            if c == '-' || c.is_whitespace() {
                continue;
            }
            let c = match c.to_ascii_uppercase() {
                'O' => '0',
                'I' | 'L' => '1',
                other => other,
            };
            if !c.is_ascii() || symbols.len() > CODE_SYMBOLS {
                return Err(VssError::BadCode);
            }
            symbols.push(c as u8);
        }
        if symbols.len() != CODE_SYMBOLS + 1 {
            return Err(VssError::BadCode);
        }
        let mut values = Zeroizing::new([0u8; CODE_SYMBOLS]);
        for (slot, symbol) in values.iter_mut().zip(symbols.iter()) {
            *slot = SYMBOLS[..32]
                .iter()
                .position(|s| s == symbol)
                .ok_or(VssError::BadCode)? as u8;
        }
        if Self::check_symbol(values.as_slice()) != symbols[CODE_SYMBOLS] {
            return Err(VssError::BadCode);
        }
        let mut bytes = Zeroizing::new([0u8; CODE_BYTES]);
        for (i, v) in values.iter().enumerate() {
            for bit in 0..5 {
                let at = i * 5 + bit;
                bytes[at / 8] |= ((v >> (4 - bit)) & 1) << (7 - at % 8);
            }
        }
        Ok(Self(bytes))
    }

    /// Derives the dossier's locator, access token and keys. The code holds 130 random bits, so no slow hash.
    pub fn derive(&self) -> Result<DepositorSecrets, VssError> {
        let crypto = RustCrypto::default();
        let fail = |e| {
            log::error!("[VSS] code derivation failed: {e:?}");
            VssError::Malformed
        };
        let prk = crypto
            .hkdf_extract(HashType::Sha2_256, CODE_SALT, self.0.as_slice())
            .map_err(fail)?;
        let expand = |info: &[u8], len: usize| {
            crypto
                .hkdf_expand(HashType::Sha2_256, prk.as_slice(), info, len)
                .map_err(fail)
        };
        let secret = |info: &[u8]| -> Result<Secret32, VssError> {
            let out = expand(info, 32)?;
            Ok(Zeroizing::new(
                out.as_slice().try_into().expect("HKDF gave 32 bytes"),
            ))
        };
        let locator = expand(b"locator", 16)?;
        Ok(DepositorSecrets {
            locator: locator.as_slice().try_into().expect("HKDF gave 16 bytes"),
            access_token: secret(b"access-token")?,
            keys: VssKeys::from_secrets(secret(b"sign-seed")?, secret(b"xwing-seed")?)?,
        })
    }
}

// ---------------------------------------------------------------------------------------------
// Dossier keys
// ---------------------------------------------------------------------------------------------

/// Which key is meant: the log, the dossier and the generation.
#[derive(Clone, Copy)]
pub struct KeyPlace<'a> {
    pub log_label: &'a [u8],
    pub dossier: &'a Bytes32,
    pub generation: u32,
}

impl KeyPlace<'_> {
    fn bytes(&self, label: &[u8]) -> Vec<u8> {
        let mut out = labelled(label);
        put_lp(&mut out, self.log_label);
        out.extend_from_slice(self.dossier);
        put_u32(&mut out, self.generation);
        out
    }

    /// The public commitment that makes every reader hold the SAME key, or know they do not.
    pub fn commitment(&self, key: &Secret32) -> Bytes32 {
        let mut bytes = Zeroizing::new(self.bytes(KEY_LABEL));
        bytes.extend_from_slice(key.as_slice());
        sha256(&bytes)
    }

    fn seal_aad(&self, reader: &Bytes32) -> Vec<u8> {
        let mut out = self.bytes(SEAL_LABEL);
        out.extend_from_slice(reader);
        out
    }

    /// The one-time key of a seal: HKDF of the X-Wing shared secret, bound to the place and reader.
    fn seal_key(shared: &[u8; 32], aad: &[u8]) -> Result<Secret32, VssError> {
        let crypto = RustCrypto::default();
        let fail = |e| {
            log::error!("[VSS] seal key derivation failed: {e:?}");
            VssError::Malformed
        };
        let prk = crypto
            .hkdf_extract(HashType::Sha2_256, &seal_salt(), shared)
            .map_err(fail)?;
        let out = crypto
            .hkdf_expand(HashType::Sha2_256, prk.as_slice(), aad, 32)
            .map_err(fail)?;
        Ok(Zeroizing::new(
            out.as_slice().try_into().expect("HKDF gave 32 bytes"),
        ))
    }

    /// Seals the key to one reader: `SEAL_SUITE || X-Wing ciphertext || AEAD(key)`. The AEAD key is
    /// fresh with every encapsulation, so its nonce is zero.
    pub fn seal(
        &self,
        reader: &Bytes32,
        reader_key: &SealingKey,
        key: &Secret32,
    ) -> Result<Seal, VssError> {
        let eseed = Zeroizing::new(random::<{ xwing::ESEED_BYTES }>()?);
        let (kem, shared) = xwing::encapsulate_derand(reader_key, &eseed).ok_or_else(|| {
            log::warn!("[VSS] X-Wing refused a reader's key");
            VssError::Malformed
        })?;
        let aad = self.seal_aad(reader);
        let wrap = Self::seal_key(&shared, &aad)?;
        let sealed = XChaCha20Poly1305::new(&Key::from(*wrap))
            .encrypt(
                &XNonce::from([0; NONCE_BYTES]),
                Payload {
                    msg: key.as_slice(),
                    aad: &aad,
                },
            )
            .map_err(|_| VssError::Malformed)?;
        let mut out = Vec::with_capacity(SEAL_BYTES);
        out.push(SEAL_SUITE);
        out.extend_from_slice(&kem);
        out.extend_from_slice(&sealed);
        out.try_into().map_err(|_| VssError::Malformed)
    }

    /// Opens a seal with the reader's keys, and refuses a suite it does not know or a key its
    /// commitment does not name.
    pub fn open(
        &self,
        reader: &VssKeys,
        commitment: &Bytes32,
        sealed: &Seal,
    ) -> Result<Secret32, VssError> {
        if sealed[0] != SEAL_SUITE {
            log::warn!(
                "[VSS] a seal of suite {} is not one this build opens",
                sealed[0]
            );
            return Err(VssError::UnknownSuite);
        }
        let (kem, ciphertext) = sealed[1..].split_at(xwing::CIPHERTEXT_BYTES);
        let mut ct = [0; xwing::CIPHERTEXT_BYTES];
        ct.copy_from_slice(kem);
        let shared = xwing::decapsulate(&ct, &reader.seal_seed);
        let aad = self.seal_aad(&reader.id());
        let wrap = Self::seal_key(&shared, &aad)?;
        let plain = Zeroizing::new(
            XChaCha20Poly1305::new(&Key::from(*wrap))
                .decrypt(
                    &XNonce::from([0; NONCE_BYTES]),
                    Payload {
                        msg: ciphertext,
                        aad: &aad,
                    },
                )
                .map_err(|_| {
                    log::warn!("[VSS] a seal did not open");
                    VssError::SealFault
                })?,
        );
        let key: Secret32 = Zeroizing::new(
            plain
                .as_slice()
                .try_into()
                .map_err(|_| VssError::SealFault)?,
        );
        if self.commitment(&key) != *commitment {
            log::warn!("[VSS] a seal opened to another key than its commitment");
            return Err(VssError::SealFault);
        }
        Ok(key)
    }
}

// ---------------------------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------------------------

const KIB: usize = 1024;

/// The size a plaintext of `n` bytes is padded to, so a length says little: 1, 4, 16, 64 KiB, then
/// multiples of 64.
fn size_class(n: usize) -> usize {
    [KIB, 4 * KIB, 16 * KIB, 64 * KIB]
        .into_iter()
        .find(|class| n <= *class)
        .unwrap_or_else(|| n.div_ceil(64 * KIB) * 64 * KIB)
}

/// Encrypts `text`, padded, under a dossier key.
pub fn seal_content(
    key: &Secret32,
    nonce: &[u8; NONCE_BYTES],
    aad: &[u8],
    text: &[u8],
) -> Result<Vec<u8>, VssError> {
    let mut padded = Zeroizing::new(Vec::with_capacity(size_class(text.len() + 4)));
    put_lp(&mut padded, text);
    let class = size_class(padded.len());
    padded.resize(class, 0);
    XChaCha20Poly1305::new(&Key::from(**key))
        .encrypt(&XNonce::from(*nonce), Payload { msg: &padded, aad })
        .map_err(|_| VssError::Malformed)
}

/// Decrypts what [`seal_content`] made.
pub fn open_content(
    key: &Secret32,
    nonce: &[u8; NONCE_BYTES],
    aad: &[u8],
    ciphertext: &[u8],
) -> Result<Zeroizing<Vec<u8>>, VssError> {
    let padded = Zeroizing::new(
        XChaCha20Poly1305::new(&Key::from(**key))
            .decrypt(
                &XNonce::from(*nonce),
                Payload {
                    msg: ciphertext,
                    aad,
                },
            )
            .map_err(|_| VssError::Refused)?,
    );
    Ok(Zeroizing::new(Reader::new(&padded).lp()?.to_vec()))
}

#[cfg(test)]
mod seal_key_tests {
    use super::*;

    /// Computed outside this code (HMAC-SHA-256, salt the label then the suite byte): the suite id is
    /// part of the derivation, so another suite never derives this key from the same shared secret.
    #[test]
    fn the_seal_key_is_bound_to_the_suite_id() {
        let key = KeyPlace::seal_key(&[0x11; 32], b"aad").unwrap();
        assert_eq!(
            *key,
            crate::vss::referent::unhex::<32>(
                "e322e5666d789f9c2c3c2f49d7ac6441c569792de07c69df2c2d82b57b20999d"
            )
            .unwrap()
        );
    }
}
