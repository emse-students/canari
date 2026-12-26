//! `channel_names.json`: the community and salon names this account's device shows, mirrored for
//! the native push path (sealed community state, slice E2c - docs/wiki/protocols/sealed-names-slice-e2-cd.md).
//!
//! Until E3 the server composes a salon push title (`<community> - #<salon>`) from the plaintext
//! names it still holds, and sends both names in the payload. At E3 the server stops holding them,
//! so the DEVICE composes the title. The FCM service, the iOS extension and `canari_push.mm` cannot
//! ask the WebView, so the WebView restates the names it shows here (`channelNameMirror.ts`) and the
//! one Rust title rule ([`compose_channel_title`]) reads them. What is mirrored is exactly what the
//! lists draw (the opened sealed record when there is one, E2a), so a banner and a row never differ.
//!
//! **SEALED AT REST**, as `group_names.json` is (`native_cache`, `Purpose::ChannelNames`): a name is
//! the community's word (principle 1) and the file sits where a background process reads it. The
//! file is `{"userId": <owner>, "salons": <base64 of the sealed {"userId", "salons": {<salon id>:
//! {"w": <community name>, "n": <salon name>}}}>}`: the owner is in the clear so the sign-out and
//! the account deletion can prove whose copy it is with no key, and again INSIDE the seal, which a
//! reader compares. With no cache key nothing is written and nothing sealed is read.
//!
//! One file per install, so a reader uses it only when the owner is the account in
//! `push_context.json`, a write for another owner REPLACES it, and the removals touch only the
//! owner's. Every write restates the whole set (a salon left or renamed never lingers). Written
//! through a temporary file renamed over the old one: a reader in another process never sees half
//! a file. The WebView is the ONLY writer (no push teaches this copy), so there is no lock.
//!
//! The data directory holds the copy the Android service and `canari_push.mm` read; on iOS the same
//! copy is restated into the App Group the notification extension reads. No key is handled and no
//! MLS state touched.

use std::collections::BTreeMap;
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;

use crate::native_cache::{
    open_file, remove_scratch_of, scratch_owner, seal_file, write_synced, CacheKey, Opened,
    Purpose, ScratchOwner,
};

/// The file every native reader opens, in the app's data directory.
pub(crate) const CHANNEL_NAMES_FILE: &str = "channel_names.json";

/// The scratch file a write renames over [`CHANNEL_NAMES_FILE`]: a crash between the write and the
/// rename leaves it behind, so every removal of the copy removes it too.
pub(crate) const CHANNEL_NAMES_TMP_FILE: &str = "channel_names.json.tmp";

/// At most this many salons are kept (the last ids go first, deterministically).
pub(crate) const CHANNEL_NAMES_MAX: usize = 5000;

/// The longest name kept, in characters; a longer one is truncated, never refused.
const NAME_MAX_CHARS: usize = 200;

/// The longest salon id kept. Salon ids are uuids (36 characters), possibly `channel_`-prefixed.
const KEY_MAX_CHARS: usize = 200;

/// The names of one salon: its community's and its own.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct SalonNames {
    /// The community's name; empty when the device does not hold one (the title is then `#<salon>`).
    #[serde(rename = "w", default)]
    pub workspace: String,
    /// The salon's name, never empty in a held entry.
    #[serde(rename = "n")]
    pub name: String,
}

/// The salon id in the form the pushes carry it: no `channel_` prefix, trimmed, lower case.
pub(crate) fn salon_key(id: &str) -> String {
    id.trim().trim_start_matches("channel_").to_lowercase()
}

/// Whether `key` may name a salon: non-empty, bounded, no control character.
fn is_key(key: &str) -> bool {
    !key.is_empty() && key.chars().count() <= KEY_MAX_CHARS && !key.chars().any(char::is_control)
}

/// The title a salon push carries: `<community> - #<salon>`, or `#<salon>` with no community name.
/// The ONE rule, spelled the same by the server (`buildChannelPushTitle`) and the Kotlin service; the
/// native readers' slices (Kotlin, iOS) call this one or pin theirs to the server's cases.
pub(crate) fn compose_channel_title(workspace: &str, salon: &str) -> String {
    if workspace.is_empty() {
        format!("#{salon}")
    } else {
        format!("{workspace} - #{salon}")
    }
}

/// Seals `salons` for `owner` and writes it through a temporary file renamed over the old one.
fn write_set(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    salons: &BTreeMap<String, SalonNames>,
) -> Result<(), String> {
    let inner = serde_json::json!({ "userId": owner, "salons": salons });
    let sealed = seal_file(key, Purpose::ChannelNames, inner.to_string().as_bytes());
    let root = serde_json::json!({ "userId": owner, "salons": STANDARD.encode(sealed) });
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(CHANNEL_NAMES_TMP_FILE);
    write_synced(&tmp, root.to_string().as_bytes())
        .and_then(|()| std::fs::rename(&tmp, dir.join(CHANNEL_NAMES_FILE)))
        .map_err(|e| format!("write {CHANNEL_NAMES_FILE}: {e}"))
}

/// Replaces `{dir}/channel_names.json` with `salons` for `owner` and returns how many it holds.
///
/// An entry with no usable key or no salon name is skipped and counted; names are trimmed and cut at
/// [`NAME_MAX_CHARS`]; keys go through [`salon_key`]. Over [`CHANNEL_NAMES_MAX`] the last keys go
/// first. The set is sealed under `key` (the module doc).
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn replace_channel_names(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    salons: &BTreeMap<String, SalonNames>,
) -> Result<usize, String> {
    let owner = owner.trim().to_lowercase();
    if owner.is_empty() {
        log::error!("[CHANNEL_NAME_MIRROR] refused: no owner");
        return Err("no owner".to_string());
    }
    let mut kept = BTreeMap::new();
    let mut skipped = 0usize;
    for (id, names) in salons {
        let id = salon_key(id);
        let name: String = names.name.trim().chars().take(NAME_MAX_CHARS).collect();
        let workspace: String = names
            .workspace
            .trim()
            .chars()
            .take(NAME_MAX_CHARS)
            .collect();
        if !is_key(&id) || name.is_empty() {
            skipped += 1;
            continue;
        }
        kept.insert(id, SalonNames { workspace, name });
    }
    if kept.len() > CHANNEL_NAMES_MAX {
        log::warn!(
            "[CHANNEL_NAME_MIRROR] {} salons held, keeping the first {CHANNEL_NAMES_MAX}",
            kept.len()
        );
        let drop: Vec<String> = kept.keys().skip(CHANNEL_NAMES_MAX).cloned().collect();
        for id in drop {
            kept.remove(&id);
        }
    }
    if skipped > 0 {
        log::warn!("[CHANNEL_NAME_MIRROR] {skipped} entr(ies) skipped: no key or no salon name");
    }
    write_set(dir, &owner, key, &kept)?;
    log::debug!("[CHANNEL_NAME_MIRROR] {} salon(s) written", kept.len());
    Ok(kept.len())
}

/// Removes `{dir}/channel_names.json` ONLY when it names `owner`: an unknown or other owner is never a
/// licence to delete. A leftover scratch file (a killed write) goes on the same proof, by its own
/// clear owner. Returns whether a file was removed.
pub(crate) fn remove_channel_names_of(dir: &Path, owner: &str) -> Result<bool, String> {
    log::debug!("[CHANNEL_NAME_MIRROR] remove_channel_names_of");
    let owner = owner.trim().to_lowercase();
    let path = dir.join(CHANNEL_NAMES_FILE);
    match std::fs::metadata(&path) {
        Ok(_) if scratch_owner(&path) == ScratchOwner::Named(owner.clone()) => {
            std::fs::remove_file(&path).map_err(|e| format!("remove {CHANNEL_NAMES_FILE}: {e}"))?;
            remove_scratch(dir, &owner)?;
            log::info!("[CHANNEL_NAME_MIRROR] {CHANNEL_NAMES_FILE} of the account removed");
            Ok(true)
        }
        Ok(_) => {
            log::info!(
                "[CHANNEL_NAME_MIRROR] {CHANNEL_NAMES_FILE} is not this account's - left alone"
            );
            Ok(false)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => remove_scratch(dir, &owner),
        Err(e) => Err(format!("read {CHANNEL_NAMES_FILE}: {e}")),
    }
}

/// Removes a leftover scratch file at `owner`'s sign-out ([`remove_scratch_of`]); whether one was removed.
fn remove_scratch(dir: &Path, owner: &str) -> Result<bool, String> {
    remove_scratch_of(
        &dir.join(CHANNEL_NAMES_TMP_FILE),
        owner,
        "CHANNEL_NAME_MIRROR",
    )
}

/// Why the copy could not title a salon, for the native caller's line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ChannelNameAbsent {
    /// No file: a device that has not opened this build yet, or a fresh install.
    NoFile,
    /// The file is another account's.
    OtherAccount,
    /// The file could not be read or parsed, or its seal did not open - a fault.
    Unreadable,
    /// The platform handed no cache key: nothing sealed is read.
    NoKey,
    /// The file is this account's and holds no such salon.
    NotHeld,
}

#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
impl ChannelNameAbsent {
    /// The token the native callers log.
    pub(crate) fn token(self) -> &'static str {
        match self {
            ChannelNameAbsent::NoFile => "no-channel-name-file",
            ChannelNameAbsent::OtherAccount => "channel-names-other-account",
            ChannelNameAbsent::Unreadable => "channel-names-unreadable",
            ChannelNameAbsent::NoKey => "channel-names-no-key",
            ChannelNameAbsent::NotHeld => "channel-name-not-held",
        }
    }
}

/// The set `{dir}/channel_names.json` holds when the file is `viewer`'s, opened with the install's
/// cache `key`. Only a sealed set is read: this build never writes one in the clear.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn read_set(
    dir: &Path,
    viewer: &str,
    key: Option<&CacheKey>,
) -> Result<BTreeMap<String, SalonNames>, ChannelNameAbsent> {
    let bytes = match std::fs::read(dir.join(CHANNEL_NAMES_FILE)) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Err(ChannelNameAbsent::NoFile)
        }
        Err(_) => return Err(ChannelNameAbsent::Unreadable),
    };
    let root: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| ChannelNameAbsent::Unreadable)?;
    let viewer = viewer.trim().to_lowercase();
    if root.get("userId").and_then(|o| o.as_str()) != Some(viewer.as_str()) {
        return Err(ChannelNameAbsent::OtherAccount);
    }
    let key = key.ok_or(ChannelNameAbsent::NoKey)?;
    let sealed = root
        .get("salons")
        .and_then(|g| g.as_str())
        .and_then(|b| STANDARD.decode(b).ok())
        .ok_or(ChannelNameAbsent::Unreadable)?;
    let inner: serde_json::Value = match open_file(key, Purpose::ChannelNames, &sealed) {
        Ok(Opened::Sealed(plain)) => {
            serde_json::from_slice(&plain).map_err(|_| ChannelNameAbsent::Unreadable)?
        }
        Ok(Opened::Plaintext(_)) | Err(_) => return Err(ChannelNameAbsent::Unreadable),
    };
    // The owner inside the seal is the one compared: the clear one only routes a removal.
    if inner.get("userId").and_then(|o| o.as_str()) != Some(viewer.as_str()) {
        return Err(ChannelNameAbsent::Unreadable);
    }
    let salons = inner.get("salons").cloned().unwrap_or_default();
    serde_json::from_value(salons).map_err(|_| ChannelNameAbsent::Unreadable)
}

/// The push title the copy composes for `channel_id` when the file is `viewer`'s, opened with the
/// install's cache `key` ([`read_set`], [`compose_channel_title`]).
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn lookup_channel_title(
    dir: &Path,
    viewer: &str,
    key: Option<&CacheKey>,
    channel_id: &str,
) -> Result<String, ChannelNameAbsent> {
    let set = read_set(dir, viewer, key)?;
    let held = set
        .get(&salon_key(channel_id))
        .ok_or(ChannelNameAbsent::NotHeld)?;
    Ok(compose_channel_title(&held.workspace, &held.name))
}

/// What the Android reader (`nativeChannelNames`) is answered for `channel_id`: the held names and
/// the title [`compose_channel_title`] makes of them, or the TOKEN saying why the copy holds none
/// ([`ChannelNameAbsent::token`]). One JSON object, so the Kotlin service reads typed fields and never
/// a reason out of prose: `{"title","workspace","channel"}` or `{"title":null,"reason":"<token>"}`.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn channel_names_answer(
    dir: &Path,
    viewer: &str,
    key: Option<&CacheKey>,
    channel_id: &str,
) -> serde_json::Value {
    log::debug!("[CHANNEL_NAME_MIRROR] channel_names_answer");
    let held = read_set(dir, viewer, key).and_then(|set| {
        set.get(&salon_key(channel_id))
            .cloned()
            .ok_or(ChannelNameAbsent::NotHeld)
    });
    match held {
        Ok(names) => serde_json::json!({
            "title": compose_channel_title(&names.workspace, &names.name),
            "workspace": names.workspace,
            "channel": names.name,
        }),
        Err(absent) => serde_json::json!({ "title": null, "reason": absent.token() }),
    }
}

/// The directories this account's copy lives in: the data directory, and on iOS the App Group the
/// extension reads (as `group_names::mirror_dirs`).
fn mirror_dirs(app: &tauri::AppHandle) -> Result<Vec<std::path::PathBuf>, String> {
    use tauri::Manager;
    #[allow(unused_mut)]
    let mut dirs = vec![app.path().app_data_dir().map_err(|e| e.to_string())?];
    #[cfg(target_os = "ios")]
    {
        let group = crate::app_group::app_group_dir().inspect_err(|e| {
            log::error!(
                "[CHANNEL_NAME_MIRROR] no App Group container - the extension keeps old names: {e}"
            );
        })?;
        dirs.push(group);
    }
    Ok(dirs)
}

/// What [`store_channel_names`] answers - typed, so the WebView never reads a reason out of prose.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "camelCase")]
pub(crate) enum ChannelNamesStored {
    /// Written, holding `held` salons.
    #[cfg_attr(not(mobile), allow(dead_code))]
    Stored { held: usize },
    /// The install's cache key cannot be read: nothing written, the set stays owed.
    #[cfg_attr(not(mobile), allow(dead_code))]
    NoKey,
    /// No native reader exists off a phone: nothing written.
    #[cfg_attr(mobile, allow(dead_code))]
    NoReader,
}

/// Restates the salons of `user_id`'s communities (the account the rows belong to): `salons` maps each
/// salon id to its names. ASYNC, the key read and the write off the main thread (`spawn_blocking`):
/// iOS runs a SYNC command inline on the main thread and the key read goes through the keystore plugin.
#[tauri::command]
pub(crate) async fn store_channel_names(
    app: tauri::AppHandle,
    user_id: String,
    salons: BTreeMap<String, SalonNames>,
) -> Result<ChannelNamesStored, String> {
    log::debug!(
        // log-safe: a count of salons.
        "[CHANNEL_NAME_MIRROR] store_channel_names: {} salon(s)",
        salons.len()
    );
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(mobile)]
        {
            let Ok(key) = crate::native_cache::app_cache_key(&app) else {
                return Ok(ChannelNamesStored::NoKey);
            };
            // Held across the writes into the App Group: an app suspended mid-write is killed
            // (`0xdead10cc`, `app_group::BackgroundTime`).
            #[cfg(target_os = "ios")]
            let _background = crate::app_group::BackgroundTime::begin(c"canari-channel-names");
            let mut held = 0;
            for dir in mirror_dirs(&app)? {
                held = replace_channel_names(&dir, &user_id, &key, &salons)?;
            }
            Ok(ChannelNamesStored::Stored { held })
        }
        #[cfg(not(mobile))]
        {
            let _ = (app, user_id, salons);
            log::warn!(
                "[CHANNEL_NAME_MIRROR] store_channel_names called off a phone - nothing written"
            );
            Ok(ChannelNamesStored::NoReader)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Removes `user_id`'s copy at sign-out: a name outlives the session no more than the WebView's rows
/// do. A copy of another account is left alone.
#[tauri::command]
pub(crate) fn forget_channel_names(app: tauri::AppHandle, user_id: String) -> Result<bool, String> {
    log::debug!("[CHANNEL_NAME_MIRROR] forget_channel_names");
    let mut removed = false;
    let mut first_error: Option<String> = None;
    for dir in mirror_dirs(&app)? {
        match remove_channel_names_of(&dir, &user_id) {
            Ok(r) => removed |= r,
            Err(e) => {
                log::error!("[CHANNEL_NAME_MIRROR] a copy was not removed at sign-out: {e}");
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

    const OWNER: &str = "ab";
    const KEY: CacheKey = [7u8; 32];

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "canari-channel-names-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn salons(rows: &[(&str, &str, &str)]) -> BTreeMap<String, SalonNames> {
        rows.iter()
            .map(|(id, w, n)| {
                (
                    id.to_string(),
                    SalonNames {
                        workspace: w.to_string(),
                        name: n.to_string(),
                    },
                )
            })
            .collect()
    }

    #[test]
    fn the_android_answer_carries_both_names_and_the_title_or_a_token() {
        let dir = temp_dir("answer");
        replace_channel_names(&dir, OWNER, &KEY, &salons(&[("s1", "BDE", "general")])).unwrap();
        let held = channel_names_answer(&dir, OWNER, Some(&KEY), "channel_S1");
        assert_eq!(held["title"], "BDE - #general");
        assert_eq!(held["workspace"], "BDE");
        assert_eq!(held["channel"], "general");
        let absent = |ans: serde_json::Value| ans["reason"].as_str().unwrap().to_string();
        assert_eq!(
            absent(channel_names_answer(&dir, OWNER, Some(&KEY), "s9")),
            "channel-name-not-held"
        );
        assert_eq!(
            absent(channel_names_answer(&dir, "cd", Some(&KEY), "s1")),
            "channel-names-other-account"
        );
        assert_eq!(
            absent(channel_names_answer(&dir, OWNER, None, "s1")),
            "channel-names-no-key"
        );
        let none = temp_dir("answer-none");
        let nofile = channel_names_answer(&none, OWNER, Some(&KEY), "s1");
        assert!(nofile["title"].is_null());
        assert_eq!(nofile["reason"], "no-channel-name-file");
    }

    #[test]
    fn the_title_rule_names_the_community_then_the_salon() {
        assert_eq!(compose_channel_title("BDE", "general"), "BDE - #general");
        assert_eq!(compose_channel_title("", "general"), "#general");
    }

    #[test]
    fn a_write_restates_the_whole_set_and_the_lookup_titles_from_it() {
        let dir = temp_dir("restate");
        let set = salons(&[("s1", " BDE ", " general "), ("s2", "", "solo")]);
        assert_eq!(replace_channel_names(&dir, OWNER, &KEY, &set), Ok(2));
        let title = |id: &str| lookup_channel_title(&dir, OWNER, Some(&KEY), id);
        assert_eq!(title("s1").as_deref(), Ok("BDE - #general"));
        assert_eq!(title("s2").as_deref(), Ok("#solo"));
        // A salon the second restatement leaves out is gone: the copy never lingers.
        replace_channel_names(&dir, OWNER, &KEY, &salons(&[("s2", "", "solo")])).unwrap();
        assert_eq!(title("s1"), Err(ChannelNameAbsent::NotHeld));
        assert_eq!(title("s2").as_deref(), Ok("#solo"));
    }

    #[test]
    fn the_channel_prefix_and_case_of_an_id_do_not_matter() {
        let dir = temp_dir("prefix");
        let id = "0A0B0C0D-0000-4000-8000-000000000001";
        replace_channel_names(
            &dir,
            OWNER,
            &KEY,
            &salons(&[(&format!("channel_{id}"), "W", "n")]),
        )
        .unwrap();
        for ask in [id.to_string(), id.to_lowercase(), format!("channel_{id}")] {
            assert_eq!(
                lookup_channel_title(&dir, OWNER, Some(&KEY), &ask).as_deref(),
                Ok("W - #n"),
                "{ask}"
            );
        }
    }

    #[test]
    fn a_nameless_or_keyless_entry_is_skipped_and_a_long_name_cut() {
        let dir = temp_dir("skip");
        let long = "x".repeat(NAME_MAX_CHARS + 50);
        let set = salons(&[("", "W", "n"), ("s1", "W", "  "), ("s2", "W", &long)]);
        assert_eq!(replace_channel_names(&dir, OWNER, &KEY, &set), Ok(1));
        let title = lookup_channel_title(&dir, OWNER, Some(&KEY), "s2").unwrap();
        assert_eq!(title.chars().count(), "W - #".len() + NAME_MAX_CHARS);
    }

    #[test]
    fn nothing_is_written_in_the_clear_and_the_seal_is_bound_to_key_and_owner() {
        let dir = temp_dir("seal");
        replace_channel_names(&dir, OWNER, &KEY, &salons(&[("s1", "Secret", "Hidden")])).unwrap();
        let raw = std::fs::read_to_string(dir.join(CHANNEL_NAMES_FILE)).unwrap();
        assert!(!raw.contains("Secret") && !raw.contains("Hidden"));
        let other_key: CacheKey = [9u8; 32];
        assert_eq!(
            lookup_channel_title(&dir, OWNER, Some(&other_key), "s1"),
            Err(ChannelNameAbsent::Unreadable)
        );
        assert_eq!(
            lookup_channel_title(&dir, OWNER, None, "s1"),
            Err(ChannelNameAbsent::NoKey)
        );
        assert_eq!(
            lookup_channel_title(&dir, "cd", Some(&KEY), "s1"),
            Err(ChannelNameAbsent::OtherAccount)
        );
        // A sealed set spliced under another owner's clear id does not open for that owner.
        let mut root: serde_json::Value = serde_json::from_str(&raw).unwrap();
        root["userId"] = "cd".into();
        std::fs::write(dir.join(CHANNEL_NAMES_FILE), root.to_string()).unwrap();
        assert_eq!(
            lookup_channel_title(&dir, "cd", Some(&KEY), "s1"),
            Err(ChannelNameAbsent::Unreadable)
        );
    }

    #[test]
    fn another_accounts_write_replaces_and_a_missing_file_is_named() {
        let dir = temp_dir("owner");
        assert_eq!(
            lookup_channel_title(&dir, OWNER, Some(&KEY), "s1"),
            Err(ChannelNameAbsent::NoFile)
        );
        replace_channel_names(&dir, OWNER, &KEY, &salons(&[("s1", "A", "a")])).unwrap();
        replace_channel_names(&dir, "cd", &KEY, &salons(&[("s9", "B", "b")])).unwrap();
        assert_eq!(
            lookup_channel_title(&dir, OWNER, Some(&KEY), "s1"),
            Err(ChannelNameAbsent::OtherAccount)
        );
        assert_eq!(
            lookup_channel_title(&dir, "cd", Some(&KEY), "s9").as_deref(),
            Ok("B - #b")
        );
        assert!(replace_channel_names(&dir, " ", &KEY, &salons(&[])).is_err());
        // The tokens the native callers log are stable words, one per absence.
        assert_eq!(ChannelNameAbsent::NoFile.token(), "no-channel-name-file");
        assert_eq!(ChannelNameAbsent::NotHeld.token(), "channel-name-not-held");
    }

    #[test]
    fn the_removal_touches_only_its_own_accounts_copy_and_the_scratch() {
        let dir = temp_dir("remove");
        replace_channel_names(&dir, OWNER, &KEY, &salons(&[("s1", "A", "a")])).unwrap();
        assert_eq!(remove_channel_names_of(&dir, "cd"), Ok(false));
        assert!(dir.join(CHANNEL_NAMES_FILE).exists());
        std::fs::write(dir.join(CHANNEL_NAMES_TMP_FILE), r#"{"userId":"ab"}"#).unwrap();
        assert_eq!(remove_channel_names_of(&dir, " AB "), Ok(true));
        assert!(!dir.join(CHANNEL_NAMES_FILE).exists());
        assert!(!dir.join(CHANNEL_NAMES_TMP_FILE).exists());
        // No main file: a leftover scratch alone is still removed.
        std::fs::write(dir.join(CHANNEL_NAMES_TMP_FILE), r#"{"userId":"cd"}"#).unwrap();
        assert_eq!(remove_channel_names_of(&dir, OWNER), Ok(false));
        assert!(dir.join(CHANNEL_NAMES_TMP_FILE).exists());
        std::fs::write(dir.join(CHANNEL_NAMES_TMP_FILE), r#"{"userId":"ab"}"#).unwrap();
        assert_eq!(remove_channel_names_of(&dir, OWNER), Ok(true));
        // A killed write leaves a half file that names nobody: the sign-out removes it.
        std::fs::write(dir.join(CHANNEL_NAMES_TMP_FILE), r#"{"userId":"a"#).unwrap();
        assert_eq!(remove_channel_names_of(&dir, OWNER), Ok(true));
        assert!(!dir.join(CHANNEL_NAMES_TMP_FILE).exists());
        assert_eq!(remove_channel_names_of(&dir, OWNER), Ok(false));
    }
}
