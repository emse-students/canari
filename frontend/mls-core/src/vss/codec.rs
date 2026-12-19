//! The one byte encoding of every VSS structure: `lp(x)` is a 4-byte big-endian length then `x`.
//!
//! Every signed or hashed structure begins with `lp(label)`. Its first byte is therefore `0x00`, which
//! MLS reads as an empty label, so nothing signed here can be replayed into MLS
//! (`graine_signature.rs` has the argument).

use openmls_rust_crypto::RustCrypto;
use openmls_traits::crypto::OpenMlsCrypto;
use openmls_traits::types::HashType;

use super::VssError;

/// A SHA-256 output, an Ed25519 or X25519 key.
pub type Bytes32 = [u8; 32];

/// The longest account id accepted.
const MAX_ACCOUNT_BYTES: usize = 128;

/// Appends `lp(x)`.
pub fn put_lp(out: &mut Vec<u8>, x: &[u8]) {
    out.extend_from_slice(&(x.len() as u32).to_be_bytes());
    out.extend_from_slice(x);
}

/// Appends a big-endian `u32`.
pub fn put_u32(out: &mut Vec<u8>, n: u32) {
    out.extend_from_slice(&n.to_be_bytes());
}

/// A structure opened by its label.
pub fn labelled(label: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(256);
    put_lp(&mut out, label);
    out
}

/// SHA-256.
pub fn sha256(data: &[u8]) -> Bytes32 {
    let digest = RustCrypto::default()
        .hash(HashType::Sha2_256, data)
        .expect("the provider implements SHA-256");
    digest.try_into().expect("SHA-256 is 32 bytes")
}

/// Whether `account` is in the ONE spelling of an account id: lowercase printable ASCII. Two
/// spellings of one account would let an excluded person come back under the other.
pub fn is_canonical_account(account: &str) -> bool {
    !account.is_empty()
        && account.len() <= MAX_ACCOUNT_BYTES
        && account
            .bytes()
            .all(|b| b.is_ascii_graphic() && !b.is_ascii_uppercase())
}

/// Reads a structure front to back. Every read fails on a short buffer, and [`Reader::finish`]
/// refuses trailing bytes, so one structure has one encoding.
pub struct Reader<'a> {
    rest: &'a [u8],
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Self { rest: bytes }
    }

    pub fn take(&mut self, n: usize) -> Result<&'a [u8], VssError> {
        if self.rest.len() < n {
            return Err(VssError::Malformed);
        }
        let (head, rest) = self.rest.split_at(n);
        self.rest = rest;
        Ok(head)
    }

    pub fn array<const N: usize>(&mut self) -> Result<[u8; N], VssError> {
        Ok(self.take(N)?.try_into().expect("take returned N bytes"))
    }

    pub fn u8(&mut self) -> Result<u8, VssError> {
        Ok(self.take(1)?[0])
    }

    pub fn u32(&mut self) -> Result<u32, VssError> {
        Ok(u32::from_be_bytes(self.array()?))
    }

    pub fn lp(&mut self) -> Result<&'a [u8], VssError> {
        let n = self.u32()? as usize;
        self.take(n)
    }

    /// A list's length. Each element takes at least `min_bytes`, so a count the buffer cannot hold
    /// is refused before anything is allocated for it.
    pub fn count(&mut self, min_bytes: usize) -> Result<usize, VssError> {
        let n = self.u32()? as usize;
        if n > self.rest.len() / min_bytes {
            return Err(VssError::Malformed);
        }
        Ok(n)
    }

    /// An account id, in its canonical spelling only.
    pub fn account(&mut self) -> Result<String, VssError> {
        let text = std::str::from_utf8(self.lp()?).map_err(|_| VssError::Malformed)?;
        if !is_canonical_account(text) {
            return Err(VssError::Malformed);
        }
        Ok(text.to_string())
    }

    /// Whether every byte was read.
    pub fn is_empty(&self) -> bool {
        self.rest.is_empty()
    }

    /// What is left, taken whole.
    pub fn rest(self) -> &'a [u8] {
        self.rest
    }

    pub fn finish(self) -> Result<(), VssError> {
        if self.rest.is_empty() {
            Ok(())
        } else {
            Err(VssError::Malformed)
        }
    }
}
