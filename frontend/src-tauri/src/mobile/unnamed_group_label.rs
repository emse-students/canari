//! The title of a push for a GROUP, drawn while the app is dead: the ONE native rule.
//!
//! **First, the name the DEVICE holds** (sealed names, slice B, 2026-12-01): the server is never
//! told a group's name (step 3), so a push names none, and the WebView mirrors the name each group
//! row shows into `group_names.json` ([`crate::commands::group_names`]). A group that copy names is
//! titled by it (`"source": "sealed"`). Every native caller asks this rule for EVERY group push
//! (`isGroup`), never only when the push's `groupName` is empty - once the server knows no name,
//! "empty" no longer means "unnamed" (the review of #4188).
//!
//! **Otherwise, an UNNAMED group's members** (owner, 2026-11-17; `"source": "members"`). The native
//! caller prefers a name the push still carries (a server before slice C) over this label.
//!
//! The app draws such a group by its other members' first names (`composeUnnamedGroupLabel`,
//! `unnamedGroupLabel.ts`), and a push raised while the app is dead used to read "Conversation de
//! groupe": the push carries no name (none exists - the server never learns one the members did not
//! choose, principle 1), and the native composers had no members to name. This module is the ONE
//! native copy of the rule, for the Android FCM service and the iOS notification extension alike:
//!
//! - **Who**: the user ids of the group's current tree after the push catch-up, which the push
//!   decrypt already holds in memory (`treeMembers` in its answer, `background.rs`) - so a member
//!   added or removed while the app was dead is already counted on the next banner, as the app's
//!   list would draw it.
//! - **What they are called**: the nickname set in THIS group (`conversation_nicknames.json`), else
//!   the profile's first name, else its name (`display_names.json`) - the phone's own copies, written
//!   by the WebView. Nothing is asked of a server, and nothing about the label rides a push.
//! - **The rule**: [`compose_unnamed_group_label`], held to the app's by
//!   `libs/contracts/unnamed-group-label.cases.json`, words from [`PushText`].
//!
//! A member this phone has never named makes NO label: the banner keeps the generic title rather
//! than print an id or "someone" as if it were a name. The answer says why, because this crate's
//! log reaches no logger in a killed Android app or in the iOS extension: the native callers print it.
//!
//! docs/wiki/frontend/modules/chat.md, "An unnamed group: no name stored, the members' first names
//! drawn".

use std::path::Path;

use mls_core::device_trust::canonical_user_id;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use super::push_text::{PushLanguage, PushText};
use crate::commands::conversation_nicknames::{
    lookup_conversation_nickname, CONVERSATION_NICKNAMES_FILE,
};
use crate::commands::display_names::read_name_book;
use crate::commands::group_names::lookup_group_name;

/// The first-level key a label's names are ordered by: NFD, every combining mark removed, then
/// lower-cased - the TypeScript `labelCollationKey`, under the same contract.
fn label_collation_key(name: &str) -> String {
    name.nfd()
        .filter(|c| !is_combining_mark(*c))
        .collect::<String>()
        .to_lowercase()
}

/// Whether `c` is one of the characters a label's name is trimmed of - LISTED rather than left to
/// `str::trim`, which strips U+0085 and keeps U+FEFF (the BOM) where JavaScript's `trim` does the
/// reverse. The union of both, the TypeScript `LABEL_SPACE` character for character, asserted by
/// the shared contract: ASCII tab to carriage return, space, U+0085, U+00A0, U+1680, U+2000-U+200A,
/// U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF.
fn is_label_space(c: char) -> bool {
    matches!(
        c,
        '\u{9}'..='\u{d}'
            | ' '
            | '\u{85}'
            | '\u{a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// The label of a group holding `members`, as `viewer` sees it: the OTHER members, each named by
/// `name_of` (trimmed of `is_label_space`, its id when empty), in the contract's fixed order; up to three spelt out,
/// past that two named and the rest counted. `None` when nobody else is in the group.
///
/// The Rust half of `libs/contracts/unnamed-group-label.cases.json`, whose other half is the app's
/// `composeUnnamedGroupLabel`.
pub fn compose_unnamed_group_label(
    members: &[String],
    viewer: &str,
    name_of: impl Fn(&str) -> String,
    language: PushLanguage,
) -> Option<String> {
    let viewer = canonical_user_id(viewer);
    let mut ids: Vec<String> = members.iter().map(|m| canonical_user_id(m)).collect();
    ids.sort();
    ids.dedup();
    let mut named: Vec<(String, String, String)> = ids
        .into_iter()
        .filter(|id| *id != viewer)
        .map(|id| {
            let name = name_of(&id).trim_matches(is_label_space).to_string();
            let name = if name.is_empty() { id.clone() } else { name };
            (label_collation_key(&name), name, id)
        })
        .collect();
    // Rust's `str` order is code point order: the key, then the name, then the id.
    named.sort();
    let names: Vec<&str> = named.iter().map(|(_, name, _)| name.as_str()).collect();
    match names.as_slice() {
        [] => None,
        [one] => Some((*one).to_string()),
        [first, second] => Some(PushText::UnnamedGroupTwo(first, second).render(language)),
        [first, second, third] => {
            Some(PushText::UnnamedGroupThree(first, second, third).render(language))
        }
        [first, second, rest @ ..] => {
            Some(PushText::UnnamedGroupMore(first, second, rest.len()).render(language))
        }
    }
}

/// The title a push for the unnamed group `group_id` takes on `viewer`'s phone, read from the copies
/// under `data_dir` (the Tauri data directory on Android, the App Group container on iOS): the answer
/// is `{"label": "<title>", "source": "members"}`, or `{"label": null, "reason": <token>}` saying why
/// there is none -
///
/// - `alone`: nobody else is in the tree; an ordinary state;
/// - `name-unknown` (with `unknown`, how many): a member this phone has never named, the name file
///   being this account's - a member added while the app was away, an ordinary state;
/// - `no-name-file`, `other-account`, `unreadable`: why the name file could not answer
///   ([`crate::commands::display_names::NameBookAbsent`]) when a member needed it.
pub fn unnamed_group_title(
    data_dir: &Path,
    viewer: &str,
    group_id: &str,
    members: &[String],
    language: PushLanguage,
) -> serde_json::Value {
    let me = canonical_user_id(viewer.trim());
    let mut others: Vec<String> = members
        .iter()
        .map(|m| canonical_user_id(m))
        .filter(|id| *id != me)
        .collect();
    others.sort();
    others.dedup();
    if others.is_empty() {
        return serde_json::json!({ "label": null, "reason": "alone" });
    }
    let nicknames: Option<serde_json::Value> =
        std::fs::read(data_dir.join(CONVERSATION_NICKNAMES_FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let book = read_name_book(data_dir, &me);
    let name_of = |id: &str| -> Option<String> {
        nicknames
            .as_ref()
            .and_then(|root| lookup_conversation_nickname(root, Some(&me), false, group_id, id))
            .or_else(|| book.as_ref().ok()?.first_name_of(id))
    };
    let unknown = others.iter().filter(|id| name_of(id).is_none()).count();
    if unknown > 0 {
        let reason = match &book {
            Ok(_) => "name-unknown",
            Err(absent) => absent.token(),
        };
        return serde_json::json!({ "label": null, "reason": reason, "unknown": unknown });
    }
    let label =
        compose_unnamed_group_label(members, &me, |id| name_of(id).unwrap_or_default(), language);
    match label {
        Some(label) => serde_json::json!({ "label": label, "source": "members" }),
        None => serde_json::json!({ "label": null, "reason": "alone" }),
    }
}

/// The title of a push for the GROUP `group_id` on `viewer`'s phone - the ONE body behind the Android
/// JNI `nativeUnnamedGroupTitle` and the iOS `canari_native_unnamed_group_title`, which every native
/// caller asks for EVERY group push:
///
/// - the name the device's copy holds (`group_names.json`): `{"label": <name>, "source": "sealed"}`,
///   read even when the message could not be opened - a name needs no tree;
/// - else the members' label of [`unnamed_group_title`] (`"source": "members"`), from
///   `members_json`, the `treeMembers` array of the decrypt answer as it was handed back; an EMPTY
///   `members_json` says the caller has no tree (an unreadable message) and answers `no-tree`, an
///   ordinary state; one that does not parse answers `members-unreadable`, a fault;
/// - BEFORE any of that, a name statement the decrypt read (`name_statement_json`, the answer's
///   `nameStatement` object, empty for none) dated by `server_at_ms` (the push's server time) is taught
///   to the copy ([`crate::commands::group_names::learn_group_name`]), by the app's own order, so a
///   group named or renamed while the app was closed titles by its new name; the outcome token is
///   `nameLesson` on the answer, for the caller's line; `is_group` is the kind the push declared
///   (`Some(false)`: a DM, never learned);
/// - every `{"label": null}` answer also carries `nameReason`, why the copy named nothing
///   ([`crate::commands::group_names::GroupNameAbsent::token`]), for the caller's line.
///
/// `locale` is the tag in `push_context.json`; `cache_key` is the install's native cache key the
/// platform handed over, which opens the sealed copy (none: the copy is not read, `group-names-no-key`).
#[allow(clippy::too_many_arguments)]
pub fn unnamed_group_title_from_json(
    data_dir: &Path,
    viewer: &str,
    group_id: &str,
    members_json: &str,
    locale: &str,
    cache_key: Option<&crate::native_cache::CacheKey>,
    name_statement_json: &str,
    server_at_ms: i64,
    is_group: Option<bool>,
) -> serde_json::Value {
    let me = canonical_user_id(viewer.trim());
    let lesson = (!name_statement_json.trim().is_empty()).then(|| {
        crate::commands::group_names::learn_group_name(
            data_dir,
            &me,
            cache_key,
            group_id,
            name_statement_json,
            server_at_ms,
            is_group,
        )
        .token()
    });
    let with_lesson = |mut answer: serde_json::Value| {
        if let Some(lesson) = &lesson {
            answer["nameLesson"] = serde_json::Value::from(lesson.as_str());
        }
        answer
    };
    let absent = match lookup_group_name(data_dir, &me, cache_key, group_id) {
        Ok(name) => return with_lesson(serde_json::json!({ "label": name, "source": "sealed" })),
        Err(absent) => absent,
    };
    let mut answer = members_title_from_json(data_dir, viewer, group_id, members_json, locale);
    if answer["label"].is_null() {
        answer["nameReason"] = serde_json::Value::from(absent.token());
    }
    with_lesson(answer)
}

/// The kind a native caller declares as one integer, because a C ABI and JNI carry no option:
/// `1` the push said GROUP, `0` it said DM (`isGroup: false`), anything else (`-1`) it said nothing -
/// the server could not read the row. Only `0` stops a name statement being learned.
pub fn declared_kind(code: i32) -> Option<bool> {
    match code {
        0 => Some(false),
        1 => Some(true),
        _ => None,
    }
}

/// The members' half of [`unnamed_group_title_from_json`].
fn members_title_from_json(
    data_dir: &Path,
    viewer: &str,
    group_id: &str,
    members_json: &str,
    locale: &str,
) -> serde_json::Value {
    if members_json.trim().is_empty() {
        return serde_json::json!({ "label": null, "reason": "no-tree" });
    }
    match serde_json::from_str::<Vec<String>>(members_json) {
        Ok(members) => unnamed_group_title(
            data_dir,
            viewer,
            group_id,
            &members,
            PushLanguage::from_tag(locale),
        ),
        Err(_) => serde_json::json!({ "label": null, "reason": "members-unreadable" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::group_names::GroupNameAbsent;
    use std::collections::HashMap;

    /// The shared contract: every case, both languages.
    #[test]
    fn the_rule_answers_the_shared_contract() {
        let raw = std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../libs/contracts/unnamed-group-label.cases.json"),
        )
        .unwrap();
        let contract: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        let cases = contract["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let members: Vec<String> = case["members"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| m.as_str().unwrap().to_string())
                .collect();
            let names = &case["names"];
            let name_of = |id: &str| names[id].as_str().unwrap_or_default().to_string();
            for (lang, language) in [("fr", PushLanguage::French), ("en", PushLanguage::English)] {
                let got = compose_unnamed_group_label(
                    &members,
                    case["viewer"].as_str().unwrap(),
                    name_of,
                    language,
                );
                assert_eq!(got.as_deref(), case[lang].as_str(), "{lang}: {name}");
            }
        }
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-ugl-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn id(n: u32) -> String {
        format!("{n:064x}")
    }

    const ME: u32 = 1;
    const KEY: crate::native_cache::CacheKey = [7u8; 32];

    fn write_names(dir: &Path, names: &[(u32, &str, Option<&str>)]) {
        let all: HashMap<String, String> = names
            .iter()
            .map(|(n, name, _)| (id(*n), name.to_string()))
            .collect();
        let first: HashMap<String, String> = names
            .iter()
            .filter_map(|(n, _, first)| Some((id(*n), (*first)?.to_string())))
            .collect();
        crate::commands::display_names::merge_display_names(dir, &id(ME), &all, &first, &[])
            .unwrap();
    }

    /// A dead app's push for an unnamed group is titled by the OTHER members' first names, a
    /// nickname set in THIS group winning, a member with no first name named by their name.
    #[test]
    fn the_title_names_the_other_members_from_the_phones_copies() {
        let dir = temp_dir("title");
        write_names(
            &dir,
            &[
                (ME, "Moi Meme", Some("Moi")),
                (2, "Alice Martin", Some("Alice")),
                (3, "Bob Durand", Some("Bob")),
                (4, "Zed", None),
            ],
        );
        let nicknames = serde_json::json!({
            "userId": id(ME),
            "scopes": { "grp-1": { id(3): "Bobby" }, "grp-2": { id(2): "Lili" } },
            "channels": {}
        });
        std::fs::write(dir.join(CONVERSATION_NICKNAMES_FILE), nicknames.to_string()).unwrap();
        let members = vec![id(ME), id(4), id(3), id(2)];

        let fr = unnamed_group_title(&dir, &id(ME), "grp-1", &members, PushLanguage::French);
        assert_eq!(fr["label"], "Alice, Bobby et Zed");
        let en = unnamed_group_title(&dir, &id(ME), "grp-1", &members, PushLanguage::English);
        assert_eq!(en["label"], "Alice, Bobby and Zed");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// One member removed: the next title follows the tree it is handed.
    #[test]
    fn the_title_follows_the_tree() {
        let dir = temp_dir("follow");
        write_names(
            &dir,
            &[(ME, "Moi", None), (2, "Alice", None), (3, "Bob", None)],
        );
        let before = unnamed_group_title(
            &dir,
            &id(ME),
            "g",
            &[id(ME), id(2), id(3)],
            PushLanguage::French,
        );
        assert_eq!(before["label"], "Alice et Bob");
        let after = unnamed_group_title(&dir, &id(ME), "g", &[id(ME), id(2)], PushLanguage::French);
        assert_eq!(after["label"], "Alice");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// No label, and the reason named, rather than an id or "someone" on a banner.
    #[test]
    fn no_label_says_why() {
        let dir = temp_dir("why");
        assert_eq!(
            unnamed_group_title(&dir, &id(ME), "g", &[id(ME)], PushLanguage::French),
            serde_json::json!({ "label": null, "reason": "alone" })
        );
        assert_eq!(
            unnamed_group_title(&dir, &id(ME), "g", &[id(ME), id(2)], PushLanguage::French)
                ["reason"],
            "no-name-file"
        );
        write_names(&dir, &[(2, "Alice", None)]);
        let unknown = unnamed_group_title(
            &dir,
            &id(ME),
            "g",
            &[id(ME), id(2), id(3)],
            PushLanguage::French,
        );
        assert_eq!(unknown["reason"], "name-unknown");
        assert_eq!(unknown["unknown"], 1);
        // Another account's copy is never read for this one.
        let other = unnamed_group_title(&dir, &id(9), "g", &[id(9), id(2)], PushLanguage::French);
        assert_eq!(other["reason"], "other-account");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Sealed names, slice B: a NAMED group is titled by the name the device's copy holds, before any
    /// members' label, and even with no tree to read.
    #[test]
    fn the_device_copy_of_the_name_comes_first() {
        let dir = temp_dir("sealed");
        write_names(&dir, &[(2, "Alice", None), (3, "Bob", None)]);
        let members = serde_json::json!([id(ME), id(2), id(3)]).to_string();
        let copy: std::collections::BTreeMap<String, String> =
            [("grp".to_string(), "Les ROOTz".to_string())].into();
        crate::commands::group_names::replace_group_names(
            &dir,
            &id(ME),
            &KEY,
            &copy,
            &Default::default(),
        )
        .unwrap();

        let named = unnamed_group_title_from_json(
            &dir,
            &id(ME),
            "grp",
            &members,
            "fr",
            Some(&KEY),
            "",
            0,
            None,
        );
        assert_eq!(
            named,
            serde_json::json!({ "label": "Les ROOTz", "source": "sealed" })
        );
        // No tree (an unreadable message): the name is still read.
        assert_eq!(
            unnamed_group_title_from_json(&dir, &id(ME), "grp", "", "fr", Some(&KEY), "", 0, None)
                ["label"],
            "Les ROOTz"
        );
        // A group the copy does not name is drawn by its members, and says so.
        let unnamed = unnamed_group_title_from_json(
            &dir,
            &id(ME),
            "other",
            &members,
            "fr",
            Some(&KEY),
            "",
            0,
            None,
        );
        assert_eq!(unnamed["label"], "Alice et Bob");
        assert_eq!(unnamed["source"], "members");
        // No name and no tree: the generic title, with both reasons.
        let neither = unnamed_group_title_from_json(
            &dir,
            &id(ME),
            "other",
            "",
            "fr",
            Some(&KEY),
            "",
            0,
            None,
        );
        assert_eq!(neither["reason"], "no-tree");
        assert_eq!(neither["nameReason"], GroupNameAbsent::NotHeld.token());
        // No key handed over: the sealed copy is not read, and the answer says so.
        let locked =
            unnamed_group_title_from_json(&dir, &id(ME), "grp", "", "fr", None, "", 0, None);
        assert_eq!(locked["nameReason"], GroupNameAbsent::NoKey.token());
        // Another account's copy is never read for this one.
        let other =
            unnamed_group_title_from_json(&dir, &id(9), "grp", "", "fr", Some(&KEY), "", 0, None);
        assert_eq!(other["nameReason"], GroupNameAbsent::OtherAccount.token());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The native entry point reads the members array the decrypt answer carried, and the locale
    /// tag; an array that does not parse is named, never read as "alone".
    #[test]
    fn the_native_entry_reads_the_members_json_and_the_locale() {
        let dir = temp_dir("json");
        write_names(&dir, &[(2, "Alice", None), (3, "Bob", None)]);
        let members = serde_json::json!([id(ME), id(2), id(3)]).to_string();
        assert_eq!(
            unnamed_group_title_from_json(
                &dir,
                &id(ME),
                "g",
                &members,
                "en-GB",
                Some(&KEY),
                "",
                0,
                None
            )["label"],
            "Alice and Bob"
        );
        assert_eq!(
            unnamed_group_title_from_json(
                &dir,
                &id(ME),
                "g",
                "not json",
                "fr",
                Some(&KEY),
                "",
                0,
                None
            )["reason"],
            "members-unreadable"
        );
        std::fs::remove_dir_all(&dir).ok();
    }
}
