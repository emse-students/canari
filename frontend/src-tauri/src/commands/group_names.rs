//! `group_names.json`: the names this account's groups carry ON THE DEVICE, mirrored for the native
//! push path (sealed names, slice B - docs/wiki/protocols/sealed-names.md).
//!
//! Since sealed names step 3 the server is never told a group's name: the members state it in their
//! MLS frames and each device keeps it on its conversation row. A push raised while the app is dead
//! must still title a NAMED group by its name, and the FCM service, the iOS extension and
//! `canari_push.mm` cannot ask the WebView - so the WebView restates the names of its group rows here
//! (`groupNameMirror.ts`) and the one Rust title rule (`mobile/unnamed_group_label.rs`) reads them.
//!
//! **THE NAMES ARE SEALED AT REST** (`native_cache`, `Purpose::GroupNames`), as the push cache is:
//! a group's name is the members' word (principle 1), and this file sits beside the push cache in a
//! directory a background process reads. The file is
//! `{"userId": <owner>, "groups": <base64 of the sealed {"userId", "groups": {<group id>: <name>}}>}`:
//! the owner is in the clear so the sign-out and the account deletion can prove whose copy it is
//! with no key, and again INSIDE the seal, which a reader compares, so a sealed set cannot be
//! spliced under another owner. The key is the install's native cache key; with none, nothing is
//! written and nothing sealed is read, never anything in the clear.
//!
//! It names its OWNER because it
//! is one file per install: a reader uses it only when the owner is the account in
//! `push_context.json`, a write for another owner REPLACES it, and the sign-out
//! ([`forget_group_names`]) and the account deletion remove it only when it is that account's.
//! Every write restates the whole set (the WebView holds every group row), so a group left or
//! renamed never lingers. Written through a temporary file renamed over the old one: a reader in
//! another process never sees half a file.

use std::collections::BTreeMap;
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;

use crate::native_cache::{open_file, seal_file, CacheKey, Opened, Purpose};

/// The file every native reader opens, in the app's data directory (and, on iOS, in the App Group
/// container the notification extension reads).
pub(crate) const GROUP_NAMES_FILE: &str = "group_names.json";

/// At most this many groups are kept. A name is ~100 bytes here, so the file stays far under the
/// extension's memory ceiling.
pub(crate) const GROUP_NAMES_MAX: usize = 5000;

/// The longest name kept, in characters; a longer one is truncated, never refused.
const NAME_MAX_CHARS: usize = 200;

/// The longest group id kept. MLS group ids are 64 hex characters, uuids 36.
const KEY_MAX_CHARS: usize = 200;

/// Whether `key` may name a group: non-empty, bounded, no control character.
fn is_key(key: &str) -> bool {
    !key.is_empty() && key.chars().count() <= KEY_MAX_CHARS && !key.chars().any(char::is_control)
}

/// Replaces `{dir}/group_names.json` with `names` for `owner`, and returns how many it holds.
///
/// A malformed entry (no key, an empty name) is skipped and counted; a name is trimmed and cut at
/// [`NAME_MAX_CHARS`]. Over [`GROUP_NAMES_MAX`] the last keys go first - deterministic. The set is
/// sealed under `key` (the module doc).
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn replace_group_names(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    names: &BTreeMap<String, String>,
) -> Result<usize, String> {
    let owner = owner.trim().to_lowercase();
    if owner.is_empty() {
        log::error!("[GROUP_NAME_MIRROR] refused: no owner");
        return Err("no owner".to_string());
    }
    let mut kept: BTreeMap<String, String> = BTreeMap::new();
    let mut skipped = 0usize;
    for (id, name) in names {
        let id = id.trim();
        let name: String = name.trim().chars().take(NAME_MAX_CHARS).collect();
        if !is_key(id) || name.is_empty() {
            skipped += 1;
            continue;
        }
        kept.insert(id.to_string(), name);
    }
    if kept.len() > GROUP_NAMES_MAX {
        let excess = kept.len() - GROUP_NAMES_MAX;
        let dropped: Vec<String> = kept.keys().rev().take(excess).cloned().collect();
        for id in dropped {
            kept.remove(&id);
        }
        log::warn!("[GROUP_NAME_MIRROR] over {GROUP_NAMES_MAX} groups - {excess} dropped");
    }
    let count = kept.len();
    let inner = serde_json::json!({ "userId": owner, "groups": kept });
    let sealed = seal_file(key, Purpose::GroupNames, inner.to_string().as_bytes());
    let root = serde_json::json!({ "userId": owner, "groups": STANDARD.encode(sealed) });
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!("{GROUP_NAMES_FILE}.tmp"));
    std::fs::write(&tmp, root.to_string())
        .and_then(|()| std::fs::rename(&tmp, dir.join(GROUP_NAMES_FILE)))
        .map_err(|e| format!("write {GROUP_NAMES_FILE}: {e}"))?;
    log::debug!("[GROUP_NAME_MIRROR] {count} held, {skipped} skipped");
    Ok(count)
}

/// Removes `{dir}/group_names.json` ONLY when it names `owner` - the sign-out's and the account
/// deletion's rule: an unknown or other owner is never a licence to delete. Returns whether a file
/// was removed.
pub(crate) fn remove_group_names_of(dir: &Path, owner: &str) -> Result<bool, String> {
    let path = dir.join(GROUP_NAMES_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("read {GROUP_NAMES_FILE}: {e}")),
    };
    let named = serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|v| v.get("userId")?.as_str().map(str::to_string));
    if named.as_deref() != Some(owner.trim().to_lowercase().as_str()) {
        log::info!("[GROUP_NAME_MIRROR] {GROUP_NAMES_FILE} is not this account's - left alone");
        return Ok(false);
    }
    std::fs::remove_file(&path).map_err(|e| format!("remove {GROUP_NAMES_FILE}: {e}"))?;
    log::info!("[GROUP_NAME_MIRROR] {GROUP_NAMES_FILE} of the account removed");
    Ok(true)
}

/// Why the copy could not name a group, for the native caller's line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GroupNameAbsent {
    /// No file: a device that has not opened this build yet, or a fresh install.
    NoFile,
    /// The file is another account's.
    OtherAccount,
    /// The file could not be read or parsed, or its seal did not open - a fault.
    Unreadable,
    /// The platform handed no cache key (its store locked, or the key never created): nothing
    /// sealed is read.
    NoKey,
    /// The file is this account's and names no such group: an unnamed group, or one the WebView has
    /// not restated since it joined.
    NotHeld,
}

#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
impl GroupNameAbsent {
    /// The token the native callers log.
    pub(crate) fn token(self) -> &'static str {
        match self {
            GroupNameAbsent::NoFile => "no-group-name-file",
            GroupNameAbsent::OtherAccount => "group-names-other-account",
            GroupNameAbsent::Unreadable => "group-names-unreadable",
            GroupNameAbsent::NoKey => "group-names-no-key",
            GroupNameAbsent::NotHeld => "group-name-not-held",
        }
    }
}

/// The name `{dir}/group_names.json` holds for `group_id` when the file is `viewer`'s, opened with
/// the install's cache `key`. Only a sealed set is read: this build never writes one in the clear.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn lookup_group_name(
    dir: &Path,
    viewer: &str,
    key: Option<&CacheKey>,
    group_id: &str,
) -> Result<String, GroupNameAbsent> {
    let bytes = match std::fs::read(dir.join(GROUP_NAMES_FILE)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(GroupNameAbsent::NoFile),
        Err(_) => return Err(GroupNameAbsent::Unreadable),
    };
    let root: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| GroupNameAbsent::Unreadable)?;
    let viewer = viewer.trim().to_lowercase();
    if root.get("userId").and_then(|o| o.as_str()) != Some(viewer.as_str()) {
        return Err(GroupNameAbsent::OtherAccount);
    }
    let key = key.ok_or(GroupNameAbsent::NoKey)?;
    let sealed = root
        .get("groups")
        .and_then(|g| g.as_str())
        .and_then(|b| STANDARD.decode(b).ok())
        .ok_or(GroupNameAbsent::Unreadable)?;
    let inner: serde_json::Value = match open_file(key, Purpose::GroupNames, &sealed) {
        Ok(Opened::Sealed(plain)) => {
            serde_json::from_slice(&plain).map_err(|_| GroupNameAbsent::Unreadable)?
        }
        Ok(Opened::Plaintext(_)) | Err(_) => return Err(GroupNameAbsent::Unreadable),
    };
    // The owner inside the seal is the one compared: the clear one only routes a removal.
    if inner.get("userId").and_then(|o| o.as_str()) != Some(viewer.as_str()) {
        return Err(GroupNameAbsent::Unreadable);
    }
    inner
        .get("groups")
        .and_then(|g| g.get(group_id.trim()))
        .and_then(|n| n.as_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(str::to_string)
        .ok_or(GroupNameAbsent::NotHeld)
}

/// The directories this account's copy lives in: the data directory, and on iOS the App Group the
/// extension reads.
fn mirror_dirs(app: &tauri::AppHandle) -> Result<Vec<std::path::PathBuf>, String> {
    use tauri::Manager;
    #[allow(unused_mut)]
    let mut dirs = vec![app.path().app_data_dir().map_err(|e| e.to_string())?];
    #[cfg(target_os = "ios")]
    {
        let group = crate::app_group::app_group_dir().inspect_err(|e| {
            log::error!(
                "[GROUP_NAME_MIRROR] no App Group container - the extension keeps old names: {e}"
            );
        })?;
        dirs.push(group);
    }
    Ok(dirs)
}

/// What [`store_group_names`] answers - typed, so the WebView never reads a reason out of prose.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub(crate) enum GroupNamesStored {
    /// Written, holding `held` names.
    #[cfg_attr(not(mobile), allow(dead_code))]
    Stored { held: usize },
    /// The install's cache key cannot be read (the Keychain before the first unlock, a failed
    /// creation): nothing written, the set stays owed. Rust says the transition (`KeyPresence`).
    #[cfg_attr(not(mobile), allow(dead_code))]
    NoKey,
    /// No native reader exists off a phone: nothing written.
    #[cfg_attr(mobile, allow(dead_code))]
    NoReader,
}

/// Restates the names of `user_id`'s groups (the account the rows belong to) into every copy a
/// native reader opens: `names` maps each group id to the name its row shows.
///
/// ASYNC, AND THE KEY READ AND THE WRITES RUN OFF THE MAIN THREAD (`spawn_blocking`, as
/// `with_app_mirror` in `push.rs`): iOS runs a SYNC command inline on the main thread, and the key
/// read goes through the keystore plugin (review of #4369).
#[tauri::command]
pub(crate) async fn store_group_names(
    app: tauri::AppHandle,
    user_id: String,
    names: BTreeMap<String, String>,
) -> Result<GroupNamesStored, String> {
    log::debug!(
        "[GROUP_NAME_MIRROR] store_group_names: {} group(s)",
        names.len()
    );
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(mobile)]
        {
            // Sealed under the install's cache key; with none readable nothing is written.
            let Ok(key) = crate::native_cache::app_cache_key(&app) else {
                return Ok(GroupNamesStored::NoKey);
            };
            // Held across the writes into the App Group: an app suspended mid-write is killed
            // (`0xdead10cc`, `app_group::BackgroundTime`).
            #[cfg(target_os = "ios")]
            let _background = crate::app_group::BackgroundTime::begin(c"canari-group-names");
            let mut held = 0;
            for dir in mirror_dirs(&app)? {
                held = replace_group_names(&dir, &user_id, &key, &names)?;
            }
            Ok(GroupNamesStored::Stored { held })
        }
        #[cfg(not(mobile))]
        {
            // No native push reader exists off a phone; the WebView never asks there.
            let _ = (app, user_id, names);
            log::warn!(
                "[GROUP_NAME_MIRROR] store_group_names called off a phone - nothing written"
            );
            Ok(GroupNamesStored::NoReader)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Removes `user_id`'s copy at sign-out: a group's name is the members' word, and outlives the
/// session no more than the WebView's rows do. A copy of another account is left alone.
#[tauri::command]
pub(crate) fn forget_group_names(app: tauri::AppHandle, user_id: String) -> Result<bool, String> {
    log::debug!("[GROUP_NAME_MIRROR] forget_group_names");
    let mut removed = false;
    let mut first_error: Option<String> = None;
    for dir in mirror_dirs(&app)? {
        match remove_group_names_of(&dir, &user_id) {
            Ok(r) => removed |= r,
            Err(e) => {
                log::error!("[GROUP_NAME_MIRROR] a copy was not removed at sign-out: {e}");
                first_error.get_or_insert(e);
            }
        }
    }
    match first_error {
        Some(e) => Err(e),
        None => Ok(removed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("canari-group-names-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    const OWNER: &str = "ab";
    const KEY: CacheKey = [7u8; 32];

    #[test]
    fn a_write_restates_the_whole_set_and_the_lookup_reads_it() {
        let dir = temp_dir("restate");
        assert_eq!(
            replace_group_names(
                &dir,
                OWNER,
                &KEY,
                &names(&[("g1", " Les ROOTz "), ("g2", "B")])
            ),
            Ok(2)
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Les ROOTz".into())
        );
        replace_group_names(&dir, OWNER, &KEY, &names(&[("g2", "B2")])).unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::NotHeld),
            "a group the WebView no longer names leaves the copy"
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g2"),
            Ok("B2".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_malformed_entry_is_skipped_and_a_long_name_cut() {
        let dir = temp_dir("malformed");
        let long = "x".repeat(NAME_MAX_CHARS + 10);
        let held = replace_group_names(
            &dir,
            OWNER,
            &KEY,
            &names(&[("", "A"), ("g1", "   "), ("g2", &long), ("g\n3", "C")]),
        );
        assert_eq!(held, Ok(1));
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g2")
                .unwrap()
                .chars()
                .count(),
            NAME_MAX_CHARS
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn only_the_owners_copy_answers_and_only_the_owner_removes_it() {
        let dir = temp_dir("owner");
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::NoFile)
        );
        replace_group_names(&dir, "other", &KEY, &names(&[("g1", "A")])).unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::OtherAccount)
        );
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(false));
        assert!(dir.join(GROUP_NAMES_FILE).exists());
        assert_eq!(remove_group_names_of(&dir, "OTHER"), Ok(true));
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        replace_group_names(&dir, OWNER, &KEY, &names(&[("g1", "A")])).unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, None, "g1"),
            Err(GroupNameAbsent::NoKey)
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&[8u8; 32]), "g1"),
            Err(GroupNameAbsent::Unreadable),
            "another install's key opens nothing"
        );
        std::fs::write(dir.join(GROUP_NAMES_FILE), "not json").unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::Unreadable)
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn no_owner_writes_nothing() {
        let dir = temp_dir("no-owner");
        assert!(replace_group_names(&dir, " ", &KEY, &names(&[("g1", "A")])).is_err());
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// No name is on disk in the clear, and a sealed set moved under another owner's clear tag is
    /// refused by the owner inside the seal.
    #[test]
    fn the_names_are_sealed_and_bound_to_their_owner() {
        let dir = temp_dir("sealed");
        replace_group_names(&dir, OWNER, &KEY, &names(&[("g1", "Les ROOTz")])).unwrap();
        let raw = std::fs::read_to_string(dir.join(GROUP_NAMES_FILE)).unwrap();
        assert!(!raw.contains("ROOTz"), "{raw}");
        let mut root: serde_json::Value = serde_json::from_str(&raw).unwrap();
        root["userId"] = "cd".into();
        std::fs::write(dir.join(GROUP_NAMES_FILE), root.to_string()).unwrap();
        assert_eq!(
            lookup_group_name(&dir, "cd", Some(&KEY), "g1"),
            Err(GroupNameAbsent::Unreadable)
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
