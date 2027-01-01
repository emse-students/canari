//! The reporting scheme's depositor, for the web AND the apps: every build ships this module, so there
//! is one implementation and one binding (docs/wiki/protocols/vss-dossiers.md). A referent's keys live
//! in the phone's secure hardware and have no entry here.
//!
//! Entries cross as base64, as the API carries them; ids and hashes as lowercase hex. A refusal
//! crosses as [`VssError::code`], never as a sentence. The follow-up code and what it gives stay in
//! this module's memory and are wiped when the object is freed, except for what its getters hand out.

use std::collections::BTreeSet;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use mls_core::vss::chain::{Chain, Exclusions, Head, Pin, PLATFORM_WEB};
use mls_core::vss::dossier::{identity_bytes, Author, Dossier};
use mls_core::vss::keys::{DepositorSecrets, FollowUpCode, VssKeys};
use mls_core::vss::pairing::{self, Pairing, SECRET_BYTES};
use mls_core::vss::pcstore::{Context, PcKey, PC_PRF_INPUT};
use mls_core::vss::referent::{card_bytes, device_keys, state_view};
use mls_core::vss::{work, VssError};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use zeroize::Zeroizing;

type Bytes32 = [u8; 32];

fn refused(error: VssError) -> JsValue {
    JsValue::from_str(error.code())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex<const N: usize>(text: &str) -> Result<[u8; N], JsValue> {
    let malformed = || refused(VssError::Malformed);
    if text.len() != 2 * N || !text.is_ascii() {
        return Err(malformed());
    }
    let mut out = [0; N];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).map_err(|_| malformed())?;
    }
    Ok(out)
}

fn entries_of(entries: Vec<String>) -> Result<Vec<Vec<u8>>, JsValue> {
    entries
        .iter()
        .map(|e| STANDARD.decode(e).map_err(|_| refused(VssError::Malformed)))
        .collect()
}

fn devices_of(ids: Vec<String>) -> Result<BTreeSet<Bytes32>, JsValue> {
    ids.iter().map(|id| unhex(id)).collect()
}

fn exclusions_of(accounts: Vec<String>, kept: Vec<String>) -> Result<Exclusions, JsValue> {
    Ok(Exclusions {
        accounts: accounts.into_iter().collect(),
        kept: devices_of(kept)?,
    })
}

fn to_js(value: &Value) -> Result<JsValue, JsValue> {
    js_sys::JSON::parse(&value.to_string())
}

/// The signed list of referents, replayed and judged here: what the app trusts instead of the server.
#[wasm_bindgen]
pub struct VssReferents(Chain);

#[wasm_bindgen]
impl VssReferents {
    /// Replays the chain of `dispositif` from its first entry.
    pub fn replay(dispositif: &str, entries: Vec<String>) -> Result<VssReferents, JsValue> {
        Chain::replay(unhex(dispositif)?, &entries_of(entries)?)
            .map(Self)
            .map_err(refused)
    }

    /// Refuses a chain that is not the one this release compiles in.
    pub fn check_pin(&self, genesis: &str, length: u32, hash: &str) -> Result<(), JsValue> {
        let checkpoint = Head {
            length,
            hash: unhex(hash)?,
        };
        self.0
            .check_pin(&Pin {
                genesis: unhex(genesis)?,
                checkpoint,
            })
            .map_err(refused)
    }

    /// Refuses a list that does not go on from `held`, read earlier: a signed list only grows, so a
    /// shorter or another one hides somebody's departure or arrival.
    pub fn check_continues(&self, held: &VssReferents) -> Result<(), JsValue> {
        match self.0.contains(&held.0.head()) {
            Some(true) => Ok(()),
            Some(false) => Err(refused(VssError::BrokenChain)),
            None => Err(refused(VssError::ChainBehind)),
        }
    }

    pub fn name(&self) -> String {
        self.0.name().to_string()
    }

    /// The administrator who created the dispositif.
    pub fn creator(&self) -> String {
        self.0.creator().to_string()
    }

    /// Whether its FIRST entry says demonstration: the one case that needs no pin.
    pub fn is_demonstration(&self) -> bool {
        self.0.is_demonstration()
    }

    /// The hash of the document published last.
    pub fn form(&self) -> Option<String> {
        self.0.form().map(|hash| hex(hash))
    }

    pub fn length(&self) -> u32 {
        self.0.length()
    }

    /// Everybody in post: `[{ account, root, confirmed, devices: [{ id, platform }] }]`.
    pub fn list(&self) -> Result<JsValue, JsValue> {
        let referents: Vec<Value> = self
            .0
            .referents()
            .iter()
            .map(|r| {
                let devices: Vec<Value> = r
                    .devices
                    .iter()
                    .map(|d| json!({ "id": hex(&d.id), "platform": d.platform }))
                    .collect();
                json!({
                    "account": r.account, "root": r.root, "confirmed": r.confirmed, "devices": devices,
                })
            })
            .collect();
        to_js(&Value::Array(referents))
    }

    /// The devices a dossier with these exclusions is sealed to.
    pub fn readers(
        &self,
        excluded: Vec<String>,
        kept: Vec<String>,
    ) -> Result<Vec<String>, JsValue> {
        let excluded = exclusions_of(excluded, kept)?;
        let owed = self.0.owed(self.0.length(), &excluded);
        Ok(owed.iter().map(|r| hex(&r.id)).collect())
    }
}

/// A follow-up code and the keys it gives.
#[wasm_bindgen]
pub struct VssCode {
    code: FollowUpCode,
    secrets: DepositorSecrets,
}

#[wasm_bindgen]
impl VssCode {
    /// Draws a new code.
    pub fn generate() -> Result<VssCode, JsValue> {
        FollowUpCode::generate().and_then(Self::of).map_err(refused)
    }

    /// Reads a typed code, however it is spaced.
    pub fn parse(text: &str) -> Result<VssCode, JsValue> {
        FollowUpCode::parse(text)
            .and_then(Self::of)
            .map_err(refused)
    }

    /// The text to show, in groups. Never to send, seal or log.
    pub fn text(&self) -> String {
        self.code.to_text().to_string()
    }

    /// Names the dossier to the server.
    pub fn locator(&self) -> String {
        hex(&self.secrets.locator)
    }

    /// Proves the code to the server.
    pub fn access_token(&self) -> String {
        hex(self.secrets.access_token.as_slice())
    }

    /// What the account's device signs to put a name on this report.
    pub fn identity_bytes(
        &self,
        dispositif: &str,
        account: &str,
        device: &str,
    ) -> Result<Vec<u8>, JsValue> {
        let depositor = self.secrets.keys.id();
        Ok(identity_bytes(
            &unhex(dispositif)?,
            &depositor,
            account,
            device,
        ))
    }
}

impl VssCode {
    fn of(code: FollowUpCode) -> Result<Self, VssError> {
        let secrets = code.derive()?;
        Ok(Self { code, secrets })
    }
}

/// Seals a report: the first entry of a dossier, ready to file.
#[wasm_bindgen]
pub fn vss_open_report(
    referents: &VssReferents,
    code: &VssCode,
    form: &str,
    excluded: Vec<String>,
    kept: Vec<String>,
    report: &str,
) -> Result<String, JsValue> {
    let excluded = exclusions_of(excluded, kept)?;
    let form = unhex(form)?;
    Dossier::write_open(
        &referents.0,
        &code.secrets,
        form,
        &excluded,
        report.as_bytes(),
    )
    .map(|(_, entry)| STANDARD.encode(entry))
    .map_err(refused)
}

/// Looks for the work of a deposit over `tries` nonces from `from` (a whole number below 2^53), and
/// gives the nonce as the API wants it, or nothing: the caller goes on at `from + tries`.
#[wasm_bindgen]
pub fn vss_solve(
    challenge: &str,
    bits: u32,
    from: f64,
    tries: u32,
) -> Result<Option<String>, JsValue> {
    let challenge = STANDARD
        .decode(challenge)
        .map_err(|_| refused(VssError::Malformed))?;
    Ok(work::solve(&challenge, bits, from as u64, u64::from(tries))
        .map(|nonce| format!("{nonce:016x}")))
}

/// One's own dossier, replayed against the referents.
#[wasm_bindgen]
pub struct VssDossier(Dossier);

#[wasm_bindgen]
impl VssDossier {
    /// Replays a log, and refuses one that is not this code's: the server chose what it answered.
    pub fn replay(
        referents: &VssReferents,
        code: &VssCode,
        id: &str,
        entries: Vec<String>,
    ) -> Result<VssDossier, JsValue> {
        let dossier =
            Dossier::replay(&referents.0, unhex(id)?, &entries_of(entries)?).map_err(refused)?;
        if dossier.depositor() != Some(&code.secrets.keys.id()) {
            return Err(refused(VssError::Refused));
        }
        Ok(Self(dossier))
    }

    pub fn length(&self) -> u32 {
        self.0.length()
    }

    /// The document the report was filed under.
    pub fn form(&self) -> String {
        hex(self.0.form())
    }

    /// The accounts kept out, for ever.
    pub fn excluded(&self) -> Vec<String> {
        self.0.excluded().accounts.iter().cloned().collect()
    }

    /// The devices the dossier is owed to now, whether or not they were handed the key yet: anything
    /// written next may be sealed to all of them.
    pub fn owed(&self, referents: &VssReferents) -> Vec<String> {
        let chain = &referents.0;
        let owed = chain.owed(chain.length(), self.0.excluded());
        owed.iter().map(|r| hex(&r.id)).collect()
    }

    /// Whether this code opens the current key. A colleague may have sealed a wrong one: the depositor
    /// then makes another before writing.
    pub fn holds_key(&self, code: &VssCode) -> bool {
        self.0.holds_key(&code.secrets.keys)
    }

    /// The devices that would read on if `account` were excluded too, with `kept` trusted.
    pub fn readers_without(
        &self,
        referents: &VssReferents,
        account: &str,
        kept: Vec<String>,
    ) -> Result<Vec<String>, JsValue> {
        let mut excluded = self.0.excluded().clone();
        excluded.accounts.insert(account.to_string());
        excluded.kept.extend(devices_of(kept)?);
        let owed = referents.0.owed(referents.0.length(), &excluded);
        Ok(owed.iter().map(|r| hex(&r.id)).collect())
    }

    /// `[{ seq, account }]`: who began to read after the report was filed.
    pub fn arrivals(&self) -> Result<JsValue, JsValue> {
        let arrivals = self.0.arrivals().iter();
        let list = arrivals.map(|(seq, account)| json!({ "seq": seq, "account": account }));
        to_js(&list.collect())
    }

    /// Whether the log quotes a list of referents that is not the one held: two lists exist.
    pub fn is_forked(&self) -> bool {
        !self.0.forks().is_empty()
    }

    /// `[{ seq, account, text }]`: the report, then the messages. `account` is null for the depositor,
    /// `text` for one that does not open.
    pub fn texts(&self, code: &VssCode) -> Result<JsValue, JsValue> {
        let texts = self.0.texts().iter().map(|sealed| {
            let opened = self.0.read_text(sealed, &code.secrets.keys).ok();
            let text = opened.and_then(|bytes| String::from_utf8(bytes.to_vec()).ok());
            let account = match &sealed.author {
                Author::Depositor => None,
                Author::Referent(account) => Some(account),
            };
            json!({ "seq": sealed.seq, "account": account, "text": text, "kind": sealed.kind.name() })
        });
        to_js(&texts.collect())
    }

    /// Where the dossier stands (`{ state, by, years, erasePending, consentOpen, life }`): read from
    /// the log, never from the server.
    pub fn case_state(&self) -> Result<JsValue, JsValue> {
        to_js(&state_view(&self.0))
    }

    /// The depositor tells the referents to stop acting. The dossier stays readable.
    pub fn write_withdraw(
        &self,
        referents: &VssReferents,
        code: &VssCode,
    ) -> Result<String, JsValue> {
        encoded(self.0.write_withdraw(&referents.0, &code.secrets.keys))
    }

    /// The depositor asks for the dossier to be erased after the scheme's delay.
    pub fn write_erase_request(
        &self,
        referents: &VssReferents,
        code: &VssCode,
    ) -> Result<String, JsValue> {
        encoded(self.0.write_erase_request(&referents.0, &code.secrets.keys))
    }

    /// The depositor takes the erase back: from any device, with the code.
    pub fn write_erase_cancel(
        &self,
        referents: &VssReferents,
        code: &VssCode,
    ) -> Result<String, JsValue> {
        encoded(self.0.write_erase_cancel(&referents.0, &code.secrets.keys))
    }

    /// The depositor grants (or takes back) the right to export; `text` says to what extent.
    pub fn write_consent(
        &self,
        referents: &VssReferents,
        code: &VssCode,
        granted: bool,
        text: &str,
    ) -> Result<String, JsValue> {
        let keys = &code.secrets.keys;
        encoded(
            self.0
                .write_consent(&referents.0, keys, granted, text.as_bytes()),
        )
    }

    /// Whether somebody who left still holds the current key: a rekey goes first.
    pub fn needs_rekey(&self, referents: &VssReferents) -> bool {
        self.0.needs_rekey(&referents.0)
    }

    /// The keys sealed to this depositor that do not open and were not told of.
    pub fn untold_faults(&self, code: &VssCode) -> Vec<u32> {
        self.0.untold_faults(&code.secrets.keys)
    }

    pub fn write_message(
        &self,
        referents: &VssReferents,
        code: &VssCode,
        text: &str,
    ) -> Result<String, JsValue> {
        let keys = &code.secrets.keys;
        encoded(self.0.write_message(&referents.0, keys, text.as_bytes()))
    }

    pub fn write_rekey(&self, referents: &VssReferents, code: &VssCode) -> Result<String, JsValue> {
        encoded(self.0.write_rekey(&referents.0, &code.secrets.keys))
    }

    /// Excludes an account for ever; `kept` are devices it would block and the depositor trusts.
    pub fn write_exclude(
        &self,
        referents: &VssReferents,
        code: &VssCode,
        account: &str,
        kept: Vec<String>,
    ) -> Result<String, JsValue> {
        let kept = devices_of(kept)?;
        let keys = &code.secrets.keys;
        encoded(self.0.write_exclude(&referents.0, keys, account, &kept))
    }

    /// Replaces the code: the old one opens nothing more.
    pub fn write_rotation(
        &self,
        referents: &VssReferents,
        old: &VssCode,
        new: &VssCode,
    ) -> Result<String, JsValue> {
        encoded(
            self.0
                .write_rotation(&referents.0, &old.secrets.keys, &new.secrets),
        )
    }

    pub fn write_seal_fault(
        &self,
        referents: &VssReferents,
        code: &VssCode,
        generation: u32,
    ) -> Result<String, JsValue> {
        let keys = &code.secrets.keys;
        encoded(self.0.write_seal_fault(&referents.0, keys, generation))
    }
}

fn encoded(entry: Result<Vec<u8>, VssError>) -> Result<String, JsValue> {
    entry.map(|e| STANDARD.encode(e)).map_err(refused)
}

/// A referent's device on a PC: the keys one 32-byte secret derives, the SAME derivation the phone
/// apps run natively (`referent::device_keys`), so a secret gives the same device id and the same
/// card on every build (docs/wiki/protocols/vss-referent-pc.md, test 1).
///
/// **Nothing in the web UI reaches this yet** (slice 4 opens the route).
///
/// What is and is NOT zeroed, exactly: the secret crosses by value, so wasm-bindgen copies it from
/// the caller's `Uint8Array` into a buffer Rust owns, and that buffer is zeroed as soon as the keys
/// are derived (no 32-byte stack copy is made). The CALLER's `Uint8Array` is the caller's to
/// zero-fill. The derived keys are zeroed when the object is freed (`VssKeys` holds them in
/// zeroizing buffers). NOT guaranteed: a moved `VssKeys` may leave a transient copy in the WASM
/// stack or linear memory, which only dropping the whole module's memory clears.
#[wasm_bindgen]
pub struct VssDevice(VssKeys);

#[wasm_bindgen]
impl VssDevice {
    /// Derives the device from its 32-byte secret; any other length is refused as malformed.
    pub fn from_secret(secret: Vec<u8>) -> Result<VssDevice, JsValue> {
        log::debug!("[VSS] VssDevice::from_secret");
        let secret = Zeroizing::new(secret);
        let fixed = <&[u8; 32]>::try_from(secret.as_slice()).map_err(|_| {
            log::error!("[VSS] a device secret is not 32 bytes - refused");
            refused(VssError::Malformed)
        })?;
        device_keys(fixed).map(Self).map_err(refused)
    }

    /// The device's id (its signing public key), hex.
    pub fn id(&self) -> String {
        hex(&self.0.id())
    }

    /// The key others seal to, hex.
    pub fn sealing_public(&self) -> String {
        hex(&self.0.sealing_public())
    }

    /// The card this device shows, consenting to `account` in `dispositif` (hex):
    /// `lp(account) || device card`, as the phone's own `card_bytes` builds it. The platform is
    /// always `web`, fixed here: the browser path can never label a phone card.
    pub fn card(&self, dispositif: &str, account: &str) -> Result<Vec<u8>, JsValue> {
        log::debug!("[VSS] VssDevice::card");
        Ok(card_bytes(
            &unhex(dispositif)?,
            account,
            &self.0,
            PLATFORM_WEB,
        ))
    }
}

/// The input the browser hands the authenticator's PRF extension for the wrap: ONE copy, the core's.
#[wasm_bindgen]
pub fn vss_pc_prf_input() -> Vec<u8> {
    PC_PRF_INPUT.to_vec()
}

/// A PC's device secret while its space is open (docs/wiki/protocols/vss-referent-pc.md, "The device
/// key on a PC"). The secret is drawn, wrapped, opened and used INSIDE the core: JavaScript only ever
/// holds the PRF output it passes in (and zero-fills at once), the wrapped blob it stores, and keys
/// derived on demand. [`VssPcKey::close`] zeroes the secret; every later call is refused as `closed`.
///
/// What is and is NOT zeroed, as for [`VssDevice`]: the PRF output and the context cross by value into
/// buffers Rust owns and zeroes; the CALLER zero-fills its own arrays. A `VssDevice` made by
/// [`VssPcKey::device`] is an independent copy of the derived keys: the caller frees it with the space.
#[wasm_bindgen]
pub struct VssPcKey(PcKey);

#[wasm_bindgen]
impl VssPcKey {
    /// A new device secret, wrapped under `prf` (the 32 bytes the passkey computed) and bound to
    /// the passkey's `credential` id and the `account`.
    pub fn create(prf: Vec<u8>, credential: Vec<u8>, account: &str) -> Result<VssPcKey, JsValue> {
        let prf = Zeroizing::new(prf);
        let context = Context {
            credential: &credential,
            account,
        };
        PcKey::create(&prf, &context).map(Self).map_err(refused)
    }

    /// Opens a stored blob. `refused` when the passkey, the context or a byte is not the one it was
    /// wrapped with.
    pub fn open(
        prf: Vec<u8>,
        credential: Vec<u8>,
        account: &str,
        blob: Vec<u8>,
    ) -> Result<VssPcKey, JsValue> {
        let prf = Zeroizing::new(prf);
        let context = Context {
            credential: &credential,
            account,
        };
        PcKey::open(&prf, &context, &blob)
            .map(Self)
            .map_err(refused)
    }

    /// The wrapped secret, to store: noise without the authenticator.
    pub fn blob(&self) -> Vec<u8> {
        self.0.blob().to_vec()
    }

    pub fn is_open(&self) -> bool {
        self.0.is_open()
    }

    /// The device this secret is, or the text `closed`.
    pub fn device(&self) -> Result<VssDevice, JsValue> {
        match self.0.keys() {
            Some(keys) => keys.map(VssDevice).map_err(refused),
            None => Err(JsValue::from_str("closed")),
        }
    }

    /// Zeroes the secret. Idempotent.
    pub fn close(&mut self) {
        self.0.close();
    }
}

fn pair_secret(secret: Vec<u8>) -> Result<Zeroizing<[u8; SECRET_BYTES]>, JsValue> {
    let secret = Zeroizing::new(secret);
    let fixed = <&[u8; SECRET_BYTES]>::try_from(secret.as_slice()).map_err(|_| {
        log::error!("[VSS] a pairing secret is not {SECRET_BYTES} bytes - refused");
        refused(VssError::Malformed)
    })?;
    Ok(Zeroizing::new(*fixed))
}

/// Draws the pairing secret `s` (16 bytes) the PC shows only in its QR. `s` LIVES THROUGH THE WHOLE POLL (the
/// anchor opens under it): the caller zero-fills its array when the pairing ends, whatever the outcome. The
/// core's own array is zeroed at once; the `Vec` that crosses to JavaScript is a plain copy whose transient
/// image in the WASM memory only the module's memory dropping clears (as for [`VssDevice`]).
#[wasm_bindgen]
pub fn vss_pair_new_secret() -> Result<Vec<u8>, JsValue> {
    log::debug!("[VSS] vss_pair_new_secret");
    pairing::new_secret().map(|s| s.to_vec()).map_err(refused)
}

/// The mailbox address of `s`, hex: the only thing of the pairing the server sees.
#[wasm_bindgen]
pub fn vss_pair_address(secret: Vec<u8>) -> Result<String, JsValue> {
    log::debug!("[VSS] vss_pair_address");
    let s = pair_secret(secret)?;
    pairing::address(&s).map(|a| hex(&a)).map_err(refused)
}

/// The text of the PC's QR: its card (`VssDevice::card`) and `s`.
#[wasm_bindgen]
pub fn vss_pair_qr(dispositif: &str, card: Vec<u8>, secret: Vec<u8>) -> Result<String, JsValue> {
    log::debug!("[VSS] vss_pair_qr");
    let s = pair_secret(secret)?;
    Ok(pairing::pc_qr_text(&unhex(dispositif)?, &card, &s))
}

/// The PC's decision on what its mailbox served: the longest head (`{ length, hash }`) of the messages
/// that open under `s` for this place AND that the served `entries` hold with this PC admitted. `refused`
/// when none does, and the PC then keeps nothing.
#[wasm_bindgen]
pub fn vss_pair_choose_anchor(
    secret: Vec<u8>,
    dispositif: &str,
    pc: &str,
    account: &str,
    entries: Vec<String>,
    messages: Vec<String>,
) -> Result<JsValue, JsValue> {
    log::debug!("[VSS] vss_pair_choose_anchor");
    let s = pair_secret(secret)?;
    let dispositif = unhex(dispositif)?;
    let pc = unhex(pc)?;
    let head = pairing::choose_anchor(
        &s,
        &Pairing {
            dispositif: &dispositif,
            pc: &pc,
            account,
        },
        &entries_of(entries)?,
        &entries_of(messages)?,
    )
    .map_err(refused)?;
    to_js(&json!({ "length": head.length, "hash": hex(&head.hash) }))
}
