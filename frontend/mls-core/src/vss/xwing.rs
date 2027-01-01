//! X-Wing, the hybrid post-quantum KEM every VSS seal is made with: ML-KEM-768 and X25519.
//!
//! **Pinned revision: `draft-connolly-cfrg-xwing-kem-11`** ([`DRAFT`]). Its three test vectors are in
//! `tests/fixtures/xwing-draft-11.txt` and run below. A later revision that changes the derivation or
//! the combiner is a NEW suite id ([`super::keys::SEAL_SUITE`]), never an edit here.
//!
//! The two primitives are not ours: ML-KEM-768 is `libcrux-ml-kem` (formally verified), SHAKE256 and
//! SHA3-256 are `libcrux-sha3`, X25519 is `x25519-dalek`. What is written here is the draft's glue
//! alone (sections 5.2 to 5.5). X-Wing is NOT taken from openmls 0.9.2, whose key derivation differs.
//!
//! A decapsulation key is a 32-byte seed, so it is stored and protected exactly as the X25519 secret
//! was. The key pair expanded from it is generated into one heap slot ([`Expanded`]) and wiped when the
//! call ends, as this crate's own buffers are. `libcrux`'s internals are NOT: `d || z` is passed to it by
//! value, and its key generation and decapsulation leave temporaries on the stack.

use libcrux_ml_kem::mlkem768::portable::unpacked;
use libcrux_ml_kem::mlkem768::{self, MlKem768Ciphertext, MlKem768PublicKey};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

/// The draft revision implemented.
pub const DRAFT: &str = "draft-connolly-cfrg-xwing-kem-11";
/// A decapsulation key: a seed.
pub const SEED_BYTES: usize = 32;
const MLKEM_PUBLIC_BYTES: usize = 1184;
const MLKEM_CIPHERTEXT_BYTES: usize = 1088;
/// An encapsulation key: the ML-KEM-768 key, then the X25519 key.
pub const PUBLIC_BYTES: usize = MLKEM_PUBLIC_BYTES + 32;
/// A ciphertext: the ML-KEM-768 ciphertext, then the X25519 ephemeral key.
pub const CIPHERTEXT_BYTES: usize = MLKEM_CIPHERTEXT_BYTES + 32;
/// The randomness of one encapsulation.
pub const ESEED_BYTES: usize = 64;

/// A public key, as it is carried in every card and entry.
pub type EncapsulationKey = [u8; PUBLIC_BYTES];
pub type Ciphertext = [u8; CIPHERTEXT_BYTES];
pub type SharedSecret = Zeroizing<[u8; 32]>;

const LABEL: &[u8; 6] = br"\.//^\";

/// The expanded ML-KEM key pair of one call. It is generated into its heap slot, so the struct is never
/// moved by value, and overwritten when dropped (`libcrux` wipes nothing itself).
struct Expanded(Box<unpacked::MlKem768KeyPairUnpacked>);

impl Expanded {
    fn wipe(&mut self) {
        // SAFETY: a valid, aligned, exclusive reference to a value that owns nothing and has no `Drop`.
        // Volatile, so that overwriting memory about to be freed is not optimised away.
        unsafe { std::ptr::write_volatile(&mut *self.0, unpacked::init_key_pair()) };
        std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
    }
}

impl Drop for Expanded {
    fn drop(&mut self) {
        self.wipe();
        #[cfg(test)]
        tests::DROPPED_EMPTY.set(Some(tests::is_empty(self)));
    }
}

/// `expandDecapsulationKey` (section 5.2).
fn expand(seed: &[u8; SEED_BYTES]) -> (Expanded, StaticSecret) {
    let mut expanded = Zeroizing::new([0u8; 96]);
    libcrux_sha3::shake256_ema(expanded.as_mut_slice(), seed);
    let mut d_z = Zeroizing::new([0u8; 64]);
    d_z.copy_from_slice(&expanded[..64]);
    let mut x = Zeroizing::new([0u8; 32]);
    x.copy_from_slice(&expanded[64..]);
    let mut mlkem = Expanded(Box::new(unpacked::init_key_pair()));
    unpacked::generate_key_pair_mut(*d_z, &mut mlkem.0);
    (mlkem, StaticSecret::from(*x))
}

/// The public key of a seed. ML-KEM has no way to the public key but the key generation that also makes
/// the private one, which is wiped as this returns.
pub fn public_key(seed: &[u8; SEED_BYTES]) -> EncapsulationKey {
    let (mlkem, x) = expand(seed);
    let mut pk = MlKem768PublicKey::default();
    unpacked::serialized_public_key(&mlkem.0.public_key, &mut pk);
    let mut out = [0; PUBLIC_BYTES];
    out[..MLKEM_PUBLIC_BYTES].copy_from_slice(pk.as_slice());
    out[MLKEM_PUBLIC_BYTES..].copy_from_slice(PublicKey::from(&x).as_bytes());
    out
}

fn mlkem_key(public: &EncapsulationKey) -> MlKem768PublicKey {
    let mut bytes = [0; MLKEM_PUBLIC_BYTES];
    bytes.copy_from_slice(&public[..MLKEM_PUBLIC_BYTES]);
    MlKem768PublicKey::from(bytes)
}

/// The X25519 half of a public key.
pub fn x25519_half(public: &EncapsulationKey) -> [u8; 32] {
    let mut out = [0; 32];
    out.copy_from_slice(&public[MLKEM_PUBLIC_BYTES..]);
    out
}

/// Whether the ML-KEM half passes the check of FIPS 203 section 7.2 (every coefficient below `q`).
pub fn is_valid_mlkem_half(public: &EncapsulationKey) -> bool {
    mlkem768::validate_public_key(&mlkem_key(public))
}

/// `Combiner` (section 5.3).
fn combine(ss_m: &[u8], ss_x: &[u8], ct_x: &[u8; 32], pk_x: &[u8; 32]) -> SharedSecret {
    let mut input = Zeroizing::new(Vec::with_capacity(32 * 4 + LABEL.len()));
    for part in [ss_m, ss_x, ct_x, pk_x, LABEL] {
        input.extend_from_slice(part);
    }
    Zeroizing::new(libcrux_sha3::sha256(&input))
}

/// `EncapsulateDerand` (section 5.4.1). `None` when the ML-KEM half fails its check, which the draft
/// says an encapsulation must refuse.
pub fn encapsulate_derand(
    public: &EncapsulationKey,
    eseed: &[u8; ESEED_BYTES],
) -> Option<(Ciphertext, SharedSecret)> {
    let mlkem = mlkem_key(public);
    if !mlkem768::validate_public_key(&mlkem) {
        return None;
    }
    let mut m = Zeroizing::new([0u8; 32]);
    m.copy_from_slice(&eseed[..32]);
    let mut ephemeral = Zeroizing::new([0u8; 32]);
    ephemeral.copy_from_slice(&eseed[32..]);
    let ephemeral = StaticSecret::from(*ephemeral);
    let ct_x = PublicKey::from(&ephemeral).to_bytes();
    let pk_x = x25519_half(public);
    let ss_x = ephemeral.diffie_hellman(&PublicKey::from(pk_x));
    let (ct_m, ss_m) = mlkem768::encapsulate(&mlkem, *m);
    let mut ct = [0; CIPHERTEXT_BYTES];
    ct[..MLKEM_CIPHERTEXT_BYTES].copy_from_slice(ct_m.as_slice());
    ct[MLKEM_CIPHERTEXT_BYTES..].copy_from_slice(&ct_x);
    let ss_m = Zeroizing::new(ss_m);
    Some((ct, combine(ss_m.as_slice(), ss_x.as_bytes(), &ct_x, &pk_x)))
}

/// `Decapsulate` (section 5.5). A changed ciphertext gives another secret, never an error.
pub fn decapsulate(ciphertext: &Ciphertext, seed: &[u8; SEED_BYTES]) -> SharedSecret {
    let (mlkem, x) = expand(seed);
    let mut ct_m = [0; MLKEM_CIPHERTEXT_BYTES];
    ct_m.copy_from_slice(&ciphertext[..MLKEM_CIPHERTEXT_BYTES]);
    let mut ct_x = [0; 32];
    ct_x.copy_from_slice(&ciphertext[MLKEM_CIPHERTEXT_BYTES..]);
    let ss_m = Zeroizing::new(unpacked::decapsulate(
        &mlkem.0,
        &MlKem768Ciphertext::from(ct_m),
    ));
    let ss_x = x.diffie_hellman(&PublicKey::from(ct_x));
    let pk_x = PublicKey::from(&x).to_bytes();
    combine(ss_m.as_slice(), ss_x.as_bytes(), &ct_x, &pk_x)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    thread_local! {
        /// What the last [`Expanded`] dropped on this thread left in its slot, read as it was dropped.
        pub(super) static DROPPED_EMPTY: Cell<Option<bool>> = const { Cell::new(None) };
    }

    fn serialized(key: &Expanded) -> Vec<u8> {
        unpacked::key_pair_serialized_private_key(&key.0)
            .as_slice()
            .to_vec()
    }

    pub(super) fn is_empty(key: &Expanded) -> bool {
        // Built without `Expanded`, whose drop would call back here.
        let empty = unpacked::init_key_pair();
        serialized(key) == unpacked::key_pair_serialized_private_key(&empty).as_slice()
    }

    const VECTORS: &str = include_str!("../../tests/fixtures/xwing-draft-11.txt");

    fn unhex<const N: usize>(text: &str) -> [u8; N] {
        crate::vss::referent::unhex(text).expect("hex of the expected length")
    }

    /// The test vectors of the pinned revision (appendix C), as published.
    #[test]
    fn the_draft_s_vectors_hold() {
        let mut checked = 0;
        for block in VECTORS.split("\n\n").filter(|b| b.contains("seed ")) {
            let field = |name: &str| {
                block
                    .lines()
                    .find_map(|l| l.strip_prefix(name)?.strip_prefix(' '))
                    .unwrap_or_else(|| panic!("{name} missing"))
            };
            let seed: [u8; SEED_BYTES] = unhex(field("seed"));
            let public: EncapsulationKey = unhex(field("pk"));
            let eseed: [u8; ESEED_BYTES] = unhex(field("eseed"));
            let ct: Ciphertext = unhex(field("ct"));
            let ss: [u8; 32] = unhex(field("ss"));
            assert_eq!(public_key(&seed), public);
            let (sent, shared) = encapsulate_derand(&public, &eseed).unwrap();
            assert_eq!(sent, ct);
            assert_eq!(*shared, ss);
            assert_eq!(*decapsulate(&ct, &seed), ss);
            checked += 1;
        }
        assert_eq!(checked, 3);
    }

    #[test]
    fn the_sizes_are_the_draft_s() {
        assert_eq!(
            (SEED_BYTES, PUBLIC_BYTES, CIPHERTEXT_BYTES),
            (32, 1216, 1120)
        );
    }

    #[test]
    fn a_changed_ciphertext_gives_another_secret() {
        let seed = [7u8; SEED_BYTES];
        let (ct, shared) = encapsulate_derand(&public_key(&seed), &[9; ESEED_BYTES]).unwrap();
        assert_eq!(*decapsulate(&ct, &seed), *shared);
        for at in [0, MLKEM_CIPHERTEXT_BYTES] {
            let mut bad = ct;
            bad[at] ^= 1;
            assert_ne!(*decapsulate(&bad, &seed), *shared);
        }
    }

    #[test]
    fn dropping_the_expanded_key_wipes_it() {
        let (key, _) = expand(&[5; SEED_BYTES]);
        assert!(!is_empty(&key));
        DROPPED_EMPTY.set(None);
        drop(key);
        assert_eq!(DROPPED_EMPTY.get(), Some(true));
    }

    #[test]
    fn a_public_key_out_of_range_is_not_encapsulated_to() {
        let mut public = public_key(&[3; SEED_BYTES]);
        assert!(is_valid_mlkem_half(&public));
        public[..3].copy_from_slice(&[0xff; 3]);
        assert!(!is_valid_mlkem_half(&public));
        assert!(encapsulate_derand(&public, &[0; ESEED_BYTES]).is_none());
    }
}
