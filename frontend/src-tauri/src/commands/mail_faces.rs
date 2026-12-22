//! `mail_watch/mail_faces_<account>.bin`: which school-mail addresses belong to Canari members, held
//! on the Android device for the NATIVE new-mail watcher (D13,
//! docs/wiki/mail-client.md#the-new-mail-notice-draws-the-senders-face-on-android-2026-12-20).
//!
//! **WHAT IT IS FOR.** The native watcher posts a mail notice with no page alive, and a face needs
//! the sender's member id: the page's answers (`mailSenderFaces.svelte.ts`) die with the page. So
//! the page writes down, HERE, the answers its Mail screen already learned through its one lookup
//! (`POST /api/users/mail-senders`) - never a new lookup, never a directory - and the watcher asks
//! Rust for the ids of the senders of a batch of new mails. NO NETWORK CALL is ever made for a face
//! from the background (owner, 2026-12-20, "Liste sur le telephone"; the server door that would
//! have answered it, #5070, stays shelved).
//!
//! **IT IS SEALED AT REST** (`native_cache`, [`Purpose::MailFaces`]) as the other native caches are:
//! a list of which of a reader's correspondents are Canari members is the reader's own business
//! (principle 1). The file is the whole value sealed, `{"userId", "faces": {<address>: {"m": <member
//! id>, "t": <unix seconds>}}}`; the owner is in the file's NAME and again INSIDE the seal, which a
//! reader compares, so a file copied under another account's name opens as nothing. The key is the
//! install's native cache key; with none, nothing is written and nothing sealed is read.
//!
//! **BOUNDED, TWICE.** At most [`FACES_MAX`] addresses (the newest kept) and none older than
//! [`FACE_MAX_AGE_SECS`] (dropped on every write and ignored on every read): a sender who stopped
//! being a member, or whose address changed hands, stops getting a face by age alone, and the
//! page forgets the file at once on a block ([`erase_faces_of`]).
//!
//! **ERASED** with the rest of the account's native mail state: [`crate::commands::mail_watch::forget`]
//! (the switch off, D8, the account's deletion and local wipe) calls [`erase_faces_of`], and the
//! Android bridge's own `forget` removes the same name (`MailWatchVault.eraseFaces`).

// Only Android reads or writes the map (`mail_faces_remember`, the JNI answer); everywhere else just
// the erasure runs, so the rest is dead code there by design.
#![cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::native_cache::{open_file, seal_file, CacheKey, Opened, Purpose};

/// The most addresses one account's file holds. A mailbox's regular senders who are members are
/// few; the bound only keeps a flood of answers from growing the file without end.
pub(crate) const FACES_MAX: usize = 500;

/// The age past which an entry is no longer used: 30 days. A clock only as a BOUND on how long the
/// device keeps a fact about a third party, never as a trigger of anything.
pub(crate) const FACE_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;

/// The longest address kept (`MAX_ASKED_ADDRESS_LENGTH` of the page's lookup, RFC 5321).
const ADDRESS_MAX_CHARS: usize = 320;

/// Serialises the read-merge-write of the file inside this process (the page is its only writer).
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// The file name of `owner`'s map, in `mail_watch/`. Spelled in Kotlin too (`nativeFacesFileName`).
fn faces_name(owner: &str) -> String {
    format!("mail_faces_{owner}.bin")
}

/// `owner`'s file, or an error for an id outside the account allowlist (refused, never sanitised).
fn faces_path(dir: &Path, owner: &str) -> Result<PathBuf, String> {
    if !super::storage::is_wipeable_account_id(owner) {
        return Err("an account id outside the allowlist".into());
    }
    Ok(dir
        .join(super::mail_watch::MAIL_WATCH_DIR)
        .join(faces_name(owner)))
}

/// The address as the page keys it (`normalizeMailAddress`): trimmed, lower case.
fn normal(address: &str) -> String {
    address.trim().to_lowercase()
}

/// Whether `id` can be a member id: the account allowlist, since it names a file on the device.
fn is_member_id(id: &str) -> bool {
    super::storage::is_wipeable_account_id(id)
}

/// One kept answer.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Face {
    member: String,
    at: u64,
}

/// The decoded file: the live entries of `owner`.
type Held = BTreeMap<String, Face>;

fn encode(owner: &str, held: &Held) -> Vec<u8> {
    let faces: serde_json::Map<String, serde_json::Value> = held
        .iter()
        .map(|(a, f)| (a.clone(), serde_json::json!({ "m": f.member, "t": f.at })))
        .collect();
    serde_json::json!({ "userId": owner, "faces": faces })
        .to_string()
        .into_bytes()
}

/// Drops what is too old at `now` and, past [`FACES_MAX`], the oldest.
fn bound(held: &mut Held, now: u64) {
    held.retain(|_, f| now.saturating_sub(f.at) <= FACE_MAX_AGE_SECS);
    if held.len() > FACES_MAX {
        let mut by_age: Vec<(String, u64)> = held.iter().map(|(a, f)| (a.clone(), f.at)).collect();
        // Newest first; the address breaks a tie so the cut is deterministic.
        by_age.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        for (address, _) in by_age.into_iter().skip(FACES_MAX) {
            held.remove(&address);
        }
    }
}

/// Why a map could not be read, for the native caller's line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum FacesAbsent {
    /// No file: nothing was learned yet, or it was erased.
    NoFile,
    /// The install's cache key could not be read: nothing sealed is opened.
    NoKey,
    /// The file is unreadable, does not open under this key, or is not this account's.
    Unreadable,
}

impl FacesAbsent {
    /// The token the caller's line carries.
    pub(crate) fn token(self) -> &'static str {
        match self {
            FacesAbsent::NoFile => "no-file",
            FacesAbsent::NoKey => "no-key",
            FacesAbsent::Unreadable => "unreadable",
        }
    }
}

fn read_held(
    dir: &Path,
    owner: &str,
    key: Option<&CacheKey>,
    now: u64,
) -> Result<Held, FacesAbsent> {
    read_held_counting(dir, owner, key, now).map(|(held, _)| held)
}

/// [`read_held`], plus how many entries the bound dropped from what the file holds (the read's cue
/// to prune the file itself, [`prune_faces`]).
fn read_held_counting(
    dir: &Path,
    owner: &str,
    key: Option<&CacheKey>,
    now: u64,
) -> Result<(Held, usize), FacesAbsent> {
    let path = faces_path(dir, owner).map_err(|e| {
        log::warn!("[MAIL_FACES] {e}");
        FacesAbsent::Unreadable
    })?;
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(FacesAbsent::NoFile),
        Err(e) => {
            log::warn!("[MAIL_FACES] the map could not be read: {e}");
            return Err(FacesAbsent::Unreadable);
        }
    };
    let key = key.ok_or(FacesAbsent::NoKey)?;
    let plain = match open_file(key, Purpose::MailFaces, &bytes) {
        Ok(Opened::Sealed(p)) => p,
        // This build never writes the map in the clear: a plaintext one is not ours to trust.
        Ok(Opened::Plaintext(_)) | Err(_) => {
            log::warn!("[MAIL_FACES] the map does not open under this key - ignored");
            return Err(FacesAbsent::Unreadable);
        }
    };
    let root: serde_json::Value = serde_json::from_slice(&plain).map_err(|e| {
        log::warn!("[MAIL_FACES] the sealed map is not JSON: {e}");
        FacesAbsent::Unreadable
    })?;
    if root.get("userId").and_then(|o| o.as_str()) != Some(owner) {
        log::warn!("[MAIL_FACES] the sealed map names another account - ignored");
        return Err(FacesAbsent::Unreadable);
    }
    let mut held = Held::new();
    if let Some(faces) = root.get("faces").and_then(|f| f.as_object()) {
        for (address, entry) in faces {
            let member = entry.get("m").and_then(|m| m.as_str());
            let at = entry.get("t").and_then(|t| t.as_u64());
            match (member, at) {
                (Some(m), Some(t)) if is_member_id(m) => {
                    held.insert(
                        address.clone(),
                        Face {
                            member: m.to_string(),
                            at: t,
                        },
                    );
                }
                _ => log::debug!("[MAIL_FACES] a malformed entry skipped"),
            }
        }
    }
    let before = held.len();
    bound(&mut held, now);
    let dropped = before - held.len();
    Ok((held, dropped))
}

/// Seals and writes `held` for `owner` (through a temporary file renamed over the old one), or
/// removes the file when nothing is held. The caller holds [`WRITE_LOCK`].
fn write_held(dir: &Path, owner: &str, key: &CacheKey, held: &Held) -> Result<(), String> {
    let path = faces_path(dir, owner)?;
    if held.is_empty() {
        return remove_files(&path).map(|_| ());
    }
    let sealed = seal_file(key, Purpose::MailFaces, &encode(owner, held));
    let parent = path.parent().ok_or("no parent")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("create dir: {e}"))?;
    let tmp = path.with_extension("bin.tmp");
    std::fs::write(&tmp, &sealed)
        .and_then(|()| std::fs::rename(&tmp, &path))
        .map_err(|e| format!("write the faces map: {e}"))
}

/// Removes `path` and its scratch file; whether one was there.
fn remove_files(path: &Path) -> Result<bool, String> {
    let mut removed = false;
    for file in [path.with_extension("bin.tmp"), path.to_path_buf()] {
        match std::fs::remove_file(&file) {
            Ok(()) => removed = true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("remove the faces map: {e}")),
        }
    }
    Ok(removed)
}

/// Drops from `owner`'s file what the bounds no longer allow (older than [`FACE_MAX_AGE_SECS`]), under
/// the lock, so the 30 days bound the device's copy and not only what is read. Called by the
/// watcher's read when it met expired entries.
pub(crate) fn prune_faces(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    now: u64,
) -> Result<usize, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    match read_held_counting(dir, owner, Some(key), now) {
        Ok((held, dropped)) if dropped > 0 => {
            write_held(dir, owner, key, &held)?;
            log::debug!("[MAIL_FACES] {dropped} expired entries pruned");
            Ok(dropped)
        }
        _ => Ok(0),
    }
}

/// Merges `learned` (address -> member id, as the page's lookup answered) into `owner`'s file at
/// `now`, REMOVES `removed` (the addresses the lookup answered "no member" for: a member who blocked
/// the reader on another device, or left, must stop drawing a face) and returns how many entries it
/// holds. A malformed pair (an address too long or empty, an
/// id outside the allowlist) is skipped. Sealed under `key`; written through a temporary file
/// renamed over the old one, so the watcher never reads half a file.
pub(crate) fn remember_faces(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    learned: &BTreeMap<String, String>,
    removed: &[String],
    now: u64,
) -> Result<usize, String> {
    faces_path(dir, owner)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    // A file that does not open (another key, damaged) is replaced by what is learned now: it was
    // only ever a cache of answers the page asks again.
    let mut held = read_held(dir, owner, Some(key), now).unwrap_or_default();
    let mut skipped = 0usize;
    for (address, member) in learned {
        let address = normal(address);
        if address.is_empty()
            || address.chars().count() > ADDRESS_MAX_CHARS
            || !is_member_id(member)
        {
            skipped += 1;
            continue;
        }
        held.insert(
            address,
            Face {
                member: member.clone(),
                at: now,
            },
        );
    }
    for address in removed {
        held.remove(&normal(address));
    }
    bound(&mut held, now);
    write_held(dir, owner, key, &held)?;
    log::debug!(
        // log-safe: counts only.
        "[MAIL_FACES] {} learned, {} removed, {skipped} skipped, {} held",
        learned.len(),
        removed.len(),
        held.len()
    );
    Ok(held.len())
}

/// The member ids of `addresses` (normalised here) in `owner`'s file at `now`: only the ones it
/// holds, fresh enough. Never opens the network; says why it answered nothing.
pub(crate) fn lookup_faces(
    dir: &Path,
    owner: &str,
    key: Option<&CacheKey>,
    addresses: &[String],
    now: u64,
) -> Result<BTreeMap<String, String>, FacesAbsent> {
    lookup_faces_counting(dir, owner, key, addresses, now).map(|(found, _)| found)
}

/// [`lookup_faces`], plus how many expired entries the read met in the file (the cue to prune it).
fn lookup_faces_counting(
    dir: &Path,
    owner: &str,
    key: Option<&CacheKey>,
    addresses: &[String],
    now: u64,
) -> Result<(BTreeMap<String, String>, usize), FacesAbsent> {
    let (held, dropped) = read_held_counting(dir, owner, key, now)?;
    let found: BTreeMap<String, String> = addresses
        .iter()
        .filter_map(|raw| {
            let a = normal(raw);
            held.get(&a).map(|f| (raw.clone(), f.member.clone()))
        })
        .collect();
    Ok((found, dropped))
}

/// Removes `owner`'s file and a write in flight, UNDER the write lock: this is the ONE deleter, so
/// a write in progress can never bring a map back after it (the Android bridge's forget reaches it
/// through [`erase_answer`]). Idempotent. Returns whether one was removed.
pub(crate) fn erase_faces_of(dir: &Path, owner: &str) -> Result<bool, String> {
    let path = faces_path(dir, owner)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let removed = remove_files(&path)?;
    if removed {
        log::info!("[MAIL_FACES] the account's faces map erased");
    }
    Ok(removed)
}

/// Removes EVERY account's map (the forget that does not know the leaving account), under the lock.
/// Returns how many files went.
pub(crate) fn erase_all_faces(dir: &Path) -> Result<usize, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let watch = dir.join(super::mail_watch::MAIL_WATCH_DIR);
    let entries = match std::fs::read_dir(&watch) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(format!("read {}: {e}", super::mail_watch::MAIL_WATCH_DIR)),
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let base = name.strip_suffix(".tmp").unwrap_or(&name);
        if base.starts_with("mail_faces_") && base.ends_with(".bin") {
            match std::fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) => return Err(format!("remove the faces map: {e}")),
            }
        }
    }
    if removed > 0 {
        log::info!("[MAIL_FACES] {removed} faces map file(s) erased");
    }
    Ok(removed)
}

/// The JNI erasure's body: `owner` empty erases every account's. `-1` when it failed (said).
pub(crate) fn erase_answer(dir: &Path, owner: &str) -> i32 {
    let done = if owner.is_empty() {
        erase_all_faces(dir)
    } else {
        erase_faces_of(dir, owner).map(usize::from)
    };
    match done {
        Ok(n) => n as i32,
        Err(e) => {
            log::error!("[MAIL_FACES] the erasure failed: {e}");
            -1
        }
    }
}

/// The newest erase's generation (the page's, [`erase_mirrored_faces`]): a store started under an
/// older one is refused, so a write that began before a sign-out, a block or the switch off can
/// never land after the erase. Read and written under [`WRITE_LOCK`].
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
static MIN_STORE_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The newest erase's generation, for a page that has just (re)loaded: the page's own counter starts
/// at 0 on every load (a reload after an MLS recovery, a WebContent kill) while this one lives as
/// long as the process, so the page SEEDS its counter from here before its first store - one source
/// of truth, never a minimum the page can no longer reach.
#[tauri::command]
pub(crate) fn mail_mirror_generation() -> u64 {
    let g = MIN_STORE_GENERATION.load(std::sync::atomic::Ordering::SeqCst);
    log::debug!(
        // log-safe: a bare counter, no content.
        "[MAIL_FACES] mail_mirror_generation: {g}"
    );
    g
}

/// Runs `f` under the faces lock, the one every erase and store takes: a banner copy made under it
/// can never land after an erase.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) fn under_faces_lock<T>(f: impl FnOnce() -> T) -> T {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    f()
}

/// Whether this process already ran its first map prune ([`prune_at_launch`], called at the first
/// Mail write of the process: the key is read from a command thread the keystore plugin is known to
/// serve, never from the setup thread).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
static LAUNCH_PRUNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Runs `write` (a mirrored face's file write) under the same lock as every erase, unless it was
/// started under a generation older than the last erase, which is refused (said). `None` is a
/// caller with no erase to race (Android's mirror, which no mail event erases).
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) fn store_mirrored_face<T>(
    generation: Option<u64>,
    write: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(g) = generation {
        let min = MIN_STORE_GENERATION.load(std::sync::atomic::Ordering::SeqCst);
        if g < min {
            log::info!("[MAIL_FACES] a face store started before the last erase was refused");
            return Err("started before the last erase".to_string());
        }
    }
    write()
}

/// iOS only: the faces the page mirrored for the new-mail banner (`files/avatar_*`, named by a keyed
/// hash of the member id, and holding mail SENDERS' faces and nothing else) and the banner copies,
/// removed with the map: at a chosen sign-out, a block change, the switch off and the account's
/// deletion. `generation` (the page's) refuses every store begun before it ([`store_mirrored_face`]).
/// Returns how many files went.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn erase_mirrored_faces(
    dir: &Path,
    cache_dir: &Path,
    generation: Option<u64>,
) -> Result<usize, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(g) = generation {
        MIN_STORE_GENERATION.fetch_max(g, std::sync::atomic::Ordering::SeqCst);
    }
    let mut removed = 0;
    if let Ok(entries) = std::fs::read_dir(dir.join("files")) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with("avatar_") {
                std::fs::remove_file(entry.path())
                    .map_err(|e| format!("remove a mirrored face: {e}"))?;
                removed += 1;
            }
        }
    }
    match std::fs::remove_dir_all(cache_dir.join("notice_faces")) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("remove the banner copies: {e}")),
    }
    if removed > 0 {
        log::info!("[MAIL_FACES] {removed} mirrored face file(s) erased");
    }
    Ok(removed)
}

/// iOS only: removes ONE mirrored face (`stem` is its keyed name) and its banner copies, under the
/// lock: a sender the lookup now answers "no member" for stops having a face on the device.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn erase_member_face(dir: &Path, cache_dir: &Path, stem: &str) -> Result<bool, String> {
    if !stem.starts_with("avatar_") || stem.contains(['/', '\\', '.']) {
        return Err("not a face file stem".to_string());
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut removed = false;
    match std::fs::remove_file(dir.join("files").join(format!("{stem}.jpg"))) {
        Ok(()) => removed = true,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("remove a mirrored face: {e}")),
    }
    if let Ok(entries) = std::fs::read_dir(cache_dir.join("notice_faces")) {
        for entry in entries.flatten() {
            if entry
                .file_name()
                .to_string_lossy()
                .starts_with(&format!("{stem}-"))
            {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(removed)
}

/// Once per process (the first Mail write), the 30 days bound applied to what the device holds even when nothing touched it:
/// each account's map is pruned (a `key` is needed to open it; the iOS mirrored faces, only
/// mtime-aged, are pruned beside it by `lib.rs`). Returns how many map entries went.
pub(crate) fn prune_at_launch(dir: &Path, key: Option<&CacheKey>, now: u64) -> usize {
    log::debug!("[MAIL_FACES] prune_at_launch");
    let mut dropped = 0;
    let watch = dir.join(super::mail_watch::MAIL_WATCH_DIR);
    let Some(key) = key else {
        return 0;
    };
    let Ok(entries) = std::fs::read_dir(&watch) else {
        return 0;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(owner) = name
            .strip_prefix("mail_faces_")
            .and_then(|n| n.strip_suffix(".bin"))
        else {
            continue;
        };
        match prune_faces(dir, owner, key, now) {
            Ok(n) => dropped += n,
            Err(e) => log::warn!("[MAIL_FACES] the launch prune failed for one account: {e}"),
        }
    }
    dropped
}

/// What [`mail_faces_remember`] answers - typed, so the page never reads a reason out of prose.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub(crate) enum FacesStored {
    /// Written, holding `held` addresses.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    Stored { held: usize },
    /// The install's cache key cannot be read: nothing written, the answers stay owed.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    NoKey,
    /// No native mail watcher reads a map off Android: nothing written.
    #[cfg_attr(target_os = "android", allow(dead_code))]
    NoReader,
}

/// Unix seconds now (0 before the epoch, which no device clock reports).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub(crate) fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The page restates, into the native watcher's map, the members its Mail screen just learned:
/// `faces` maps a normalised school address to the member id the lookup answered. Android only.
///
/// ASYNC, the key read and the write off the main thread (`spawn_blocking`): the key goes through
/// the keystore plugin.
#[tauri::command]
pub(crate) async fn mail_faces_remember(
    app: tauri::AppHandle,
    user_id: String,
    faces: BTreeMap<String, String>,
    removed: Option<Vec<String>>,
) -> Result<FacesStored, String> {
    let count = faces.len();
    log::debug!(
        // log-safe: a count of answers, never an address.
        "[MAIL_FACES] mail_faces_remember: {count} answers"
    );
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let Ok(key) = crate::native_cache::app_cache_key(&app) else {
                return Ok(FacesStored::NoKey);
            };
            let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            let removed = removed.unwrap_or_default();
            if !LAUNCH_PRUNED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                prune_at_launch(&dir, Some(&key), now_secs());
            }
            let held = remember_faces(&dir, &user_id, &key, &faces, &removed, now_secs())?;
            Ok(FacesStored::Stored { held })
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (app, user_id, faces, removed);
            log::debug!("[MAIL_FACES] no native reader off Android - nothing written");
            Ok(FacesStored::NoReader)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Erases `user_id`'s map: a block changed (the page asks its lookup again and restates what the
/// reader may still see) or the reader changed.
#[tauri::command]
pub(crate) fn mail_faces_forget(
    app: tauri::AppHandle,
    user_id: String,
    generation: Option<u64>,
) -> Result<bool, String> {
    use tauri::Manager;
    log::debug!("[MAIL_FACES] mail_faces_forget");
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "ios"))]
    let _ = generation;
    #[cfg(target_os = "ios")]
    {
        let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        erase_mirrored_faces(&dir, &cache, generation)
            .inspect_err(|e| log::warn!("[MAIL_FACES] mirrored faces not erased: {e}"))?;
    }
    erase_faces_of(&dir, &user_id).inspect_err(|e| log::warn!("[MAIL_FACES] not erased: {e}"))
}

/// The JNI entry's body: the ids of `addresses_json` (a JSON array of addresses) as a JSON object
/// `{address: memberId}`, or `{}` with the reason logged. Kept apart from `lib.rs` so it runs on the
/// host.
pub(crate) fn faces_answer(
    dir: &Path,
    owner: &str,
    key: Option<&CacheKey>,
    addresses_json: &str,
    now: u64,
) -> String {
    let addresses: Vec<String> = match serde_json::from_str(addresses_json) {
        Ok(a) => a,
        Err(e) => {
            log::warn!("[MAIL_FACES] the addresses are not a JSON array: {e}");
            return "{}".to_string();
        }
    };
    match lookup_faces_counting(dir, owner, key, &addresses, now) {
        Ok((found, dropped)) => {
            // The bound applies to the file too: ONLY a read that met expired entries prunes
            // (the others pay for no lock and no write).
            if let (Some(key), true) = (key, dropped > 0) {
                if let Err(e) = prune_faces(dir, owner, key, now) {
                    log::warn!("[MAIL_FACES] the expired entries were not pruned: {e}");
                }
            }
            serde_json::json!(found).to_string()
        }
        Err(why) => {
            log::debug!(
                // log-safe: `why.token()` is a fixed reason word.
                "[MAIL_FACES] no faces for this read: {}",
                why.token()
            );
            "{}".to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The generation counter is process-wide: the tests that raise it run one at a time.
    static GEN_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    const KEY: CacheKey = [7u8; 32];
    const OTHER: CacheKey = [9u8; 32];

    fn tmp(tag: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("canari-mail-faces-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn learned(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(a, m)| (a.to_string(), m.to_string()))
            .collect()
    }

    #[test]
    fn a_learned_member_round_trips_sealed_and_never_in_the_clear() {
        let dir = tmp("round");
        let n = remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("Bob@etu.emse.fr ", "member-bob")]),
            &[],
            1_000,
        )
        .unwrap();
        assert_eq!(n, 1);
        let raw = std::fs::read(faces_path(&dir, "alice").unwrap()).unwrap();
        assert!(crate::native_cache::is_sealed_file(&raw));
        let text = String::from_utf8_lossy(&raw);
        assert!(!text.contains("bob@") && !text.contains("member-bob"));
        let found = lookup_faces(
            &dir,
            "alice",
            Some(&KEY),
            &["BOB@etu.emse.fr".to_string(), "x@etu.emse.fr".to_string()],
            1_001,
        )
        .unwrap();
        assert_eq!(
            found,
            BTreeMap::from([("BOB@etu.emse.fr".to_string(), "member-bob".to_string())]),
            "found under the caller's spelling, the stranger absent"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn another_key_another_account_or_no_key_opens_nothing() {
        let dir = tmp("keys");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            10,
        )
        .unwrap();
        let ask = ["a@etu.emse.fr".to_string()];
        assert_eq!(
            lookup_faces(&dir, "alice", Some(&OTHER), &ask, 11),
            Err(FacesAbsent::Unreadable)
        );
        assert_eq!(
            lookup_faces(&dir, "alice", None, &ask, 11),
            Err(FacesAbsent::NoKey)
        );
        assert_eq!(
            lookup_faces(&dir, "carol", Some(&KEY), &ask, 11),
            Err(FacesAbsent::NoFile)
        );
        // A file copied under another account's name does not open as that account's.
        let from = faces_path(&dir, "alice").unwrap();
        std::fs::copy(&from, faces_path(&dir, "carol").unwrap()).unwrap();
        assert_eq!(
            lookup_faces(&dir, "carol", Some(&KEY), &ask, 11),
            Err(FacesAbsent::Unreadable)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_old_entry_is_ignored_and_dropped_at_the_next_write() {
        let dir = tmp("age");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("old@etu.emse.fr", "m1")]),
            &[],
            100,
        )
        .unwrap();
        let ask = ["old@etu.emse.fr".to_string()];
        assert_eq!(
            lookup_faces(&dir, "alice", Some(&KEY), &ask, 100 + FACE_MAX_AGE_SECS)
                .unwrap()
                .len(),
            1,
            "exactly at the bound it still counts"
        );
        assert!(
            lookup_faces(&dir, "alice", Some(&KEY), &ask, 101 + FACE_MAX_AGE_SECS)
                .unwrap()
                .is_empty()
        );
        let later = 101 + FACE_MAX_AGE_SECS;
        let n = remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("new@etu.emse.fr", "m2")]),
            &[],
            later,
        )
        .unwrap();
        assert_eq!(n, 1, "the old one left with the write");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_count_is_bounded_and_the_newest_are_kept() {
        let dir = tmp("count");
        for i in 0..(FACES_MAX + 20) {
            remember_faces(
                &dir,
                "alice",
                &KEY,
                &learned(&[(&format!("u{i}@etu.emse.fr"), "m")]),
                &[],
                1_000 + i as u64,
            )
            .unwrap();
        }
        let held = read_held(&dir, "alice", Some(&KEY), 2_000).unwrap();
        assert_eq!(held.len(), FACES_MAX);
        assert!(
            !held.contains_key("u0@etu.emse.fr"),
            "the oldest went first"
        );
        assert!(held.contains_key(&format!("u{}@etu.emse.fr", FACES_MAX + 19)));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_malformed_pair_is_skipped_and_an_oversized_id_is_refused() {
        let dir = tmp("bad");
        let n = remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[
                ("", "m"),
                ("ok@etu.emse.fr", "../evil"),
                (&"a".repeat(ADDRESS_MAX_CHARS + 1), "m"),
                ("good@etu.emse.fr", "m-good"),
            ]),
            &[],
            5,
        )
        .unwrap();
        assert_eq!(n, 1);
        assert!(remember_faces(&dir, "../x", &KEY, &BTreeMap::new(), &[], 5).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_erasure_removes_the_account_alone_and_is_idempotent() {
        let dir = tmp("erase");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            5,
        )
        .unwrap();
        remember_faces(
            &dir,
            "bob",
            &KEY,
            &learned(&[("b@etu.emse.fr", "m2")]),
            &[],
            5,
        )
        .unwrap();
        let mine = faces_path(&dir, "alice").unwrap();
        std::fs::write(mine.with_extension("bin.tmp"), b"half").unwrap();
        assert!(erase_faces_of(&dir, "alice").unwrap());
        assert!(!erase_faces_of(&dir, "alice").unwrap(), "erased twice");
        assert!(!mine.exists() && !mine.with_extension("bin.tmp").exists());
        assert!(
            faces_path(&dir, "bob").unwrap().exists(),
            "another account untouched"
        );
        assert!(erase_faces_of(&dir, "a/b").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_watchers_forget_takes_the_map_with_the_rest() {
        let dir = tmp("forget");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            5,
        )
        .unwrap();
        crate::commands::mail_watch::forget(&dir, "alice").unwrap();
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_jni_answer_is_a_json_object_and_empty_on_every_absence() {
        let dir = tmp("jni");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            5,
        )
        .unwrap();
        let ok = faces_answer(&dir, "alice", Some(&KEY), r#"["a@etu.emse.fr"]"#, 6);
        assert_eq!(ok, r#"{"a@etu.emse.fr":"m1"}"#);
        assert_eq!(
            faces_answer(&dir, "alice", None, r#"["a@etu.emse.fr"]"#, 6),
            "{}"
        );
        assert_eq!(faces_answer(&dir, "alice", Some(&KEY), "not json", 6), "{}");
        assert_eq!(faces_answer(&dir, "nobody", Some(&KEY), "[]", 6), "{}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_no_member_answer_removes_the_address_and_an_empty_map_leaves_no_file() {
        let dir = tmp("removed");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1"), ("b@etu.emse.fr", "m2")]),
            &[],
            5,
        )
        .unwrap();
        let n = remember_faces(
            &dir,
            "alice",
            &KEY,
            &BTreeMap::new(),
            &["A@etu.emse.fr ".to_string()],
            6,
        )
        .unwrap();
        assert_eq!(n, 1);
        let found = lookup_faces(
            &dir,
            "alice",
            Some(&KEY),
            &["a@etu.emse.fr".to_string(), "b@etu.emse.fr".to_string()],
            7,
        )
        .unwrap();
        assert_eq!(found.len(), 1);
        assert!(found.contains_key("b@etu.emse.fr"));
        let n = remember_faces(
            &dir,
            "alice",
            &KEY,
            &BTreeMap::new(),
            &["b@etu.emse.fr".into()],
            8,
        )
        .unwrap();
        assert_eq!(n, 0);
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_erasure_waits_for_a_write_in_flight() {
        let dir = tmp("lock");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            5,
        )
        .unwrap();
        let guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let (tx, rx) = std::sync::mpsc::channel();
        let d = dir.clone();
        let handle = std::thread::spawn(move || {
            let r = erase_faces_of(&d, "alice");
            tx.send(r).unwrap();
        });
        assert!(
            rx.recv_timeout(std::time::Duration::from_millis(300))
                .is_err(),
            "the erase must block while the lock is held"
        );
        drop(guard);
        let done = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert_eq!(done, Ok(true));
        handle.join().unwrap();
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_empty_owner_erases_every_account_and_a_failure_is_minus_one() {
        let dir = tmp("all");
        for u in ["alice", "bob"] {
            remember_faces(&dir, u, &KEY, &learned(&[("a@etu.emse.fr", "m1")]), &[], 5).unwrap();
        }
        assert_eq!(erase_answer(&dir, ""), 2);
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        assert!(!faces_path(&dir, "bob").unwrap().exists());
        assert_eq!(erase_answer(&dir, ""), 0);
        assert_eq!(erase_answer(&dir, "../x"), -1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_watcher_read_prunes_the_expired_entries_from_the_file() {
        let dir = tmp("prune");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            100,
        )
        .unwrap();
        let late = 100 + FACE_MAX_AGE_SECS + 1;
        let answer = faces_answer(&dir, "alice", Some(&KEY), r#"["a@etu.emse.fr"]"#, late);
        assert_eq!(answer, "{}");
        // The entry is gone from the disk, not only hidden: a read in the past finds nothing.
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_ios_erase_removes_the_mirrored_faces_and_the_banner_copies_only() {
        let dir = tmp("ios");
        let cache = dir.join("cache");
        std::fs::create_dir_all(dir.join("files")).unwrap();
        std::fs::create_dir_all(cache.join("notice_faces")).unwrap();
        std::fs::write(dir.join("files").join("avatar_m1.jpg"), b"x").unwrap();
        std::fs::write(dir.join("files").join("other.txt"), b"x").unwrap();
        std::fs::write(cache.join("notice_faces").join("m1-1.jpg"), b"x").unwrap();
        assert_eq!(erase_mirrored_faces(&dir, &cache, None), Ok(1));
        assert!(!dir.join("files").join("avatar_m1.jpg").exists());
        assert!(dir.join("files").join("other.txt").exists());
        assert!(!cache.join("notice_faces").exists());
        assert_eq!(erase_mirrored_faces(&dir, &cache, None), Ok(0));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_store_begun_before_the_last_erase_is_refused_and_a_later_one_is_not() {
        let _serial = GEN_TESTS.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tmp("gen");
        let cache = dir.join("cache");
        // Generations far above any other test's: the counter is process-wide.
        let g = mail_mirror_generation() + 10;
        erase_mirrored_faces(&dir, &cache, Some(g)).unwrap();
        let mut ran = false;
        let old = store_mirrored_face(Some(g - 1), || {
            ran = true;
            Ok(())
        });
        assert!(
            old.is_err() && !ran,
            "a store from before the erase never writes"
        );
        let fresh = store_mirrored_face(Some(g), || Ok(7));
        assert_eq!(fresh, Ok(7));
        assert_eq!(store_mirrored_face(None, || Ok(8)), Ok(8));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn one_member_face_and_its_banner_copies_go_and_nothing_else() {
        let dir = tmp("member");
        let cache = dir.join("cache");
        std::fs::create_dir_all(dir.join("files")).unwrap();
        std::fs::create_dir_all(cache.join("notice_faces")).unwrap();
        std::fs::write(dir.join("files").join("avatar_aa.jpg"), b"x").unwrap();
        std::fs::write(dir.join("files").join("avatar_bb.jpg"), b"x").unwrap();
        std::fs::write(cache.join("notice_faces").join("avatar_aa-1.jpg"), b"x").unwrap();
        std::fs::write(cache.join("notice_faces").join("avatar_bb-1.jpg"), b"x").unwrap();
        assert_eq!(erase_member_face(&dir, &cache, "avatar_aa"), Ok(true));
        assert!(!dir.join("files").join("avatar_aa.jpg").exists());
        assert!(!cache.join("notice_faces").join("avatar_aa-1.jpg").exists());
        assert!(dir.join("files").join("avatar_bb.jpg").exists());
        assert!(cache.join("notice_faces").join("avatar_bb-1.jpg").exists());
        assert!(erase_member_face(&dir, &cache, "../x").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_launch_prune_drops_expired_entries_from_every_account_file() {
        let dir = tmp("launch");
        for u in ["alice", "bob"] {
            remember_faces(
                &dir,
                u,
                &KEY,
                &learned(&[("a@etu.emse.fr", "m1")]),
                &[],
                100,
            )
            .unwrap();
        }
        assert_eq!(prune_at_launch(&dir, Some(&KEY), 200), 0);
        assert!(faces_path(&dir, "alice").unwrap().exists());
        let late = 100 + FACE_MAX_AGE_SECS + 1;
        assert_eq!(prune_at_launch(&dir, Some(&KEY), late), 2);
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        assert!(!faces_path(&dir, "bob").unwrap().exists());
        assert_eq!(prune_at_launch(&dir, None, late), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_that_met_nothing_expired_does_not_rewrite_the_file() {
        let dir = tmp("noprune");
        remember_faces(
            &dir,
            "alice",
            &KEY,
            &learned(&[("a@etu.emse.fr", "m1")]),
            &[],
            100,
        )
        .unwrap();
        let path = faces_path(&dir, "alice").unwrap();
        let before = std::fs::read(&path).unwrap();
        let answer = faces_answer(&dir, "alice", Some(&KEY), r#"["a@etu.emse.fr"]"#, 200);
        assert_eq!(answer, r#"{"a@etu.emse.fr":"m1"}"#);
        // A rewrite re-seals under a fresh nonce: identical bytes prove there was none.
        assert_eq!(std::fs::read(&path).unwrap(), before);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_reloaded_page_reads_the_minimum_from_rust_and_is_not_refused_for_ever() {
        let _serial = GEN_TESTS.lock().unwrap_or_else(|p| p.into_inner());
        let dir = tmp("seed");
        let cache = dir.join("cache");
        let g = mail_mirror_generation() + 10;
        erase_mirrored_faces(&dir, &cache, Some(g)).unwrap();
        // A page that reloaded restarts its counter at 0: it seeds from here, then stores accepted.
        let seeded = mail_mirror_generation();
        assert!(seeded >= g);
        assert_eq!(store_mirrored_face(Some(seeded), || Ok(1)), Ok(1));
        assert!(
            store_mirrored_face(Some(0), || Ok(1)).is_err(),
            "an unseeded page is refused"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_faces_lock_holds_a_banner_copy_back_while_an_erase_runs() {
        let guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let (tx, rx) = std::sync::mpsc::channel();
        let handle = std::thread::spawn(move || {
            under_faces_lock(|| tx.send(()).unwrap());
        });
        assert!(rx
            .recv_timeout(std::time::Duration::from_millis(300))
            .is_err());
        drop(guard);
        rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        handle.join().unwrap();
    }
}
