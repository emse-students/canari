//! The referent's side: a device's keys from the one secret its phone keeps, the signed logs it
//! remembers, and what its screens show.
//!
//! The rules are [`super::chain`] and [`super::dossier`]; nothing here judges an entry. This module is
//! what the phone apps call (`src-tauri/src/commands/vss.rs`): the keys never leave the native side, the
//! WebView receives views and hands back entries to send. The design is
//! `docs/wiki/protocols/vss-dossiers.md`; the screens, `docs/wiki/vss-reporting.md`.

use crate::graine_signature::verify_graine_signature;
use openmls_rust_crypto::RustCrypto;
use openmls_traits::crypto::OpenMlsCrypto;
use openmls_traits::types::HashType;
use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::VssError;
use super::chain::{Act, Chain, ChainAction, DeviceCard, DispositifId, StrongAction};
use super::codec::{Bytes32, Reader, put_lp};
use super::dossier::{Author, CaseState, Dossier, Sealed};
use super::keys::VssKeys;
use super::notes::Notes;
use super::{Verdict, VoidReason};

/// The salt of the derivation from a referent device's stored secret.
const DEVICE_SALT: &[u8] = b"canari-vss-referent-v1";

/// Rebuilds a referent device's keys from the 32 random bytes its phone's keystore holds.
///
/// One stored secret, two derived ones: the keystore entry is the only copy, and a key read back is
/// checked against the device id the phone recorded beside it.
pub fn device_keys(secret: &[u8; 32]) -> Result<VssKeys, VssError> {
    let crypto = RustCrypto::default();
    let fail = |e| {
        log::error!("[VSS] referent key derivation failed: {e:?}");
        VssError::Malformed
    };
    let prk = crypto
        .hkdf_extract(HashType::Sha2_256, DEVICE_SALT, secret)
        .map_err(fail)?;
    let expand = |info: &[u8]| -> Result<Zeroizing<[u8; 32]>, VssError> {
        let out = crypto
            .hkdf_expand(HashType::Sha2_256, prk.as_slice(), info, 32)
            .map_err(fail)?;
        Ok(Zeroizing::new(
            out.as_slice().try_into().expect("HKDF gave 32 bytes"),
        ))
    };
    VssKeys::from_secrets(expand(b"sign-seed")?, expand(b"xwing-seed")?)
}

/// The scheme a signed entry (of a chain, a dossier or its notes, of any format) is written for: every
/// body starts with its label and then the scheme's 16 bytes. Read to find what a phone holds of a
/// retired scheme; nothing is judged.
pub fn entry_scheme(entry: &[u8]) -> Option<DispositifId> {
    // The signature ends the entry.
    let body = &entry[..entry.len().checked_sub(64)?];
    let mut reader = Reader::new(body);
    reader.lp().ok()?;
    reader.take(16).ok()?.try_into().ok()
}

// -------------------------------------------------------------------------------------------------
// Memory: a log the device holds is never replaced by a shorter or a different one.
// -------------------------------------------------------------------------------------------------

/// A log the server served, set against the one this device holds.
#[derive(Debug, PartialEq, Eq)]
pub struct Reconciled {
    /// The longer of the two: what this device now holds.
    pub entries: Vec<Vec<u8>>,
    /// The entries the server lacks, from its length on: a server restored from a backup gets them back.
    pub give_back: Vec<Vec<u8>>,
}

/// Merges a served log into the held one. [`VssError::Diverged`] when they differ at an entry both
/// have: two histories exist, and neither is taken.
pub fn reconcile(held: &[Vec<u8>], served: &[Vec<u8>]) -> Result<Reconciled, VssError> {
    let common = held.len().min(served.len());
    if let Some(seq) = (0..common).find(|i| held[*i] != served[*i]) {
        log::error!("[VSS] the server's log differs from the one held at entry {seq} - refused");
        return Err(VssError::Diverged);
    }
    if served.len() >= held.len() {
        return Ok(Reconciled {
            entries: served.to_vec(),
            give_back: Vec::new(),
        });
    }
    log::warn!(
        "[VSS] the server holds {} entries of {} held: handing the rest back",
        served.len(),
        held.len()
    );
    Ok(Reconciled {
        entries: held.to_vec(),
        give_back: held[served.len()..].to_vec(),
    })
}

/// Encodes a held log for the device's storage: each entry length-prefixed.
pub fn pack(entries: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    for entry in entries {
        put_lp(&mut out, entry);
    }
    out
}

/// Reads back what [`pack`] wrote.
pub fn unpack(bytes: &[u8]) -> Result<Vec<Vec<u8>>, VssError> {
    let mut r = Reader::new(bytes);
    let mut out = Vec::new();
    while !r.is_empty() {
        out.push(r.lp()?.to_vec());
    }
    Ok(out)
}

// -------------------------------------------------------------------------------------------------
// Views: what the screens show, as JSON.
// -------------------------------------------------------------------------------------------------

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Reads a hex id.
pub fn unhex<const N: usize>(text: &str) -> Result<[u8; N], VssError> {
    if text.len() != 2 * N || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(VssError::Malformed);
    }
    let mut out = [0; N];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).map_err(|_| VssError::Malformed)?;
    }
    Ok(out)
}

fn void_name(reason: VoidReason) -> &'static str {
    match reason {
        VoidReason::Payload => "payload",
        VoidReason::Signature => "signature",
        VoidReason::Author => "author",
        VoidReason::Authority => "authority",
        VoidReason::Subject => "subject",
        VoidReason::Device => "device",
        VoidReason::Proposal => "proposal",
        VoidReason::Head => "head",
        VoidReason::Generation => "generation",
        VoidReason::Readers => "readers",
    }
}

fn strong_view(action: &StrongAction) -> Value {
    match action {
        StrongAction::AddDevice { account, device } => json!({
            "kind": "add-device", "account": account, "device": hex(&device.id), "platform": device.platform,
        }),
        StrongAction::RemoveReferents { accounts } => {
            json!({ "kind": "remove-referents", "accounts": accounts })
        }
        StrongAction::SucceedRoot { account } => {
            json!({ "kind": "succeed-root", "account": account })
        }
    }
}

fn action_view(action: &ChainAction) -> Value {
    match action {
        ChainAction::Genesis { root, .. } => json!({ "kind": "genesis", "account": root }),
        ChainAction::AddReferent { account, device } => json!({
            "kind": "add-referent", "account": account, "device": hex(&device.id), "platform": device.platform,
        }),
        ChainAction::ConfirmReferent { account } => {
            json!({ "kind": "confirm-referent", "account": account })
        }
        ChainAction::AddOwnDevice { device } => json!({
            "kind": "add-own-device", "device": hex(&device.id), "platform": device.platform,
        }),
        ChainAction::AddOwnWebDevice { device } => json!({
            "kind": "add-own-web-device", "device": hex(&device.id), "platform": device.platform,
        }),
        ChainAction::RemoveOwnDevice { id } => {
            json!({ "kind": "remove-own-device", "device": hex(id) })
        }
        ChainAction::Leave => json!({ "kind": "leave" }),
        ChainAction::PublishForm { hash } => json!({ "kind": "publish-form", "hash": hex(hash) }),
        ChainAction::Propose(strong) => json!({ "kind": "propose", "act": strong_view(strong) }),
        ChainAction::Approve { proposal } => {
            json!({ "kind": "approve", "proposal": hex(proposal) })
        }
        ChainAction::WithdrawProposal { proposal } => {
            json!({ "kind": "withdraw-proposal", "proposal": hex(proposal) })
        }
        ChainAction::Strong(strong) => json!({ "kind": "strong", "act": strong_view(strong) }),
    }
}

fn act_view(act: &Act) -> Value {
    let void = match act.verdict {
        Verdict::Applied => None,
        Verdict::Void(reason) => Some(void_name(reason)),
    };
    json!({
        "seq": act.seq,
        "account": act.account,
        "action": act.action.as_ref().map(action_view),
        "void": void,
    })
}

/// The team as this device sees it: who is in post, what waits for a second signature, the journal.
pub fn chain_view(chain: &Chain, me: &Bytes32) -> Value {
    let head = chain.head();
    let referents: Vec<Value> = chain
        .referents()
        .iter()
        .map(|r| {
            let devices: Vec<Value> = r
                .devices
                .iter()
                .map(|d| json!({ "id": hex(&d.id), "platform": d.platform, "mine": d.id == *me }))
                .collect();
            json!({
                "account": r.account,
                "root": r.root,
                "confirmed": r.confirmed,
                "devices": devices,
                "coopted": chain.coopted_by(&r.account),
            })
        })
        .collect();
    let proposals: Vec<Value> = chain
        .open_proposals()
        .iter()
        .map(|p| {
            json!({
                "hash": hex(&p.hash), "seq": p.seq, "proposer": p.proposer, "act": strong_view(&p.action),
            })
        })
        .collect();
    json!({
        "dispositif": hex(chain.dispositif()),
        "name": chain.name(),
        "demonstration": chain.is_demonstration(),
        "creator": chain.creator(),
        "length": head.length,
        "head": hex(&head.hash),
        "form": chain.form().map(|f| hex(f)),
        "root": chain.root_at(head.length),
        "me": {
            "device": hex(me),
            "account": chain.account_at(me, head.length),
        },
        "referents": referents,
        "proposals": proposals,
        "journal": chain.acts().iter().map(act_view).collect::<Vec<_>>(),
    })
}

/// One dossier as this referent's device reads it: the texts it opens, and the work it owes.
/// The texts of a log as a screen shows them: who wrote each, and its words when they open here.
fn texts_view(
    texts: &[Sealed],
    read: impl Fn(&Sealed) -> Result<Zeroizing<Vec<u8>>, VssError>,
) -> Vec<Value> {
    texts
        .iter()
        .map(|sealed| {
            let opened = read(sealed).ok();
            let text = opened.and_then(|bytes| String::from_utf8(bytes.to_vec()).ok());
            let account = match &sealed.author {
                Author::Depositor => None,
                Author::Referent(account) => Some(account),
            };
            json!({ "seq": sealed.seq, "account": account, "text": text, "kind": sealed.kind.name() })
        })
        .collect()
}

/// Where a dossier stands, as a screen reads it.
pub fn state_view(dossier: &Dossier) -> Value {
    let (name, account, years) = match dossier.case_state() {
        CaseState::Received => ("received", None, None),
        CaseState::Taken(by) => ("taken", Some(by), None),
        CaseState::Closed { by, years } => ("closed", Some(by), Some(*years)),
        CaseState::Withdrawn => ("withdrawn", None, None),
    };
    json!({
        "state": name,
        "by": account,
        "years": years,
        "erasePending": dossier.erase_pending(),
        "consentOpen": dossier.consent_open(),
        "life": dossier
            .life()
            .iter()
            .map(|e| json!({ "seq": e.seq, "account": e.account, "kind": e.kind, "years": e.years }))
            .collect::<Vec<_>>(),
    })
}

/// `{ device, account }` of each device, its account read at the chain's head.
fn devices_view(chain: &Chain, ids: &[Bytes32]) -> Vec<Value> {
    ids.iter()
        .map(|id| {
            let account = chain.account_at(id, chain.length());
            json!({ "device": hex(id), "account": account })
        })
        .collect()
}

pub fn dossier_view(chain: &Chain, dossier: &Dossier, keys: &VssKeys) -> Value {
    let me = keys.id();
    let account_of = |id: &Bytes32| chain.account_at(id, chain.length()).map(str::to_string);
    let texts = texts_view(dossier.texts(), |sealed| dossier.read_text(sealed, keys));
    let owed: Vec<Value> = chain
        .owed(chain.length(), dossier.excluded())
        .iter()
        .map(|r| json!({ "device": hex(&r.id), "account": account_of(&r.id) }))
        .collect();
    let admissions = devices_view(chain, &dossier.owed_admissions(chain, &me));
    json!({
        "id": hex(dossier.id()),
        "length": dossier.length(),
        "form": hex(dossier.form()),
        "excluded": dossier.excluded().accounts.iter().collect::<Vec<_>>(),
        "readers": dossier.readers().iter().map(|r| hex(r)).collect::<Vec<_>>(),
        "owed": owed,
        "admissions": admissions,
        "needsRekey": dossier.needs_rekey(chain),
        "holdsKey": dossier.holds_key(keys),
        "untoldFaults": dossier.untold_faults(keys),
        "arrivals": dossier
            .arrivals()
            .iter()
            .map(|(seq, account)| json!({ "seq": seq, "account": account }))
            .collect::<Vec<_>>(),
        "forked": !dossier.forks().is_empty(),
        "texts": texts,
        "case": state_view(dossier),
    })
}

// -------------------------------------------------------------------------------------------------
// Cooptation: what the two screens show each other.
// -------------------------------------------------------------------------------------------------

/// What a newcomer's screen shows the referent who coopts them: the account and the device card, with
/// the device's own consent inside. Scanned face to face, so the server never relays these keys.
pub fn card_bytes(
    dispositif: &DispositifId,
    account: &str,
    keys: &VssKeys,
    platform: u8,
) -> Vec<u8> {
    let mut out = Vec::new();
    put_lp(&mut out, account.as_bytes());
    out.extend_from_slice(&DeviceCard::new(dispositif, account, keys, platform).to_bytes());
    out
}

/// Reads a scanned card, and refuses one whose device did not consent to this account here.
pub fn read_card(
    dispositif: &DispositifId,
    bytes: &[u8],
) -> Result<(String, DeviceCard), VssError> {
    let mut r = Reader::new(bytes);
    let account = r.account()?;
    let card = DeviceCard::from_bytes(r.rest())?;
    if !card.consents(dispositif, &account) {
        return Err(VssError::Refused);
    }
    Ok((account, card))
}

/// The act a screen asks for, as `{ kind, ... }`, judged against `chain`. The device cards come from a
/// scan, never from the server: `card` is the base64 a newcomer's screen showed.
///
/// **A PHONE ADDED FOR SOMEBODY ELSE IS SCANNED BY BOTH SIGNERS**: approving a proposed `add-device`
/// takes the card the approver scanned, and is refused unless it shows that very device, for that very
/// account. A card is only its device's own word, so without the scan a referent could propose a phone
/// of their own under a colleague's name and have it approved on the label alone.
pub fn chain_action(chain: &Chain, request: &Value) -> Result<ChainAction, VssError> {
    let dispositif = chain.dispositif();
    let text = |name: &str| -> Result<String, VssError> {
        request
            .get(name)
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or(VssError::Malformed)
    };
    let card = |name: &str| -> Result<(String, DeviceCard), VssError> {
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(text(name)?)
            .map_err(|_| VssError::Malformed)?;
        read_card(dispositif, &bytes)
    };
    let strong = |value: &Value| -> Result<StrongAction, VssError> {
        let inner = |name: &str| -> Result<String, VssError> {
            value
                .get(name)
                .and_then(Value::as_str)
                .map(str::to_string)
                .ok_or(VssError::Malformed)
        };
        match inner("kind")?.as_str() {
            "add-device" => {
                use base64::Engine;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(inner("card")?)
                    .map_err(|_| VssError::Malformed)?;
                let (account, device) = read_card(dispositif, &bytes)?;
                Ok(StrongAction::AddDevice { account, device })
            }
            "remove-referents" => {
                let accounts = value
                    .get("accounts")
                    .and_then(Value::as_array)
                    .ok_or(VssError::Malformed)?
                    .iter()
                    .map(|a| a.as_str().map(str::to_string).ok_or(VssError::Malformed))
                    .collect::<Result<_, _>>()?;
                Ok(StrongAction::RemoveReferents { accounts })
            }
            "succeed-root" => Ok(StrongAction::SucceedRoot {
                account: inner("account")?,
            }),
            _ => Err(VssError::Malformed),
        }
    };
    Ok(match text("kind")?.as_str() {
        "add-referent" => {
            let (account, device) = card("card")?;
            ChainAction::AddReferent { account, device }
        }
        "confirm-referent" => ChainAction::ConfirmReferent {
            account: text("account")?,
        },
        "add-own-device" => ChainAction::AddOwnDevice {
            device: card("card")?.1,
        },
        // The PC's own device, admitted by wire type 12 only: the card is the one the phone scanned in the
        // PC's QR (`pairing::read_pc_offer` judged it; the Tauri command binds the act to that very card), and
        // `check_new_device` refuses a non-web card here.
        "add-own-web-device" => ChainAction::AddOwnWebDevice {
            device: card("card")?.1,
        },
        "remove-own-device" => ChainAction::RemoveOwnDevice {
            id: unhex(&text("device")?)?,
        },
        "leave" => ChainAction::Leave,
        "publish-form" => ChainAction::PublishForm {
            hash: unhex(&text("hash")?)?,
        },
        "propose" => ChainAction::Propose(strong(request.get("act").ok_or(VssError::Malformed)?)?),
        "strong" => ChainAction::Strong(strong(request.get("act").ok_or(VssError::Malformed)?)?),
        "approve" => {
            let proposal = unhex(&text("proposal")?)?;
            let open = chain
                .open_proposals()
                .into_iter()
                .find(|p| p.hash == proposal)
                .ok_or(VssError::WouldBeVoid(VoidReason::Proposal))?;
            if let StrongAction::AddDevice { account, device } = &open.action {
                let (scanned_account, scanned) = card("card")?;
                if scanned_account != *account || scanned.id != device.id {
                    log::debug!("[VSS] the phone scanned is not the phone proposed - refused");
                    return Err(VssError::Refused);
                }
            }
            ChainAction::Approve { proposal }
        }
        "withdraw-proposal" => ChainAction::WithdrawProposal {
            proposal: unhex(&text("proposal")?)?,
        },
        _ => return Err(VssError::Malformed),
    })
}

/// Which of `keys`, the Ed25519 keys the server says `device` of `account` published, signed the
/// report's claim to be theirs; None when none did. The server could publish a false key, which is
/// what a device key is worth everywhere in Canari; the key that verified is recorded in the log, so
/// a later check does not depend on the server still serving it.
pub fn identity_key<'k>(
    dossier: &Dossier,
    account: &str,
    device: &str,
    signature: &[u8],
    keys: &'k [Vec<u8>],
) -> Result<Option<&'k [u8]>, VssError> {
    let claim = dossier
        .identity_claim(account, device)
        .ok_or(VssError::Malformed)?;
    let found = keys
        .iter()
        .find(|key| verify_graine_signature(key, &claim, signature).is_ok());
    log::debug!(
        "[VSS] identity claim checked against {} keys: {}",
        keys.len(),
        if found.is_some() {
            "signed"
        } else {
            "not signed"
        }
    );
    Ok(found.map(Vec::as_slice))
}

/// What a screen asks to write in a dossier's log or its notes: `{ kind: "message", text }`,
/// `{ kind: "admit", device }`, `{ kind: "rekey" }`, `{ kind: "seal-fault", generation }`.
enum LogWrite<'a> {
    Message(&'a str),
    Admit(Bytes32),
    Rekey,
    SealFault(u32),
    /// `{ kind: "take-charge" | "reopen" | "withdraw" | "erase-request" | "erase-cancel" }`,
    /// `{ kind: "close" | "extend-retention", years }`, `{ kind: "consent", granted, text }` and
    /// `{ kind: "export-record", text }`: the life cycle, refused in a notes log.
    Life(&'a Value),
}

fn read_log_write(request: &Value) -> Result<LogWrite<'_>, VssError> {
    let field = |name: &str| request.get(name).ok_or(VssError::Malformed);
    let kind = field("kind")?.as_str().ok_or(VssError::Malformed)?;
    Ok(match kind {
        "message" => LogWrite::Message(field("text")?.as_str().ok_or(VssError::Malformed)?),
        "admit" => LogWrite::Admit(unhex(
            field("device")?.as_str().ok_or(VssError::Malformed)?,
        )?),
        "rekey" => LogWrite::Rekey,
        "seal-fault" => LogWrite::SealFault(
            field("generation")?
                .as_u64()
                .and_then(|g| u32::try_from(g).ok())
                .ok_or(VssError::Malformed)?,
        ),
        "take-charge" | "close" | "reopen" | "extend-retention" | "withdraw" | "erase-request"
        | "erase-cancel" | "consent" | "export-record" => LogWrite::Life(request),
        _ => return Err(VssError::Malformed),
    })
}

fn years_of(request: &Value) -> Result<u32, VssError> {
    request
        .get("years")
        .and_then(Value::as_u64)
        .and_then(|y| u32::try_from(y).ok())
        .ok_or(VssError::Malformed)
}

fn text_of(request: &Value) -> Result<&str, VssError> {
    request
        .get("text")
        .and_then(Value::as_str)
        .ok_or(VssError::Malformed)
}

/// Writes one life cycle entry of a dossier's MAIN log.
fn life_write(
    chain: &Chain,
    dossier: &Dossier,
    keys: &VssKeys,
    request: &Value,
) -> Result<Vec<u8>, VssError> {
    let kind = request.get("kind").and_then(Value::as_str).unwrap_or("");
    log::debug!("[VSS] life cycle write: {kind}");
    match kind {
        "take-charge" => dossier.write_take_charge(chain, keys),
        "close" => dossier.write_close(chain, keys, years_of(request)?),
        "reopen" => dossier.write_reopen(chain, keys),
        "extend-retention" => dossier.write_extend_retention(chain, keys, years_of(request)?),
        "withdraw" => dossier.write_withdraw(chain, keys),
        "erase-request" => dossier.write_erase_request(chain, keys),
        "erase-cancel" => dossier.write_erase_cancel(chain, keys),
        "consent" => {
            let granted = request
                .get("granted")
                .and_then(Value::as_bool)
                .ok_or(VssError::Malformed)?;
            dossier.write_consent(chain, keys, granted, text_of(request)?.as_bytes())
        }
        "export-record" => dossier.write_export_record(chain, keys, text_of(request)?.as_bytes()),
        _ => Err(VssError::Malformed),
    }
}

/// Writes in a dossier what a screen asks ([`LogWrite`]).
pub fn dossier_write(
    chain: &Chain,
    dossier: &Dossier,
    keys: &VssKeys,
    request: &Value,
) -> Result<Vec<u8>, VssError> {
    match read_log_write(request)? {
        LogWrite::Message(text) => dossier.write_message(chain, keys, text.as_bytes()),
        LogWrite::Admit(device) => dossier.write_admit(chain, keys, &device),
        LogWrite::Rekey => dossier.write_rekey(chain, keys),
        LogWrite::SealFault(generation) => dossier.write_seal_fault(chain, keys, generation),
        LogWrite::Life(request) => life_write(chain, dossier, keys, request),
    }
}

/// What the notes screen shows: the notes, and what this phone owes them (a new key after somebody
/// left or was excluded, the past to a newcomer, a faulty seal told).
pub fn notes_view(chain: &Chain, main: &Dossier, notes: &Notes, keys: &VssKeys) -> Value {
    json!({
        "length": notes.length(),
        "open": notes.is_open(),
        "holdsKey": notes.holds_key(keys),
        "needsRekey": notes.needs_rekey(chain, main),
        "admissions": devices_view(chain, &notes.owed_admissions(chain, main, &keys.id())),
        "untoldFaults": notes.untold_faults(keys),
        "forked": !notes.forks().is_empty(),
        "texts": texts_view(notes.texts(), |sealed| notes.read_text(sealed, keys)),
    })
}

/// Writes in a dossier's notes what a screen asks ([`LogWrite`]): the first note opens them.
pub fn notes_write(
    chain: &Chain,
    main: &Dossier,
    notes: &Notes,
    keys: &VssKeys,
    request: &Value,
) -> Result<Vec<u8>, VssError> {
    match read_log_write(request)? {
        LogWrite::Message(text) => notes.write_note(chain, main, keys, text.as_bytes()),
        LogWrite::Admit(device) => notes.write_admit(chain, main, keys, &device),
        LogWrite::Rekey => notes.write_rekey(chain, main, keys),
        LogWrite::SealFault(generation) => notes.write_seal_fault(chain, main, keys, generation),
        // The life cycle is the main log's: a notes log has none of these types.
        LogWrite::Life(_) => Err(VssError::Malformed),
    }
}
