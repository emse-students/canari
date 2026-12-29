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
//!
//! **THE COPY ALSO LEARNS FROM A PUSH** ([`learn_group_name`]): a group named or renamed while the app
//! is closed would leave a missing or stale copy until the WebView next ran, so the native push
//! decrypt writes the name statement it already decrypted, by the app's own order
//! ([`name_supersedes`], pinned to `groupName.ts` by `libs/contracts/group-name-order.cases.json`).
//! The sealed inner then also carries `standing` per group (server time, rank, rename date), and every
//! read-merge-write holds the `group_names.lock` file: the app and the iOS extension never tear or
//! lose each other's update. No key is handled and no MLS state touched.

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::Path;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;

use crate::native_cache::{
    open_file, remove_scratch_of, seal_file, write_synced, CacheKey, Opened, Purpose,
};

/// The file every native reader opens, in the app's data directory (and, on iOS, in the App Group
/// container the notification extension reads).
pub(crate) const GROUP_NAMES_FILE: &str = "group_names.json";

/// The scratch file a write renames over [`GROUP_NAMES_FILE`]: a crash between the write and the
/// rename leaves it behind, so every removal of the copy removes it too.
pub(crate) const GROUP_NAMES_TMP_FILE: &str = "group_names.json.tmp";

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

/// The lock file beside the copy: every writer holds an exclusive OS lock on it for its whole
/// read-merge-write, so two processes (the app and the iOS notification extension) never lose each
/// other's update.
const GROUP_NAMES_LOCK_FILE: &str = "group_names.lock";

/// How far the server's acceptance time of a statement may lie from the `sentAt` its author signed
/// inside the frame, either way: the app's `BUNDLE_SERVER_TIME_SKEW_MS` (`messageTime.ts`).
pub(crate) const SERVER_TIME_SKEW_MS: i64 = 24 * 60 * 60 * 1000;

/// Where a group's name stands, as the app orders it (`groupName.ts`, `nameStanding`): the server time
/// that dates it, whether it is a silent STATEMENT (`groupNamed`) rather than a RENAME, and for an
/// ANSWER the date of the rename it restates. The WebView sends it per group (`nameAt`,
/// `nameFromStatement`, `nameRenameAt` of the row).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NameStanding {
    pub at: i64,
    #[serde(default)]
    pub statement: bool,
    #[serde(default)]
    pub rename_at: Option<i64>,
}

impl NameStanding {
    /// The (rank, date) the order compares: 2 a rename, 1 an answer restating one (dated by that
    /// rename), 0 a plain statement.
    fn order(&self) -> (u8, i64) {
        if !self.statement {
            return (2, self.at);
        }
        match self.rename_at {
            None => (0, self.at),
            Some(rename_at) => (1, rename_at),
        }
    }

    /// Reads one back from the sealed set; `None` for a value that dates nothing (no positive `at`),
    /// which is an undated name. A rename carries no rename date: only an answer does
    /// (`nameRankFields`).
    fn from_json(value: &serde_json::Value) -> Option<Self> {
        let mut parsed: Self = serde_json::from_value(value.clone()).ok()?;
        if parsed.at <= 0 {
            return None;
        }
        parsed.rename_at = parsed.rename_at.filter(|at| *at > 0 && parsed.statement);
        Some(parsed)
    }
}

/// Reads the standings the WebView sent, one by one: a standing that does not read (a fraction, a
/// negative date, a wrong type) dates NOTHING for its group - an undated name - and never fails the
/// others, so one crafted value cannot freeze the whole copy (the command used to refuse the entire call).
#[cfg_attr(not(any(mobile, test)), allow(dead_code))]
pub(crate) fn standings_from_json(
    raw: &BTreeMap<String, serde_json::Value>,
) -> BTreeMap<String, NameStanding> {
    let mut out = BTreeMap::new();
    for (id, value) in raw {
        match NameStanding::from_json(value) {
            Some(standing) => {
                out.insert(id.clone(), standing);
            }
            None => log::warn!(
                // log-safe: a group-id prefix only.
                "[GROUP_NAME_MIRROR] an unreadable standing for group {} - the name is held undated",
                id.get(..8).unwrap_or(id)
            ),
        }
    }
    out
}

/// True for what the app never shows as a name: a uuid, a 40+ hex id, a `channel_` id (`isRawId`,
/// `rawId.ts`).
fn is_raw_id(value: &str) -> bool {
    let v = value.trim();
    let uuid = v.len() == 36
        && v.char_indices().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => c == '-',
            _ => c.is_ascii_hexdigit(),
        });
    let hex = v.len() >= 40 && v.chars().all(|c| c.is_ascii_hexdigit());
    uuid || hex || v.starts_with("channel_")
}

/// Does the name `next` (standing `next_standing`) supersede the name `held` (standing
/// `held_standing`, `None` when undated)? THE APP'S RULE, `groupNameSupersedes`: any dated statement
/// beats an undated name; a rename beats an answer beats a plain statement whatever the dates; within a
/// rank the later date wins, and a tie goes to the larger name - compared as UTF-16 code units, as
/// JavaScript's `>` does, so two devices holding the same pair agree whichever reads it.
pub(crate) fn name_supersedes(
    next: &str,
    next_standing: &NameStanding,
    held: &str,
    held_standing: Option<&NameStanding>,
) -> bool {
    let Some(held_standing) = held_standing else {
        return true;
    };
    match next_standing.order().cmp(&held_standing.order()) {
        Ordering::Greater => true,
        Ordering::Less => false,
        Ordering::Equal => next.encode_utf16().cmp(held.encode_utf16()) == Ordering::Greater,
    }
}

/// Why a name statement read off a push is not taken - the app's `GroupNameRefusal` tokens
/// (`groupName.ts`), one per cause.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NameRefusal {
    NotAName,
    EmptyName,
    NoServerTime,
    NoSignedTime,
    ServerTimeOutOfBound,
    UnboundedRenameTime,
    /// The name is a raw id or the group's own id: a placeholder, never a name (the filter
    /// `heldGroupNames` applies to the set the app restates).
    PlaceholderName,
}

impl NameRefusal {
    /// The token the native callers log.
    pub(crate) fn token(self) -> &'static str {
        match self {
            NameRefusal::NotAName => "not-a-name",
            NameRefusal::EmptyName => "empty-name",
            NameRefusal::NoServerTime => "no-server-time",
            NameRefusal::NoSignedTime => "no-signed-time",
            NameRefusal::ServerTimeOutOfBound => "server-time-out-of-bound",
            NameRefusal::UnboundedRenameTime => "unbounded-rename-time",
            NameRefusal::PlaceholderName => "placeholder-name",
        }
    }
}

/// A group name read off a frame, with the standing it would take.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct DatedName {
    pub name: String,
    pub standing: NameStanding,
}

/// The name a frame's data carries under `key`, trimmed: the one check a statement and a relayed name
/// share (a string, not empty once trimmed).
fn name_field<'a>(data: &'a serde_json::Value, key: &str) -> Result<&'a str, NameRefusal> {
    let name = data
        .get(key)
        .and_then(|n| n.as_str())
        .ok_or(NameRefusal::NotAName)?
        .trim();
    if name.is_empty() {
        return Err(NameRefusal::EmptyName);
    }
    Ok(name)
}

/// Reads the name statement a push decrypt found (`proto_fields::name_statement_of`:
/// `{"event", "data", "sentAt"}`), dated by `server_at_ms`, the server's acceptance time of the frame
/// (the push's `createdAt`). `Ok(None)` for any other event: not a statement, nothing to learn.
///
/// THE APP'S READING, held to `applyRenameFrame` and `applyNameStatement`: a name empty once trimmed
/// is refused; the server time must be positive and lie within [`SERVER_TIME_SKEW_MS`] of the signed
/// `sentAt` (so a hostile server cannot lock a name in by stamping it far ahead); an ANSWER
/// (`data.answers` a string) must carry a positive `renameAt` no later than its own server time.
pub(crate) fn read_name_statement(
    statement: &serde_json::Value,
    server_at_ms: i64,
) -> Result<Option<DatedName>, NameRefusal> {
    let event = statement
        .get("event")
        .and_then(|e| e.as_str())
        .unwrap_or("");
    let rename = match event {
        "groupRenamed" => true,
        "groupNamed" => false,
        _ => return Ok(None),
    };
    let data: serde_json::Value = statement
        .get("data")
        .and_then(|d| d.as_str())
        .and_then(|d| serde_json::from_str(d).ok())
        .unwrap_or(serde_json::Value::Null);
    let name = name_field(&data, if rename { "newName" } else { "name" })?;
    if server_at_ms <= 0 {
        return Err(NameRefusal::NoServerTime);
    }
    let signed = statement
        .get("sentAt")
        .and_then(serde_json::Value::as_f64)
        // A whole millisecond count, as the app reads it (`positiveNumber`): `1.7e12` and
        // `1700000000000.0` are the same JSON number to TypeScript, so they are here.
        .filter(|a| a.is_finite() && a.fract() == 0.0)
        .map_or(0, |a| a as i64);
    if signed <= 0 {
        return Err(NameRefusal::NoSignedTime);
    }
    if (server_at_ms - signed).abs() > SERVER_TIME_SKEW_MS {
        return Err(NameRefusal::ServerTimeOutOfBound);
    }
    let rename_at = if !rename
        && data
            .get("answers")
            .is_some_and(serde_json::Value::is_string)
    {
        let at = data
            .get("renameAt")
            .and_then(serde_json::Value::as_f64)
            // A whole millisecond count, as the app reads it (`positiveNumber`, `groupName.ts`): a
            // fraction dates nothing, and the standing it would write is an integer.
            .filter(|a| {
                a.is_finite() && a.fract() == 0.0 && *a > 0.0 && (*a as i64) <= server_at_ms
            })
            .ok_or(NameRefusal::UnboundedRenameTime)?;
        Some(at as i64)
    } else {
        None
    };
    Ok(Some(DatedName {
        name: name.to_string(),
        standing: NameStanding {
            at: server_at_ms,
            statement: !rename,
            rename_at,
        },
    }))
}

/// The event word of a RELAYED name (`proto_fields::name_statement_of` builds it from a `memberAdded`
/// frame). NOT a statement: it never enters the order ([`name_supersedes`]); it is a provisional name
/// for a newcomer that holds none ([`learn_group_name`]).
pub(crate) const NAME_RELAY_EVENT: &str = "groupNameRelayed";

/// A name relayed by a `memberAdded` frame, and the people that frame adds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NameRelay {
    pub name: String,
    pub new_users: Vec<String>,
}

/// Reads a RELAYED name, `{"event": NAME_RELAY_EVENT, "data": {"name", "newUsers"}}` (data a JSON
/// string). It carries NO date and NO rank: every member's phone reads the visible frame and any member
/// can send one, so there is nothing in it to order by. `Ok(None)` for any other event.
pub(crate) fn read_name_relay(
    statement: &serde_json::Value,
) -> Result<Option<NameRelay>, NameRefusal> {
    if statement.get("event").and_then(|e| e.as_str()) != Some(NAME_RELAY_EVENT) {
        return Ok(None);
    }
    let data: serde_json::Value = statement
        .get("data")
        .and_then(|d| d.as_str())
        .and_then(|d| serde_json::from_str(d).ok())
        .unwrap_or(serde_json::Value::Null);
    let name = name_field(&data, "name")?.to_string();
    let new_users = data
        .get("newUsers")
        .and_then(|u| u.as_array())
        .map(|u| {
            u.iter()
                .filter_map(|v| v.as_str())
                .map(|v| v.trim().to_lowercase())
                .collect()
        })
        .unwrap_or_default();
    Ok(Some(NameRelay { name, new_users }))
}

/// The names and standings one sealed copy holds. A group with no standing is UNDATED.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(crate) struct HeldSet {
    pub names: BTreeMap<String, String>,
    pub standings: BTreeMap<String, NameStanding>,
    /// The groups whose name was only RELAYED by a `memberAdded` frame: PROVISIONAL, with no standing,
    /// and overridden by any other word ([`learn_group_name`]).
    pub relayed: std::collections::BTreeSet<String>,
    /// The groups the WebView KNOWS and shows with no name of its own (the ids of ALL its groups ride the
    /// restatement, named or not). A relay never meets one: only a group the WebView has never seen can be a
    /// newcomer's ([`learn_group_name`]).
    pub unnamed: std::collections::BTreeSet<String>,
    /// The FORMAT MARKER: this copy was written by a restatement that carried the known-unnamed ids. A copy
    /// without it predates them (an unattended update), so no relay is taken until the first restatement.
    pub restated: bool,
}

impl HeldSet {
    /// Keeps at most [`GROUP_NAMES_MAX`] known-unnamed markers, the last ids going first. A dropped marker
    /// reopens its group to a relayed name, so it is said loudly.
    fn cap_unnamed(&mut self) {
        let mut dropped = 0usize;
        while self.unnamed.len() > GROUP_NAMES_MAX {
            self.unnamed.pop_last();
            dropped += 1;
        }
        if dropped > 0 {
            log::error!(
                "[GROUP_NAME_MIRROR] over {GROUP_NAMES_MAX} known-unnamed groups - {dropped} markers dropped, those groups can take a relayed name"
            );
        }
    }

    /// Keeps at most [`GROUP_NAMES_MAX`] groups, the last keys going first - deterministic. Returns
    /// the ids it dropped, so a caller that just added one can say it was not kept.
    fn enforce_cap(&mut self) -> Vec<String> {
        if self.names.len() <= GROUP_NAMES_MAX {
            self.cap_unnamed();
            return Vec::new();
        }
        let excess = self.names.len() - GROUP_NAMES_MAX;
        let dropped: Vec<String> = self.names.keys().rev().take(excess).cloned().collect();
        for id in &dropped {
            self.names.remove(id);
            self.standings.remove(id);
            self.relayed.remove(id);
        }
        self.cap_unnamed();
        log::warn!("[GROUP_NAME_MIRROR] over {GROUP_NAMES_MAX} groups - {excess} dropped");
        dropped
    }

    /// The sealed inner document: `groups` always, `standing` only for a dated name.
    fn to_inner(&self, owner: &str) -> serde_json::Value {
        let standing: serde_json::Map<String, serde_json::Value> = self
            .standings
            .iter()
            .filter(|(id, _)| self.names.contains_key(*id))
            .filter_map(|(id, s)| Some((id.clone(), serde_json::to_value(s).ok()?)))
            .collect();
        let mut inner = serde_json::json!({ "userId": owner, "groups": self.names });
        if !standing.is_empty() {
            inner["standing"] = standing.into();
        }
        let relayed: Vec<&String> = self
            .relayed
            .iter()
            .filter(|id| self.names.contains_key(*id))
            .collect();
        if !relayed.is_empty() {
            inner["relayed"] = serde_json::json!(relayed);
        }
        let unnamed: Vec<&String> = self
            .unnamed
            .iter()
            .filter(|id| !self.names.contains_key(*id))
            .collect();
        if !unnamed.is_empty() {
            inner["unnamed"] = serde_json::json!(unnamed);
        }
        if self.restated {
            inner["restated"] = true.into();
        }
        inner
    }

    /// Reads a set out of an opened inner document (the owner already checked).
    fn from_inner(inner: &serde_json::Value) -> Self {
        let mut set = HeldSet::default();
        if let Some(groups) = inner.get("groups").and_then(|g| g.as_object()) {
            for (id, name) in groups {
                if let Some(name) = name.as_str().map(str::trim).filter(|n| !n.is_empty()) {
                    set.names.insert(id.clone(), name.to_string());
                }
            }
        }
        if let Some(standing) = inner.get("standing").and_then(|g| g.as_object()) {
            for (id, value) in standing {
                if !set.names.contains_key(id) {
                    continue;
                }
                if let Some(parsed) = NameStanding::from_json(value) {
                    set.standings.insert(id.clone(), parsed);
                }
            }
        }
        if let Some(relayed) = inner.get("relayed").and_then(|g| g.as_array()) {
            for id in relayed.iter().filter_map(|v| v.as_str()) {
                if set.names.contains_key(id) && !set.standings.contains_key(id) {
                    set.relayed.insert(id.to_string());
                }
            }
        }
        if let Some(unnamed) = inner.get("unnamed").and_then(|g| g.as_array()) {
            for id in unnamed.iter().filter_map(|v| v.as_str()) {
                if !set.names.contains_key(id) {
                    set.unnamed.insert(id.to_string());
                }
            }
        }
        set.restated = inner.get("restated").and_then(|r| r.as_bool()) == Some(true);
        set
    }
}

/// An exclusive lock on `{dir}/group_names.lock`, held until dropped: every read-merge-write of the
/// copy runs inside one ([`GROUP_NAMES_LOCK_FILE`]).
pub(crate) fn lock_names(dir: &Path) -> Result<std::fs::File, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(GROUP_NAMES_LOCK_FILE))
        .map_err(|e| format!("open {GROUP_NAMES_LOCK_FILE}: {e}"))?;
    super::push::lock_exclusive(&file).map_err(|e| format!("lock {GROUP_NAMES_LOCK_FILE}: {e}"))?;
    Ok(file)
}

/// Seals `set` for `owner` and writes it through a temporary file renamed over the old one. The
/// caller holds [`lock_names`].
fn write_set(dir: &Path, owner: &str, key: &CacheKey, set: &HeldSet) -> Result<(), String> {
    let sealed = seal_file(
        key,
        Purpose::GroupNames,
        set.to_inner(owner).to_string().as_bytes(),
    );
    let root = serde_json::json!({ "userId": owner, "groups": STANDARD.encode(sealed) });
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(GROUP_NAMES_TMP_FILE);
    write_synced(&tmp, root.to_string().as_bytes())
        .and_then(|()| std::fs::rename(&tmp, dir.join(GROUP_NAMES_FILE)))
        .map_err(|e| format!("write {GROUP_NAMES_FILE}: {e}"))
}

/// Replaces `{dir}/group_names.json` with `names` for `owner`, and returns how many it holds.
///
/// A malformed entry (no key, an empty name) is skipped and counted; a name is trimmed and cut at
/// [`NAME_MAX_CHARS`]. Over [`GROUP_NAMES_MAX`] the last keys go first - deterministic. The set is
/// sealed under `key` (the module doc).
///
/// `standings` dates the names the WebView holds (absent: undated). **A name the copy already holds
/// under a standing that SUPERSEDES the WebView's is kept** ([`name_supersedes`]): the push decrypt
/// may have read a rename the WebView has not processed yet, and restating the old name over it
/// would put it back. A group the WebView no longer names still leaves the copy.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn replace_group_names(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    names: &BTreeMap<String, String>,
    standings: &BTreeMap<String, NameStanding>,
) -> Result<usize, String> {
    replace_group_names_known(dir, owner, key, names, standings, &[])
}

/// [`replace_group_names`], plus `unnamed`: the ids of the groups the WebView shows with NO name. They
/// are recorded as KNOWN-UNNAMED, so a relayed name never lands on one ([`learn_group_name`]); a group
/// absent from both `names` and `unnamed` is one the WebView has never seen, and holds nothing after
/// the restatement.
pub(crate) fn replace_group_names_known(
    dir: &Path,
    owner: &str,
    key: &CacheKey,
    names: &BTreeMap<String, String>,
    standings: &BTreeMap<String, NameStanding>,
    unnamed: &[String],
) -> Result<usize, String> {
    let owner = owner.trim().to_lowercase();
    if owner.is_empty() {
        log::error!("[GROUP_NAME_MIRROR] refused: no owner");
        return Err("no owner".to_string());
    }
    let mut kept = HeldSet::default();
    let mut skipped = 0usize;
    for (id, name) in names {
        let id = id.trim();
        let name: String = name.trim().chars().take(NAME_MAX_CHARS).collect();
        if !is_key(id) || name.is_empty() {
            skipped += 1;
            continue;
        }
        kept.names.insert(id.to_string(), name);
        if let Some(standing) = standings.get(id).filter(|s| s.at > 0) {
            kept.standings.insert(id.to_string(), *standing);
        }
    }
    for id in unnamed {
        let id = id.trim();
        if is_key(id) && !kept.names.contains_key(id) {
            kept.unnamed.insert(id.to_string());
        }
    }
    kept.restated = true;
    let _lock = lock_names(dir)?;
    // A copy that is absent, another account's, or does not open holds nothing to keep.
    let held = match read_set(dir, &owner, Some(key)) {
        Ok(set) => set,
        Err(GroupNameAbsent::Unreadable) => {
            log::warn!(
                "[GROUP_NAME_MIRROR] the held copy is unreadable - replaced by the restatement"
            );
            HeldSet::default()
        }
        Err(_) => HeldSet::default(),
    };
    let mut kept_newer = 0usize;
    for id in kept.names.keys().cloned().collect::<Vec<_>>() {
        let (Some(held_name), Some(held_standing)) = (held.names.get(&id), held.standings.get(&id))
        else {
            continue;
        };
        if name_supersedes(
            held_name,
            held_standing,
            &kept.names[&id],
            kept.standings.get(&id),
        ) {
            kept.names.insert(id.clone(), held_name.clone());
            kept.standings.insert(id, *held_standing);
            kept_newer += 1;
        }
    }
    let _ = kept.enforce_cap();
    let count = kept.names.len();
    write_set(dir, &owner, key, &kept)?;
    log::debug!(
        // log-safe: three counts.
        "[GROUP_NAME_MIRROR] {count} held, {skipped} skipped, {kept_newer} kept over an older restatement"
    );
    Ok(count)
}

/// What [`learn_group_name`] did, as a token the native callers log (this crate's log reaches no
/// logger in a killed Android app or in the iOS extension).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum NameLesson {
    /// The statement superseded the held name and the copy now holds it.
    Taken,
    /// The copy already holds a name that supersedes it: the ordinary outcome of a frame read twice.
    NotNewer,
    /// A RELAYED name (a `memberAdded` frame's) met a copy that already holds a name of its own.
    AlreadyHeld,
    /// A RELAYED name met a copy written before the known-unnamed markers existed (or never restated): the
    /// WebView has not yet said which groups it knows, so no relay is taken until its first restatement.
    CopyPredatesMarkers,
    /// A RELAYED name from a frame that does not add THIS device's user: only a newcomer can lack the name.
    NotNewcomer,
    /// The frame is not a name statement the app would take.
    Refused(NameRefusal),
    /// The push declared the conversation a DM: its name is the peer's, never the members' to state
    /// (`withDatedGroupName`'s `not-a-group`).
    NotAGroup,
    /// The copy is full and the new group's entry was among those dropped.
    OverCap,
    /// The offered frame is not a name statement at all (another event): nothing to learn.
    NoStatement,
    /// The statement JSON the caller handed over could not be read - a fault.
    Unreadable,
    /// The copy could not take it: no key, or a held copy that does not open (the WebView's next
    /// restatement repairs that one).
    Skipped(GroupNameAbsent),
    /// The write failed.
    WriteFailed,
}

#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
impl NameLesson {
    /// The token the native callers log.
    pub(crate) fn token(self) -> String {
        match self {
            NameLesson::Taken => "learned".to_string(),
            NameLesson::NotNewer => "not-newer".to_string(),
            NameLesson::AlreadyHeld => "already-held".to_string(),
            NameLesson::NotNewcomer => "not-newcomer".to_string(),
            NameLesson::CopyPredatesMarkers => "copy-predates-markers".to_string(),
            NameLesson::Refused(cause) => format!("refused-{}", cause.token()),
            NameLesson::NotAGroup => "not-a-group".to_string(),
            NameLesson::OverCap => "over-cap".to_string(),
            NameLesson::NoStatement => "no-statement".to_string(),
            NameLesson::Unreadable => "statement-unreadable".to_string(),
            NameLesson::Skipped(absent) => format!("skipped-{}", absent.token()),
            NameLesson::WriteFailed => "write-failed".to_string(),
        }
    }
}

/// Teaches the copy the name a push decrypt just read: `statement_json` is
/// `proto_fields::name_statement_of`'s answer for the decrypted frame, `server_at_ms` the push's
/// `createdAt` (the server's acceptance of the frame), `is_group` the kind the push DECLARED
/// (`isGroup`): `Some(false)` is a DM and is refused (`NotAGroup`), `None` (the server could not
/// read the row) learns, as the app does for a conversation it holds no type for. It is taken ONLY when the app would take it:
/// [`read_name_statement`] then [`name_supersedes`] against what `{dir}/group_names.json` holds for
/// `group_id`, all under the lock every writer takes.
///
/// No key is handled beyond the install's cache key that seals the copy, and no MLS state is touched:
/// the plaintext was already decrypted. A copy that is absent, or another account's, is created or
/// replaced (the restatement's rule); one that does not open, or no key, is left alone.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn learn_group_name(
    dir: &Path,
    viewer: &str,
    key: Option<&CacheKey>,
    group_id: &str,
    statement_json: &str,
    server_at_ms: i64,
    is_group: Option<bool>,
) -> NameLesson {
    log::debug!(
        "[GROUP_NAME_MIRROR] learn_group_name: group={} serverAt={server_at_ms} isGroup={is_group:?}",
        group_id.get(..8).unwrap_or(group_id)
    );
    let Ok(statement) = serde_json::from_str::<serde_json::Value>(statement_json) else {
        log::error!("[GROUP_NAME_MIRROR] the offered name statement does not parse");
        return NameLesson::Unreadable;
    };
    // A RELAYED name (from a memberAdded frame) never enters the order: it is read by its own rule and
    // taken, provisionally, only by the newcomer that holds no name.
    let relayed = statement.get("event").and_then(|e| e.as_str()) == Some(NAME_RELAY_EVENT);
    let read = if relayed {
        read_name_relay(&statement).map(|r| r.map(|r| (r.name, None, Some(r.new_users))))
    } else {
        read_name_statement(&statement, server_at_ms)
            .map(|r| r.map(|d| (d.name, Some(d.standing), None)))
    };
    let (name, standing, new_users) = match read {
        Ok(Some(read)) => read,
        Ok(None) => return NameLesson::NoStatement,
        Err(cause) => {
            log::warn!(
                // log-safe: `cause.token()` is a fixed reason word, never the statement.
                "[GROUP_NAME_MIRROR] a name statement was refused: {}",
                cause.token()
            );
            return NameLesson::Refused(cause);
        }
    };
    if is_group == Some(false) {
        // A DM peer holds the same MLS group's keys and may send a rename frame, but the DM's title
        // is the peer's name: the push said so, and that is not for the frame to override.
        log::warn!(
            "[GROUP_NAME_MIRROR] a name statement in a conversation declared a DM - refused"
        );
        return NameLesson::NotAGroup;
    }
    let viewer = viewer.trim().to_lowercase();
    if let Some(new_users) = &new_users {
        // ONLY THE NEWCOMER can be missing the name: an existing member holds it, and a frame that
        // does not add this device's user is nothing for it to learn from.
        if !new_users.contains(&viewer) {
            log::debug!(
                "[GROUP_NAME_MIRROR] a relayed name for a frame adding someone else - ignored"
            );
            return NameLesson::NotNewcomer;
        }
    }
    let group_id = group_id.trim();
    if name == group_id || is_raw_id(&name) {
        log::warn!("[GROUP_NAME_MIRROR] the statement names the group by an id - refused");
        return NameLesson::Refused(NameRefusal::PlaceholderName);
    }
    let Some(key) = key else {
        log::warn!("[GROUP_NAME_MIRROR] no native cache key - the name is not learned");
        return NameLesson::Skipped(GroupNameAbsent::NoKey);
    };
    if viewer.is_empty() || !is_key(group_id) {
        log::error!("[GROUP_NAME_MIRROR] learn refused: no owner or an unusable group id");
        return NameLesson::Skipped(GroupNameAbsent::Unreadable);
    }
    let name: String = name.chars().take(NAME_MAX_CHARS).collect();
    let _lock = match lock_names(dir) {
        Ok(lock) => lock,
        Err(e) => {
            log::error!("[GROUP_NAME_MIRROR] {e}");
            return NameLesson::WriteFailed;
        }
    };
    let mut set = match read_set(dir, &viewer, Some(key)) {
        Ok(set) => set,
        // No copy yet, or another account's: this account's copy starts with the one name.
        Err(GroupNameAbsent::NoFile | GroupNameAbsent::OtherAccount) => HeldSet::default(),
        Err(absent) => {
            log::warn!(
                // log-safe: `absent.token()` is a fixed reason word.
                "[GROUP_NAME_MIRROR] the held copy cannot be read ({}) - the name is not learned",
                absent.token()
            );
            return NameLesson::Skipped(absent);
        }
    };
    if relayed {
        // PROVISIONAL: taken only where the copy holds no name of its own (a previous relay is replaced)
        // AND the WebView does not know the group: a known-unnamed group is an existing one, and a
        // forger could name every member as a newcomer. Stored with no standing, so any other word
        // overrides it.
        if !set.restated {
            log::warn!(
                "[GROUP_NAME_MIRROR] a relayed name meets a copy with no known-groups marker - refused until the first restatement"
            );
            return NameLesson::CopyPredatesMarkers;
        }
        let held = set.names.contains_key(group_id) && !set.relayed.contains(group_id);
        if held || set.unnamed.contains(group_id) {
            log::debug!(
                "[GROUP_NAME_MIRROR] a relayed name meets a group this device knows - kept"
            );
            return NameLesson::AlreadyHeld;
        }
        set.names.insert(group_id.to_string(), name);
        set.standings.remove(group_id);
        set.relayed.insert(group_id.to_string());
    } else if let Some(standing) = standing {
        if let Some(held) = set.names.get(group_id) {
            // A provisional (relayed) entry has no standing, and a dated statement always supersedes an
            // undated entry: it never blocks anything.
            if !name_supersedes(&name, &standing, held, set.standings.get(group_id)) {
                log::debug!("[GROUP_NAME_MIRROR] the held name supersedes the statement - kept");
                return NameLesson::NotNewer;
            }
        }
        set.names.insert(group_id.to_string(), name);
        set.standings.insert(group_id.to_string(), standing);
        set.relayed.remove(group_id);
        set.unnamed.remove(group_id);
    } else {
        log::error!("[GROUP_NAME_MIRROR] a statement with no standing - not learned");
        return NameLesson::NoStatement;
    }
    let dropped = set.enforce_cap();
    if dropped.iter().any(|id| id == group_id) {
        // The newcomer itself went: the copy is unchanged, so nothing is written.
        log::warn!(
            "[GROUP_NAME_MIRROR] the copy is full - the learned name was among those dropped"
        );
        return NameLesson::OverCap;
    }
    if !dropped.is_empty() {
        log::warn!(
            "[GROUP_NAME_MIRROR] the copy is full - {} other group name(s) pushed out by the learned one",
            dropped.len()
        );
    }
    match write_set(dir, &viewer, key, &set) {
        Ok(()) => {
            log::info!("[GROUP_NAME_MIRROR] the copy learned a name from a push");
            NameLesson::Taken
        }
        Err(e) => {
            log::error!("[GROUP_NAME_MIRROR] {e}");
            NameLesson::WriteFailed
        }
    }
}

/// Removes `{dir}/group_names.json` ONLY when it names `owner` - the sign-out's and the account
/// deletion's rule: an unknown or other owner is never a licence to delete. Returns whether a file
/// was removed.
pub(crate) fn remove_group_names_of(dir: &Path, owner: &str) -> Result<bool, String> {
    let _lock = lock_names(dir)?;
    let path = dir.join(GROUP_NAMES_FILE);
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            // No main file, but a killed first write may have left its scratch file: sealed names
            // of this device's one account, so a sign-out removes it without an owner to match.
            log::info!(
                "[GROUP_NAME_MIRROR] no {GROUP_NAMES_FILE} - looking for a leftover scratch"
            );
            return remove_scratch(dir, owner.trim().to_lowercase().as_str());
        }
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
    // A write the process died in the middle of leaves its scratch file, holding the same names.
    remove_scratch(dir, owner.trim().to_lowercase().as_str())?;
    log::info!("[GROUP_NAME_MIRROR] {GROUP_NAMES_FILE} of the account removed");
    Ok(true)
}

/// Removes a leftover `group_names.json.tmp` at `owner`'s sign-out ([`remove_scratch_of`]); whether one was removed.
fn remove_scratch(dir: &Path, owner: &str) -> Result<bool, String> {
    remove_scratch_of(&dir.join(GROUP_NAMES_TMP_FILE), owner, "GROUP_NAME_MIRROR")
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

/// The set `{dir}/group_names.json` holds when the file is `viewer`'s, opened with the install's
/// cache `key`. Only a sealed set is read: this build never writes one in the clear.
#[cfg_attr(
    not(any(test, target_os = "android", target_os = "ios")),
    allow(dead_code)
)]
pub(crate) fn read_set(
    dir: &Path,
    viewer: &str,
    key: Option<&CacheKey>,
) -> Result<HeldSet, GroupNameAbsent> {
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
    Ok(HeldSet::from_inner(&inner))
}

/// The name `{dir}/group_names.json` holds for `group_id` when the file is `viewer`'s, opened with
/// the install's cache `key` ([`read_set`]).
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
    read_set(dir, viewer, key)?
        .names
        .get(group_id.trim())
        .cloned()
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
    standings: Option<BTreeMap<String, serde_json::Value>>,
    unnamed: Option<Vec<String>>,
) -> Result<GroupNamesStored, String> {
    log::debug!(
        // log-safe: two counts of groups.
        "[GROUP_NAME_MIRROR] store_group_names: {} group(s), {} dated",
        names.len(),
        standings.as_ref().map_or(0, BTreeMap::len)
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
            let standings = standings_from_json(&standings.unwrap_or_default());
            let unnamed = unnamed.unwrap_or_default();
            let mut held = 0;
            for dir in mirror_dirs(&app)? {
                held =
                    replace_group_names_known(&dir, &user_id, &key, &names, &standings, &unnamed)?;
            }
            Ok(GroupNamesStored::Stored { held })
        }
        #[cfg(not(mobile))]
        {
            // No native push reader exists off a phone; the WebView never asks there.
            let _ = (app, user_id, names, standings, unnamed);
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

    /// A restatement with no dates, the shape an older WebView sends.
    fn replace(
        dir: &Path,
        owner: &str,
        key: &CacheKey,
        names: &BTreeMap<String, String>,
    ) -> Result<usize, String> {
        replace_group_names(dir, owner, key, names, &BTreeMap::new())
    }

    const OWNER: &str = "ab";
    const KEY: CacheKey = [7u8; 32];

    #[test]
    fn a_write_restates_the_whole_set_and_the_lookup_reads_it() {
        let dir = temp_dir("restate");
        assert_eq!(
            replace(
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
        replace(&dir, OWNER, &KEY, &names(&[("g2", "B2")])).unwrap();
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
        let held = replace(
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
        replace(&dir, "other", &KEY, &names(&[("g1", "A")])).unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::OtherAccount)
        );
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(false));
        assert!(dir.join(GROUP_NAMES_FILE).exists());
        assert_eq!(remove_group_names_of(&dir, "OTHER"), Ok(true));
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        replace(&dir, OWNER, &KEY, &names(&[("g1", "A")])).unwrap();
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
        assert!(replace(&dir, " ", &KEY, &names(&[("g1", "A")])).is_err());
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// No name is on disk in the clear, and a sealed set moved under another owner's clear tag is
    /// refused by the owner inside the seal.
    #[test]
    fn the_names_are_sealed_and_bound_to_their_owner() {
        let dir = temp_dir("sealed");
        replace(&dir, OWNER, &KEY, &names(&[("g1", "Les ROOTz")])).unwrap();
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

    /// A learn with no declared kind: the case the server leaves when it could not read the row.
    fn learn(
        dir: &Path,
        viewer: &str,
        key: Option<&CacheKey>,
        group_id: &str,
        statement_json: &str,
        server_at_ms: i64,
    ) -> NameLesson {
        learn_group_name(
            dir,
            viewer,
            key,
            group_id,
            statement_json,
            server_at_ms,
            None,
        )
    }

    const DAY: i64 = 86_400_000;
    const T0: i64 = 1_700_000_000_000;

    fn rename(name: &str, sent_at: i64) -> String {
        serde_json::json!({
            "event": "groupRenamed",
            "data": serde_json::json!({ "newName": name }).to_string(),
            "sentAt": sent_at,
        })
        .to_string()
    }

    fn statement(name: &str, sent_at: i64, answers: Option<(&str, i64)>) -> String {
        let mut data = serde_json::json!({ "name": name });
        if let Some((to, at)) = answers {
            data["answers"] = to.into();
            data["renameAt"] = at.into();
        }
        serde_json::json!({
            "event": "groupNamed",
            "data": data.to_string(),
            "sentAt": sent_at,
        })
        .to_string()
    }

    fn standing(at: i64, statement: bool, rename_at: Option<i64>) -> NameStanding {
        NameStanding {
            at,
            statement,
            rename_at,
        }
    }

    #[test]
    fn the_order_is_the_apps_rank_then_date_then_larger_name() {
        let rename_t1 = standing(T0, false, None);
        let answer = standing(T0 + 5, true, Some(T0 - 1));
        let plain = standing(T0 + 9, true, None);
        // Any dated statement beats an undated name.
        assert!(name_supersedes("A", &plain, "B", None));
        // A rename beats an answer beats a plain statement, whatever the dates.
        assert!(name_supersedes("A", &rename_t1, "B", Some(&plain)));
        assert!(name_supersedes("A", &answer, "B", Some(&plain)));
        assert!(!name_supersedes("A", &plain, "B", Some(&answer)));
        assert!(!name_supersedes("A", &answer, "B", Some(&rename_t1)));
        // Within a rank the later date wins; an answer is dated by its renameAt.
        assert!(name_supersedes(
            "A",
            &standing(T0 + 1, false, None),
            "B",
            Some(&rename_t1)
        ));
        assert!(!name_supersedes(
            "A",
            &standing(T0 - 1, false, None),
            "B",
            Some(&rename_t1)
        ));
        assert!(name_supersedes(
            "A",
            &standing(T0, true, Some(T0 + 2)),
            "B",
            Some(&standing(T0 + 50, true, Some(T0 + 1)))
        ));
        // A tie goes to the larger name, by UTF-16 code units.
        assert!(name_supersedes("b", &rename_t1, "a", Some(&rename_t1)));
        assert!(!name_supersedes("a", &rename_t1, "b", Some(&rename_t1)));
        assert!(!name_supersedes("a", &rename_t1, "a", Some(&rename_t1)));
        // U+FF5E (BMP) is BELOW U+1F600 in code points but ABOVE its surrogate pair in UTF-16.
        assert!(name_supersedes(
            "\u{FF5E}",
            &rename_t1,
            "\u{1F600}",
            Some(&rename_t1)
        ));
    }

    /// The same cases the TypeScript rule is held to (`groupName.ts`), so the two cannot drift.
    #[test]
    fn the_order_matches_the_shared_contract_cases() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../libs/contracts/group-name-order.cases.json"
        ))
        .unwrap();
        let standing_of = |v: &serde_json::Value| -> Option<NameStanding> {
            if v.is_null() {
                None
            } else {
                Some(serde_json::from_value(v.clone()).unwrap())
            }
        };
        let list = cases["cases"].as_array().unwrap();
        assert!(!list.is_empty());
        for case in list {
            let next = standing_of(&case["next"]["standing"]).unwrap();
            let held = standing_of(&case["held"]["standing"]);
            assert_eq!(
                name_supersedes(
                    case["next"]["name"].as_str().unwrap(),
                    &next,
                    case["held"]["name"].as_str().unwrap(),
                    held.as_ref()
                ),
                case["supersedes"].as_bool().unwrap(),
                "{}",
                case["why"]
            );
        }
    }

    /// What a frame says, held to the shared contract's `readings` (the app's TypeScript reads the same).
    #[test]
    fn a_frame_is_read_as_the_shared_contract_readings_say() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../libs/contracts/group-name-order.cases.json"
        ))
        .unwrap();
        let list = cases["readings"].as_array().unwrap();
        assert!(!list.is_empty());
        for case in list {
            let statement = serde_json::json!({
                "event": case["event"],
                "data": case["data"].to_string(),
                "sentAt": case["sentAt"],
            });
            let got = match read_name_statement(&statement, case["serverAt"].as_i64().unwrap()) {
                Ok(Some(_)) => "kept".to_string(),
                Ok(None) => "none".to_string(),
                Err(cause) => cause.token().to_string(),
            };
            assert_eq!(got, case["outcome"].as_str().unwrap(), "{}", case["why"]);
        }
    }

    #[test]
    fn a_rename_frame_is_read_dated_by_the_servers_time() {
        let read = read_name_statement(
            &serde_json::from_str(&rename(" Les ROOTz ", T0)).unwrap(),
            T0 + 1000,
        );
        assert_eq!(
            read,
            Ok(Some(DatedName {
                name: "Les ROOTz".into(),
                standing: standing(T0 + 1000, false, None)
            }))
        );
    }

    #[test]
    fn a_frame_the_app_would_refuse_is_refused() {
        let st = |s: String| serde_json::from_str::<serde_json::Value>(&s).unwrap();
        assert_eq!(
            read_name_statement(&serde_json::json!({"event": "memberAdded"}), T0),
            Ok(None)
        );
        assert_eq!(
            read_name_statement(&st(rename("  ", T0)), T0),
            Err(NameRefusal::EmptyName)
        );
        assert_eq!(
            read_name_statement(&st(rename("A", T0)), 0),
            Err(NameRefusal::NoServerTime)
        );
        assert_eq!(
            read_name_statement(&st(rename("A", 0)), T0),
            Err(NameRefusal::NoSignedTime)
        );
        // A server stamping a name far ahead is refused, either way.
        assert_eq!(
            read_name_statement(&st(rename("A", T0)), T0 + DAY + 1),
            Err(NameRefusal::ServerTimeOutOfBound)
        );
        assert_eq!(
            read_name_statement(&st(rename("A", T0 + DAY + 1)), T0),
            Err(NameRefusal::ServerTimeOutOfBound)
        );
        assert!(read_name_statement(&st(rename("A", T0)), T0 + DAY).is_ok());
        // An answer must name a rename date no later than its own server time.
        assert_eq!(
            read_name_statement(&st(statement("A", T0, Some(("x", T0 + 10)))), T0),
            Err(NameRefusal::UnboundedRenameTime)
        );
        assert_eq!(
            read_name_statement(&st(statement("A", T0, Some(("x", 0)))), T0),
            Err(NameRefusal::UnboundedRenameTime)
        );
        assert_eq!(
            read_name_statement(
                &serde_json::json!({"event": "groupRenamed", "data": "{}", "sentAt": T0}),
                T0
            ),
            Err(NameRefusal::NotAName)
        );
    }

    #[test]
    fn a_statement_and_an_answer_take_their_own_standing() {
        let st = |s: String| serde_json::from_str::<serde_json::Value>(&s).unwrap();
        let plain = read_name_statement(&st(statement("A", T0, None)), T0)
            .unwrap()
            .unwrap();
        assert_eq!(plain.standing, standing(T0, true, None));
        let answer = read_name_statement(&st(statement("A", T0, Some(("x", T0 - 5)))), T0)
            .unwrap()
            .unwrap();
        assert_eq!(answer.standing, standing(T0, true, Some(T0 - 5)));
    }

    /// A `memberAdded` frame's relayed name, as `name_statement_of` hands it over.
    fn relay(name: &str, new_users: &[&str]) -> String {
        serde_json::json!({
            "event": NAME_RELAY_EVENT,
            "data": serde_json::json!({ "name": name, "newUsers": new_users }).to_string(),
        })
        .to_string()
    }

    /// A relay onto an empty copy is taken PROVISIONALLY: no standing, so the WebView's own word
    /// (undated included) replaces it, and so does any real statement.
    #[test]
    fn a_relayed_name_is_taken_onto_an_empty_copy_and_any_other_word_overrides_it() {
        let dir = temp_dir("relay-empty");
        restate_nothing(&dir);
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Relayed", &[OWNER]),
                T0
            ),
            NameLesson::Taken
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Relayed".into())
        );
        // The WebView's rank-0 (undated) name wins over the provisional one.
        replace_group_names(
            &dir,
            OWNER,
            &KEY,
            &names(&[("g1", "WebView")]),
            &BTreeMap::new(),
        )
        .unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("WebView".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_real_statement_overrides_a_provisional_name_whatever_its_date() {
        let dir = temp_dir("relay-then-statement");
        restate_nothing(&dir);
        learn(
            &dir,
            OWNER,
            Some(&KEY),
            "g1",
            &relay("Relayed", &[OWNER]),
            T0,
        );
        // An OLD statement still wins: a provisional entry never blocks anything.
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &statement("Real", T0 - 1_000, None),
                T0 - 1_000
            ),
            NameLesson::Taken
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Real".into())
        );
        // Now held for real: a relay is refused.
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Forged", &[OWNER]),
                T0
            ),
            NameLesson::AlreadyHeld
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_second_relay_replaces_a_provisional_one() {
        let dir = temp_dir("relay-twice");
        restate_nothing(&dir);
        learn(&dir, OWNER, Some(&KEY), "g1", &relay("First", &[OWNER]), T0);
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Second", &[OWNER]),
                T0
            ),
            NameLesson::Taken
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Second".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE REVIEW'S BLOCKER: the WebView writes entries with NO standing; a forged relay must not
    /// replace one.
    #[test]
    fn a_relay_never_replaces_a_webview_written_undated_entry() {
        let dir = temp_dir("relay-undated");
        replace_group_names(
            &dir,
            OWNER,
            &KEY,
            &names(&[("g1", "Les ROOTz")]),
            &BTreeMap::new(),
        )
        .unwrap();
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Forged", &[OWNER]),
                T0
            ),
            NameLesson::AlreadyHeld
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Les ROOTz".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The WebView's first restatement of an account with no group yet: writes the format marker.
    fn restate_nothing(dir: &Path) {
        replace_group_names(dir, OWNER, &KEY, &BTreeMap::new(), &BTreeMap::new()).unwrap();
    }

    /// A copy written before the known-unnamed markers (no format marker) takes no relay until the first
    /// restatement: an unattended update must not reopen every unnamed group to a forged name.
    #[test]
    fn a_copy_predating_the_markers_takes_no_relay_until_it_is_restated() {
        let dir = temp_dir("relay-predates");
        // A legacy copy: the sealed document with names but no `restated` marker.
        let legacy = HeldSet {
            names: names(&[("g9", "Old")]),
            ..HeldSet::default()
        };
        write_set(&dir, OWNER, &KEY, &legacy).unwrap();
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Forged", &[OWNER]),
                T0
            ),
            NameLesson::CopyPredatesMarkers
        );
        assert!(lookup_group_name(&dir, OWNER, Some(&KEY), "g1").is_err());
        // A real statement is unaffected by the marker.
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &statement("Real", T0, None),
                T0
            ),
            NameLesson::Taken
        );
        // The first restatement writes the marker: a newcomer's relay is then taken.
        restate_nothing(&dir);
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g2",
                &relay("Newcomer", &[OWNER]),
                T0
            ),
            NameLesson::Taken
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE THIRD REVIEW'S BLOCKER: an UNNAMED group is never written into the copy by name, so a forger
    /// listing every member in `newUsers` could plant a name on each. The WebView sends the ids of ALL its
    /// groups; a known-unnamed one meets a relay with `already-held`, and only a group the WebView has
    /// never seen (a true newcomer) can take one.
    #[test]
    fn a_relay_never_names_a_group_the_webview_knows_unnamed() {
        let dir = temp_dir("relay-known-unnamed");
        replace_group_names_known(
            &dir,
            OWNER,
            &KEY,
            &BTreeMap::new(),
            &BTreeMap::new(),
            &["g1".to_string()],
        )
        .unwrap();
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Forged", &[OWNER]),
                T0
            ),
            NameLesson::AlreadyHeld
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::NotHeld)
        );
        // A group the WebView has never seen is a newcomer's: the relay is taken.
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g2",
                &relay("Newcomer", &[OWNER]),
                T0
            ),
            NameLesson::Taken
        );
        // A real statement still names the known-unnamed group.
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &statement("Real", T0, None),
                T0
            ),
            NameLesson::Taken
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A warm reopen restates the WebView's set: a relayed entry for a group that set does not contain is
    /// dropped, and one for a group it now knows (unnamed) is dropped too, never left to linger.
    #[test]
    fn a_restatement_drops_a_relayed_name_the_webview_does_not_confirm() {
        let dir = temp_dir("relay-restated");
        restate_nothing(&dir);
        learn(
            &dir,
            OWNER,
            Some(&KEY),
            "g1",
            &relay("Forged", &[OWNER]),
            T0,
        );
        learn(
            &dir,
            OWNER,
            Some(&KEY),
            "g2",
            &relay("Forged", &[OWNER]),
            T0,
        );
        replace_group_names_known(
            &dir,
            OWNER,
            &KEY,
            &BTreeMap::new(),
            &BTreeMap::new(),
            &["g2".to_string()],
        )
        .unwrap();
        for id in ["g1", "g2"] {
            assert!(
                lookup_group_name(&dir, OWNER, Some(&KEY), id).is_err(),
                "{id} must not keep a relayed name"
            );
        }
        // And the restated copy now refuses a re-plant on the group it knows.
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "g2", &relay("Again", &[OWNER]), T0),
            NameLesson::AlreadyHeld
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An existing member never takes the relay: only the newcomer lacks the name.
    #[test]
    fn a_relay_for_a_frame_that_does_not_add_this_viewer_is_ignored() {
        let dir = temp_dir("relay-not-newcomer");
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &relay("Name", &["someone-else"]),
                T0
            ),
            NameLesson::NotNewcomer
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Err(GroupNameAbsent::NoFile)
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_relay_without_a_name_is_refused() {
        let dir = temp_dir("relay-bad");
        let empty = relay("  ", &[OWNER]);
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "g1", &empty, T0),
            NameLesson::Refused(NameRefusal::EmptyName)
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_closed_app_learns_a_name_it_never_held() {
        let dir = temp_dir("learn-new");
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "g1", &rename("Les ROOTz", T0), T0),
            NameLesson::Taken
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Les ROOTz".into())
        );
        let raw = std::fs::read_to_string(dir.join(GROUP_NAMES_FILE)).unwrap();
        assert!(!raw.contains("ROOTz"), "still sealed: {raw}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_rename_replaces_an_older_name_and_an_older_rename_does_not() {
        let dir = temp_dir("learn-order");
        replace_group_names(
            &dir,
            OWNER,
            &KEY,
            &names(&[("g1", "Old"), ("g2", "Other")]),
            &BTreeMap::from([("g1".to_string(), standing(T0, false, None))]),
        )
        .unwrap();
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &rename("New", T0 + 60_000),
                T0 + 60_000
            ),
            NameLesson::Taken
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("New".into())
        );
        // A rename dated before the held one is a late, replayed frame: ignored.
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &rename("Stale", T0 + 1000),
                T0 + 1000
            ),
            NameLesson::NotNewer
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("New".into())
        );
        // The other group of the copy is untouched.
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g2"),
            Ok("Other".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_silent_statement_never_overrides_a_held_rename() {
        let dir = temp_dir("learn-rank");
        learn(&dir, OWNER, Some(&KEY), "g1", &rename("Renamed", T0), T0);
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &statement("Stmt", T0 + 5000, None),
                T0 + 5000
            ),
            NameLesson::NotNewer
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Renamed".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The WebView restates its rows after the app opens; a restatement older than what a push
    /// taught the copy must not put the old name back.
    #[test]
    fn a_stale_restatement_does_not_undo_a_learned_rename() {
        let dir = temp_dir("restate-keeps");
        learn(
            &dir,
            OWNER,
            Some(&KEY),
            "g1",
            &rename("Learned", T0 + 9000),
            T0 + 9000,
        );
        replace_group_names(
            &dir,
            OWNER,
            &KEY,
            &names(&[("g1", "Row")]),
            &BTreeMap::from([("g1".to_string(), standing(T0, false, None))]),
        )
        .unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Learned".into())
        );
        // An undated restatement is older than any dated learned name.
        replace(&dir, OWNER, &KEY, &names(&[("g1", "Row")])).unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Learned".into())
        );
        // A newer restatement wins.
        replace_group_names(
            &dir,
            OWNER,
            &KEY,
            &names(&[("g1", "Newest")]),
            &BTreeMap::from([("g1".to_string(), standing(T0 + 99_000, false, None))]),
        )
        .unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("Newest".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn learning_leaves_the_copy_alone_when_it_cannot_be_read_or_the_frame_is_bad() {
        let dir = temp_dir("learn-skip");
        assert_eq!(
            learn(&dir, OWNER, None, "g1", &rename("A", T0), T0),
            NameLesson::Skipped(GroupNameAbsent::NoKey)
        );
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "g1", "{not json", T0),
            NameLesson::Unreadable
        );
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &rename("A", T0 + 5 * DAY),
                T0
            ),
            NameLesson::Refused(NameRefusal::ServerTimeOutOfBound)
        );
        assert_eq!(
            learn(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                r#"{"event":"memberAdded"}"#,
                T0
            ),
            NameLesson::NoStatement
        );
        // A copy that does not open is not replaced by a push.
        std::fs::write(
            dir.join(GROUP_NAMES_FILE),
            format!(r#"{{"userId":"{OWNER}","groups":"@@"}}"#),
        )
        .unwrap();
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "g1", &rename("A", T0), T0),
            NameLesson::Skipped(GroupNameAbsent::Unreadable)
        );
        assert!(
            !dir.join(GROUP_NAMES_FILE).exists()
                || std::fs::read_to_string(dir.join(GROUP_NAMES_FILE))
                    .unwrap()
                    .contains("@@")
        );
        // Another account's copy is replaced, not merged.
        replace(&dir, "other", &KEY, &names(&[("g9", "Theirs")])).unwrap();
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "g1", &rename("Mine", T0), T0),
            NameLesson::Taken
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g9"),
            Err(GroupNameAbsent::NotHeld)
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Two writers (the app's restatement, a push's lesson) on separate threads never tear the file
    /// nor lose the dated name: the lock serialises their read-merge-write.
    #[test]
    fn concurrent_writers_never_tear_the_copy() {
        let dir = temp_dir("concurrent");
        let learner = {
            let dir = dir.clone();
            std::thread::spawn(move || {
                for i in 0..40 {
                    let at = T0 + 1000 * (i + 1);
                    learn(
                        &dir,
                        OWNER,
                        Some(&KEY),
                        "g1",
                        &rename(&format!("N{i:02}"), at),
                        at,
                    );
                }
            })
        };
        let restater = {
            let dir = dir.clone();
            std::thread::spawn(move || {
                for _ in 0..40 {
                    replace(&dir, OWNER, &KEY, &names(&[("g1", "Row"), ("g2", "Two")])).unwrap();
                }
            })
        };
        learner.join().unwrap();
        restater.join().unwrap();
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("N39".into())
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g2"),
            Ok("Two".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A DM peer holds the same MLS keys and may send a rename: a push that DECLARED a DM never lets
    /// it name the conversation (`withDatedGroupName`'s `not-a-group`); an undeclared kind learns.
    #[test]
    fn a_conversation_declared_a_dm_never_learns_a_name() {
        let dir = temp_dir("dm-kind");
        assert_eq!(
            learn_group_name(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &rename("Hijack", T0),
                T0,
                Some(false)
            ),
            NameLesson::NotAGroup
        );
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        assert_eq!(
            learn_group_name(
                &dir,
                OWNER,
                Some(&KEY),
                "g1",
                &rename("Ok", T0),
                T0,
                Some(true)
            ),
            NameLesson::Taken
        );
        assert_eq!(
            learn_group_name(&dir, OWNER, Some(&KEY), "g2", &rename("Ok", T0), T0, None),
            NameLesson::Taken
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// One crafted fractional standing never freezes the copy: it is read per group, and the group
    /// it dates is held undated while the others keep their dates.
    #[test]
    fn a_fractional_standing_never_breaks_the_restatement() {
        let raw: BTreeMap<String, serde_json::Value> = serde_json::from_str(
            r#"{"g1":{"at":1700000000000.5,"statement":false},
                "g2":{"at":1700000000000,"statement":true,"renameAt":1699999999999.5},
                "g3":{"at":1700000000000,"statement":false},
                "g4":"junk"}"#,
        )
        .unwrap();
        let standings = standings_from_json(&raw);
        assert_eq!(standings.keys().collect::<Vec<_>>(), vec!["g3"]);
        let dir = temp_dir("fraction");
        let all = names(&[
            ("g1", "One"),
            ("g2", "Two"),
            ("g3", "Three"),
            ("g4", "Four"),
        ]);
        assert_eq!(
            replace_group_names(&dir, OWNER, &KEY, &all, &standings),
            Ok(4)
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "g1"),
            Ok("One".into())
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The app reads a date as a whole millisecond count; so does the native lesson, or one frame
    /// would be taken here and refused there (the shared contract's `readings`).
    #[test]
    fn a_fractional_date_in_a_frame_is_refused_as_the_app_does() {
        let answer = |rename_at: &str| {
            serde_json::json!({
                "event": "groupNamed",
                "data": format!(r#"{{"name":"N","answers":"m","renameAt":{rename_at}}}"#),
                "sentAt": T0
            })
        };
        assert_eq!(
            read_name_statement(&answer("1700000000000.5"), T0),
            Err(NameRefusal::UnboundedRenameTime)
        );
        assert!(read_name_statement(&answer("1700000000000"), T0)
            .unwrap()
            .is_some());
        let fractional_signed = serde_json::json!({
            "event": "groupRenamed",
            "data": r#"{"newName":"N"}"#,
            "sentAt": 1700000000000.5
        });
        assert_eq!(
            read_name_statement(&fractional_signed, T0),
            Err(NameRefusal::NoSignedTime)
        );
    }

    /// A raw id is a placeholder, never a name, and a name never replaces the copy by an id.
    #[test]
    fn an_id_is_never_learned_as_a_name() {
        let dir = temp_dir("placeholder");
        for bad in [
            "g1",
            "123e4567-e89b-12d3-a456-426614174000",
            "channel_abc",
            &"a".repeat(64),
        ] {
            assert_eq!(
                learn(&dir, OWNER, Some(&KEY), "g1", &rename(bad, T0), T0),
                NameLesson::Refused(NameRefusal::PlaceholderName),
                "{bad}"
            );
        }
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A learned name the cap drops is not reported learned.
    #[test]
    fn a_name_dropped_by_the_cap_is_not_reported_learned() {
        let dir = temp_dir("cap");
        let mut set = HeldSet::default();
        for i in 0..GROUP_NAMES_MAX {
            set.names.insert(format!("a{i:05}"), "x".into());
        }
        write_set(&dir, OWNER, &KEY, &set).unwrap();
        // "zz" sorts last, so the cap drops it first.
        assert_eq!(
            learn(&dir, OWNER, Some(&KEY), "zz", &rename("N", T0), T0),
            NameLesson::OverCap
        );
        assert_eq!(
            lookup_group_name(&dir, OWNER, Some(&KEY), "zz"),
            Err(GroupNameAbsent::NotHeld)
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A killed first write leaves only the scratch file: sign-out still removes it.
    #[test]
    fn removing_the_copy_removes_a_scratch_file_with_no_main_file() {
        let dir = temp_dir("tmp-only");
        std::fs::write(dir.join(GROUP_NAMES_TMP_FILE), "leftover").unwrap();
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(true));
        assert!(!dir.join(GROUP_NAMES_TMP_FILE).exists());
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(false));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The scratch file a killed write leaves holds names too: removing the copy removes it.
    #[test]
    fn removing_the_copy_removes_its_scratch_file() {
        let dir = temp_dir("tmp-leftover");
        replace(&dir, OWNER, &KEY, &names(&[("g1", "Les ROOTz")])).unwrap();
        std::fs::write(dir.join(GROUP_NAMES_TMP_FILE), "leftover").unwrap();
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(true));
        assert!(!dir.join(GROUP_NAMES_FILE).exists());
        assert!(!dir.join(GROUP_NAMES_TMP_FILE).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A scratch file that names ANOTHER account is that account's: left alone, like its main file.
    #[test]
    fn a_scratch_file_naming_another_account_is_left_alone() {
        let dir = temp_dir("tmp-other");
        std::fs::write(dir.join(GROUP_NAMES_TMP_FILE), r#"{"userId":"cd"}"#).unwrap();
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(false));
        assert!(dir.join(GROUP_NAMES_TMP_FILE).exists());
        std::fs::write(dir.join(GROUP_NAMES_TMP_FILE), r#"{"userId":"ab"}"#).unwrap();
        assert_eq!(remove_group_names_of(&dir, OWNER), Ok(true));
        std::fs::remove_dir_all(&dir).ok();
    }
}
