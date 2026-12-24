// The bench build's observables, absent from every store build; the pure halves also compile for
// the host test run so CI pins them without the feature (see the module's own comment).
pub mod at_rest_key;
// The page's leave flush held open by an iOS background task (2026-11-02); a no-op elsewhere.
pub mod background_flush;
#[cfg(any(feature = "bench-observables", test))]
pub mod bench;
// The iOS Share Extension's share, carried out of the App Group; the pure halves compile for the
// host test run so CI pins the replacement rules without a device.
#[cfg(any(target_os = "ios", test))]
pub mod app_group_share;
// The in-app log's leave-screen batch handed to this process, which iOS lets finish (2026-12-15).
pub mod applog_spill;
// The community and salon names, held on the device for the native salon push title (sealed community state E2c).
pub mod channel_names;
pub mod conversation_nicknames;
pub mod cookies;
pub mod display_names;
// The names of this account's groups, held on the device for the native push title (sealed names).
pub mod group_names;
pub mod handoff;
// Which school addresses are Canari members, sealed for the Android new-mail notice (2026-12-20).
pub mod mail_faces;
// The mail client's native socket: one destination, raw bytes both ways (2026-11-27).
pub mod mail_socket;
// The iOS background refresh flag of the new-mail watcher (lot 4, 2026-11-27).
pub mod mail_watch;
pub mod mls;
// One MLS state per account on a shared install: the slot, the parked states, the switch.
pub mod mls_account_state;
// A typed read of the iOS refresh-credential file: absent, present, unreadable or corrupt (2026-12-21).
pub mod native_credential;
// The Android push service's warnings and errors, carried into the app log (2026-11-04).
pub mod native_push_log;
pub mod notifications;
// The native outbox mirror: the page writes its own lines, under the native writers' lock (2026-11-21).
pub mod outbox_mirror;
// The iOS notification extension's outcome log, carried into the app log (2026-11-01).
pub mod notification_delivery_state;
pub mod nse_outcomes;
pub mod picked_files;
pub mod push;
pub mod push_registration;
pub mod seen_posts;
pub mod storage;
pub mod vss;

#[cfg(test)]
mod android_ipc_guard {
    use std::path::Path;

    /// Every `.rs` file under `dir`, recursively.
    fn rust_files(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).expect("src is readable") {
            let path = entry.expect("a directory entry").path();
            if path.is_dir() {
                rust_files(&path, out);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push(path);
            }
        }
    }

    /// ANDROID NEVER DELIVERS A RAW INVOKE BODY. Tauri's `ipc-protocol.js` sets
    /// `canUseCustomProtocol = osName !== 'android'`: there every invoke goes through
    /// `window.ipc.postMessage` with a JSON body, a `Uint8Array` becoming a JSON array of numbers.
    /// A command that reads `InvokeBody::Raw` works on the desktop and iOS and refuses every call on
    /// Android - the mail socket's write did exactly that, and no mailbox could sign in (1.8.4-alpha.4).
    /// Bytes cross as base64 in a JSON argument (`mail_socket_write`).
    #[test]
    fn no_command_reads_a_raw_invoke_body_because_android_never_delivers_one() {
        // Built from two halves so this file does not match itself.
        let needle = concat!("InvokeBody", "::Raw");
        let mut files = Vec::new();
        rust_files(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut files,
        );
        let mut offenders = Vec::new();
        for file in files {
            let text = std::fs::read_to_string(&file).expect("a source file is readable");
            for (n, line) in text.lines().enumerate() {
                let code = line.split("//").next().unwrap_or("");
                let found = code.match_indices(needle).any(|(at, _)| {
                    !code[..at]
                        .chars()
                        .next_back()
                        .is_some_and(|c| c.is_alphanumeric() || c == '_')
                });
                if found {
                    offenders.push(format!("{}:{}", file.display(), n + 1));
                }
            }
        }
        assert!(
            offenders.is_empty(),
            "a Tauri command reads a raw invoke body, which Android never delivers (its IPC \
             is postMessage with a JSON body): carry bytes as base64 in a JSON argument. At: {offenders:?}"
        );
    }
}
