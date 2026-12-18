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
//! diverges is refused. A newcomer's first chain must contain the head they scanned from the referent
//! who coopted them ([`vss_referent_expect`]), so their first visit is never on the server's word.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use mls_core::keystore::{DeviceKeyRead, DeviceKeyStore};
use mls_core::vss::chain::{Chain, DispositifId};
use mls_core::vss::codec::{is_canonical_account, Bytes32};
use mls_core::vss::dossier::Dossier;
use mls_core::vss::keys::{random, Secret32, VssKeys};
use mls_core::vss::referent::{self, Reconciled};
use mls_core::vss::VssError;
use serde_json::{json, Value};

use crate::keystore_bridge::PluginDeviceKeyStore;

/// The unlocked device, while the space is open. `None` once it is left.
struct Session {
    account: String,
    keys: VssKeys,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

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

/// Writes through a temporary file renamed over the old one: a crash never leaves half a log.
fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("vss dir: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| format!("vss write: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("vss rename: {e}"))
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
    tauri::async_runtime::spawn_blocking(move || {
        let memory = memory_of(&app, &account)?;
        let store = PluginDeviceKeyStore::new(app.clone()).with_prompt(prompt.unwrap_or_default());
        let recorded = read_file(&memory.device())?.and_then(|b| String::from_utf8(b).ok());
        let (keys, created) = match recorded {
            None => {
                let secret = Secret32::new(random::<32>().map_err(code)?);
                store
                    .store_guarded(&secret, &alias(&account))
                    .map_err(|e| format!("keystore: {e}"))?;
                let keys = referent::device_keys(&secret).map_err(code)?;
                write_file(&memory.device(), hex(&keys.id()).as_bytes())?;
                log::info!("[VSS] a referent device was minted on this phone");
                (keys, true)
            }
            Some(device) => match store.read_device_key(&alias(&account)) {
                DeviceKeyRead::Found(secret) => {
                    let secret = Secret32::new(secret);
                    let keys = referent::device_keys(&secret).map_err(code)?;
                    if hex(&keys.id()) != device {
                        log::error!(
                            "[VSS] the keystore holds another device than the one recorded"
                        );
                        return Err("device-mismatch".to_string());
                    }
                    (keys, false)
                }
                DeviceKeyRead::PromptDismissed => return Err("dismissed".to_string()),
                DeviceKeyRead::Absent => {
                    log::error!("[VSS] the recorded referent device has no key in the keystore");
                    return Err("key-absent".to_string());
                }
            },
        };
        let device = hex(&keys.id());
        *SESSION
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Session { account, keys });
        Ok(json!({ "device": device, "created": created }))
    })
    .await
    .map_err(|e| e.to_string())?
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
pub(crate) fn vss_referent_card(dispositif: String) -> Result<String, String> {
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
}

/// Reads a scanned card before anything is signed: `{ account, device, platform }`.
#[tauri::command]
pub(crate) fn vss_referent_read_card(dispositif: String, card: String) -> Result<Value, String> {
    log::debug!("[VSS] vss_referent_read_card");
    let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
    let bytes = STANDARD
        .decode(card)
        .map_err(|_| code(VssError::Malformed))?;
    let (account, card) = referent::read_card(&dispositif, &bytes).map_err(code)?;
    Ok(json!({ "account": account, "device": hex(&card.id), "platform": card.platform }))
}

/// Records the chain head scanned from the referent who coopted this device: the first chain this
/// phone accepts must contain it.
#[tauri::command]
pub(crate) fn vss_referent_expect(
    app: tauri::AppHandle,
    dispositif: String,
    length: u32,
    hash: String,
) -> Result<(), String> {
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
}

/// The root's first entry, opening a scheme an administrator created for them. Its hash is recorded
/// as the head the first chain must contain, as a newcomer records the one they scanned: the root's
/// first visit is not on the server's word either.
#[tauri::command]
pub(crate) fn vss_referent_genesis(
    app: tauri::AppHandle,
    dispositif: String,
    name: String,
    demonstration: bool,
    creator: String,
) -> Result<String, String> {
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
}

/// The chain the server served, set against the one held: `{ view, giveBack }`.
#[tauri::command]
pub(crate) fn vss_referent_chain(
    app: tauri::AppHandle,
    dispositif: String,
    entries: Vec<String>,
) -> Result<Value, String> {
    log::debug!("[VSS] vss_referent_chain");
    let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
    let served = decode_entries(&entries)?;
    with_session(|s| {
        let memory = memory_of(&app, &s.account)?;
        let path = memory.chain(&dispositif);
        // Replayed BEFORE it is remembered: a chain that does not replay is never kept.
        let first_visit = held(&path)?.is_empty();
        let candidate = referent::reconcile(&held(&path)?, &served).map_err(code)?;
        let chain = Chain::replay(dispositif, &candidate.entries).map_err(code)?;
        if first_visit {
            check_expected(&memory, &dispositif, &chain)?;
        }
        let merged = remember(&path, &served)?;
        let _ = std::fs::remove_file(memory.expected(&dispositif));
        Ok(json!({
            "view": referent::chain_view(&chain, &s.keys.id()),
            "giveBack": merged.give_back.iter().map(|e| STANDARD.encode(e)).collect::<Vec<_>>(),
        }))
    })
}

/// A first chain must contain the head the coopting referent's screen showed, when one was scanned.
fn check_expected(memory: &Memory, dispositif: &DispositifId, chain: &Chain) -> Result<(), String> {
    let Some(bytes) = read_file(&memory.expected(dispositif))? else {
        return Ok(());
    };
    let text = String::from_utf8(bytes).map_err(|_| code(VssError::Malformed))?;
    let (length, hash) = text.split_once(':').ok_or(code(VssError::Malformed))?;
    let head = mls_core::vss::chain::Head {
        length: length.parse().map_err(|_| code(VssError::Malformed))?,
        hash: referent::unhex(hash).map_err(code)?,
    };
    match chain.contains(&head) {
        Some(true) => Ok(()),
        _ => {
            log::error!(
                "[VSS] the first chain served is not the one scanned face to face - refused"
            );
            Err("not-the-scanned-chain".to_string())
        }
    }
}

/// An act on the team, judged on the chain held: the entry to send, or why it would be void.
#[tauri::command]
pub(crate) fn vss_referent_chain_write(
    app: tauri::AppHandle,
    dispositif: String,
    action: Value,
) -> Result<String, String> {
    log::debug!("[VSS] vss_referent_chain_write");
    let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
    with_session(|s| {
        let memory = memory_of(&app, &s.account)?;
        let chain = held_chain(&memory, dispositif)?;
        let action = referent::chain_action(&dispositif, &action).map_err(code)?;
        chain
            .write(&s.keys, &action)
            .map(|e| STANDARD.encode(e))
            .map_err(code)
    })
}

/// One dossier's log as served, set against the one held, read with this device's keys:
/// `{ view, giveBack }`. The chain is synced first: a log quoting a longer one is `chain-behind`.
#[tauri::command]
pub(crate) fn vss_referent_dossier(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    entries: Vec<String>,
) -> Result<Value, String> {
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
}

/// Writes in a dossier, judged on the logs held: the entry to send, or why it would be void.
#[tauri::command]
pub(crate) fn vss_referent_dossier_write(
    app: tauri::AppHandle,
    dispositif: String,
    dossier: String,
    action: Value,
) -> Result<String, String> {
    log::debug!("[VSS] vss_referent_dossier_write");
    let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
    let id = referent::unhex::<32>(&dossier).map_err(code)?;
    with_session(|s| {
        let memory = memory_of(&app, &s.account)?;
        let chain = held_chain(&memory, dispositif)?;
        let replayed = Dossier::replay(&chain, id, &held(&memory.dossier(&id))?).map_err(code)?;
        referent::dossier_write(&chain, &replayed, &s.keys, &action)
            .map(|e| STANDARD.encode(e))
            .map_err(code)
    })
}

/// Wipes this phone's VSS data for `account`: the key, then the memory. Run when the role ends, and
/// by the referent who asks. What was read cannot be taken back; what remains here can.
#[tauri::command]
pub(crate) async fn vss_referent_forget(
    app: tauri::AppHandle,
    account: String,
) -> Result<(), String> {
    log::debug!("[VSS] vss_referent_forget");
    tauri::async_runtime::spawn_blocking(move || {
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
    .map_err(|e| e.to_string())?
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
