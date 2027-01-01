//! The referents' VSS space, native side: the device's keys and the logs it remembers.
//!
//! **THE KEYS NEVER REACH THE WEBVIEW.** A referent device is ONE random 32-byte secret in the phone's
//! keystore (`vss_referent_<account>`), on the PRESENCE-BOUND path (`bound_key.rs`): the platform
//! releases it only behind the user, and no unattended copy exists. It is read behind the sheet at
//! EVERY entry into the space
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

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use mls_core::vss::chain::{is_retired_genesis, Chain, DispositifId};
use mls_core::vss::codec::{is_canonical_account, Bytes32};
use mls_core::vss::dossier::Dossier;
use mls_core::vss::keys::{random, Secret32, VssKeys};
use mls_core::vss::notes::Notes;
use mls_core::vss::pairing::{self, Pairing};
use mls_core::vss::referent::{self, Reconciled};
use mls_core::vss::VssError;
use serde_json::{json, Value};

use crate::bound_key::{BoundKeyStore, BoundProbe, BoundRead, BoundWriteError};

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
    /// The ids of a scheme this phone has asked the server to let it forget and not yet dropped.
    fn forgetting(&self, dispositif: &DispositifId) -> PathBuf {
        self.dir.join(format!("forgetting-{}.txt", hex(dispositif)))
    }
}

/// The schemes this account's memory holds a chain of, as lowercase hex.
fn held_schemes(memory: &Memory) -> Result<Vec<String>, String> {
    Ok(file_names(memory)?
        .iter()
        .filter_map(|name| name.strip_prefix("chain-")?.strip_suffix(".bin"))
        .filter(|id| referent::unhex::<16>(id).is_ok())
        .map(str::to_string)
        .collect())
}

fn file_names(memory: &Memory) -> Result<Vec<String>, String> {
    let entries = match std::fs::read_dir(&memory.dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("vss dir: {e}")),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("vss dir: {e}"))?;
        names.extend(entry.file_name().into_string().ok());
    }
    Ok(names)
}

fn remove_if_there(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("vss forget: {e}")),
    }
}

/// The held logs a wipe found unreadable and kept, one file name per line: each is told ONCE.
const UNREADABLE_KEPT: &str = "unreadable-kept.txt";

fn keep_unreadable(memory: &Memory, name: &str, why: &str) -> Result<(), String> {
    let path = memory.dir.join(UNREADABLE_KEPT);
    let mut kept = read_file(&path)?
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    if kept.lines().any(|line| line == name) {
        return Ok(());
    }
    log::warn!("[VSS] {name} is kept: it does not read ({why}), so no scheme can be named for it");
    kept.push_str(name);
    kept.push('\n');
    write_file(&path, kept.as_bytes())
}

/// Deletes everything held of ONE scheme, and ONLY of a scheme the phone itself can see is dead: the
/// chain it holds must open on a classical genesis. The server's `retired-scheme` answer asks, it never
/// decides: for a live chain it is refused and everything is kept, so that a wrong or hostile server
/// cannot destroy a scheme on a phone. With no chain held there is no proof and nothing is deleted.
///
/// Goes: the dossier and notes logs (found by the scheme their first entry names), the ledger, the
/// expected head and, last, the chain, so that an interrupted wipe is found again by [`held_schemes`].
/// Returns the number of dossier and notes logs deleted.
fn forget_scheme_files(memory: &Memory, dispositif: &DispositifId) -> Result<usize, String> {
    #[cfg(test)]
    tests::UNDER_UNLOCKING.set(matches!(
        UNLOCKING.try_lock(),
        Err(std::sync::TryLockError::WouldBlock)
    ));
    let chain = held(&memory.chain(dispositif))?;
    let Some(genesis) = chain.first() else {
        log::info!("[VSS] no chain is held for a retired scheme: nothing is wiped");
        return Ok(0);
    };
    if !is_retired_genesis(genesis) {
        log::error!(
            "[VSS] the server calls scheme {} retired, but the chain held is not of the classical \
             format: refused, everything is kept",
            hex(dispositif)
        );
        return Err("refused".to_string());
    }
    let mut dropped = 0;
    for name in file_names(memory)? {
        if !(name.starts_with("dossier-") || name.starts_with("notes-")) || !name.ends_with(".bin")
        {
            continue;
        }
        let path = memory.dir.join(&name);
        let first = match held(&path) {
            Ok(entries) => entries.into_iter().next(),
            Err(e) => {
                keep_unreadable(memory, &name, &e)?;
                continue;
            }
        };
        if first.and_then(|entry| referent::entry_scheme(&entry)) == Some(*dispositif) {
            remove_if_there(&path)?;
            dropped += 1;
        }
    }
    remove_if_there(&memory.forgetting(dispositif))?;
    remove_if_there(&memory.expected(dispositif))?;
    remove_if_there(&memory.chain(dispositif))?;
    Ok(dropped)
}

/// [`forget_scheme_files`] never beside the account's wipe ([`vss_referent_forget`]) or an unlock: it runs
/// in the background, and a file it wrote after the wipe removed the directory would bring the directory
/// back and outlive "forget this phone".
fn forget_scheme(memory: &Memory, dispositif: &DispositifId) -> Result<usize, String> {
    let _one = UNLOCKING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    forget_scheme_files(memory, dispositif)
}

/// The forget ledger of a scheme: one hex id per line. A line that is no id is ignored (logged), never
/// a reason to refuse the whole ledger: it only ever names files to look at.
fn read_ledger(memory: &Memory, dispositif: &DispositifId) -> Result<BTreeSet<Bytes32>, String> {
    let text = read_file(&memory.forgetting(dispositif))?
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    let mut ids = BTreeSet::new();
    for line in text.lines().filter(|l| !l.is_empty()) {
        match referent::unhex::<32>(line) {
            Ok(id) => {
                ids.insert(id);
            }
            Err(_) => log::warn!("[VSS] a forget ledger line is no dossier id and was ignored"),
        }
    }
    Ok(ids)
}

/// Writes the ledger durably, or removes its file when it is empty.
fn write_ledger(
    memory: &Memory,
    dispositif: &DispositifId,
    ids: &BTreeSet<Bytes32>,
) -> Result<(), String> {
    let path = memory.forgetting(dispositif);
    if ids.is_empty() {
        return match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("vss ledger: {e}")),
        };
    }
    let text: String = ids.iter().map(|id| format!("{}\n", hex(id))).collect();
    write_file(&path, text.as_bytes())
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
        let store = BoundKeyStore::new(app.clone(), prompt.unwrap_or_default());
        let name = alias(&account);
        let recorded = read_file(&memory.device())?.and_then(|b| String::from_utf8(b).ok());
        let (mut probe, mut read) = (None, None);
        // Each turn asks the keystore ONE thing `decide` lacks, so it ends within three turns.
        let (keys, created) = loop {
            match decide(recorded.is_some(), probe, read) {
                Next::Probe => probe = Some(store.probe(&name)),
                Next::Read => read = Some(store.read(&name)),
                Next::Refuse(why) => return Err(why.to_string()),
                Next::Open { secret, adopted } => {
                    let keys = referent::device_keys(&Secret32::new(secret)).map_err(code)?;
                    if adopted {
                        write_file(&memory.device(), hex(&keys.id()).as_bytes())?;
                        log::info!("[VSS] the referent device left in the keystore was adopted");
                        forget_shared_path_entry(&app, &name);
                    } else if recorded.as_deref() != Some(hex(&keys.id()).as_str()) {
                        log::error!(
                            "[VSS] the keystore holds another device than the one recorded"
                        );
                        return Err("device-mismatch".to_string());
                    }
                    break (keys, false);
                }
                Next::Mint => {
                    let secret = Secret32::new(random::<32>().map_err(code)?);
                    store.store(&secret, &name).map_err(write_refusal)?;
                    let keys = referent::device_keys(&secret).map_err(code)?;
                    write_file(&memory.device(), hex(&keys.id()).as_bytes())?;
                    log::info!("[VSS] a referent device was minted on this phone");
                    forget_shared_path_entry(&app, &name);
                    break (keys, true);
                }
            }
        };
        let device = hex(&keys.id());
        *SESSION
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Session { account, keys });
        Ok(json!({ "device": device, "created": created }))
    })
    .await
}

/// What [`vss_referent_unlock`] does next, from what the keystore has answered so far.
#[derive(Debug, PartialEq, Eq)]
enum Next {
    /// Ask whether the keystore holds a key, with no sheet.
    Probe,
    /// Read the key behind the sheet.
    Read,
    /// Make a new device: the keystore PROVED it holds none, and nothing is recorded here.
    Mint,
    /// The key read. `adopted`: nothing was recorded here, it is recorded now; otherwise it must be
    /// the device recorded.
    Open { secret: [u8; 32], adopted: bool },
    /// Stop, with the code the space shows.
    Refuse(&'static str),
}

/// THE UNLOCK TABLE, pure. With a device recorded, the key is read: proven gone is `key-absent` (the
/// lost-key door). With none, the keystore is probed first: a key there is ADOPTED, never overwritten
/// (an iOS keychain outlives a reinstall, and a colleague's handover may be sealed to it); only a
/// keystore's own proof that nothing is there mints. A key the probe saw and the read then proved
/// gone (Android: the lock screen removed in between) mints too, since nothing here names it. No
/// answer short of a proof destroys or replaces anything: `keystore-unreadable` is "try again".
fn decide(recorded: bool, probe: Option<BoundProbe>, read: Option<BoundRead>) -> Next {
    let refuse = |r: BoundRead| match r {
        BoundRead::Dismissed => Next::Refuse("dismissed"),
        BoundRead::Unavailable => Next::Refuse("device-unsecured"),
        _ => Next::Refuse("keystore-unreadable"),
    };
    match (recorded, probe, read) {
        (true, _, None) => Next::Read,
        (true, _, Some(BoundRead::Found(secret))) => Next::Open {
            secret,
            adopted: false,
        },
        (true, _, Some(BoundRead::Gone)) => {
            log::error!("[VSS] the recorded referent device has no key in the keystore");
            Next::Refuse("key-absent")
        }
        (true, _, Some(r)) => refuse(r),
        (false, None, _) => Next::Probe,
        (false, Some(BoundProbe::Absent), _) => Next::Mint,
        (false, Some(BoundProbe::Unreadable), _) => Next::Refuse("keystore-unreadable"),
        (false, Some(BoundProbe::Present), None) => Next::Read,
        (false, Some(BoundProbe::Present), Some(BoundRead::Found(secret))) => Next::Open {
            secret,
            adopted: true,
        },
        (false, Some(BoundProbe::Present), Some(BoundRead::Gone)) => {
            log::warn!("[VSS] the key the probe saw was proven gone by the read - a new device");
            Next::Mint
        }
        (false, Some(BoundProbe::Present), Some(r)) => refuse(r),
    }
}

/// The code a refused write shows.
fn write_refusal(e: BoundWriteError) -> String {
    match e {
        BoundWriteError::Unavailable => "device-unsecured".to_string(),
        BoundWriteError::Dismissed => "dismissed".to_string(),
        BoundWriteError::Failed(e) => format!("keystore: {e}"),
    }
}

/// Deletes what builds before the presence-bound path left under the same alias on the SHARED path
/// (its unattended copies included). DELETE ONLY: nothing here ever reads that path. Best effort:
/// a failure is logged and leaves the bound key untouched.
fn forget_shared_path_entry(app: &tauri::AppHandle, name: &str) {
    if let Err(e) =
        crate::keystore_bridge::PluginDeviceKeyStore::new(app.clone()).delete_guarded(name)
    {
        log::warn!("[VSS] the shared-path entry of an earlier build could not be deleted: {e}");
    }
}

/// Leaves the space: the keys are dropped (and zeroed) from this process.
#[tauri::command]
pub(crate) fn vss_referent_lock() {
    log::debug!("[VSS] vss_referent_lock");
    SESSION
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    // A pending PC offer holds `s`: it goes with the keys.
    PENDING_PC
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

/// The PC offer this phone read and has not yet anchored: `s` stays HERE (zeroized on drop by its type),
/// never in the WebView. Replaced by the next scan, dropped when the anchor is sealed or the space is locked.
static PENDING_PC: Mutex<Option<pairing::PcOffer>> = Mutex::new(None);

/// Reads the QR a PC shows, with every check of the design (`pairing::read_pc_offer`): a PC card (never a
/// plain one), platform `web`, THIS account, a scheme this phone serves (`serves`, hex ids). Keeps the
/// offer (and `s`) natively and answers what the next steps need and nothing of the card's own text:
/// `{ dispositif, address, card, pc }`. `card` goes back unchanged into the `add-own-web-device` act.
#[tauri::command]
pub(crate) async fn vss_referent_pc_offer(
    text: String,
    serves: Vec<String>,
) -> Result<Value, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_pc_offer");
        with_session(|s| {
            let served: BTreeSet<DispositifId> = serves
                .iter()
                .filter_map(|d| referent::unhex::<16>(d).ok())
                .collect();
            let offer =
                pairing::read_pc_offer(&text, &s.account, &|d| served.contains(d)).map_err(code)?;
            let address = pairing::address(&offer.secret).map_err(code)?;
            let answer = json!({
                "dispositif": hex(&offer.dispositif),
                "address": hex(&address),
                "card": STANDARD.encode(&offer.card_bytes),
                "pc": hex(&offer.card.id),
            });
            *PENDING_PC
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(offer);
            Ok(answer)
        })
    })
    .await
}

/// Seals, for the pending PC and under its `s`, the head of the chain THIS PHONE HOLDS, with a fresh nonce: the
/// base64 message to post. `pc` (hex) must be the pending offer's own id, and the held chain must admit that
/// device: the head is never the WebView's word. The caller keeps these bytes and resends them on a retry; the
/// pending offer is dropped once sealed.
#[tauri::command]
pub(crate) async fn vss_referent_pc_anchor(
    app: tauri::AppHandle,
    pc: String,
) -> Result<String, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_pc_anchor");
        let pc = referent::unhex::<32>(&pc).map_err(code)?;
        with_session(|s| {
            let mut pending = PENDING_PC
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let offer = pending_for(pending.as_ref(), &pc)?;
            let memory = memory_of(&app, &s.account)?;
            let chain = held_chain(&memory, offer.dispositif)?;
            chain_admits(&chain, &pc)?;
            let sealed = pairing::seal_anchor(
                &offer.secret,
                &Pairing {
                    dispositif: &offer.dispositif,
                    pc: &pc,
                    account: &s.account,
                },
                &chain.head(),
            )
            .map(|m| STANDARD.encode(m))
            .map_err(code)?;
            *pending = None;
            Ok(sealed)
        })
    })
    .await
}

/// A type 12 act signs exactly the card of the pending PC offer (the one `read_pc_offer` judged), in the
/// offer's own scheme: any other card, scheme, or none pending, is refused before anything is built.
fn bind_pc_card_to(
    offer: Option<&pairing::PcOffer>,
    dispositif: &DispositifId,
    action: &Value,
) -> Result<(), String> {
    if action.get("kind").and_then(Value::as_str) != Some("add-own-web-device") {
        return Ok(());
    }
    let bound = match (offer, action.get("card").and_then(Value::as_str)) {
        (Some(offer), Some(card)) => {
            offer.dispositif == *dispositif && card == STANDARD.encode(&offer.card_bytes)
        }
        _ => false,
    };
    if !bound {
        log::warn!(
            "[VSS] an add-own-web-device act does not carry the pending PC's card and scheme - refused"
        );
        return Err(code(VssError::Refused));
    }
    Ok(())
}

fn bind_pc_card(dispositif: &DispositifId, action: &Value) -> Result<(), String> {
    let pending = PENDING_PC
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    bind_pc_card_to(pending.as_ref(), dispositif, action)
}

/// The pending offer an anchor may be sealed for: one must be pending and its device must be `pc`.
fn pending_for<'a>(
    offer: Option<&'a pairing::PcOffer>,
    pc: &Bytes32,
) -> Result<&'a pairing::PcOffer, String> {
    match offer {
        None => {
            log::warn!("[VSS] a PC anchor was asked with no pending offer");
            Err(code(VssError::Refused))
        }
        Some(offer) if offer.card.id != *pc => {
            log::warn!("[VSS] a PC anchor was asked for a device that is not the pending offer's");
            Err(code(VssError::Refused))
        }
        Some(offer) => Ok(offer),
    }
}

/// The held chain must admit the PC before anything is sealed for it.
fn chain_admits(chain: &Chain, pc: &Bytes32) -> Result<(), String> {
    if chain.in_post(pc) {
        return Ok(());
    }
    log::warn!("[VSS] the held chain does not admit the pending PC - nothing sealed");
    Err(code(VssError::Refused))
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
        bind_pc_card(&dispositif, &action)?;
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

/// Deletes what this phone holds of ONE dossier: its log and its notes, named by id (never a glob).
/// A missing file is no error. The server erased the dossier or no longer lists it to this account;
/// what stays here would keep a report its depositor withdrew or had erased.
fn drop_files(memory: &Memory, id: &Bytes32) -> Result<(), String> {
    for path in [memory.dossier(id), memory.notes(id)] {
        match std::fs::remove_file(&path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("vss drop: {e}")),
        }
    }
    Ok(())
}

/// Writes `note` into the scheme's forget ledger (durably) and answers the whole ledger. The phone notes
/// the ids it is about to confirm BEFORE confirming them: whatever happens after (a lost answer, a crash),
/// the ledger says which dossiers a confirmation may have settled, so none is left kept for good.
#[tauri::command]
pub(crate) async fn vss_referent_forget_ledger(
    app: tauri::AppHandle,
    dispositif: String,
    note: Vec<String>,
) -> Result<Vec<String>, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_forget_ledger");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let noted: Vec<Bytes32> = note
            .iter()
            .map(|d| referent::unhex::<32>(d).map_err(code))
            .collect::<Result<_, _>>()?;
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            let mut ledger = read_ledger(&memory, &dispositif)?;
            if !noted.is_empty() {
                ledger.extend(noted);
                write_ledger(&memory, &dispositif, &ledger)?;
            }
            log::debug!("[VSS] the forget ledger holds {} dossiers", ledger.len());
            Ok(ledger.iter().map(|id| hex(id)).collect())
        })
    })
    .await
}

/// The schemes this phone holds something of, to be asked about when the account no longer lists them.
#[tauri::command]
pub(crate) async fn vss_referent_held_schemes(
    app: tauri::AppHandle,
    account: String,
) -> Result<Vec<String>, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_held_schemes");
        held_schemes(&memory_of(&app, &account)?)
    })
    .await
}

/// Wipes what this phone holds of a scheme the server answered `retired-scheme` (410) for, once the held
/// chain agrees ([`forget_scheme_files`]). Only that answer calls it: an absence never does.
#[tauri::command]
pub(crate) async fn vss_referent_forget_scheme(
    app: tauri::AppHandle,
    account: String,
    dispositif: String,
) -> Result<(), String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_forget_scheme");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let dropped = forget_scheme(&memory_of(&app, &account)?, &dispositif)?;
        log::info!("[VSS] a retired scheme was forgotten with {dropped} logs");
        Ok(())
    })
    .await
}

/// Forgets the dossiers the server CONFIRMED it let go of: each id's log and notes, by id and nothing
/// else - never a scan, never an absence. `dropping` are deleted; `releasing` are only taken off the
/// ledger (kept: the server did not settle them, so the phone still reads them). Both leave the ledger,
/// and only after the files are gone: a failed drop leaves the ledger as it was, to be retried first.
/// Returns how many were dropped.
#[tauri::command]
pub(crate) async fn vss_referent_drop_dossiers(
    app: tauri::AppHandle,
    dispositif: String,
    dropping: Vec<String>,
    releasing: Vec<String>,
) -> Result<usize, String> {
    blocking(move || {
        log::debug!("[VSS] vss_referent_drop_dossiers");
        let dispositif = referent::unhex::<16>(&dispositif).map_err(code)?;
        let unhex = |list: &[String]| -> Result<Vec<Bytes32>, String> {
            list.iter()
                .map(|d| referent::unhex::<32>(d).map_err(code))
                .collect()
        };
        let (dropping, releasing) = (unhex(&dropping)?, unhex(&releasing)?);
        with_session(|s| {
            let memory = memory_of(&app, &s.account)?;
            settle_ledger(&memory, &dispositif, &dropping, &releasing)?;
            log::debug!("[VSS] forgot {} dossiers", dropping.len());
            Ok(dropping.len())
        })
    })
    .await
}

/// Drops the files of `dropping`, then takes both lists off the scheme's ledger.
fn settle_ledger(
    memory: &Memory,
    dispositif: &DispositifId,
    dropping: &[Bytes32],
    releasing: &[Bytes32],
) -> Result<(), String> {
    for id in dropping {
        drop_files(memory, id)?;
    }
    let mut ledger = read_ledger(memory, dispositif)?;
    for id in dropping.iter().chain(releasing) {
        ledger.remove(id);
    }
    write_ledger(memory, dispositif, &ledger)
}

/// Wipes this phone's VSS data for `account`: the key, then the memory. Run when the role ends, and
/// by the referent who asks. What was read cannot be taken back; what remains here can.
#[tauri::command]
pub(crate) async fn vss_referent_forget(
    app: tauri::AppHandle,
    account: String,
) -> Result<(), String> {
    log::debug!("[VSS] vss_referent_forget");
    if !may_hold_keys() {
        return Err("phone-only".to_string());
    }
    blocking(move || {
        // Never beside an unlock: its write, landing after this delete, would outlive the wipe.
        let _one = UNLOCKING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let memory = memory_of(&app, &account)?;
        {
            let mut guard = SESSION
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if guard.as_ref().is_some_and(|s| s.account == account) {
                guard.take();
            }
        }
        // Whether or not a device is recorded: a key minted by a write cut before its record is
        // this account's too. Deleting nothing is no error.
        BoundKeyStore::new(app.clone(), Default::default())
            .delete(&alias(&account))
            .map_err(|e| format!("keystore: {e}"))?;
        forget_shared_path_entry(&app, &alias(&account));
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
    use mls_core::vss::chain::{ChainAction, DeviceCard, PLATFORM_ANDROID, PLATFORM_WEB};
    use std::cell::Cell;

    thread_local! {
        /// Whether [`UNLOCKING`] was held when this thread last entered [`forget_scheme_files`].
        pub(super) static UNDER_UNLOCKING: Cell<bool> = const { Cell::new(false) };
    }

    const SCHEME: DispositifId = [7; 16];

    /// A PC offer as the phone reads it from a QR, and a chain of the account `root` admitting (or not) that PC.
    fn pairing_fixture(admit: bool) -> (pairing::PcOffer, Chain) {
        let root = referent::device_keys(&[1; 32]).unwrap();
        let pc = referent::device_keys(&[2; 32]).unwrap();
        let card = referent::card_bytes(&SCHEME, "root", &pc, PLATFORM_WEB);
        let qr = pairing::pc_qr_text(&SCHEME, &card, &[5; pairing::SECRET_BYTES]);
        let offer = pairing::read_pc_offer(&qr, "root", &|_| true).unwrap();
        let genesis =
            Chain::write_genesis(SCHEME, "T", true, "admin", "root", &root, PLATFORM_ANDROID)
                .unwrap();
        let mut chain = Chain::replay(SCHEME, std::slice::from_ref(&genesis)).unwrap();
        if admit {
            let device = DeviceCard::new(&SCHEME, "root", &pc, PLATFORM_WEB);
            let entry = chain
                .write(&root, &ChainAction::AddOwnWebDevice { device })
                .unwrap();
            chain.push(&entry).unwrap();
        }
        (offer, chain)
    }

    /// A held log of one classical entry: an old label, the scheme, then what no wipe reads.
    fn classical(label: &[u8], scheme: DispositifId) -> Vec<u8> {
        let mut body = Vec::new();
        mls_core::vss::codec::put_lp(&mut body, label);
        body.extend_from_slice(&scheme);
        body.extend_from_slice(&[0; 64]);
        referent::pack(&[body])
    }

    fn memory_in(name: &str) -> Memory {
        Memory {
            dir: std::env::temp_dir().join(format!("vss-{name}-{}", std::process::id())),
        }
    }

    #[test]
    fn a_retired_scheme_is_forgotten_and_another_scheme_is_kept() {
        let memory = memory_in("forget");
        let other: DispositifId = [8; 16];
        for (scheme, id) in [(SCHEME, [1; 32]), (other, [2; 32])] {
            write_file(
                &memory.chain(&scheme),
                &classical(b"canari-vss-chain-v1", scheme),
            )
            .unwrap();
            let log = classical(b"canari-vss-dossier-v1", scheme);
            write_file(&memory.dossier(&id), &log).unwrap();
            write_file(&memory.notes(&id), &log).unwrap();
        }
        let broken = memory.dossier(&[3; 32]);
        write_file(&broken, &[0xff]).unwrap();
        assert_eq!(held_schemes(&memory).unwrap().len(), 2);
        assert_eq!(forget_scheme_files(&memory, &SCHEME), Ok(2));
        assert_eq!(held_schemes(&memory).unwrap(), vec![hex(&other)]);
        assert!(!memory.dossier(&[1; 32]).exists());
        assert!(memory.dossier(&[2; 32]).exists());
        assert!(memory.notes(&[2; 32]).exists());
        // What does not read is kept, and recorded once however many wipes pass over it.
        assert_eq!(forget_scheme_files(&memory, &other), Ok(2));
        assert!(broken.exists());
        let kept = std::fs::read_to_string(memory.dir.join(UNREADABLE_KEPT)).unwrap();
        assert_eq!(kept.lines().count(), 1);
        std::fs::remove_dir_all(&memory.dir).unwrap();
    }

    #[test]
    fn a_live_scheme_the_server_calls_retired_keeps_every_file() {
        let memory = memory_in("live");
        let root = referent::device_keys(&[1; 32]).unwrap();
        let genesis =
            Chain::write_genesis(SCHEME, "T", true, "admin", "root", &root, PLATFORM_ANDROID)
                .unwrap();
        let id: Bytes32 = [4; 32];
        // A dossier entry of this scheme, as a wipe would find it.
        let log = classical(b"canari-vss-dossier-v2", SCHEME);
        write_file(&memory.chain(&SCHEME), &referent::pack(&[genesis])).unwrap();
        write_file(&memory.dossier(&id), &log).unwrap();
        write_file(&memory.notes(&id), &log).unwrap();
        write_file(&memory.expected(&SCHEME), b"head").unwrap();
        write_file(&memory.forgetting(&SCHEME), b"ledger").unwrap();
        let mut before = file_names(&memory).unwrap();
        before.sort();
        assert_eq!(
            forget_scheme_files(&memory, &SCHEME),
            Err("refused".to_string())
        );
        let mut after = file_names(&memory).unwrap();
        after.sort();
        assert_eq!(after, before);
        assert_eq!(after.len(), 5);
        std::fs::remove_dir_all(&memory.dir).unwrap();
    }

    #[test]
    fn a_scheme_is_forgotten_only_under_the_unlock_guard() {
        let memory = memory_in("guard");
        UNDER_UNLOCKING.set(false);
        assert_eq!(forget_scheme(&memory, &SCHEME), Ok(0));
        assert!(UNDER_UNLOCKING.get());
        // Nothing is held (the account was wiped): nothing is written that would bring it back.
        assert!(!memory.dir.exists());
    }

    #[test]
    fn a_chain_that_does_not_parse_keeps_every_file() {
        let memory = memory_in("unparseable");
        let id: Bytes32 = [4; 32];
        let log = classical(b"canari-vss-dossier-v1", SCHEME);
        write_file(&memory.chain(&SCHEME), &[0xff]).unwrap();
        write_file(&memory.dossier(&id), &log).unwrap();
        write_file(&memory.notes(&id), &log).unwrap();
        write_file(&memory.expected(&SCHEME), b"head").unwrap();
        write_file(&memory.forgetting(&SCHEME), b"ledger").unwrap();
        assert!(forget_scheme(&memory, &SCHEME).is_err());
        assert_eq!(file_names(&memory).unwrap().len(), 5);
        std::fs::remove_dir_all(&memory.dir).unwrap();
    }

    fn act(card: &str) -> Value {
        json!({ "kind": "add-own-web-device", "card": card })
    }

    #[test]
    fn the_type_12_act_signs_only_the_pending_offers_card_in_its_scheme() {
        let (offer, _) = pairing_fixture(false);
        let own = STANDARD.encode(&offer.card_bytes);
        assert!(bind_pc_card_to(Some(&offer), &SCHEME, &act(&own)).is_ok());
        // another card, no card, no pending offer, another scheme: each is refused
        let other = STANDARD.encode(b"another card");
        assert_eq!(
            bind_pc_card_to(Some(&offer), &SCHEME, &act(&other)),
            Err("refused".into())
        );
        assert!(bind_pc_card_to(
            Some(&offer),
            &SCHEME,
            &json!({ "kind": "add-own-web-device" })
        )
        .is_err());
        assert!(bind_pc_card_to(None, &SCHEME, &act(&own)).is_err());
        assert!(bind_pc_card_to(Some(&offer), &[8; 16], &act(&own)).is_err());
        // any other act is not this guard's business
        assert!(bind_pc_card_to(None, &SCHEME, &json!({ "kind": "leave" })).is_ok());
    }

    #[test]
    fn an_anchor_is_sealed_only_for_the_pending_pc_the_held_chain_admits() {
        let (offer, admitting) = pairing_fixture(true);
        let (_, without) = pairing_fixture(false);
        let pc = offer.card.id;
        assert!(pending_for(Some(&offer), &pc).is_ok());
        assert_eq!(pending_for(None, &pc).err(), Some("refused".into()));
        assert_eq!(
            pending_for(Some(&offer), &[9; 32]).err(),
            Some("refused".into())
        );
        assert!(chain_admits(&admitting, &pc).is_ok());
        assert_eq!(chain_admits(&without, &pc), Err("refused".into()));
    }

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

    /// Two files of a dossier under `memory`, named by its id.
    fn held_dossier(memory: &Memory, n: u8) -> Bytes32 {
        let id = [n; 32];
        std::fs::create_dir_all(&memory.dir).unwrap();
        write_file(&memory.dossier(&id), &referent::pack(&[vec![n]])).unwrap();
        write_file(&memory.notes(&id), &referent::pack(&[vec![n]])).unwrap();
        id
    }

    #[test]
    fn dropping_a_dossier_deletes_its_two_files_and_no_other() {
        let memory = Memory { dir: temp() };
        let gone = held_dossier(&memory, 1);
        let kept = held_dossier(&memory, 2);
        std::fs::write(memory.dir.join("chain-x.bin"), b"keep").unwrap();
        drop_files(&memory, &gone).unwrap();
        assert!(!memory.dossier(&gone).exists());
        assert!(!memory.notes(&gone).exists());
        assert!(memory.dossier(&kept).exists());
        assert!(memory.notes(&kept).exists());
        assert!(memory.dir.join("chain-x.bin").exists());
        // Dropping what is already gone is no error.
        drop_files(&memory, &gone).unwrap();
        std::fs::remove_dir_all(&memory.dir).unwrap();
    }

    #[test]
    fn the_ledger_outlives_a_failed_drop_and_lets_go_of_a_kept_dossier() {
        let memory = Memory { dir: temp() };
        let scheme = [3u8; 16];
        let (a, b) = (held_dossier(&memory, 1), held_dossier(&memory, 2));
        write_ledger(&memory, &scheme, &BTreeSet::from([a, b])).unwrap();
        // A drop that fails (a directory where a file belongs) leaves the ledger as it was.
        std::fs::remove_file(memory.dossier(&a)).unwrap();
        std::fs::create_dir(memory.dossier(&a)).unwrap();
        assert!(settle_ledger(&memory, &scheme, &[a], &[b]).is_err());
        assert_eq!(read_ledger(&memory, &scheme).unwrap().len(), 2);
        std::fs::remove_dir(memory.dossier(&a)).unwrap();
        // Retried: a is dropped; b (released, not confirmed) keeps its files and leaves the ledger.
        settle_ledger(&memory, &scheme, &[a], &[b]).unwrap();
        assert!(!memory.notes(&a).exists());
        assert!(memory.dossier(&b).exists());
        assert!(read_ledger(&memory, &scheme).unwrap().is_empty());
        assert!(!memory.forgetting(&scheme).exists());
        std::fs::remove_dir_all(&memory.dir).unwrap();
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

    const K: [u8; 32] = [3u8; 32];

    /// Every row of the unlock table. Swapping "gone" and "cannot read now" anywhere fails here: only
    /// a proof mints or shows the lost-key door, and nothing short of one replaces a key.
    #[test]
    fn the_unlock_table() {
        use BoundProbe as P;
        use BoundRead as R;
        let open = |adopted| Next::Open { secret: K, adopted };
        // A device recorded: read, never probe.
        assert_eq!(decide(true, None, None), Next::Read);
        assert_eq!(decide(true, None, Some(R::Found(K))), open(false));
        assert_eq!(
            decide(true, None, Some(R::Gone)),
            Next::Refuse("key-absent")
        );
        assert_eq!(
            decide(true, None, Some(R::Unreadable)),
            Next::Refuse("keystore-unreadable")
        );
        assert_eq!(
            decide(true, None, Some(R::Dismissed)),
            Next::Refuse("dismissed")
        );
        assert_eq!(
            decide(true, None, Some(R::Unavailable)),
            Next::Refuse("device-unsecured")
        );
        // None recorded: probe first.
        assert_eq!(decide(false, None, None), Next::Probe);
        assert_eq!(decide(false, Some(P::Absent), None), Next::Mint);
        assert_eq!(
            decide(false, Some(P::Unreadable), None),
            Next::Refuse("keystore-unreadable")
        );
        assert_eq!(decide(false, Some(P::Present), None), Next::Read);
        assert_eq!(
            decide(false, Some(P::Present), Some(R::Found(K))),
            open(true)
        );
        assert_eq!(decide(false, Some(P::Present), Some(R::Gone)), Next::Mint);
        assert_eq!(
            decide(false, Some(P::Present), Some(R::Unreadable)),
            Next::Refuse("keystore-unreadable")
        );
        assert_eq!(
            decide(false, Some(P::Present), Some(R::Dismissed)),
            Next::Refuse("dismissed")
        );
        assert_eq!(
            decide(false, Some(P::Present), Some(R::Unavailable)),
            Next::Refuse("device-unsecured")
        );
    }

    /// The table never asks again what it was told, so the unlock loop ends.
    #[test]
    fn the_unlock_table_never_asks_twice() {
        let probes = [
            BoundProbe::Present,
            BoundProbe::Absent,
            BoundProbe::Unreadable,
        ];
        let reads = [
            BoundRead::Found(K),
            BoundRead::Gone,
            BoundRead::Unreadable,
            BoundRead::Dismissed,
            BoundRead::Unavailable,
        ];
        for recorded in [true, false] {
            for probe in probes.iter().copied().map(Some).chain([None]) {
                for read in reads.iter().copied().map(Some).chain([None]) {
                    let next = decide(recorded, probe, read);
                    assert!(!(next == Next::Probe && (recorded || probe.is_some())));
                    assert!(!(next == Next::Read && read.is_some()));
                }
            }
        }
    }

    /// The referent key never goes through the shared keystore path: this file names it only to
    /// DELETE what earlier builds left there.
    #[test]
    fn the_shared_path_is_only_ever_deleted_from() {
        let source = include_str!("vss.rs");
        let code = &source[..source.find("\nmod tests {").unwrap()];
        let named = code.matches("PluginDeviceKeyStore").count();
        let deletes = code
            .matches("PluginDeviceKeyStore::new(app.clone()).delete_guarded(")
            .count();
        assert_eq!(named, 1, "one place names the shared path");
        assert_eq!(deletes, named, "and it only deletes");
        for read in [
            "read_unattended",
            "retrieve_device_key",
            "store_guarded",
            "get_key_bytes",
        ] {
            assert!(!code.contains(read), "commands/vss.rs must not call {read}");
        }
    }
}
