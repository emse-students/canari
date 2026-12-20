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
    bound(&mut held, now);
    Ok(held)
}

/// Merges `learned` (address -> member id, as the page's lookup answered) into `owner`'s file at
/// `now` and returns how many entries it holds. A malformed pair (an address too long or empty, an
/// id outside the allowlist) is skipped. Sealed under `key`; written through a temporary file
/// renamed over the old one, so the watcher never reads half a file.
pub(crate) fn remember_faces(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    learned: &BTreeMap<String, String>,
    now: u64,
) -> Result<usize, String> {
    let path = faces_path(dir, owner)?;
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
    bound(&mut held, now);
    let sealed = seal_file(key, Purpose::MailFaces, &encode(owner, &held));
    let parent = path.parent().ok_or("no parent")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("create dir: {e}"))?;
    let tmp = path.with_extension("bin.tmp");
    std::fs::write(&tmp, &sealed)
        .and_then(|()| std::fs::rename(&tmp, &path))
        .map_err(|e| format!("write the faces map: {e}"))?;
    log::debug!(
        // log-safe: counts only.
        "[MAIL_FACES] {} learned, {skipped} skipped, {} held",
        learned.len(),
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
    let held = read_held(dir, owner, key, now)?;
    Ok(addresses
        .iter()
        .filter_map(|raw| {
            let a = normal(raw);
            held.get(&a).map(|f| (raw.clone(), f.member.clone()))
        })
        .collect())
}

/// Removes `owner`'s file and a write in flight. Idempotent. Returns whether one was removed.
pub(crate) fn erase_faces_of(dir: &Path, owner: &str) -> Result<bool, String> {
    let path = faces_path(dir, owner)?;
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut removed = false;
    for file in [path.with_extension("bin.tmp"), path] {
        match std::fs::remove_file(&file) {
            Ok(()) => removed = true,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("remove the faces map: {e}")),
        }
    }
    if removed {
        log::info!("[MAIL_FACES] the account's faces map erased");
    }
    Ok(removed)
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
            let held = remember_faces(&dir, &user_id, &key, &faces, now_secs())?;
            Ok(FacesStored::Stored { held })
        }
        #[cfg(not(target_os = "android"))]
        {
            let _ = (app, user_id, faces);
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
pub(crate) fn mail_faces_forget(app: tauri::AppHandle, user_id: String) -> Result<bool, String> {
    use tauri::Manager;
    log::debug!("[MAIL_FACES] mail_faces_forget");
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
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
    match lookup_faces(dir, owner, key, &addresses, now) {
        Ok(found) => serde_json::json!(found).to_string(),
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
            5,
        )
        .unwrap();
        assert_eq!(n, 1);
        assert!(remember_faces(&dir, "../x", &KEY, &BTreeMap::new(), 5).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_erasure_removes_the_account_alone_and_is_idempotent() {
        let dir = tmp("erase");
        remember_faces(&dir, "alice", &KEY, &learned(&[("a@etu.emse.fr", "m1")]), 5).unwrap();
        remember_faces(&dir, "bob", &KEY, &learned(&[("b@etu.emse.fr", "m2")]), 5).unwrap();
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
        remember_faces(&dir, "alice", &KEY, &learned(&[("a@etu.emse.fr", "m1")]), 5).unwrap();
        crate::commands::mail_watch::forget(&dir, "alice").unwrap();
        assert!(!faces_path(&dir, "alice").unwrap().exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_jni_answer_is_a_json_object_and_empty_on_every_absence() {
        let dir = tmp("jni");
        remember_faces(&dir, "alice", &KEY, &learned(&[("a@etu.emse.fr", "m1")]), 5).unwrap();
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
}
