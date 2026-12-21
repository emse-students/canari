//! `auth-native.json`: a TYPED read of the refresh credential the app carries itself (iOS).
//!
//! **WHY THE PLUGIN'S OWN READ IS NOT ENOUGH.** `tauri-plugin-store` loads a store with
//! `let _ = store_inner.load();` (`StoreBuilder::build_inner`): a failed read or parse leaves an EMPTY
//! map, and that map is cached for the life of the process. On iOS the file sits under the default
//! Data Protection class (complete until first user authentication), so a process a push launches
//! after a reboot and BEFORE the first unlock cannot read it - and the page then saw "no credential",
//! which is the SAME answer as "the user signed out". Acting on it ended a live session, and the
//! sign-out's `save()` on the cached empty map overwrote the valid file once the phone was unlocked.
//!
//! **THE CONTRACT.** [`native_credential_probe`] reads the file itself and answers one of
//! [`Probe::Absent`] (the file does not exist, or holds no credential), [`Probe::Present`], and
//! [`Probe::Unreadable`] (it could not be read NOW: the kind and the OS error are carried). Only the
//! first two are evidence about the session; the page opens the plugin store only after one of them,
//! so an unreadable file never becomes a cached `{}` that a later `save()` could write back.
//! A file that reads but does not parse is [`Probe::Corrupt`]: its content is gone for good, and the
//! page treats it as a lost credential (rewriting it loses nothing).

use std::io::ErrorKind;
use std::path::Path;

/// The store file name, as the page opens it (`nativeRefreshToken.ts`).
pub(crate) const NATIVE_AUTH_FILE: &str = "auth-native.json";
/// Key of the credential inside the file.
const REFRESH_KEY: &str = "refresh_token";
/// Key of the last event the device recorded (`written` or `cleared`).
const LAST_EVENT_KEY: &str = "refresh_token_last_event";

/// What the file says. Serialised with a `state` tag for the page.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub(crate) enum Probe {
    /// No file, or a file with no credential. `lastEvent` is what the device last did to it.
    Absent {
        #[serde(rename = "lastEvent")]
        last_event: Option<String>,
    },
    /// The credential.
    Present { token: String },
    /// The file exists and was not readable now (locked before first unlock, a transient I/O error).
    Unreadable { kind: String, errno: Option<i32> },
    /// The file was read and is not the JSON object the store writes.
    Corrupt,
}

/// Reads `path` and says what it holds. Pure of the app handle so the cases are testable.
pub(crate) fn probe_file(path: &Path) -> Probe {
    let bytes = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            log::debug!("[NATIVE_CRED] no file: nothing was ever written, or it was removed");
            return Probe::Absent { last_event: None };
        }
        Err(e) => {
            // Named locals: an OS error number and an `io::ErrorKind` hold no content, and the
            // native-log guard reads a plain name, never a call expression.
            let errno = e.raw_os_error();
            let kind = format!("{:?}", e.kind());
            log::error!(
                "[NATIVE_CRED] the credential file could not be read (kind={kind}, errno={errno:?}): NOT treated as absent"
            );
            return Probe::Unreadable { kind, errno };
        }
    };
    let value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(e) => {
            log::error!("[NATIVE_CRED] the credential file does not parse: {e}");
            return Probe::Corrupt;
        }
    };
    let Some(map) = value.as_object() else {
        log::error!("[NATIVE_CRED] the credential file is not a JSON object");
        return Probe::Corrupt;
    };
    let last_event = map
        .get(LAST_EVENT_KEY)
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    match map.get(REFRESH_KEY).and_then(|v| v.as_str()) {
        Some(t) if !t.is_empty() => Probe::Present {
            token: t.to_owned(),
        },
        _ => Probe::Absent { last_event },
    }
}

/// The page's typed read of the credential file - see the module note.
#[tauri::command]
pub(crate) fn native_credential_probe(app: tauri::AppHandle) -> Result<Probe, String> {
    let path = tauri_plugin_store::resolve_store_path(&app, NATIVE_AUTH_FILE)
        .map_err(|e| format!("the credential store path could not be resolved: {e}"))?;
    let probe = probe_file(&path);
    let state = match &probe {
        Probe::Absent { .. } => "absent",
        Probe::Present { .. } => "present",
        Probe::Unreadable { .. } => "unreadable",
        Probe::Corrupt => "corrupt",
    };
    log::debug!("[NATIVE_CRED] probe -> {state}");
    Ok(probe)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("canari-natcred-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_missing_file_is_absent() {
        let dir = temp_dir("missing");
        assert_eq!(
            probe_file(&dir.join(NATIVE_AUTH_FILE)),
            Probe::Absent { last_event: None }
        );
    }

    #[test]
    fn a_stored_credential_is_present() {
        let dir = temp_dir("present");
        let f = dir.join(NATIVE_AUTH_FILE);
        std::fs::write(
            &f,
            r#"{"refresh_token":"tok","refresh_token_last_event":"written"}"#,
        )
        .unwrap();
        assert_eq!(
            probe_file(&f),
            Probe::Present {
                token: "tok".into()
            }
        );
    }

    #[test]
    fn a_cleared_file_is_absent_and_names_the_sign_out() {
        let dir = temp_dir("cleared");
        let f = dir.join(NATIVE_AUTH_FILE);
        std::fs::write(&f, r#"{"refresh_token_last_event":"cleared"}"#).unwrap();
        assert_eq!(
            probe_file(&f),
            Probe::Absent {
                last_event: Some("cleared".into())
            }
        );
    }

    #[test]
    fn a_file_that_cannot_be_read_is_unreadable_never_absent() {
        // A directory where the file should be: `read` fails with an error that is NOT `NotFound`,
        // the same class as iOS before the first unlock.
        let dir = temp_dir("unreadable");
        let f = dir.join(NATIVE_AUTH_FILE);
        std::fs::create_dir_all(&f).unwrap();
        assert!(matches!(probe_file(&f), Probe::Unreadable { .. }));
    }

    #[test]
    fn a_file_that_does_not_parse_is_corrupt() {
        let dir = temp_dir("corrupt");
        let f = dir.join(NATIVE_AUTH_FILE);
        std::fs::write(&f, b"{\"refresh_tok").unwrap();
        assert_eq!(probe_file(&f), Probe::Corrupt);
        std::fs::write(&f, b"[1,2]").unwrap();
        assert_eq!(probe_file(&f), Probe::Corrupt);
    }

    #[test]
    fn the_page_sees_a_state_tag() {
        let v = serde_json::to_value(Probe::Present { token: "t".into() }).unwrap();
        assert_eq!(v["state"], "present");
        let v = serde_json::to_value(Probe::Absent {
            last_event: Some("cleared".into()),
        })
        .unwrap();
        assert_eq!(v["state"], "absent");
        assert_eq!(v["lastEvent"], "cleared");
        let v = serde_json::to_value(Probe::Unreadable {
            kind: "PermissionDenied".into(),
            errno: Some(1),
        })
        .unwrap();
        assert_eq!(v["state"], "unreadable");
    }
}
