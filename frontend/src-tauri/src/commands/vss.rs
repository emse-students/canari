//! The referents' VSS space, native side: the device's keys and the logs it remembers.
//!
//! **THE KEYS NEVER REACH THE WEBVIEW.** A referent device is ONE random 32-byte secret in the phone's
//! keystore (`vss_referent_<account>`), read behind the biometric sheet at EVERY entry into the space
//! ([`vss_referent_unlock`]) and held in this process until the space is left ([`vss_referent_lock`]).
//! The WebView sends the entries the server served and receives views (`mls_core::vss::referent`); it
//! asks for an act and receives the signed entry to send. The rules are `mls_core::vss`; the design is
//! `docs/wiki/protocols/vss-dossiers.md`.
//!
//! **PHONES ONLY.** The web app's code is served by the server this design distrusts, so the space
//! never opens there; a desktop build opens it only when compiled for debugging, so a release
//! never mints a referent key outside a phone. The card's platform byte shows it to every referent.
//!
//! **A LOG IS NEVER TAKEN SHORTER OR DIFFERENT THAN THE ONE HELD** (`vss/<account>/` in the app data
//! directory): a server restored from a backup is handed the missing entries back, and one that
//! diverges is refused. **NO CHAIN IS KEPT ON THE SERVER'S WORD ALONE**: the first one this phone
//! remembers must contain a head it learned elsewhere - scanned from the referent who coopted it
//! ([`vss_referent_expect`]), or the genesis it signed itself - and a head recorded later is checked
//! at every sync until a chain holding it is kept.
//!
//! **EVERY COMMAND BUT `lock` RUNS OFF THE MAIN THREAD** ([`blocking`]): replaying and opening a long
//! dossier on a slow phone must never freeze the interface.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use mls_core::keystore::{DeviceKeyRead, DeviceKeyStore};
use mls_core::vss::chain::{Chain, DispositifId};
use mls_core::vss::codec::{is_canonical_account, Bytes32};
use mls_core::vss::dossier::Dossier;
use mls_core::vss::keys::{random, Secret32, VssKeys};
use mls_core::vss::notes::Notes;
use mls_core::vss::referent::{self, Reconciled};
use mls_core::vss::VssError;
use serde_json::{json, Value};

use crate::commands::at_rest_key::EntryReadError;
use crate::keystore_bridge::PluginDeviceKeyStore;

/// The unlocked device, while the space is open. `None` once it is left.
struct Session {
    account: String,
    keys: VssKeys,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

/// Held through one unlock: two at once (a double tap) would both find no device and both mint, the
/// second key overwriting the first behind the device file the first wrote.
static UNLOCKING: Mutex<()> = Mutex::new(());

/// The platform byte this build writes in a card.
#[cfg(target_os = "android")]
const PLATFORM: u8 = mls_core::vss::chain::PLATFORM_ANDROID;
#[cfg(target_os = "ios")]
const PLATFORM: u8 = mls_core::vss::chain::PLATFORM_IOS;
/// A debug desktop build: shown to every referent as no phone at all.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const PLATFORM: u8 = 0;

/// Whether this build may hold a referent key: a phone, or a desktop build made for debugging.
fn may_hold_keys() -> bool {
    cfg!(any(target_os = "android", target_os = "ios")) || cfg!(debug_assertions)
}

fn code(error: VssError) -> String {
    error.code().to_string()
}

fn alias(account: &str) -> String {
    format!("vss_referent_{account}")
}

/// The directory of one account's VSS memory. The account is checked first: it names a path.
fn account_dir(data_dir: &Path, account: &str) -> Result<PathBuf, String> {
    let safe = is_canonical_account(account)
        && account
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !safe {
        return Err(code(VssError::Malformed));
    }
    Ok(data_dir.join("vss").join(account))
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    tauri::Manager::path(app)
        .app_data_dir()
        .map_err(|e| format!("app data dir: {e}"))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Writes through a temporary file, flushed to the disk, renamed over the old one, and the directory
/// flushed after it: neither a crash nor a power cut leaves half a log, or an empty one that would
/// read as a first visit.
fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let parent = path
        .parent()
        .ok_or_else(|| "vss path has no directory".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| format!("vss dir: {e}"))?;
    let tmp = path.with_extension("tmp");
    let mut file = std::fs::File::create(&tmp).map_err(|e| format!("vss write: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("vss write: {e}"))?;
    file.sync_all().map_err(|e| format!("vss flush: {e}"))?;
    drop(file);
    std::fs::rename(&tmp, path).map_err(|e| format!("vss rename: {e}"))?;
    sync_dir(parent)
}

/// Flushes a directory's entries, so a rename survives a power cut. Windows offers no such handle; a
/// debug desktop build is the only one there.
#[cfg(unix)]
fn sync_dir(dir: &Path) -> Result<(), String> {
    std::fs::File::open(dir)
        .and_then(|d| d.sync_all())
        .map_err(|e| format!("vss dir flush: {e}"))
}

#[cfg(not(unix))]
fn sync_dir(_dir: &Path) -> Result<(), String> {
    Ok(())
}

/// Runs a command's work on the blocking pool, never on the main thread.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

/// What the keystore says of this phone's referent key, read behind the biometric sheet.
enum KeyRead {
    Found(Secret32),
    Dismissed,
    /// PROVEN gone: the keystore answered that it holds no such key. Only this offers a wipe.
    Gone,
    /// The keystore could not be read (a lockout, a locked keychain, a revoked enrolment): the key
    /// may well be there, and nothing may be destroyed on this answer.
    Unreadable,
}

/// Reads the key with the sheet; a refusal is then told apart by an unattended probe, the only read
/// that answers "absent" for absent alone (`keystore_bridge::unattended_read_outcome`).
fn read_key(store: &PluginDeviceKeyStore<tauri::Wry>, alias: &str) -> KeyRead {
    match store.read_device_key(alias) {
        DeviceKeyRead::Found(secret) => KeyRead::Found(Secret32::new(secret)),
        DeviceKeyRead::PromptDismissed => KeyRead::Dismissed,
        DeviceKeyRead::Absent => match store.read_unattended(alias) {
            Ok(None) | Err(EntryReadError::NotWrapped) => KeyRead::Gone,
            Ok(Some(_)) | Err(EntryReadError::Failed(_)) => {
                log::warn!("[VSS] the referent key is held and could not be read with the sheet");
                KeyRead::Unreadable
            }
        },
    }
}

fn read_file(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("vss read: {e}")),
    }
}

fn decode_entries(entries: &[String]) -> Result<Vec<Vec<u8>>, String> {
    entries
        .iter()
        .map(|e| STANDARD.decode(e).map_err(|_| code(VssError::Malformed)))
        .collect()
}

/// One remembered log: the held entries, merged with what the server served, written back.
fn remember(path: &Path, served: &[Vec<u8>]) -> Result<Reconciled, String> {
    let held = match read_file(path)? {
        Some(bytes) => referent::unpack(&bytes).map_err(code)?,
        None => Vec::new(),
    };
    let merged = referent::reconcile(&held, served).map_err(code)?;
    if merged.entries.len() > held.len() {
        write_file(path, &referent::pack(&merged.entries))?;
    }
    Ok(merged)
}

fn held(path: &Path) -> Result<Vec<Vec<u8>>, String> {
    match read_file(path)? {
        Some(bytes) => referent::unpack(&bytes).map_err(code),
        None => Ok(Vec::new()),
    }
}

/// The files of one account's memory.
struct Memory {
    dir: PathBuf,
}

impl Memory {
    fn device(&self) -> PathBuf {
        self.dir.join("device.txt")
    }
    fn chain(&self, dispositif: &DispositifId) -> PathBuf {
        self.dir.join(format!("chain-{}.bin", hex(dispositif)))
    }
    fn expected(&self, dispositif: &DispositifId) -> PathBuf {
        self.dir.join(format!("expect-{}.txt", hex(dispositif)))
    }
    fn dossier(&self, id: &Bytes32) -> PathBuf {
        self.dir.join(format!("dossier-{}.bin", hex(id)))
    }
    fn notes(&self, id: &Bytes32) -> PathBuf {
        self.dir.join(format!("notes-{}.bin", hex(id)))
    }
}

/// The chain held for `dispositif`, replayed.
fn held_chain(memory: &Memory, dispositif: DispositifId) -> Result<Chain, String> {
    let entries = held(&memory.chain(&dispositif))?;
    if entries.is_empty() {
        return Err(code(VssError::ChainBehind));
    }
    Chain::replay(dispositif, &entries).map_err(code)
}

/// Runs `f` with the unlocked device, or answers `locked`.
fn with_session<T>(f: impl FnOnce(&Session) -> Result<T, String>) -> Result<T, String> {
    let guard = SESSION
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match guard.as_ref() {
        Some(session) => f(session),
        None => Err("locked".to_string()),
    }
}

fn memory_of(app: &tauri::AppHandle, account: &str) -> Result<Memory, String> {
    Ok(Memory {
        dir: account_dir(&data_dir(app)?, account)?,
    })
}

/// Opens the space: reads the device's secret behind the biometric sheet, or mints it on the first
/// visit. `{ device, created }`. The key read back must be the device this phone recorded: another
/// key under the alias is `device-mismatch`, never a new device minted over it.
#[tauri::command]
pub(crate) async fn vss_referent_unlock(
    app: tauri::AppHandle,
    account: String,
    prompt: Option<tauri_plugin_keystore::BiometricPromptText>,
) -> Result<Value, String> {
    log::debug!("[VSS] vss_referent_unlock");
    if !may_hold_keys() {
        return Err("phone-only".to_string());
    }
    blocking(move || {
        let _one = UNLOCKING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let memory = memory_of(&app, &account)?;
        let store = PluginDeviceKeyStore::new(app.clone()).with_prompt(prompt.unwrap_or_default());
        let name = alias(&account);
        let recorded = read_file(&memory.device())?.and_then(|b| String::from_utf8(b).ok());
        let (keys, created) = match recorded {
            // No device recorded here. The keystore may still hold one (an iOS keychain outlives a
            // reinstall): it is ADOPTED, never overwritten - a colleague's handover may be sealed to it.
            None => match store.read_unattended(&name) {
                Ok(Some(_)) => match read_key(&store, &name) {
                    KeyRead::Found(secret) => {
                        let keys = referent::device_keys(&secret).map_err(code)?;
                        write_file(&memory.device(), hex(&keys.id()).as_bytes())?;
                        log::info!("[VSS] the referent device left in the keystore was adopted");
                        (keys, false)
                    }
                    KeyRead::Dismissed => return Err("dismissed".to_string()),
                    KeyRead::Gone | KeyRead::Unreadable => {
                        return Err("keystore-unreadable".to_string())
                    }
                },
                Ok(None) | Err(EntryReadError::NotWrapped) => {
                    let secret = Secret32::new(random::<32>().map_err(code)?);
                    store
                        .store_guarded(&secret, &name)
                        .map_err(|e| format!("keystore: {e}"))?;
                    let keys = referent::device_keys(&secret).map_err(code)?;
                    write_file(&memory.device(), hex(&keys.id()).as_bytes())?;
                    log::info!("[VSS] a referent device was minted on this phone");
                    (keys, true)
                }
                Err(EntryReadError::Failed(_)) => return Err("keystore-unreadable".to_string()),
            },
            Some(device) => match read_key(&store, &name) {
                KeyRead::Found(secret) => {
                    let keys = referent::device_keys(&secret).map_err(code)?;
                    if hex(&keys.id()) != device {
                        log::error!(
                            "[VSS] the keystore holds another device than the one recorded"
                        );
                        return Err("device-mismatch".to_string());
                    }
                    (keys, false)
                }
                KeyRead::Dismissed => return Err("dismissed".to_string()),
                KeyRead::Gone => {
                    log::error!("[VSS] the recorded referent device has no key in the keystore");
                    return Err("key-absent".to_string());
                }
                KeyRead::Unreadable => return Err("keystore-unreadable".to_string()),
            },
        };
        let device = hex(&keys.id());
        *SESSION
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Session { account, keys });
        Ok(json!({ "device": device, "created": created }))
    })
    .await
}

/// Leaves the space: the keys are dropped (and zeroed) from this process.
#[tauri::command]
pub(crate) fn vss_referent_lock() {
    log::debug!("[VSS] vss_referent_lock");
    SESSION
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
}

/// What this device's screen shows the referent who adds it: base64 of the account and the card.
#[tauri::command]
pub(crate) async fn vss_referent_card(dispositif: String) -> Result<String, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_card");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        with_session(|s| {
            Ok(STANDARD.encode(referent::card_bytes(
                &dispositif,
                &s.account,
                &s.keys,
                PLATFORM,
            )))
        })
    })
    .await
}

/// Reads a scanned card before anything is signed: `{ account, device, platform }`.
#[tauri::command]
pub(crate) async fn vss_referent_read_card(
    dispositif: String,
    card: String,
) -> Result<Value, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_read_card");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let bytes = STANDARD
            .decode(card)
            .map_err(|_| code(VssError::Malformed))?;
        let (account, card) = referent::read_card(&dispositif, &bytes).map_err(code)?;
        Ok(json!({ "account": account, "device": hex(&card.id), "platform": card.platform }))
    })
    .await
}

/// Records the chain head scanned from the referent who coopted this device: the first chain this
/// phone accepts must contain it.
#[tauri::command]
pub(crate) async fn vss_referent_expect(
    app: tauri::AppHandle,
    dispositif: String,
    length: u32,
    hash: String,
) -> Result<(), String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_expect");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        referent::unhex::<32>(&hash).map_err(code)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            write_file(
                &memory.expected(&dispositif),
                format!("{length}:{hash}").as_bytes(),
            )
        })
    })
    .await
}

/// The root's first entry, opening a scheme an administrator created for them. Its hash is recorded
/// as the head the first chain must contain, as a newcomer records the one they scanned: the root's
/// first visit is not on the server's word either.
#[tauri::command]
pub(crate) async fn vss_referent_genesis(
    app: tauri::AppHandle,
    dispositif: String,
    name: String,
    demonstration: bool,
    creator: String,
) -> Result<String, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_genesis");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        with_session(|s| {
            let entry = Chain::write_genesis(
                dispositif,
                &name,
                demonstration,
                &creator,
                &s.account,
                &s.keys,
                PLATFORM,
            )
            .map_err(code)?;
            let memory = memory_of(&app, &s.account)?;
            if held(&memory.chain(&dispositif))?.is_empty() {
                let hash = mls_core::vss::codec::sha256(&entry);
                write_file(
                    &memory.expected(&dispositif),
                    format!("1:{}", hex(&hash)).as_bytes(),
                )?;
            }
            Ok(STANDARD.encode(entry))
        })
    })
    .await
}

/// The chain the server served, set against the one held: `{ view, giveBack }`.
#[tauri::command]
pub(crate) async fn vss_referent_chain(
    app: tauri::AppHandle,
    dispositif: String,
    entries: Vec<String>,
) -> Result<Value, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_chain");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let served = decode_entries(&entries)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let path = memory.chain(&dispositif);
            // Replayed and anchored BEFORE it is remembered: a chain that does not replay, or that holds
            // no head this phone learned elsewhere, is never kept.
            let held_entries = held(&path)?;
            let candidate = referent::reconcile(&held_entries, &served).map_err(code)?;
            let chain = Chain::replay(dispositif, &candidate.entries).map_err(code)?;
            let expected = expected_head(&memory, &dispositif)?;
            anchored(held_entries.is_empty(), expected.as_ref(), &chain)?;
            let merged = remember(&path, &served)?;
            if expected.is_some() {
                if let Err(e) = std::fs::remove_file(memory.expected(&dispositif)) {
                    log::warn!("[VSS] the head checked could not be forgotten: {e}");
                }
            }
            Ok(json!({
                "view": referent::chain_view(&chain, &s.keys.id()),
                "giveBack": merged.give_back.iter().map(|e| STANDARD.encode(e)).collect::<Vec<_>>(),
            }))
        })
    })
    .await
}

/// Whether a chain may be kept: it holds the head learned outside the server when one waits, and a
/// first chain is never kept without one.
fn anchored(
    first: bool,
    expected: Option<&mls_core::vss::chain::Head>,
    chain: &Chain,
) -> Result<(), String> {
    match expected {
        Some(head) if chain.contains(head) != Some(true) => {
            log::error!("[VSS] the chain served is not the one scanned face to face - refused");
            Err("not-the-scanned-chain".to_string())
        }
        None if first => {
            log::debug!("[VSS] no head anchors this chain yet - nothing kept");
            Err("not-anchored".to_string())
        }
        _ => Ok(()),
    }
}

/// The head this phone learned outside the server (scanned, or its own genesis), still unchecked.
fn expected_head(
    memory: &Memory,
    dispositif: &DispositifId,
) -> Result<Option<mls_core::vss::chain::Head>, String> {
    let Some(bytes) = read_file(&memory.expected(dispositif))? else {
        return Ok(None);
    };
    let text = String::from_utf8(bytes).map_err(|_| code(VssError::Malformed))?;
    let (length, hash) = text.split_once(':').ok_or(code(VssError::Malformed))?;
    Ok(Some(mls_core::vss::chain::Head {
        length: length.parse().map_err(|_| code(VssError::Malformed))?,
        hash: referent::unhex(hash).map_err(code)?,
    }))
}

/// An act on the team, judged on the chain held: the entry to send, or why it would be void.
#[tauri::command]
pub(crate) async fn vss_referent_chain_write(
    app: tauri::AppHandle,
    dispositif: String,
    action: Value,
) -> Result<String, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_chain_write");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let chain = held_chain(&memory, dispositif)?;
            let action = referent::chain_action(&chain, &action).map_err(code)?;
            chain
                .write(&s.keys, &action)
                .map(|e| STANDARD.encode(e))
                .map_err(code)
        })
    })
    .await
}

/// The chain and the main log held for a dossier, replayed: what its notes are judged against. A
/// main log never read here is `chain-behind`: the dossier is read before its notes.
fn held_main(
    memory: &Memory,
    dispositif: DispositifId,
    id: &Bytes32,
) -> Result<(Chain, Dossier), String> {
    let chain = held_chain(memory, dispositif)?;
    let entries = held(&memory.dossier(id))?;
    if entries.is_empty() {
        return Err(code(VssError::ChainBehind));
    }
    let main = Dossier::replay(&chain, *id, &entries).map_err(code)?;
    Ok((chain, main))
}

/// A dossier's notes as served, set against the ones held, read with this device's keys:
/// `{ view, giveBack }`. The dossier's log is read first: notes quoting a longer one are
/// `chain-behind`.
#[tauri::command]
pub(crate) async fn vss_referent_notes(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    entries: Vec<String>,
) -> Result<Value, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_notes");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let id = referent::unhex::<32>(&dossier).map_err(code)?;
        let served = decode_entries(&entries)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let (chain, main) = held_main(&memory, dispositif, &id)?;
            let path = memory.notes(&id);
            let candidate = referent::reconcile(&held(&path)?, &served).map_err(code)?;
            let replayed = Notes::replay(&chain, &main, &candidate.entries).map_err(code)?;
            let merged = remember(&path, &served)?;
            Ok(json!({
                "view": referent::notes_view(&chain, &main, &replayed, &s.keys),
                "giveBack": merged.give_back.iter().map(|e| STANDARD.encode(e)).collect::<Vec<_>>(),
            }))
        })
    })
    .await
}

/// Writes in a dossier's notes, judged on the logs held: the entry to send, or why it would be void.
#[tauri::command]
pub(crate) async fn vss_referent_notes_write(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    action: Value,
) -> Result<String, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_notes_write");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let id = referent::unhex::<32>(&dossier).map_err(code)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let (chain, main) = held_main(&memory, dispositif, &id)?;
            let notes = Notes::replay(&chain, &main, &held(&memory.notes(&id))?).map_err(code)?;
            referent::notes_write(&chain, &main, &notes, &s.keys, &action)
                .map(|e| STANDARD.encode(e))
                .map_err(code)
        })
    })
    .await
}

/// One dossier's log as served, set against the one held, read with this device's keys:
/// `{ view, giveBack }`. The chain is synced first: a log quoting a longer one is `chain-behind`.
#[tauri::command]
pub(crate) async fn vss_referent_dossier(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    entries: Vec<String>,
) -> Result<Value, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_dossier");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let id = referent::unhex::<32>(&dossier).map_err(code)?;
        let served = decode_entries(&entries)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let chain = held_chain(&memory, dispositif)?;
            let path = memory.dossier(&id);
            let candidate = referent::reconcile(&held(&path)?, &served).map_err(code)?;
            let replayed = Dossier::replay(&chain, id, &candidate.entries).map_err(code)?;
            let merged = remember(&path, &served)?;
            Ok(json!({
                "view": referent::dossier_view(&chain, &replayed, &s.keys),
                "giveBack": merged.give_back.iter().map(|e| STANDARD.encode(e)).collect::<Vec<_>>(),
            }))
        })
    })
    .await
}

/// Which of `keys` (base64, the keys the server lists for `device` of `account`) signed the report's
/// claim to be theirs, as base64; null when none did. Judged on the log held.
#[tauri::command]
pub(crate) async fn vss_referent_identity(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    account: String,
    device: String,
    signature: String,
    keys: Vec<String>,
) -> Result<Option<String>, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_identity");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let id = referent::unhex::<32>(&dossier).map_err(code)?;
        let signature = STANDARD
            .decode(&signature)
            .map_err(|_| code(VssError::Malformed))?;
        let keys = decode_entries(&keys)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let chain = held_chain(&memory, dispositif)?;
            let replayed =
                Dossier::replay(&chain, id, &held(&memory.dossier(&id))?).map_err(code)?;
            referent::identity_key(&replayed, &account, &device, &signature, &keys)
                .map(|found| found.map(|key| STANDARD.encode(key)))
                .map_err(code)
        })
    })
    .await
}

/// Writes in a dossier, judged on the logs held: the entry to send, or why it would be void.
#[tauri::command]
pub(crate) async fn vss_referent_dossier_write(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    action: Value,
) -> Result<String, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_dossier_write");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let id = referent::unhex::<32>(&dossier).map_err(code)?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let chain = held_chain(&memory, dispositif)?;
            let replayed =
                Dossier::replay(&chain, id, &held(&memory.dossier(&id))?).map_err(code)?;
            referent::dossier_write(&chain, &replayed, &s.keys, &action)
                .map(|e| STANDARD.encode(e))
                .map_err(code)
        })
    })
    .await
}

/// Wipes this phone's VSS data for `account`: the key, then the memory. Run when the role ends, and
/// by the referent who asks. What was read cannot be taken back; what remains here can.
#[tauri::command]
pub(crate) async fn vss_referent_forget(
    app: tauri::AppHandle,
    account: String,
) -> Result<(), String> {
    log::debug!("[VSS] vss_referent_forget");
    blocking(move || {
        let memory = memory_of(&app, &account)?;
        {
            let mut guard = SESSION
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if guard.as_ref().is_some_and(|s| s.account == account) {
                guard.take();
            }
        }
        if read_file(&memory.device())?.is_some() {
            PluginDeviceKeyStore::new(app.clone())
                .delete_guarded(&alias(&account))
                .map_err(|e| format!("keystore: {e}"))?;
        }
        match std::fs::remove_dir_all(&memory.dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("vss wipe: {e}")),
        }
        log::info!("[VSS] this phone's referent data was wiped");
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-vss-{}", hex(&random::<8>().unwrap())));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn an_account_that_is_no_file_name_is_refused() {
        let dir = temp();
        assert!(account_dir(&dir, "abc123").is_ok());
        assert!(account_dir(&dir, "../etc").is_err());
        assert!(account_dir(&dir, "a/b").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn no_chain_is_kept_on_the_servers_word_alone() {
        let dispositif = [7u8; 16];
        let keys = referent::device_keys(&[1u8; 32]).unwrap();
        let genesis =
            Chain::write_genesis(dispositif, "Test", true, "admin", "root", &keys, 1).unwrap();
        let chain = Chain::replay(dispositif, &[genesis]).unwrap();
        let head = chain.head();
        let forged = mls_core::vss::chain::Head {
            length: 1,
            hash: [9u8; 32],
        };
        assert_eq!(anchored(true, None, &chain).unwrap_err(), "not-anchored");
        assert!(anchored(true, Some(&head), &chain).is_ok());
        assert_eq!(
            anchored(true, Some(&forged), &chain).unwrap_err(),
            "not-the-scanned-chain"
        );
        // A head scanned after the first visit is still checked.
        assert_eq!(
            anchored(false, Some(&forged), &chain).unwrap_err(),
            "not-the-scanned-chain"
        );
        assert!(anchored(false, None, &chain).is_ok());
    }

    #[test]
    fn a_remembered_log_survives_a_server_that_lost_its_tail() {
        let dir = temp();
        let path = dir.join("log.bin");
        let (a, b) = (vec![1u8, 2], vec![3u8]);
        assert!(remember(&path, &[a.clone(), b.clone()])
            .unwrap()
            .give_back
            .is_empty());
        let restored = remember(&path, std::slice::from_ref(&a)).unwrap();
        assert_eq!(restored.give_back, vec![b.clone()]);
        assert_eq!(held(&path).unwrap(), vec![a.clone(), b]);
        assert_eq!(remember(&path, &[vec![9u8]]).unwrap_err(), "diverged");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
