//! The proof of work of an anonymous deposit: what a deposit costs, in place of a captcha that would
//! tell a third party who is filing a report.

use openmls_rust_crypto::RustCrypto;
use openmls_traits::crypto::OpenMlsCrypto;
use openmls_traits::types::HashType;

use super::codec::{labelled, put_lp};

const WORK_LABEL: &[u8] = b"canari-vss-work-v1";

/// Looks for a nonce whose hash with `challenge` begins with `bits` zero bits, over `tries` nonces
/// from `from`: the caller slices the search so the screen stays alive, and resumes at
/// `from + tries`.
pub fn solve(challenge: &[u8], bits: u32, from: u64, tries: u64) -> Option<u64> {
    let crypto = RustCrypto::default();
    let mut bytes = labelled(WORK_LABEL);
    put_lp(&mut bytes, challenge);
    let nonce_at = bytes.len();
    bytes.extend_from_slice(&[0; 8]);
    (from..from.saturating_add(tries)).find(|nonce| {
        bytes[nonce_at..].copy_from_slice(&nonce.to_be_bytes());
        crypto
            .hash(HashType::Sha2_256, &bytes)
            .is_ok_and(|digest| leading_zeros(&digest) >= bits)
    })
}

fn leading_zeros(digest: &[u8]) -> u32 {
    let mut zeros = 0;
    for byte in digest {
        zeros += byte.leading_zeros();
        if *byte != 0 {
            break;
        }
    }
    zeros
}
