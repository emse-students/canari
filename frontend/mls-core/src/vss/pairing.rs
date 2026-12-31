//! The gesture that adds a PC to a referent's team: the QR the PC shows, the checks the phone makes
//! before it signs, and the sealed anchor that comes back through the pairing mailbox.
//!
//! Design: `docs/wiki/protocols/vss-referent-pc.md` ("What happens under the QR"). Frozen per label
//! (`canari-vss-pair-v1`): the address, the key and the AAD below are what a phone and a browser both
//! compute, so a change is a new label. Nothing here judges the chain (that is [`super::chain`]); this
//! module only decides whether a QR may be scanned and whether an anchor may be believed.
//!
//! **Nothing weakens a check for the web**: the phone refuses a card whose platform is not `web`, another
//! account, an unserved dispositif and any plain card; the PC refuses an anchor it cannot open, one
//! sealed for another place, and one whose chain does not admit its own device id.

use base64::Engine;
use openmls_rust_crypto::RustCrypto;
use openmls_traits::crypto::OpenMlsCrypto;
use openmls_traits::types::{AeadType, HashType};
use zeroize::Zeroizing;

use super::VssError;
use super::chain::{Chain, DeviceCard, DispositifId, Head, PLATFORM_WEB};
use super::codec::{Bytes32, Reader, put_lp, put_u32};
use super::keys::{Secret32, random};
use super::referent::{read_card, unhex};

/// The prefix of the QR a PC shows. A plain card (`canari-vss-card`) never parses here.
pub const PC_CARD_PREFIX: &str = "canari-vss-pccard";
const SALT: &[u8] = b"canari-vss-pair-v1";
const NONCE_BYTES: usize = 12;
/// The length of the pairing secret `s`.
pub const SECRET_BYTES: usize = 16;
/// The body of an anchor: the chain's length and its head hash.
const BODY_BYTES: usize = 4 + 32;

/// Draws the pairing secret `s`: 16 random bytes the PC keeps and shows only in the QR, never to the server.
pub fn new_secret() -> Result<Zeroizing<[u8; SECRET_BYTES]>, VssError> {
    log::debug!("[VSS] pairing::new_secret");
    Ok(Zeroizing::new(random()?))
}

pub(super) fn derive(secret: &[u8; SECRET_BYTES], info: &[u8]) -> Result<Secret32, VssError> {
    let crypto = RustCrypto::default();
    let fail = |e| {
        log::error!("[VSS] pairing derivation failed: {e:?}");
        VssError::Malformed
    };
    let prk = crypto
        .hkdf_extract(HashType::Sha2_256, SALT, secret)
        .map_err(fail)?;
    let out = crypto
        .hkdf_expand(HashType::Sha2_256, prk.as_slice(), info, 32)
        .map_err(fail)?;
    Ok(Zeroizing::new(
        out.as_slice().try_into().expect("HKDF gave 32 bytes"),
    ))
}

/// The mailbox address of `s`: the 32 bytes the server only ever sees, and cannot invert.
pub fn address(secret: &[u8; SECRET_BYTES]) -> Result<Bytes32, VssError> {
    Ok(*derive(secret, b"address")?)
}

/// What the anchor's tag also covers: the dispositif, the PC's device id and the account, so a message
/// sealed for another PC, another team or another account does not open here.
fn aad(dispositif: &DispositifId, pc: &Bytes32, account: &str) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(dispositif);
    out.extend_from_slice(pc);
    put_lp(&mut out, account.as_bytes());
    out
}

/// What identifies one pairing: both sides know it before any message.
#[derive(Clone, Copy)]
pub struct Pairing<'a> {
    pub dispositif: &'a DispositifId,
    /// The PC's device id, from its card.
    pub pc: &'a Bytes32,
    /// The account both devices are signed in to.
    pub account: &'a str,
}

/// The phone's answer: seals the chain's head under `s` with a FRESH nonce on every call (the key is fixed
/// by `s`, so a repeated nonce on two plaintexts would break AES-GCM). A retry of the SAME head is the
/// CALLER's: it keeps the bytes this returned and resends them, it never calls this again for the same head.
pub fn seal_anchor(
    secret: &[u8; SECRET_BYTES],
    pairing: &Pairing,
    head: &Head,
) -> Result<Vec<u8>, VssError> {
    seal_with_nonce(secret, pairing, head, random::<NONCE_BYTES>()?)
}

/// [`seal_anchor`] with the nonce given: a seam so a frozen vector can pin the wire.
pub(super) fn seal_with_nonce(
    secret: &[u8; SECRET_BYTES],
    pairing: &Pairing,
    head: &Head,
    nonce: [u8; NONCE_BYTES],
) -> Result<Vec<u8>, VssError> {
    log::debug!("[VSS] pairing::seal_with_nonce (length {})", head.length);
    let key = derive(secret, b"key")?;
    let mut body = Vec::with_capacity(BODY_BYTES);
    put_u32(&mut body, head.length);
    body.extend_from_slice(&head.hash);
    let sealed = RustCrypto::default()
        .aead_encrypt(
            AeadType::Aes256Gcm,
            key.as_slice(),
            &body,
            &nonce,
            &aad(pairing.dispositif, pairing.pc, pairing.account),
        )
        .map_err(|e| {
            log::error!("[VSS] the anchor could not be sealed: {e:?}");
            VssError::Malformed
        })?;
    let mut out = nonce.to_vec();
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// Opens one mailbox message. [`VssError::Refused`] for another `s`, another place, or an altered byte.
pub fn open_anchor(
    secret: &[u8; SECRET_BYTES],
    pairing: &Pairing,
    message: &[u8],
) -> Result<Head, VssError> {
    log::debug!("[VSS] pairing::open_anchor");
    if message.len() != NONCE_BYTES + BODY_BYTES + 16 {
        log::warn!(
            "[VSS] a mailbox message of {} bytes is not an anchor",
            message.len()
        );
        return Err(VssError::Malformed);
    }
    let key = derive(secret, b"key")?;
    let (nonce, sealed) = message.split_at(NONCE_BYTES);
    let body = RustCrypto::default()
        .aead_decrypt(
            AeadType::Aes256Gcm,
            key.as_slice(),
            sealed,
            nonce,
            &aad(pairing.dispositif, pairing.pc, pairing.account),
        )
        .map_err(|e| {
            log::warn!("[VSS] a mailbox message did not open: {e:?}");
            VssError::Refused
        })?;
    let mut r = Reader::new(&body);
    let length = r.u32()?;
    let hash = r.array()?;
    r.finish()?;
    Ok(Head { length, hash })
}

/// The PC's whole decision on what the mailbox served: opens every message (the server picks the order,
/// and a stranger may have left bytes that open nothing) and takes the LONGEST head that
/// [`accept_anchor`] believes. A message that does not open or is not believed is skipped and logged;
/// none believed is [`VssError::Refused`], and the PC then keeps nothing (`not-anchored`).
pub fn choose_anchor(
    secret: &[u8; SECRET_BYTES],
    pairing: &Pairing,
    entries: &[Vec<u8>],
    messages: &[Vec<u8>],
) -> Result<Head, VssError> {
    log::debug!(
        "[VSS] pairing::choose_anchor ({} messages, {} entries)",
        messages.len(),
        entries.len()
    );
    let mut best: Option<Head> = None;
    for (i, message) in messages.iter().enumerate() {
        let head = match open_anchor(secret, pairing, message) {
            Ok(head) => head,
            Err(e) => {
                log::warn!("[VSS] mailbox message {i} skipped: {}", e.code());
                continue;
            }
        };
        if let Err(e) = accept_anchor(*pairing.dispositif, entries, &head, pairing.pc) {
            log::warn!("[VSS] mailbox message {i} is not believed: {}", e.code());
            continue;
        }
        if best.as_ref().is_none_or(|b| head.length > b.length) {
            best = Some(head);
        }
    }
    best.ok_or(VssError::Refused)
}

/// Believes an anchor only when `entries` (what the server served) hold it AND the PC was admitted AT the
/// anchor: it replays the PREFIX the head names, so a later removal is NOT judged here (an anchor grants no
/// keys; the caller judges the FULL served chain, which sees the removal). A head the served chain does
/// not reach, or whose hash differs, is [`VssError::Refused`]: the PC then keeps nothing (`not-anchored`).
pub fn accept_anchor(
    dispositif: DispositifId,
    entries: &[Vec<u8>],
    head: &Head,
    pc: &Bytes32,
) -> Result<(), VssError> {
    log::debug!("[VSS] pairing::accept_anchor (length {})", head.length);
    if head.length == 0 || head.length as usize > entries.len() {
        log::warn!("[VSS] the anchor names an entry the served chain does not reach - refused");
        return Err(VssError::Refused);
    }
    let chain = Chain::replay(dispositif, &entries[..head.length as usize])?;
    if chain.head() != *head {
        log::warn!("[VSS] the anchor's hash is not the served chain's - refused");
        return Err(VssError::Refused);
    }
    if !chain.in_post(pc) {
        log::warn!("[VSS] the anchored chain does not admit this PC's device - refused");
        return Err(VssError::Refused);
    }
    Ok(())
}

/// What the PC puts in its QR: its card and `s`.
pub fn pc_qr_text(dispositif: &DispositifId, card: &[u8], secret: &[u8; SECRET_BYTES]) -> String {
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    format!(
        "{PC_CARD_PREFIX}:{}:{}:{}",
        hex(dispositif),
        base64::engine::general_purpose::STANDARD.encode(card),
        hex(secret)
    )
}

/// What a phone reads from the PC's QR once every check passed.
pub struct PcOffer {
    pub dispositif: DispositifId,
    pub account: String,
    pub card: DeviceCard,
    /// The card as the chain's requests carry it (`lp(account) || card`): what `chain_action` reads, so
    /// the phone signs the very bytes it judged and never a rebuilt copy.
    pub card_bytes: Vec<u8>,
    pub secret: Zeroizing<[u8; SECRET_BYTES]>,
}

/// The phone's checks on a scanned QR, in the design's order. `own_account` is the signed-in account and
/// `serves` says whether this phone serves the dispositif. Every refusal is [`VssError::Malformed`] or
/// [`VssError::Refused`]; **the card's text is never shown as proof**, so nothing of it is returned for display.
pub fn read_pc_offer(
    text: &str,
    own_account: &str,
    serves: &dyn Fn(&DispositifId) -> bool,
) -> Result<PcOffer, VssError> {
    log::debug!("[VSS] pairing::read_pc_offer");
    let mut parts = text.split(':');
    let (Some(prefix), Some(d), Some(c), Some(s), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        log::warn!("[VSS] a scanned text is not a PC card");
        return Err(VssError::Malformed);
    };
    if prefix != PC_CARD_PREFIX {
        log::warn!("[VSS] a scanned text does not carry the PC card prefix - refused");
        return Err(VssError::Malformed);
    }
    // ONE spelling per value: lowercase hex of the exact length, nothing else.
    if d.bytes().any(|b| b.is_ascii_uppercase()) || s.bytes().any(|b| b.is_ascii_uppercase()) {
        log::warn!("[VSS] a PC card with an uppercase hex field - refused");
        return Err(VssError::Malformed);
    }
    let dispositif: DispositifId = unhex(d)?;
    let mut secret = Zeroizing::new([0u8; SECRET_BYTES]);
    unhex_into(s, &mut *secret)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(c)
        .map_err(|_| VssError::Malformed)?;
    let (account, card) = read_card(&dispositif, &bytes)?;
    if card.platform != PLATFORM_WEB {
        log::warn!("[VSS] a PC card whose platform is not web - refused");
        return Err(VssError::Refused);
    }
    if account != own_account {
        log::warn!("[VSS] a PC card of another account - refused");
        return Err(VssError::Refused);
    }
    if !serves(&dispositif) {
        log::warn!("[VSS] a PC card of a dispositif this phone does not serve - refused");
        return Err(VssError::Refused);
    }
    Ok(PcOffer {
        dispositif,
        account,
        card,
        card_bytes: bytes,
        secret,
    })
}

/// Decodes hex straight into `out` (a zeroizing buffer), so a refused card leaves no copy of `s` behind.
fn unhex_into(text: &str, out: &mut [u8]) -> Result<(), VssError> {
    if text.len() != 2 * out.len() || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(VssError::Malformed);
    }
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).map_err(|_| VssError::Malformed)?;
    }
    Ok(())
}
