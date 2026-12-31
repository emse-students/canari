//! Tauri commands for the push context (FCM, VoIP, cache, outbox mirror).

use tauri::Manager;

use crate::commands::at_rest_key::GuardRefusal;
use crate::keystore_bridge::{KeyEntryError, PluginDeviceKeyStore};
use crate::native_cache::{open_file, open_line, seal_file, CacheKey, Opened, Purpose};

/// Checks that the Android Keystore can read the push secret (flag written by CanariApplication).
/// Returns `{"ok":true}` or `{"ok":false,"reason":"no_context"|"no_secret"}`.
/// Always OK on desktop/web (no Android Keystore).
#[tauri::command]
pub(crate) fn check_push_secret_health(app: tauri::AppHandle) -> serde_json::Value {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(_) => return serde_json::json!({"ok": false, "reason": "no_context"}),
        };
        // No push_context.json -> user not authenticated yet, which is normal.
        if !data_dir.join("push_context.json").exists() {
            return serde_json::json!({"ok": true});
        }
        // keystore_ok.flag is written by the native health check at startup
        // (Android: CanariApplication.checkKeystoreHealth, iOS: CanariCheckKeystoreHealth).
        // It probes the push secret, not the device key, but the failure mode it detects -
        // the platform keystore losing its entries - takes both down together, so the flag
        // stands in for either. WP-SEC-1 removed the device key from push_context.json, so
        // there is no longer a JSON field to cross-check here.
        if data_dir.join("keystore_ok.flag").exists() {
            return serde_json::json!({"ok": true});
        }
        // pending_push_secret.txt -> migration pending; the FCM service can still decrypt and the
        // Keystore is restored at the next app startup.
        if data_dir.join("pending_push_secret.txt").exists() {
            log::info!(
                "[PushHealth] pending_push_secret.txt present -> migration pending, push still works"
            );
            return serde_json::json!({"ok": true});
        }
        log::warn!(
            "[PushHealth] neither keystore_ok.flag nor pending_push_secret.txt -> Keystore lost"
        );
        serde_json::json!({"ok": false, "reason": "no_secret"})
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        serde_json::json!({"ok": true})
    }
}

/// Reads {app_data_dir}/fcm_token.txt (written by the native Android/iOS code).
#[tauri::command]
pub(crate) fn get_fcm_token(app: tauri::AppHandle) -> Option<String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(e) => {
                log::warn!("[FCM] app_data_dir() failed: {e}");
                return None;
            }
        };
        match std::fs::read_to_string(data_dir.join("fcm_token.txt")) {
            Ok(token) => {
                let token = token.trim().to_string();
                if token.is_empty() {
                    log::warn!("[FCM] fcm_token.txt is empty");
                    None
                } else {
                    Some(token)
                }
            }
            Err(e) => {
                log::warn!("[FCM] read fcm_token.txt: {e}");
                None
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        None
    }
}

/// Reads {app_data_dir}/push_diagnostic.txt - the native layer's own account of WHY it has no
/// push token to hand over.
///
/// `get_fcm_token` returning None says only that there is no token, and that single word covers
/// causes needing opposite fixes (see canari_push.mm): APNs never answering at all, versus APNs
/// answering and FCM refusing. The native side knows which and writes it here, so the report the
/// client sends to the server names the cause rather than the symptom. None on the platforms with
/// nothing finer to say, and None in the ordinary case where nothing has failed.
#[tauri::command]
pub(crate) fn get_push_diagnostic(app: tauri::AppHandle) -> Option<String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(e) => {
                log::warn!("[FCM] app_data_dir() failed: {e}");
                return None;
            }
        };
        match std::fs::read_to_string(data_dir.join("push_diagnostic.txt")) {
            Ok(reason) => {
                let reason = reason.trim().to_string();
                if reason.is_empty() {
                    log::warn!("[FCM] push_diagnostic.txt is empty");
                    None
                } else {
                    log::debug!("[FCM] push diagnostic: {reason}");
                    Some(reason)
                }
            }
            // Absent is the ordinary case: the native layer writes this file only when it fails
            // to obtain a token, and deletes it the moment one arrives. Anything else is not.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => {
                log::warn!("[FCM] read push_diagnostic.txt: {e}");
                None
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        None
    }
}

/// Reads {app_data_dir}/voip_token.txt (written by the native iOS PushKit callback, WP-XP-5).
/// The frontend includes it in POST /api/mls/push/register so CallKit rings work from the very
/// first login (the native refresh-token path only covers later launches). Always None outside
/// iOS - Android has no PushKit.
#[tauri::command]
pub(crate) fn get_voip_token(app: tauri::AppHandle) -> Option<String> {
    #[cfg(target_os = "ios")]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(e) => {
                log::warn!("[VOIP] app_data_dir() failed: {e}");
                return None;
            }
        };
        match std::fs::read_to_string(data_dir.join("voip_token.txt")) {
            Ok(token) => {
                let token = token.trim().to_string();
                if token.is_empty() {
                    None
                } else {
                    Some(token)
                }
            }
            Err(_) => None,
        }
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = app;
        None
    }
}

/// Reads an app-private NDJSON hand-off file, DELETES it, and returns its parsed lines.
///
/// The native notification paths (Android service, iOS NSE and app extension) leave facts for the
/// frontend in app-private NDJSON files, and every one of them wants the same three properties:
/// an absent file is "nothing to say" and not an error, a line that will not parse is dropped
/// rather than failing the batch, and the file is REMOVED before the caller is answered so no boot
/// can replay it. Two readers spelled that out separately; a third was about to.
///
/// `tag` names the caller in the logs, and is the only thing that differs between them.
fn take_ndjson_handoff(
    app: &tauri::AppHandle,
    file_name: &str,
    tag: &str,
) -> Vec<serde_json::Value> {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[{tag}] app_data_dir() failed: {e}");
            return vec![];
        }
    };
    let path = data_dir.join(file_name);
    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return vec![],
        Err(e) => {
            log::warn!("[{tag}] read failed: {e}");
            return vec![];
        }
    };
    // Clear immediately so the next boot does not replay the same entries.
    if let Err(e) = std::fs::remove_file(&path) {
        log::warn!("[{tag}] delete failed: {e}");
    }
    let entries: Vec<serde_json::Value> = content
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect();
    log::info!("[{tag}] {} entry/entries read", entries.len());
    entries
}

/// The file the native push paths write (Android `appendFcmCacheEntry`, iOS `canari_push.mm`).
const FCM_CACHE_FILE: &str = "fcm_message_cache.ndjson";
/// What [`take_fcm_cache_in`] moved aside is `<prefix><generation>.ndjson`, kept until the
/// frontend has persisted it ([`ack_fcm_cache_in`]). One file per take, never appended to.
pub(crate) const FCM_CACHE_TAKEN_PREFIX: &str = "fcm_message_cache.taken.";

/// One taken file, as the ack must find it again: its name, and its size when it was read.
#[derive(serde::Serialize, serde::Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FcmTakenFile {
    name: String,
    bytes: u64,
}

/// What [`take_fcm_cache_in`] hands over: the entries, and the files they were read from.
#[derive(serde::Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FcmCacheTake {
    entries: Vec<serde_json::Value>,
    files: Vec<FcmTakenFile>,
}

/// The generation in a taken file's name, or `None` for any other file.
fn taken_generation(name: &str) -> Option<u64> {
    name.strip_prefix(FCM_CACHE_TAKEN_PREFIX)?
        .strip_suffix(".ndjson")?
        .parse()
        .ok()
}

/// Every taken file in `dir`, oldest generation first.
fn taken_files(dir: &std::path::Path) -> Vec<(u64, String)> {
    let mut found: Vec<(u64, String)> = match std::fs::read_dir(dir) {
        Ok(it) => it
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                taken_generation(&name).map(|g| (g, name))
            })
            .collect(),
        Err(e) => {
            log::warn!("[FCM_CACHE] cannot list the data directory: {e}");
            vec![]
        }
    };
    found.sort();
    found
}

/// Whether `dir` holds anything a take would hand over: the live cache, or a taken file never
/// acknowledged. A take that finds neither needs no cache key.
#[cfg(any(mobile, test))]
pub(crate) fn fcm_cache_waiting(dir: &std::path::Path) -> bool {
    dir.join(FCM_CACHE_FILE).exists() || !taken_files(dir).is_empty()
}

/// TAKES the push cache WITHOUT deleting it: the live file is RENAMED to a new taken generation and
/// every taken file is read; they are deleted only by [`ack_fcm_cache_in`], once the frontend has
/// written what they held.
///
/// WHY TWO STEPS. This used to delete the file before answering, so a process death between that
/// delete and the frontend's `saveMessage` lost the entries for good - and for a notification quick
/// reply the cache is the ONLY local record of a message this device sent
/// (`CanariNotificationActionReceiver.handleReply`).
///
/// WHY A RENAME AND NEVER A COPY. The native writers keep writing the live path (Android rewrites
/// it whole, iOS drains its App Group into it). A rename is atomic: a write lands either in the
/// renamed file or in the next live one. A write still finishing into the renamed inode after it was
/// read makes that file LARGER than the size handed over, and the ack then keeps it for the next
/// take - nothing is read and then deleted unread.
///
/// A taken file older than this take's own is a take that was never acknowledged - the process died
/// before the frontend persisted it: it is handed over again, first. Replaying one is harmless:
/// `consumeFcmCache` never downgrades a row and its writes are puts by id. The frontend runs one take
/// at a time, so that is the only way such a file exists.
///
/// SEALED LINES (`native_cache`, since 2026-10-22). Each line the native writers append is sealed
/// under the install's cache key; a line an older build wrote is plain JSON, read as such, and the
/// take-then-ack above is its migration: it is consumed into the frontend's sealed store and the
/// file deleted. A sealed line the key does not open is dropped and counted - the key never rotates,
/// so no later take would open it. With no key, a file holding a sealed line is NOT handed over, so
/// not acknowledged: it waits for a take that can read it.
pub(crate) fn take_fcm_cache_in(dir: &std::path::Path, key: Option<&CacheKey>) -> FcmCacheTake {
    let existing = taken_files(dir);
    let next = existing.last().map_or(0, |(g, _)| g + 1);
    let own = format!("{FCM_CACHE_TAKEN_PREFIX}{next}.ndjson");
    match std::fs::rename(dir.join(FCM_CACHE_FILE), dir.join(&own)) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => log::warn!("[FCM_CACHE] could not move the live cache aside: {e}"),
    }
    if !existing.is_empty() {
        log::warn!(
            "[FCM_CACHE] {} taken file(s) were never acknowledged - the process died before the \
             frontend persisted them; handed over again",
            existing.len()
        );
    }
    let mut entries = Vec::new();
    let mut files = Vec::new();
    for (_, name) in taken_files(dir) {
        let bytes = match std::fs::read(dir.join(&name)) {
            Ok(b) => b,
            Err(e) => {
                // Not handed over, so not acknowledged: it stays for the next take.
                log::warn!("[FCM_CACHE] taken file {name} unreadable, kept: {e}");
                continue;
            }
        };
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        let Some(key) = key else {
            if lines
                .iter()
                .any(|l| l.starts_with(crate::native_cache::LINE_PREFIX))
            {
                log::error!("[FCM_CACHE] taken file {name} holds sealed lines and no cache key was read - kept");
                continue;
            }
            entries.extend(
                lines
                    .iter()
                    .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok()),
            );
            files.push(FcmTakenFile {
                name,
                bytes: bytes.len() as u64,
            });
            continue;
        };
        let mut unopenable = 0usize;
        for line in lines {
            match open_line(key, Purpose::PushCache, line) {
                Ok(opened) => {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&opened.into_inner()) {
                        entries.push(v);
                    }
                }
                Err(_) => unopenable += 1,
            }
        }
        if unopenable > 0 {
            log::error!(
                "[FCM_CACHE] taken file {name}: {unopenable} sealed line(s) this install's key does \
                 not open, dropped"
            );
        }
        files.push(FcmTakenFile {
            name,
            bytes: bytes.len() as u64,
        });
    }
    if !files.is_empty() {
        log::info!(
            "[FCM_CACHE] {} entry/entries taken from {} file(s), deleted only once acknowledged",
            entries.len(),
            files.len()
        );
    }
    FcmCacheTake { entries, files }
}

/// Deletes each taken file the frontend persisted - but only while it is still exactly the size it
/// was read at. A larger one received a native write after it was read; it is kept, and the next
/// take hands it over again (harmless) rather than deleting a line nobody read. A name that is not
/// a taken file is refused: this deletes nothing else.
///
/// Returns how many files were deleted.
pub(crate) fn ack_fcm_cache_in(dir: &std::path::Path, files: &[FcmTakenFile]) -> usize {
    let mut deleted = 0;
    for f in files {
        if taken_generation(&f.name).is_none() {
            log::error!("[FCM_CACHE] ack refused for a name that is not a taken file");
            continue;
        }
        let path = dir.join(&f.name);
        match std::fs::metadata(&path) {
            Ok(m) if m.len() == f.bytes => match std::fs::remove_file(&path) {
                Ok(()) => deleted += 1,
                Err(e) => log::warn!("[FCM_CACHE] taken file {} delete failed: {e}", f.name),
            },
            Ok(m) => log::warn!(
                "[FCM_CACHE] taken file {} kept: {} bytes, read at {} - a native write landed after \
                 the read, the next take hands it over",
                f.name,
                m.len(),
                f.bytes
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => log::warn!("[FCM_CACHE] taken file {} stat failed: {e}", f.name),
        }
    }
    log::info!(
        "[FCM_CACHE] acknowledged: {deleted} of {} taken file(s) deleted",
        files.len()
    );
    deleted
}

/// [`take_fcm_cache_in`] on the app's data directory. Called at boot right after login to
/// pre-inject messages already decrypted when the FCM push arrived - avoids waiting for the full
/// MLS sync (~10s).
///
/// Async because the cache key is a keystore plugin read, which must not run on the main thread.
/// It is also where the plaintext files an older build left are sealed, once per process
/// (`native_cache::migrate_legacy_files`): the first thing the app does after login.
#[tauri::command]
pub(crate) async fn take_fcm_cache(app: tauri::AppHandle) -> FcmCacheTake {
    let empty = || FcmCacheTake {
        entries: vec![],
        files: vec![],
    };
    let taken = tauri::async_runtime::spawn_blocking(move || {
        let dir = match app.path().app_data_dir() {
            Ok(dir) => dir,
            Err(e) => {
                log::warn!("[FCM_CACHE] app_data_dir() failed: {e}");
                return None;
            }
        };
        // THE KEY IS READ ONLY WHEN THERE IS SOMETHING TO OPEN. The page asks on a poll while on
        // screen, and an empty take read the install's key from the keystore every time - every
        // 5 s, for nothing (1.8.4-alpha.7, bench Mi 9T). An entry on disk is the event that needs
        // the key; the legacy pass is the other, once per process.
        #[cfg(mobile)]
        if !crate::native_cache::legacy_pass_owed() && !fcm_cache_waiting(&dir) {
            return None;
        }
        #[cfg(mobile)]
        let key = match crate::native_cache::app_cache_key(&app) {
            Ok(key) => {
                crate::native_cache::migrate_legacy_files(&dir, &key);
                Some(key)
            }
            // Logged by `app_cache_key`; plaintext lines are still taken, sealed ones wait.
            Err(_) => None,
        };
        #[cfg(not(mobile))]
        let key: Option<CacheKey> = None;
        Some(take_fcm_cache_in(&dir, key.as_ref()))
    })
    .await;
    match taken {
        Ok(Some(t)) => t,
        Ok(None) => empty(),
        Err(e) => {
            log::error!("[FCM_CACHE] take task failed: {e}");
            empty()
        }
    }
}

/// [`ack_fcm_cache_in`] on the app's data directory, called by `consumeFcmCache` once the entries
/// it was handed have been written.
#[tauri::command]
pub(crate) fn ack_fcm_cache(app: tauri::AppHandle, files: Vec<FcmTakenFile>) -> usize {
    match app.path().app_data_dir() {
        Ok(dir) => ack_fcm_cache_in(&dir, &files),
        Err(e) => {
            log::warn!("[FCM_CACHE] app_data_dir() failed: {e}");
            0
        }
    }
}

/// Reads {app_data_dir}/read_watermarks.ndjson, clears the file and returns the entries.
///
/// WHAT THIS CHANNEL EXISTS FOR. Marking a conversation read from the notification shade is two
/// separate facts, and only one of them travelled: the `read_watermark` frame reaches PEERS and
/// our other devices through the outbox, but nothing told THIS device's own database, whose
/// conversation row is what draws the badge. So the user acknowledged a conversation from the
/// shade, opened the app, and found it unread again - which is indistinguishable from the action
/// having done nothing at all.
///
/// Each line is `{"groupId": "...", "at": <ms>}`, written by the Android action receiver and the
/// iOS notification-response handler at the instant they queue the frame, and merged into the
/// conversations at the next login by `consumeNativeReadWatermarks` (readWatermarkCache.ts). The
/// merge is `max`, so replaying one is harmless - but the file is cleared here anyway, because a
/// hand-off that accumulates is a hand-off that eventually costs a boot.
#[tauri::command]
pub(crate) fn read_and_clear_read_watermarks(app: tauri::AppHandle) -> Vec<serde_json::Value> {
    take_ndjson_handoff(&app, "read_watermarks.ndjson", "READ_WATERMARK")
}

/// Takes the groups a background Welcome joined while the app was shut, and deletes the ledger
/// (`mobile::background::take_background_joins`). Called once at start-up, before the drain: the
/// frontend makes each conversation among them owe its register (`registerOwed.ts`), as a Welcome
/// the page processes does, and believes an entry only when the state it loaded holds the group.
///
/// Empty on desktop, where no push service joins anything. An unreadable ledger is said at error
/// and answered empty - what is lost is the register ask of those groups, never a message.
#[tauri::command]
pub(crate) fn take_background_joins(app: tauri::AppHandle) -> Vec<String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(e) => {
                log::error!(
                    "[BG_JOIN] app_data_dir() failed: {e} - the background joins are not taken"
                );
                return vec![];
            }
        };
        match crate::mobile::background::take_background_joins(&data_dir) {
            Ok(taken) => {
                if !taken.is_empty() {
                    log::info!("[BG_JOIN] ledger taken: {} group(s)", taken.len());
                }
                taken
            }
            Err(e) => {
                log::error!("[BG_JOIN] ledger not taken ({e}) - those groups ask no register");
                vec![]
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        vec![]
    }
}

/// Forgets `group_id` in the background-join ledger: the PAGE installed that group's Welcome itself
/// (`handleWelcome`), so whatever a background engine noted for it - a join whose `mls.bin` write was
/// refused, or erased by the page's own persist - describes a join that is not the one this device
/// holds, and its register is the page's to ask and take (review of #3777, P2-2). Without this, the
/// next start would take the stale note for a group the page HOLDS and owe a register it already
/// took. Nothing on desktop; a failure is said at error.
#[tauri::command]
pub(crate) fn forget_background_join(app: tauri::AppHandle, group_id: String) {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(e) => {
                log::error!(
                    "[BG_JOIN] app_data_dir() failed: {e} - a stale note may re-owe a register"
                );
                return;
            }
        };
        crate::mobile::background::forget_background_join(&data_dir, &group_id);
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (app, group_id);
    }
}

/// Takes the ledger of key-group joins the push service attempted while the app was shut, and
/// deletes it (channel-encryption section 26, `mobile::key_group_join`).
///
/// Called once at start-up, BEFORE the key-group registry is restored and before the drain: a group
/// joined from a push is in `mls.bin` and in no registry row, and a key group the registry does not
/// name has its backlog refused as `absent-conversation` (section 22). The `joined` entries carry the
/// scope the server named, which is what the frontend writes into the registry. From this call on,
/// every group in the ledger is the app's own join's to own - which is why the whole file goes.
///
/// Empty on desktop, where no push service exists to join anything, and on iOS, whose notification
/// extension never joins (it writes no `mls.bin` of the app's).
#[tauri::command]
pub(crate) fn take_key_group_push_joins(app: tauri::AppHandle) -> Vec<serde_json::Value> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = match app.path().app_data_dir() {
            Ok(d) => d,
            Err(e) => {
                log::warn!("[KG_PUSH_JOIN] app_data_dir() failed: {e}");
                return vec![];
            }
        };
        // The ledger is sealed under the install's cache key: without it, it stays where it is for
        // a start that can read it (`app_cache_key` has logged the absence).
        let Ok(key) = crate::native_cache::app_cache_key(&app) else {
            // Only an accusation when there IS a ledger to take (never on iOS, which writes none).
            if data_dir
                .join(crate::mobile::key_group_join::LEDGER_FILE)
                .exists()
            {
                log::error!("[KG_PUSH_JOIN] ledger not taken: the native cache key is unreadable");
            }
            return vec![];
        };
        match crate::mobile::key_group_join::take_all(&data_dir, &key) {
            Ok(taken) => {
                log::info!("[KG_PUSH_JOIN] ledger taken: {} entry/entries", taken.len());
                taken
                    .into_iter()
                    .filter_map(|t| serde_json::to_value(t).ok())
                    .collect()
            }
            Err(e) => {
                log::error!("[KG_PUSH_JOIN] ledger not taken: {e}");
                vec![]
            }
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        vec![]
    }
}

/// An exclusive OS lock on `file`, held until it is closed.
///
/// `flock` directly on every Unix, NOT `File::lock`: std implements that for Linux and the Apple
/// targets but returns `Unsupported` on Android, whose target is not in its list. It shipped that
/// way for one run - every seed write in a killed app failed, `stored 0 seed(s)` on a frame that
/// carried one, and the Rust error went to no logger (NOTIF-20 RED, 2026-09-27). Windows keeps
/// std's, which is implemented there and is what a host `cargo test` runs.
#[cfg(unix)]
pub(crate) fn lock_exclusive(file: &std::fs::File) -> std::io::Result<()> {
    use std::os::fd::AsRawFd;
    // SAFETY: the descriptor is owned by `file`, which outlives the call.
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(unix))]
pub(crate) fn lock_exclusive(file: &std::fs::File) -> std::io::Result<()> {
    file.lock()
}

/// Reads the seed mirror, hands its map to `edit`, and writes it back SEALED when `edit` says it
/// changed.
///
/// **THE ONE WAY THIS FILE IS WRITTEN, AND IT IS SERIALISED ACROSS PROCESSES.** Several writers
/// share the file and nothing ordered them: the foreground command, the MLS push lane absorbing a
/// seed push, and - since channel-encryption section 19 - the salon push opening the seed frame a
/// message carries, often for the SAME seed within the same second. On iOS the notification
/// extension is another PROCESS. Each read the map, added its session and wrote the whole file
/// back, so the later of two overlapping writers erased the earlier one's seed: a banner that
/// decrypted, and a later one of the same session that did not.
///
/// So every edit holds an exclusive lock on `graine_seeds.lock` (`lock_exclusive`, an OS file lock:
/// it orders threads and processes alike, and the OS releases it if the holder dies), and writes
/// through a temporary file renamed over the old one: `fs::write` truncates in place, and a
/// reader could open a half-written file and read a present seed as absent.
///
/// **SEALED AT REST since 2026-10-22** (`native_cache`): the file is read with the install's cache
/// key and always written sealed. A mirror an older build wrote in the clear is read as such and
/// sealed by the first write - and by [`reseal_graine_mirror`] when nothing writes. An absent or
/// unparsable map reads as an empty one, as it always has; so does a sealed file the key does not
/// open, and that is not a guess: the key never rotates, so no reader on this install will ever
/// open it either, and the mirror is a bounded cache of seeds the durable store holds.
///
/// `edit` returns its result and whether the map changed; nothing is written when it did not.
fn with_graine_mirror<R>(
    data_dir: &std::path::Path,
    key: &CacheKey,
    edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> Result<(R, bool), String>,
) -> Result<R, String> {
    with_graine_mirror_inner(data_dir, key, false, edit).map(|(r, _)| r)
}

/// Takes the seed mirror's writers' lock in `data_dir` (`graine_seeds.lock`), held until the returned
/// file is dropped. EVERY WRITER of a `graine_seeds.json` takes it - the edits below, and the
/// removal of a mirror ([`remove_graine_mirror`]).
fn lock_seed_mirror(data_dir: &std::path::Path) -> Result<std::fs::File, String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data_dir.join("graine_seeds.lock"))
        .map_err(|e| format!("open graine_seeds.lock: {e}"))?;
    lock_exclusive(&lock).map_err(|e| format!("lock graine_seeds.lock: {e}"))?;
    Ok(lock)
}

/// Removes the seed mirror in `dir` under the lock its writers take, so a push writing a seed at
/// the same instant lands entirely before or entirely after. Returns whether a file was there.
///
/// The lock is opened only when the mirror exists: creating `graine_seeds.lock` in a container that
/// never had a mirror would leave a file this call invented. Shared by the iOS factory wipe of the
/// App Group (`storage::wipe_app_group`), the delete of the app's former copy on iOS
/// (`seed_mirror_home`) and the bench's `forget_graine`.
#[cfg(any(target_os = "ios", test, feature = "bench-observables"))]
pub(crate) fn remove_graine_mirror(dir: &std::path::Path) -> Result<bool, String> {
    let path = dir.join("graine_seeds.json");
    if !path.exists() {
        return Ok(false);
    }
    // Released when `_lock` drops, on every return path.
    let _lock = lock_seed_mirror(dir)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("remove graine_seeds.json: {e}")),
    }
}

/// Deletes the app's FORMER seed mirror on iOS (`{app_dir}/graine_seeds.json`, kept by a build
/// before the `1.7.0` floor), and the `graine_seeds.lock` beside it, which nothing takes any more.
/// Returns whether a mirror was there.
///
/// REFUSED when `app_dir` is the App Group directory `group` (both compared canonical): that copy
/// is the one mirror, and the extension's writers lock the file there - deleting the lock under them
/// would let two writers hold "the" lock at once. In `app_dir` only this app process ever took it,
/// and only to delete a mirror already gone once this returns, so the lock guards nothing.
/// Shared by the foreground's mirror edits (`seed_mirror_home`) and the first start
/// (`native_cache::migrate_legacy_files`).
#[cfg(any(target_os = "ios", test))]
pub(crate) fn remove_former_seed_mirror(
    app_dir: &std::path::Path,
    group: &std::path::Path,
) -> Result<bool, String> {
    let canonical =
        |p: &std::path::Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    if canonical(app_dir) == canonical(group) {
        return Err(format!(
            "{} is the App Group directory - its mirror is the one mirror, never a former copy",
            app_dir.display()
        ));
    }
    let removed = remove_graine_mirror(app_dir)?;
    match std::fs::remove_file(app_dir.join("graine_seeds.lock")) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("remove the former graine_seeds.lock: {e}")),
    }
    Ok(removed)
}

/// Where this install's ONE seed mirror lives: the directory every foreground edit writes.
///
/// On Android, the app data directory, which Kotlin hands the push service too. On iOS, the App
/// Group container, because the notification extension is another process that cannot reach the
/// app's data directory - and one file there, under one lock, is what keeps the extension's seeds
/// and the foreground's in the same map (channel-encryption section 27 says what two copies cost).
///
/// The app's FORMER copy (`{app_data_dir}/graine_seeds.json`, which a build before `1.7.0` kept and
/// copied over the group's at every lifecycle event) is DELETED on the way, unread: a build at the
/// floor (`1.7.0`) folded it into the group's at its first foreground edit, and an install that went
/// straight from an older build to this one finds the app's seeds in the group's copy as of that
/// build's last lifecycle copy. ACCEPTED LOSS, said: a seed the older foreground stored after that
/// copy (a background task, a crash in the foreground) is in the deleted file only, so that salon
/// session's pushes show the generic banner until it rotates - the app itself still opens it
/// (docs/wiki/legacy-compatibility.md history). `native_cache::migrate_legacy_files` deletes it at
/// the first start too.
#[cfg(mobile)]
fn seed_mirror_home(
    data_dir: &std::path::Path,
    #[allow(unused_variables)] key: &CacheKey,
) -> Result<std::path::PathBuf, String> {
    #[cfg(target_os = "ios")]
    {
        let group = crate::app_group::app_group_dir().map_err(|e| {
            log::error!(
                "[GRAINE_MIRROR] no App Group container - the seed mirror is not written: {e}"
            );
            format!("App Group: {e}")
        })?;
        // Nothing reads the former copy any more, so a delete that fails costs a file, never a seed:
        // said at error, and the next foreground edit tries again.
        match remove_former_seed_mirror(data_dir, &group) {
            Ok(true) => {
                log::info!("[GRAINE_MIRROR] the app's former seed mirror deleted - the App Group's is the one mirror")
            }
            Ok(false) => {}
            Err(e) => log::error!("[GRAINE_MIRROR] the app's former seed mirror not deleted: {e}"),
        }
        Ok(group)
    }
    #[cfg(not(target_os = "ios"))]
    {
        Ok(data_dir.to_path_buf())
    }
}

/// [`with_graine_mirror`], optionally writing back a plaintext mirror even when `edit` changed
/// nothing - which is how [`reseal_graine_mirror`] seals one. Also returns whether it wrote.
fn with_graine_mirror_inner<R>(
    data_dir: &std::path::Path,
    key: &CacheKey,
    seal_plaintext: bool,
    edit: impl FnOnce(&mut serde_json::Map<String, serde_json::Value>) -> Result<(R, bool), String>,
) -> Result<(R, bool), String> {
    // Released when `_lock` is dropped at the end of this function, on every return path.
    let _lock = lock_seed_mirror(data_dir)?;
    let path = data_dir.join("graine_seeds.json");
    let (mut root, was_plaintext) = match std::fs::read(&path) {
        Ok(bytes) => match open_file(key, Purpose::SeedMirror, &bytes) {
            Ok(opened) => {
                let was_plaintext = matches!(opened, Opened::Plaintext(_));
                let parsed = serde_json::from_slice(&opened.into_inner()).unwrap_or_else(|e| {
                    log::warn!("[GRAINE_MIRROR] mirror unparsable, rebuilt from empty: {e}");
                    serde_json::json!({})
                });
                (parsed, was_plaintext)
            }
            Err(e) => {
                log::error!(
                    "[GRAINE_MIRROR] mirror rebuilt from empty: {e} - this install's key will never \
                     open it, so its sessions show the generic banner until they are mirrored again"
                );
                (serde_json::json!({}), false)
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (serde_json::json!({}), false),
        Err(e) => return Err(format!("read graine_seeds.json: {e}")),
    };
    let map = root
        .as_object_mut()
        .ok_or("graine_seeds.json is not an object")?;
    let (result, changed) = edit(map)?;
    let write = changed || (seal_plaintext && was_plaintext);
    if write {
        let tmp = data_dir.join("graine_seeds.json.tmp");
        std::fs::write(
            &tmp,
            seal_file(key, Purpose::SeedMirror, root.to_string().as_bytes()),
        )
        .map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    }
    Ok((result, write))
}

/// Seals a mirror an older build left in the clear, changing nothing in it. Returns whether it
/// wrote. See `native_cache::seal_legacy_seed_mirror`, its one caller.
#[cfg(any(mobile, test))]
pub(crate) fn reseal_graine_mirror(
    data_dir: &std::path::Path,
    key: &CacheKey,
) -> Result<bool, String> {
    with_graine_mirror_inner(data_dir, key, true, |_| Ok(((), false))).map(|(_, wrote)| wrote)
}

/// Why [`read_graine_mirror`] could not answer - a TYPE, so the cause reaches the caller's error line
/// and a file that will never open (the key never rotates) reads apart from one merely not read this
/// time (2026-11-17 review).
#[cfg(any(mobile, test, feature = "bench-observables"))]
#[derive(Debug)]
pub(crate) enum MirrorReadError {
    /// The file is there and reading it failed - a fault of this moment; its bytes may be sound.
    Io(std::io::Error),
    /// The bytes are sealed and no key was handed over, or the install's key does not open them -
    /// for good, since that key never rotates.
    Unopenable(String),
    /// The bytes opened and are not a JSON document.
    Unparsable(serde_json::Error),
}

#[cfg(any(mobile, test, feature = "bench-observables"))]
impl std::fmt::Display for MirrorReadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(e) => write!(f, "read graine_seeds.json: {e}"),
            Self::Unopenable(e) => write!(f, "graine_seeds.json: {e}"),
            Self::Unparsable(e) => write!(f, "graine_seeds.json unparsable: {e}"),
        }
    }
}

#[cfg(any(mobile, test, feature = "bench-observables"))]
impl From<MirrorReadError> for String {
    fn from(e: MirrorReadError) -> Self {
        e.to_string()
    }
}

/// Reads the whole mirror, or `None` when there is none. `key` may be absent only while the file is
/// still the older build's plaintext: a sealed mirror with no key to open it is an error, never an
/// empty map, because "I could not look" is not "there is nothing".
#[cfg(any(mobile, test, feature = "bench-observables"))]
pub(crate) fn read_graine_mirror(
    data_dir: &std::path::Path,
    key: Option<&CacheKey>,
) -> Result<Option<serde_json::Value>, MirrorReadError> {
    let bytes = match std::fs::read(data_dir.join("graine_seeds.json")) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(MirrorReadError::Io(e)),
    };
    let plain = match key {
        Some(key) => open_file(key, Purpose::SeedMirror, &bytes)
            .map_err(|e| MirrorReadError::Unopenable(e.to_string()))?
            .into_inner(),
        None if crate::native_cache::is_sealed_file(&bytes) => {
            return Err(MirrorReadError::Unopenable(
                "sealed, and no cache key was handed over".into(),
            ))
        }
        None => bytes,
    };
    serde_json::from_slice(&plain)
        .map(Some)
        .map_err(MirrorReadError::Unparsable)
}

/// The reserved text a sealed community state record carries where a salon's id would go
/// (`frontend/src/lib/utils/graine/stateScope.ts`, the one parser on the WebView side). Native code
/// only needs to RECOGNISE it, to leave such a seed out of the mirror.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) const STATE_CHANNEL_PREFIX: &str = "state1:";

/// Writes the seeds a background decrypt found in a key-material frame - the `seeds` array of a
/// `graine-key-material` refusal - into the mirror, and says how many it kept.
///
/// ONE IMPLEMENTATION FOR BOTH PUSH PATHS: the Android JNI (`nativeStoreGraineSeeds`) and the iOS
/// extension (`canari_native_store_graine_seeds`) hand it the same JSON, so the per-seed skip and
/// the count cannot drift between the platforms.
///
/// Returns `None` when the payload is not a JSON array at all, or when no cache key was handed
/// over: different facts from "zero seeds were usable", which must not read as the same one.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn store_graine_seeds_json(
    data_dir: &std::path::Path,
    key: Option<&CacheKey>,
    json: &str,
) -> Option<SeedsStored> {
    let Ok(seeds) = serde_json::from_str::<Vec<serde_json::Value>>(json) else {
        log::error!("[GRAINE_PUSH] seeds payload is not a JSON array");
        return None;
    };
    // NEVER IN THE CLEAR: with no key the mirror is not written at all. The app writes the same
    // seeds from its durable store when it next runs.
    let Some(key) = key else {
        log::error!(
            "[GRAINE_PUSH] no native cache key - {} seed(s) not mirrored",
            seeds.len()
        );
        return None;
    };

    let mut stored = 0usize;
    let mut left_to_the_app = 0usize;
    for seed in &seeds {
        let Some(entry) = MirrorSeed::from_extracted(seed) else {
            log::warn!("[GRAINE_PUSH] incomplete seed entry skipped");
            continue;
        };
        // A SEALED STATE RECORD'S SEED IS NEVER MIRRORED (sealed-names, slice E1): no push is ever
        // composed from a record, so a native copy would be key material for nothing. It is left to
        // the app, which stores it in its own store.
        if entry.channel_id.starts_with(STATE_CHANNEL_PREFIX) {
            log::debug!(
                "[GRAINE_PUSH] a state record's seed is not mirrored (session {})",
                entry.session_id
            );
            left_to_the_app += 1;
            continue;
        }
        // A RELAYED SEED (a bundle's) ONLY FOR A SALON THIS ACCOUNT ALREADY READS. Native code does
        // not know which salons are private, nor which key group carried the frame, so it cannot make
        // the app's scope check (`storeIncomingSeed`); a salon the mirror holds a session of LABELLED
        // WITH THIS ACCOUNT is one the app admitted seeds for, for this account - another account's
        // admission on the same install is not this one's. Any other is left to the app, which reads
        // the same answer from its durable queue at its next start and checks it fully.
        if seed["relayed"].as_bool() == Some(true)
            && !mirror_holds_channel(data_dir, key, entry.channel_id, entry.account)
        {
            left_to_the_app += 1;
            continue;
        }
        // PER SEED, so a bundle does not lose its tail to its first bad entry.
        match merge_graine_seed(data_dir, key, &entry) {
            Ok(_) => stored += 1,
            Err(e) => log::error!(
                "[GRAINE_PUSH] merge failed for session {}: {e}",
                entry.session_id
            ),
        }
    }
    if left_to_the_app > 0 {
        log::info!(
            "[GRAINE_PUSH] {left_to_the_app} seed(s) not mirrored, left to the app (relayed for salon(s) this device has never read, or a sealed state record)"
        );
    }
    log::debug!("[GRAINE_PUSH] stored {stored}/{} seed(s)", seeds.len());
    Some(SeedsStored {
        stored,
        left_to_the_app,
    })
}

/// What [`store_graine_seeds_json`] did with a payload's seeds. `stored + left_to_the_app` short of
/// the payload's length is seeds LOST (incomplete, or a merge refused); a seed left to the app is
/// not lost - the app reads it from its durable queue and checks it fully - so the native callers
/// report it apart, at info, never as the writer keeping fewer.
#[cfg(any(target_os = "android", target_os = "ios", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SeedsStored {
    /// Seeds now in the mirror.
    pub stored: usize,
    /// Relayed seeds for a salon this account has no mirrored session of, left to the app.
    pub left_to_the_app: usize,
}

#[cfg(any(target_os = "android", test))]
impl SeedsStored {
    /// The JSON the Android push service reads (`absorbGraineSeeds`: `stored`, `leftToApp`).
    pub(crate) fn to_json(self) -> String {
        serde_json::json!({ "stored": self.stored, "leftToApp": self.left_to_the_app }).to_string()
    }
}

/// Whether the mirror holds at least one session of `channel_id` labelled with `account` - a salon
/// whose seeds the app has admitted FOR THAT ACCOUNT. Read without the lock, as [`read_graine_seed`]
/// reads: every writer renames a whole file over the old one.
///
/// An entry written before the label names nobody ([`entry_accounts`]) and answers no: a legacy
/// entry is never read as this account's. No `account` at all answers no too - the seed is left to
/// the app, the conservative side.
///
/// THE MIRROR IS SEALED, so it is opened with `key` through [`read_graine_mirror`], the one reader -
/// a plain-text parse fails on every sealed file, and every relayed seed would then be left to the
/// app. An absent file holds nothing; an unreadable one holds nothing either, and says so at ERROR,
/// because a mirror this device wrote and cannot open is not an expected state.
#[cfg(any(target_os = "android", target_os = "ios", test))]
fn mirror_holds_channel(
    data_dir: &std::path::Path,
    key: &CacheKey,
    channel_id: &str,
    account: Option<&str>,
) -> bool {
    let Some(account) = account else {
        return false;
    };
    match read_graine_mirror(data_dir, Some(key)) {
        Ok(Some(root)) => root[channel_id].as_object().is_some_and(|sessions| {
            sessions
                .values()
                .any(|entry| entry_accounts(entry).contains(&account))
        }),
        Ok(None) => false,
        Err(e) => {
            log::error!("[GRAINE_PUSH] mirror unreadable while checking salon {channel_id}: {e}");
            false
        }
    }
}

/// One session as the mirror HOLDS it, read back for a push to be opened against.
#[cfg(any(target_os = "android", target_os = "ios", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HeldGraineSeed {
    pub seed_b64: String,
    pub first_index: u32,
    /// `(minterUserId, signingPk base64)` for a v2 session, `None` for a v1 one.
    pub v2: Option<(String, String)>,
}

/// Reads one session from the mirror, without the lock: every writer renames a whole file over the
/// old one ([`with_graine_mirror`]), so a reader sees one version or the other, never half of one.
///
/// `Ok(None)` is a session the mirror does not hold - expected for an old one, since the mirror is
/// bounded. `Err` is a file that exists and cannot be read (or is sealed and `key` is absent), which
/// is a different fact. A v2 entry missing its minter or key is refused as unreadable rather than
/// opened as v1: that would be the downgrade a session's version exists to make impossible.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn read_graine_seed(
    data_dir: &std::path::Path,
    key: Option<&CacheKey>,
    channel_id: &str,
    session_id: &str,
) -> Result<Option<HeldGraineSeed>, String> {
    let Some(root) = read_graine_mirror(data_dir, key)? else {
        return Ok(None);
    };
    let entry = &root[channel_id][session_id];
    let Some(seed_b64) = entry["seed"].as_str().filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let v2 = match held_v2(entry) {
        Some((minter, pk)) if !minter.is_empty() && !pk.is_empty() => {
            Some((minter.to_string(), pk.to_string()))
        }
        Some(_) => {
            return Err(format!(
                "v2 session {session_id} held without its minter or key"
            ))
        }
        None => None,
    };
    Ok(Some(HeldGraineSeed {
        seed_b64: seed_b64.to_string(),
        first_index: entry["firstIndex"].as_u64().unwrap_or(0) as u32,
        v2,
    }))
}

/// Whether the mirror holds a session: `1` yes, `0` no, `-1` the mirror cannot be read. What the
/// native push paths ask before choosing between the mirror and the seed frame - the seed itself
/// never has to leave Rust for that.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) fn graine_seed_held(
    data_dir: &std::path::Path,
    key: Option<&CacheKey>,
    channel_id: &str,
    session_id: &str,
) -> i32 {
    if session_id.is_empty() {
        return 0;
    }
    match read_graine_seed(data_dir, key, channel_id, session_id) {
        Ok(Some(_)) => 1,
        Ok(None) => 0,
        Err(e) => {
            log::error!("[GRAINE_MIRROR] mirror unreadable: {e}");
            -1
        }
    }
}

/// How many Graine sessions per channel the mirror keeps, the durable store holding the rest. The
/// mirror exists for one job - decrypting an incoming push before any WebView runs - so it only
/// needs the recent end; seeds accumulate for ever in an app-private JSON file rewritten on every
/// rotation. A seed too old to be mirrored degrades the notification to a generic "new message",
/// which is the existing behaviour. The TypeScript side never reads this number (it had a copy in
/// `graineConstants.ts`, deleted as unused 2026-11-07).
const GRAINE_MIRROR_SESSIONS_PER_CHANNEL: usize = 20;

/// Merges one Graine seed into {app_data_dir}/graine_seeds.json so the background push service can
/// derive a message key with the app killed. The file is a JSON map
/// `channelId -> { sessionId -> { seed, createdAt, firstIndex, [version, minterUserId, signingPk],
/// accounts, [unattributed] } }` - `accounts` the label of every account that wrote the entry
/// ([`label_entry`], the per-account wipe's allowlist: [`forget_account_entries`]).
///
/// **Bounded, unlike the epoch mirror it replaced.** Epoch keys were few and a whole channel's
/// worth could be kept; seeds accumulate for ever, in a file rewritten on every rotation, which is
/// unbounded growth waiting for a year to pass. Only the newest
/// [`GRAINE_MIRROR_SESSIONS_PER_CHANNEL`] are kept, because this file has exactly one job -
/// decrypting an INCOMING push - while the durable set lives in the local store. A seed too old to
/// be mirrored is not a failure: the notification degrades to a generic "new message", which is the
/// existing behaviour and the correct one.
///
/// Sealed at rest under the install's cache key (`native_cache`). Async because reading that key is
/// a keystore plugin call, which must not run on the main thread a synchronous command runs on.
#[tauri::command]
pub(crate) async fn store_graine_seed(
    app: tauri::AppHandle,
    seed: MirrorSeedInput,
) -> Result<(), String> {
    // THE WRITER IS THE PAGE'S SIGNED-IN ACCOUNT, named by the page: the seed was admitted into
    // that account's durable store a moment ago (`frameHandler.ts`, `channelSeal.ts`).
    let account = crate::commands::mls_account_state::account_label(&seed.account_id);
    with_app_mirror(app, move |dir, key| {
        merge_graine_seed(dir, key, &seed.as_mirror_seed(&account)).map(|_| ())
    })
    .await
}

/// Runs a mirror edit for a foreground command: the mirror's one home (`seed_mirror_home` - the App
/// Group on iOS), the install's cache key, off the main thread.
///
/// ON A DESKTOP THERE IS NOTHING TO MIRROR, and saying so is the whole branch: the mirror exists for
/// a notification service that decrypts a push with the app shut, and a desktop build has none - no
/// reader of this file was ever compiled there. So nothing is written, and a plaintext copy an older
/// desktop build left is deleted rather than sealed for a reader that does not exist.
async fn with_app_mirror<T: Send + Default + 'static>(
    app: tauri::AppHandle,
    edit: impl FnOnce(&std::path::Path, &CacheKey) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        #[cfg(mobile)]
        {
            let key = crate::native_cache::app_cache_key(&app)?;
            // Held across the edit, which locks a file of the App Group: an app suspended holding
            // that lock is killed (`0xdead10cc`, `app_group::BackgroundTime`).
            #[cfg(target_os = "ios")]
            let _background = crate::app_group::BackgroundTime::begin(c"canari-seed-mirror");
            let home = seed_mirror_home(&data_dir, &key)?;
            edit(&home, &key)
        }
        #[cfg(not(mobile))]
        {
            let _ = edit;
            match std::fs::remove_file(data_dir.join("graine_seeds.json")) {
                Ok(()) => {
                    log::info!("[GRAINE_MIRROR] desktop: removed a plaintext mirror no reader uses")
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => log::error!("[GRAINE_MIRROR] desktop: plaintext mirror not removed: {e}"),
            }
            log::debug!("[GRAINE_MIRROR] desktop: no background reader - nothing mirrored");
            Ok(T::default())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What the foreground hands [`store_graine_seed`]: `graineMirror.ts` builds it from a stored
/// session that has already passed every check the app makes.
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MirrorSeedInput {
    channel_id: String,
    session_id: String,
    seed_b64: String,
    created_at: i64,
    first_index: u32,
    /// Both set on a v2 session, both null on a v1 one.
    minter_user_id: Option<String>,
    signing_public_key_b64: Option<String>,
    /// The signed-in account the page stored the session for - the entry's label.
    account_id: String,
}

impl MirrorSeedInput {
    /// The seed as the mirror holds it, labelled with `account` ([`account_label`] of its writer).
    ///
    /// [`account_label`]: crate::commands::mls_account_state::account_label
    fn as_mirror_seed<'a>(&'a self, account: &'a str) -> MirrorSeed<'a> {
        MirrorSeed {
            account: Some(account),
            channel_id: &self.channel_id,
            session_id: &self.session_id,
            seed_b64: &self.seed_b64,
            created_at: self.created_at,
            first_index: self.first_index,
            v2: match (&self.minter_user_id, &self.signing_public_key_b64) {
                (Some(minter), Some(pk)) => Some(MirrorSeedV2 {
                    minter_user_id: minter,
                    signing_public_key_b64: pk,
                }),
                _ => None,
            },
        }
    }
}

/// One seed as the mirror holds it, whichever path wrote it.
#[derive(Debug, Clone, Copy)]
pub(crate) struct MirrorSeed<'a> {
    pub channel_id: &'a str,
    pub session_id: &'a str,
    pub seed_b64: &'a str,
    pub created_at: i64,
    /// The lowest index a push may be opened at - the app's floor, honoured natively too.
    pub first_index: u32,
    /// What a v2 push is verified against; `None` is a v1 session.
    pub v2: Option<MirrorSeedV2<'a>>,
    /// The label ([`account_label`]) of the account whose state or page produced the seed, or `None`
    /// when the writer named none - an entry of UNKNOWN writer, which no per-account wipe removes.
    ///
    /// [`account_label`]: crate::commands::mls_account_state::account_label
    pub account: Option<&'a str>,
}

/// The v2 half of a mirrored seed: the author its rows must name and the key that signs them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct MirrorSeedV2<'a> {
    pub minter_user_id: &'a str,
    pub signing_public_key_b64: &'a str,
}

impl<'a> MirrorSeed<'a> {
    /// Reads one entry of the push path's extraction (`proto_fields::graine_seeds`), or `None` when
    /// it lacks what a key derivation needs. A v2 entry without its two fields is refused rather than
    /// mirrored as v1 - the downgrade a session's version exists to make impossible.
    #[cfg(any(target_os = "android", target_os = "ios", test))]
    fn from_extracted(seed: &'a serde_json::Value) -> Option<Self> {
        let channel_id = seed["channelId"].as_str().unwrap_or_default();
        let session_id = seed["sessionId"].as_str().unwrap_or_default();
        let seed_b64 = seed["seedB64"].as_str().unwrap_or_default();
        if channel_id.is_empty() || session_id.is_empty() || seed_b64.is_empty() {
            return None;
        }
        let v2 = if seed["version"].as_u64() == Some(2) {
            let minter_user_id = seed["minterUserId"].as_str().unwrap_or_default();
            let signing_public_key_b64 = seed["signingPublicKeyB64"].as_str().unwrap_or_default();
            if minter_user_id.is_empty() || signing_public_key_b64.is_empty() {
                log::error!(
                    "[GRAINE_PUSH] v2 seed {session_id} without its minter or key - refused, not mirrored as v1"
                );
                return None;
            }
            Some(MirrorSeedV2 {
                minter_user_id,
                signing_public_key_b64,
            })
        } else {
            None
        };
        // THE PUSH DECRYPT STAMPS EVERY SEED WITH THE ACCOUNT ITS STATE WAS OPENED FOR
        // (`background.rs`, `with_seed_writer`), so an extracted seed without it is a broken
        // invariant: still mirrored, since a seed is what the banner needs, but as an entry of unknown
        // writer - which no per-account wipe ever removes - and said.
        let account = seed[SEED_WRITER_FIELD].as_str().filter(|a| !a.is_empty());
        if account.is_none() {
            log::error!(
                "[GRAINE_PUSH] seed {session_id} carries no writer account - mirrored unattributed"
            );
        }
        Some(Self {
            channel_id,
            session_id,
            seed_b64,
            created_at: seed["createdAt"].as_i64().unwrap_or(0),
            first_index: seed["firstIndex"].as_u64().unwrap_or(0) as u32,
            v2,
            account,
        })
    }

    /// The entry written into the file.
    fn to_entry(self) -> serde_json::Value {
        let mut entry = serde_json::json!({
            "seed": self.seed_b64,
            "createdAt": self.created_at,
            "firstIndex": self.first_index,
        });
        if let Some(v2) = self.v2 {
            entry["version"] = 2.into();
            entry["minterUserId"] = v2.minter_user_id.into();
            entry["signingPk"] = v2.signing_public_key_b64.into();
        }
        if let Some(account) = self.account {
            entry[ACCOUNTS_FIELD] = serde_json::json!([account]);
        }
        entry
    }
}

/// The field of an EXTRACTED seed (the push decrypt's `seeds` array) naming its writer's label -
/// stamped by `background.rs` (`with_seed_writer`), read by [`MirrorSeed::from_extracted`]. Only
/// where a push service runs: a desktop build has no push decrypt and no extracted seed.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub(crate) const SEED_WRITER_FIELD: &str = "account";

/// The field of a mirror entry listing the label of every account that wrote it.
const ACCOUNTS_FIELD: &str = "accounts";

/// The field of a mirror entry that ALSO had a writer nobody can name: an entry written before the
/// label, then labelled by a later write. `true` or absent.
const UNATTRIBUTED_FIELD: &str = "unattributed";

/// The labels an entry names, empty for an entry that names none. Read by the relayed-seed check,
/// which only a push service runs.
#[cfg(any(target_os = "android", target_os = "ios", test))]
fn entry_accounts(entry: &serde_json::Value) -> Vec<&str> {
    entry[ACCOUNTS_FIELD]
        .as_array()
        .map(|list| list.iter().filter_map(serde_json::Value::as_str).collect())
        .unwrap_or_default()
}

/// Whether an entry had a writer nobody can name - written before the label (no `accounts` list,
/// or one that is not a list), or labelled since and marked [`UNATTRIBUTED_FIELD`].
///
/// **THE LEGACY DECISION** (2026-11-07): an entry the mirror held before the label was written by
/// whichever account was signed in at the time, and on an install two accounts share nothing says
/// which - the file carried no account and the push path wrote it for the slot's owner of the day.
/// So it is NEVER read as an account's: no per-account wipe removes it (it may be the remaining
/// account's), and no relayed-seed check counts it as one account's admission. A later write by an
/// account adds that account's label and KEEPS this mark, because that write proves who wrote it
/// now, not who wrote it before. Such an entry leaves the way every entry leaves without a wipe:
/// the per-channel bound, the retention sweep, a community leaving the device, the factory wipe.
fn entry_unattributed(entry: &serde_json::Value) -> bool {
    !entry[ACCOUNTS_FIELD].is_array() || entry[UNATTRIBUTED_FIELD].as_bool() == Some(true)
}

/// Adds `account` to the writers an entry names, and says whether that changed it. An entry that
/// named none (written before the label) is marked [`UNATTRIBUTED_FIELD`] as it gains its first.
fn label_entry(entry: &mut serde_json::Value, account: &str) -> bool {
    let unattributed = entry_unattributed(entry);
    let Some(obj) = entry.as_object_mut() else {
        return false;
    };
    if let Some(list) = obj.get_mut(ACCOUNTS_FIELD).and_then(|v| v.as_array_mut()) {
        if list.iter().any(|a| a.as_str() == Some(account)) {
            return false;
        }
        list.push(account.into());
        return true;
    }
    obj.insert(ACCOUNTS_FIELD.to_string(), serde_json::json!([account]));
    if unattributed {
        obj.insert(UNATTRIBUTED_FIELD.to_string(), true.into());
    }
    true
}

/// What [`forget_account_entries`] did to the mirror.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct AccountForgotten {
    /// Entries that account ALONE wrote - removed.
    pub removed: usize,
    /// Entries it wrote with another account, or with a writer nobody can name - its label dropped,
    /// the entry kept for the others.
    pub unlabelled: usize,
    /// Entries of unknown writer LEFT, because another account may be their writer
    /// ([`entry_unattributed`], [`Unattributed::Keep`]).
    pub unattributed_kept: usize,
    /// Entries of unknown writer REMOVED, because no other writer can exist ([`Unattributed::Drop`]).
    pub unattributed_dropped: usize,
    /// Channel entries left with no session, dropped.
    pub channels_dropped: usize,
}

impl AccountForgotten {
    /// Whether the map changed, so the file must be written back.
    fn changed(&self) -> bool {
        self.removed > 0
            || self.unlabelled > 0
            || self.unattributed_dropped > 0
            || self.channels_dropped > 0
    }

    /// Entries that left the file.
    pub(crate) fn gone(&self) -> usize {
        self.removed + self.unattributed_dropped
    }
}

/// Which entries an account's forget reaches.
#[derive(Debug, Clone, Copy)]
pub(crate) enum ForgetScope<'a> {
    /// Every entry: the account's wipe.
    Everything,
    /// One salon's entries: the account left the community it belongs to.
    Channel(&'a str),
    /// The named sessions, wherever they sit: the account's retention sweep.
    Sessions(&'a std::collections::HashSet<&'a str>),
}

impl ForgetScope<'_> {
    fn reaches(&self, channel_id: &str, session_id: &str) -> bool {
        match self {
            ForgetScope::Everything => true,
            ForgetScope::Channel(id) => *id == channel_id,
            ForgetScope::Sessions(ids) => ids.contains(session_id),
        }
    }
}

/// What a forget does with an entry of unknown writer ([`entry_unattributed`]) that names no
/// account but the forgetting one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Unattributed {
    /// Left: another account of the install may have written it (the wipe of one account among
    /// several).
    Keep,
    /// Removed: no other writer can need it - the wipe of the install's ONLY account, or a forget the
    /// entry would have gone to before the label existed (a community left, a session expired),
    /// whose cost to another account is at worst the generic banner it had before the label.
    Drop,
}

/// Drops `account` from the entries `scope` reaches: an entry it alone wrote goes, an entry it
/// shares keeps its other writers, an entry of unknown writer follows `unattributed`. **AN
/// ALLOWLIST BY LABEL**, never a guess from the community or the salon: a seed is the salon's, and
/// two accounts of one install may read the same salon - one account leaving a community, or one
/// account's sweep, must not take the seeds another still reads (it would never mirror them again:
/// a held session is `already-held`).
///
/// Split out of the commands because that is the whole decision; they only read a file and write
/// it back.
fn forget_account_entries(
    map: &mut serde_json::Map<String, serde_json::Value>,
    account: &str,
    scope: ForgetScope<'_>,
    unattributed: Unattributed,
) -> AccountForgotten {
    let mut done = AccountForgotten::default();
    let mut emptied: Vec<String> = Vec::new();
    for (channel_id, sessions) in map.iter_mut() {
        let Some(sessions) = sessions.as_object_mut() else {
            // A malformed channel entry names no writer and no session: left as it is.
            continue;
        };
        sessions.retain(|session_id, entry| {
            if !scope.reaches(channel_id, session_id) {
                return true;
            }
            let of_unknown_writer = entry_unattributed(entry);
            let (unlabelled, remaining) =
                match entry.get_mut(ACCOUNTS_FIELD).and_then(|v| v.as_array_mut()) {
                    Some(list) => {
                        let before = list.len();
                        list.retain(|a| a.as_str() != Some(account));
                        (list.len() < before, list.len())
                    }
                    None => (false, 0),
                };
            if remaining == 0 {
                if !of_unknown_writer && unlabelled {
                    done.removed += 1;
                    return false;
                }
                if of_unknown_writer && unattributed == Unattributed::Drop {
                    done.unattributed_dropped += 1;
                    return false;
                }
            }
            if unlabelled {
                done.unlabelled += 1;
            } else if of_unknown_writer {
                done.unattributed_kept += 1;
            }
            true
        });
        if sessions.is_empty() {
            emptied.push(channel_id.clone());
        }
    }
    for channel_id in &emptied {
        map.remove(channel_id);
    }
    done.channels_dropped = emptied.len();
    done
}

/// [`forget_account_entries`] on the mirror in `data_dir`, written back sealed when it changed.
pub(crate) fn forget_account_in_mirror(
    data_dir: &std::path::Path,
    key: &CacheKey,
    account: &str,
    scope: ForgetScope<'_>,
    unattributed: Unattributed,
) -> Result<AccountForgotten, String> {
    with_graine_mirror(data_dir, key, |map| {
        let done = forget_account_entries(map, account, scope, unattributed);
        Ok((done, done.changed()))
    })
}

/// The account a page names, as the mirror labels it - refused when empty.
fn named_account(user_id: &str) -> Result<String, String> {
    if user_id.trim().is_empty() {
        return Err("no account named".to_string());
    }
    Ok(crate::commands::mls_account_state::account_label(user_id))
}

/// Removes ONE account's Graine seeds from the push mirror - the deleted-account wipe and the
/// revoked device's wipe of one account (`accountLocalWipe.ts`): every entry `user_id` alone wrote
/// goes, every entry another account also wrote stays, without its label ([`forget_account_entries`]).
///
/// **AN ENTRY OF UNKNOWN WRITER** (written before the label) goes too when `alone_on_install` - the
/// page found no other account on the install (`otherAccountOnInstall`), so nobody else can be its
/// writer - and stays otherwise. Without that, a deleted account's pre-label seeds would stay for
/// good: every other exit (the bound, the retention sweep, a community left) runs from that
/// account's page, which never runs again.
///
/// ONE COPY ON EVERY PLATFORM since 2026-11-17 - on iOS the App Group's, which the extension writes
/// too (`seed_mirror_home`); a failure to reach it fails the call, so the wipe stays owed and its
/// resume (idempotent) edits it.
///
/// Returns how many entries left the mirror.
#[tauri::command]
pub(crate) async fn forget_account_graine_seeds(
    app: tauri::AppHandle,
    user_id: String,
    alone_on_install: bool,
) -> Result<usize, String> {
    let account = named_account(&user_id)?;
    let unattributed = if alone_on_install {
        Unattributed::Drop
    } else {
        Unattributed::Keep
    };
    with_app_mirror(app, move |dir, key| {
        let done =
            forget_account_in_mirror(dir, key, &account, ForgetScope::Everything, unattributed)?;
        log_account_forgotten(&done);
        Ok(done.gone())
    })
    .await
}

/// The one line a wipe writes.
fn log_account_forgotten(done: &AccountForgotten) {
    log::info!(
        "[GRAINE_MIRROR] the account's seeds in the mirror: {} removed, {} kept for another writer, {} of unknown writer removed, {} of unknown writer left, {} channel(s) dropped",
        done.removed,
        done.unlabelled,
        done.unattributed_dropped,
        done.unattributed_kept,
        done.channels_dropped
    );
}

/// The v2 half of an entry already in the file, for the replacement check.
fn held_v2(entry: &serde_json::Value) -> Option<(&str, &str)> {
    (entry["version"].as_u64() == Some(2)).then(|| {
        (
            entry["minterUserId"].as_str().unwrap_or_default(),
            entry["signingPk"].as_str().unwrap_or_default(),
        )
    })
}

/// The merge itself, without a `tauri::AppHandle` - so the BACKGROUND PUSH PATH can reach it.
///
/// A seed arriving while the app is shut has no WebView to invoke the command above and no
/// `AppHandle` to resolve the data directory, but it is the same write, under the same bound, into
/// the same file: a second implementation would be a second bound, and the one that drifted would
/// be the one nobody reads. The caller supplies the directory because that is the ONLY thing the
/// two paths do not share - the foreground asks Tauri, the push service is handed it by Kotlin.
///
/// Returns how many older sessions the bound dropped.
pub(crate) fn merge_graine_seed(
    data_dir: &std::path::Path,
    key: &CacheKey,
    seed: &MirrorSeed<'_>,
) -> Result<usize, String> {
    let session_id = seed.session_id;
    let channel_id = seed.channel_id;
    let dropped = with_graine_mirror(data_dir, key, |map| {
        // A SESSION ID NAMES ONE SEED IN ONE SALON, FOR EVER - the rule `storeIncomingSeed` holds for
        // the durable store, held here for the file the push path decrypts from. Searched across
        // EVERY channel, since the map is keyed by salon and a replacement may name another one.
        let held = map
            .iter()
            .find_map(|(ch, sessions)| sessions.get(session_id).map(|h| (ch.clone(), h.clone())));
        if let Some((held_channel, held)) = held {
            let held_seed = held["seed"].as_str().unwrap_or_default();
            let incoming_v2 = seed
                .v2
                .map(|v| (v.minter_user_id, v.signing_public_key_b64));
            // v2 is part of what a session IS: a copy that adds it, drops it or names another
            // minter or key is a different session wearing a held id.
            if held_channel != channel_id
                || !same_seed(held_seed, seed.seed_b64)
                || held_v2(&held) != incoming_v2
            {
                log::error!(
                    "[GRAINE_MIRROR] REFUSED seed replacement: session {session_id} is held for channel {held_channel}, a frame re-sent it for channel {channel_id} (same seed: {}, same v2: {})",
                    same_seed(held_seed, seed.seed_b64),
                    held_v2(&held) == incoming_v2
                );
                return Err(format!(
                    "session {session_id} is already held with another seed, salon or endorsement"
                ));
            }
            // THE FLOOR AND THE WRITERS ARE THE ONLY THINGS A SECOND COPY MAY MOVE - the floor only
            // down, the durable store's rule (an entry written before the floor was mirrored has
            // none, and reads as 0); the writers only by ADDING this copy's account, so an account
            // that also holds the session keeps it through another account's wipe.
            let held_floor = held["firstIndex"].as_u64().unwrap_or(0) as u32;
            let entry = &mut map[held_channel.as_str()][session_id];
            let lowered = seed.first_index < held_floor;
            if lowered {
                entry["firstIndex"] = seed.first_index.into();
            }
            let labelled = seed
                .account
                .is_some_and(|account| label_entry(entry, account));
            // The same seed again by a writer it already names: nothing to write, and the bound has
            // nothing new to trim.
            return Ok((0, lowered || labelled));
        }
        let channel_entry = map
            .entry(channel_id.to_string())
            .or_insert_with(|| serde_json::json!({}));
        let sessions = channel_entry
            .as_object_mut()
            .ok_or("channel entry is not an object")?;
        sessions.insert(session_id.to_string(), seed.to_entry());
        Ok((prune_graine_sessions(sessions), true))
    })?;
    log::debug!("[GRAINE_MIRROR] stored seed, dropped {dropped} older session(s)");
    Ok(dropped)
}

/// Whether two base64 spellings carry the same seed. Compared as BYTES, because the foreground
/// (`toBase64`) and the push path (the proto extraction) each encode their own, and a padding or
/// alphabet difference between two writers must not read as a replacement.
fn same_seed(a: &str, b: &str) -> bool {
    use base64::Engine;
    let engine = base64::engine::general_purpose::STANDARD;
    match (engine.decode(a), engine.decode(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

/// Keeps the newest [`GRAINE_MIRROR_SESSIONS_PER_CHANNEL`] sessions, returning how many were
/// dropped. Ordered by `createdAt`, and a session missing one sorts oldest: a malformed entry is
/// the first thing to go, never something that survives a bound it cannot be measured against.
fn prune_graine_sessions(sessions: &mut serde_json::Map<String, serde_json::Value>) -> usize {
    if sessions.len() <= GRAINE_MIRROR_SESSIONS_PER_CHANNEL {
        return 0;
    }
    let mut by_age: Vec<(String, i64)> = sessions
        .iter()
        .map(|(id, entry)| {
            let created = entry.get("createdAt").and_then(|v| v.as_i64()).unwrap_or(0);
            (id.clone(), created)
        })
        .collect();
    // Newest first, ties broken by id so the outcome is the same on every device.
    by_age.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let doomed: Vec<String> = by_age
        .split_off(GRAINE_MIRROR_SESSIONS_PER_CHANNEL)
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    for id in &doomed {
        sessions.remove(id);
    }
    doomed.len()
}

/// Drops ONE ACCOUNT's entries of one channel from {app_data_dir}/graine_seeds.json.
///
/// Called when a community leaves this account - the member left it, was removed from it, or it was
/// deleted. The durable store is purged at the same moment; without this the mirror would keep
/// plaintext seeds for salons the account can no longer even list, and the bound that trims the file
/// only ever runs on a channel something is still being WRITTEN to.
///
/// **BY LABEL** ([`forget_account_entries`]): an entry another account of the install also wrote
/// keeps that writer - it still reads the salon, and would never mirror the session again. An entry
/// of unknown writer goes, as the whole channel went before the label existed.
///
/// Absent file or absent channel is success, not an error: there is nothing to forget, which is the
/// state the caller asked for.
#[tauri::command]
pub(crate) async fn forget_graine_channel(
    app: tauri::AppHandle,
    channel_id: String,
    user_id: String,
) -> Result<(), String> {
    let account = named_account(&user_id)?;
    let done = with_app_mirror(app, move |dir, key| {
        forget_account_in_mirror(
            dir,
            key,
            &account,
            ForgetScope::Channel(&channel_id),
            Unattributed::Drop,
        )
    })
    .await?;
    if done.changed() {
        log::debug!(
            "[GRAINE_MIRROR] forgot one channel for the account: {} entr(y/ies) gone, {} kept for another writer",
            done.gone(),
            done.unlabelled
        );
    }
    Ok(())
}

/// Drops ONE ACCOUNT's named Graine sessions from {app_data_dir}/graine_seeds.json, wherever they
/// sit.
///
/// Called by the retention sweep, which works one SESSION at a time in channels the device is still
/// a member of - so `forget_graine_channel` is the wrong shape here, and the per-channel bound that
/// trims this file is not a substitute: it only ever runs on a channel something is still being
/// WRITTEN to, so a quiet salon keeps up to twenty plaintext seeds for messages the server deleted
/// a year ago.
///
/// **BY LABEL**, like [`forget_graine_channel`]: another account's sweep of the same session drops
/// its own label when it runs. A channel left with no sessions has its entry removed too, so the
/// file shrinks to nothing rather than to a map of empty objects.
///
/// Absent file, absent session: success. The caller asked for an end state and that is the state.
/// Returns how many entries left the file.
#[tauri::command]
pub(crate) async fn forget_graine_sessions(
    app: tauri::AppHandle,
    session_ids: Vec<String>,
    user_id: String,
) -> Result<usize, String> {
    if session_ids.is_empty() {
        return Ok(0);
    }
    let account = named_account(&user_id)?;
    let done = with_app_mirror(app, move |dir, key| {
        let ids: std::collections::HashSet<&str> = session_ids.iter().map(String::as_str).collect();
        forget_account_in_mirror(
            dir,
            key,
            &account,
            ForgetScope::Sessions(&ids),
            Unattributed::Drop,
        )
    })
    .await?;
    if done.changed() {
        log::debug!(
            "[GRAINE_MIRROR] forgot {} expired session(s), {} kept for another writer, {} channel(s) dropped",
            done.gone(),
            done.unlabelled,
            done.channels_dropped
        );
    }
    Ok(done.gone())
}

/// Reads {app_data_dir}/outbox_sent.ndjson (one line per message the native side delivered in the
/// background: `messageId`, or `messageId<TAB>receivedAt` from an Android build that reads the
/// server's answer), clears the file and returns the lines as written. Called at login to drop from
/// the outbox the messages already delivered, and to date the author's copy by the server's receive
/// time (`reconcileOutboxSent`, outboxMirror.ts, which parses both shapes).
#[tauri::command]
pub(crate) fn read_and_clear_outbox_sent(app: tauri::AppHandle) -> Vec<String> {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[OUTBOX_MIRROR] app_data_dir() failed: {e}");
            return vec![];
        }
    };
    let path = data_dir.join("outbox_sent.ndjson");
    let content = match std::fs::read_to_string(&path) {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return vec![],
        Err(e) => {
            log::warn!("[OUTBOX_MIRROR] sent read failed: {e}");
            return vec![];
        }
    };
    if let Err(e) = std::fs::remove_file(&path) {
        log::warn!("[OUTBOX_MIRROR] sent delete failed: {e}");
    }
    let ids: Vec<String> = content
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| l.to_string())
        .collect();
    log::info!(
        "[OUTBOX_MIRROR] {} background send(s) to reconcile",
        ids.len()
    );
    ids
}

/// Reads {app_data_dir}/pending_call_accept.json (written by the native iOS CallKit answer
/// handler while the webview may be locked/not yet running), deletes it and returns the raw
/// JSON string ({"groupId","callId","hasVideo","acceptedAt"}). The frontend polls this at
/// resume/login to auto-accept the call the user already answered on the system UI (WP-XP-5).
/// Returns null when there is no pending accept.
#[tauri::command]
pub(crate) fn read_and_clear_pending_call_accept(app: tauri::AppHandle) -> Option<String> {
    crate::commands::handoff::read_and_clear_app_data_file(
        &app,
        "pending_call_accept.json",
        "CALL_ACCEPT",
    )
}

/// The one-shot file the iOS notification delegate writes on a tap (`canari_push.mm`,
/// `CanariQueueNotificationTap`). The NAME is the whole contract between the two sides
/// (`iosNotificationDelegate.test.ts` reads it in both).
pub(crate) const PENDING_NOTIFICATION_TAP_FILE: &str = "pending_notification_tap.json";

/// Takes `{app_data_dir}/pending_notification_tap.json` - `{"deepLink","tappedAt"}`, the link a
/// push banner's tap opens - read and deleted in one call, so a tap is acted on exactly once. Null
/// when none waits (always on Android, whose tap is an intent).
///
/// A FILE, BECAUSE A COLD START'S TAP ARRIVES BEFORE THE PAGE: iOS delivers the response to the
/// notification delegate before the WebView exists, so the native side keeps it in durable state
/// and the page takes it at its mount, or when told one waits (`canari:notification-tap`,
/// `$lib/mobile/notificationTapDrain`).
#[tauri::command]
pub(crate) fn read_and_clear_pending_notification_tap(app: tauri::AppHandle) -> Option<String> {
    crate::commands::handoff::read_and_clear_app_data_file(
        &app,
        PENDING_NOTIFICATION_TAP_FILE,
        "NOTIF_TAP",
    )
}

/// The quick replies the native side hands to the page while it holds the MLS state: the iOS
/// notification delegate (`canari_push.mm`, `CanariHandQuickReplyToPage`) and, with the app in
/// front, the Android action receiver (`CanariNotificationActionReceiver.handReplyToPage`). The NAME
/// is the contract (`iosNotificationDelegate.test.ts` and `androidQuickReplyHandoff.test.ts` read it
/// on every side).
///
/// ONE SEALED LINE PER REPLY (`native_cache`, [`Purpose::QuickReply`]), whose plaintext is
/// `{"replyId","accountId","groupId","text","notifiedAt","repliedAt"}`: what the user typed is never
/// on disk in the clear, and each line names the ACCOUNT the notification was addressed to, so a
/// reply one account left is never sent by the next.
///
/// WHEN A LINE GOES: when it is taken (sent, or handed back by the page); when another account
/// takes the file (dropped, and the native side is told it is lost); and when ITS account is
/// DELETED - only its lines, never the file, since the file can hold another account's
/// ([`remove_quick_replies_of`], `delete_user_quick_replies`). A sign-out leaves them, like the
/// outbox: they are still that account's, and its next sign-in sends them.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub(crate) const PENDING_QUICK_REPLIES_FILE: &str = "pending_quick_replies.ndjson";

/// What became of a quick reply, as the page acknowledges it and the native side is told it
/// (`canari_push.mm`, `CanariQuickReplyOutcome`, same codes).
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QuickReplyOutcome {
    /// Delivered.
    Sent = 0,
    /// Out of the queue unsent: a failed row the page shows, with its retry.
    Failed = 1,
    /// Queued, not sent yet - it waits for a retry.
    Pending = 2,
    /// Not queued: put back in the file for a later take.
    Returned = 3,
    /// Not sent and never will be: unreadable, typed under another account, or not put back.
    Lost = 4,
}

#[cfg(any(target_os = "ios", target_os = "android", test))]
impl QuickReplyOutcome {
    /// The page's word for it (`QuickReplyOutcome` in `$lib/mobile/quickReplyDrain`).
    pub(crate) fn parse(word: &str) -> Option<Self> {
        match word {
            "sent" => Some(Self::Sent),
            "failed" => Some(Self::Failed),
            "pending" => Some(Self::Pending),
            "returned" => Some(Self::Returned),
            "lost" => Some(Self::Lost),
            _ => None,
        }
    }
}

/// What one line of `pending_quick_replies.ndjson` asks of the page: a reply to send, or a read mark
/// (`CanariHandleMarkReadAction` over an app whose page holds the MLS state). The `kind` field says
/// which; a line WITHOUT one is a reply, so a file written by the build before stays readable.
#[cfg(any(target_os = "ios", target_os = "android", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QuickReplyKind {
    Reply,
    Read,
}

/// The kind of one opened line: `read` is a read mark; absent or `reply` is a reply. Any other value
/// is read as a reply HERE (the native side cares only whether to tell a loss) and refused, said at
/// ERROR, by the page's take, which owns the line.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub(crate) fn quick_reply_kind(value: &serde_json::Value) -> QuickReplyKind {
    match value.get("kind").and_then(|k| k.as_str()) {
        Some("read") => QuickReplyKind::Read,
        _ => QuickReplyKind::Reply,
    }
}

/// Opens one sealed line: its plaintext and the account it names, or `None` when it cannot be read
/// (a foreign key, a plaintext line - no build ever wrote this file in the clear - or no account).
#[cfg(any(target_os = "ios", target_os = "android", test))]
fn open_quick_reply(key: &CacheKey, line: &str) -> Option<(String, serde_json::Value)> {
    let Ok(Opened::Sealed(plain)) = open_line(key, Purpose::QuickReply, line) else {
        return None;
    };
    let value = serde_json::from_str::<serde_json::Value>(&plain).ok()?;
    let owner = value.get("accountId")?.as_str()?;
    if owner.is_empty() {
        return None;
    }
    Some((plain, value))
}

/// EVERY READ-MODIFY-WRITE OF `pending_quick_replies.ndjson` MADE IN RUST HOLDS THIS, the Android
/// hand-over's append included ([`hand_quick_reply_in`]). A take claims the file by a rename, reads
/// the claim and deletes it; an append whose file was opened before that rename and written after
/// it would land in the claim between its read and its delete, and be lost unread. Serialised, an
/// append lands either before the claim (taken) or in the next file (the next take's).
#[cfg(any(target_os = "ios", target_os = "android", test))]
static QUICK_REPLY_FILE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(any(target_os = "ios", target_os = "android", test))]
fn quick_reply_file_lock() -> std::sync::MutexGuard<'static, ()> {
    QUICK_REPLY_FILE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What handing one reply to the page did ([`hand_quick_reply_in`]) - the codes the Android receiver
/// reads (`CanariNotificationActionReceiver.handReplyToPage`), classified where each is known.
#[cfg(any(target_os = "android", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum QuickReplyHandoff {
    /// Sealed and appended: the page's next take has it.
    Handed = 0,
    /// No usable cache key: nothing was written - never a reply in the clear.
    NoKey = 1,
    /// The append failed: nothing the page can take.
    WriteFailed = 2,
}

/// Seals `line` (`{"replyId","accountId","groupId","text","notifiedAt","repliedAt"}`) and appends it
/// to `{dir}/pending_quick_replies.ndjson` under [`QUICK_REPLY_FILE_LOCK`] - the Android receiver's
/// hand-over to the page in front. `key` is `None` when the platform handed no usable key.
#[cfg(any(target_os = "android", test))]
pub(crate) fn hand_quick_reply_in(
    dir: &std::path::Path,
    key: Option<&CacheKey>,
    line: &str,
) -> QuickReplyHandoff {
    let Some(key) = key else {
        log::error!("[QUICK_REPLY] no cache key - the reply is NOT handed to the page");
        return QuickReplyHandoff::NoKey;
    };
    let sealed = crate::native_cache::seal_line(key, Purpose::QuickReply, line);
    let _held = quick_reply_file_lock();
    match append_sealed_quick_replies(dir, &[sealed]) {
        Ok(()) => QuickReplyHandoff::Handed,
        Err(e) => {
            log::error!("[QUICK_REPLY] the reply could not be appended for the page: {e}");
            QuickReplyHandoff::WriteFailed
        }
    }
}

/// Claims `{dir}/pending_quick_replies.ndjson` and returns the plaintext of each reply addressed to
/// `account_id`; empty when none wait.
///
/// A line typed under another account is DROPPED, never handed back - sending it would post one
/// account's words as another's, and putting it back would hand it to every later take for ever
/// (review of #2843, A2) - and the native side is TOLD it is lost, so the user hears of it rather
/// than waiting out a background time (M3). A line this install's key does not open, or one naming
/// no account, is dropped too. Each kind is counted and said once per take, which is once per line,
/// since a dropped line is gone.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub(crate) fn take_quick_replies_in(
    dir: &std::path::Path,
    key: &CacheKey,
    account_id: &str,
) -> Vec<String> {
    let taken = {
        let _held = quick_reply_file_lock();
        crate::commands::handoff::take_handoff(dir, PENDING_QUICK_REPLIES_FILE, "QUICK_REPLY")
    };
    let Some(content) = taken else {
        return vec![];
    };
    let mut replies = Vec::new();
    let mut other_account = 0usize;
    let mut unreadable = 0usize;
    for line in content.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Some((plain, value)) = open_quick_reply(key, line) else {
            unreadable += 1;
            continue;
        };
        if value.get("accountId").and_then(|a| a.as_str()) == Some(account_id) {
            replies.push(plain);
            continue;
        }
        other_account += 1;
        if quick_reply_kind(&value) == QuickReplyKind::Read {
            // A read mark holds no notification response and shows no notice (a lost mark is only a
            // later one: the merge is `max`), so nobody is told - but it is said.
            log::warn!(
                "[QUICK_REPLY] another account's read mark dropped - never sent by this one"
            );
            continue;
        }
        match value.get("replyId").and_then(|r| r.as_str()) {
            Some(reply_id) if !reply_id.is_empty() => {
                tell_quick_reply_settled(reply_id, QuickReplyOutcome::Lost);
            }
            _ => log::error!("[QUICK_REPLY] another account's reply names no id - nobody told"),
        }
    }
    if other_account > 0 {
        log::warn!(
            "[QUICK_REPLY] {other_account} reply(ies) addressed to ANOTHER account dropped - never \
             sent by this one, the native side told"
        );
    }
    if unreadable > 0 {
        log::error!(
            "[QUICK_REPLY] {unreadable} line(s) unsealed, unopenable or naming no account dropped"
        );
    }
    log::info!("[QUICK_REPLY] {} reply(ies) taken", replies.len());
    replies
}

/// Appends `lines` (the plaintext a take returned) back to `{dir}/pending_quick_replies.ndjson`,
/// each SEALED again, ONE `O_APPEND` write per line, so a line the native side appends meanwhile is
/// never overwritten or interleaved.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub(crate) fn append_quick_replies_in(
    dir: &std::path::Path,
    key: &CacheKey,
    lines: &[String],
) -> std::io::Result<()> {
    let sealed: Vec<String> = lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(|l| crate::native_cache::seal_line(key, Purpose::QuickReply, l))
        .collect();
    let _held = quick_reply_file_lock();
    append_sealed_quick_replies(dir, &sealed)
}

/// Appends lines that are ALREADY sealed, one `O_APPEND` write each. The caller holds
/// [`QUICK_REPLY_FILE_LOCK`].
#[cfg(any(target_os = "ios", target_os = "android", test))]
fn append_sealed_quick_replies(dir: &std::path::Path, sealed: &[String]) -> std::io::Result<()> {
    use std::io::Write;
    if sealed.is_empty() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join(PENDING_QUICK_REPLIES_FILE))?;
    for line in sealed {
        file.write_all(format!("{line}\n").as_bytes())?;
    }
    Ok(())
}

/// Removes the lines addressed to `account_id` (a DELETED account) and keeps every other line as it
/// was - another account's, and one whose owner cannot be read (an unknown owner is never a licence
/// to delete). The file is claimed by a rename first, so a reply the native side appends meanwhile
/// lands in the next file and is kept; the kept lines are appended to it, still sealed.
///
/// Returns how many lines were removed.
#[cfg(any(target_os = "ios", target_os = "android", test))]
pub(crate) fn remove_quick_replies_of(
    dir: &std::path::Path,
    key: &CacheKey,
    account_id: &str,
) -> std::io::Result<usize> {
    let _held = quick_reply_file_lock();
    let Some(content) =
        crate::commands::handoff::take_handoff(dir, PENDING_QUICK_REPLIES_FILE, "QUICK_REPLY")
    else {
        return Ok(0);
    };
    let mut kept = Vec::new();
    let mut removed = 0usize;
    for line in content.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let owner = open_quick_reply(key, line)
            .and_then(|(_, v)| v.get("accountId")?.as_str().map(str::to_string));
        if owner.as_deref() == Some(account_id) {
            removed += 1;
        } else {
            kept.push(line.to_string());
        }
    }
    if let Err(e) = append_sealed_quick_replies(dir, &kept) {
        log::error!(
            "[QUICK_REPLY] {} other account line(s) taken for the deletion and NOT written back: {e}",
            kept.len()
        );
        return Err(e);
    }
    log::info!(
        "[QUICK_REPLY] deleted account: {removed} reply line(s) removed, {} kept",
        kept.len()
    );
    Ok(removed)
}

/// Runs `f` with the app data directory and the install's cache key, off the main thread (the key
/// is a keystore plugin read). `None` when either cannot be had - each logged where it fails, and
/// the file is then NOT claimed: it waits for a take that can read it.
#[cfg(any(target_os = "ios", target_os = "android"))]
async fn with_quick_reply_key<T: Send + 'static>(
    app: tauri::AppHandle,
    f: impl FnOnce(&std::path::Path, &CacheKey) -> T + Send + 'static,
) -> Option<T> {
    let ran = tauri::async_runtime::spawn_blocking(move || {
        let dir = match app.path().app_data_dir() {
            Ok(dir) => dir,
            Err(e) => {
                log::error!("[QUICK_REPLY] app_data_dir() failed: {e}");
                return None;
            }
        };
        // Logged by `app_cache_key` (on the transition).
        let key = crate::native_cache::app_cache_key(&app).ok()?;
        Some(f(&dir, &key))
    })
    .await;
    ran.unwrap_or_else(|e| {
        log::error!("[QUICK_REPLY] the blocking task failed: {e}");
        None
    })
}

/// Takes the quick replies addressed to `account_id` that wait for the page - each line acted on
/// once: the page sends it, or hands it back through [`return_pending_quick_replies`] when it cannot
/// yet. Always empty off the phones, where nothing writes the file.
#[tauri::command]
pub(crate) async fn read_and_clear_pending_quick_replies(
    app: tauri::AppHandle,
    account_id: String,
) -> Vec<String> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        with_quick_reply_key(app, move |dir, key| {
            take_quick_replies_in(dir, key, &account_id)
        })
        .await
        .unwrap_or_default()
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let _ = (app, account_id);
        vec![]
    }
}

/// Puts back the quick replies the page took and could not send, sealed again, so none is lost:
/// the next take hands them over again.
#[tauri::command]
pub(crate) async fn return_pending_quick_replies(
    app: tauri::AppHandle,
    lines: Vec<String>,
) -> Result<(), String> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let count = lines.len();
        let written = with_quick_reply_key(app, move |dir, key| {
            append_quick_replies_in(dir, key, &lines).map_err(|e| e.to_string())
        })
        .await
        .unwrap_or_else(|| Err("no data directory or no cache key".to_string()));
        match &written {
            Ok(()) => log::info!("[QUICK_REPLY] {count} reply(ies) put back for a later take"),
            Err(e) => log::error!("[QUICK_REPLY] {count} reply(ies) NOT put back: {e}"),
        }
        written
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let _ = (app, lines);
        Err("quick replies exist on the phones only".to_string())
    }
}

/// Removes the waiting quick replies of a DELETED account (WP-DEL-LOCAL) - only its lines
/// ([`remove_quick_replies_of`]). Async, apart from `delete_user_push_files`, because the lines are
/// sealed and the key is a keystore read that must not run on the main thread. `Ok(0)` off the phones.
#[tauri::command]
pub(crate) async fn delete_user_quick_replies(
    app: tauri::AppHandle,
    user_id: String,
) -> Result<usize, String> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        // Nothing waits: nothing to remove, and no key needed to know it - so an install whose
        // cache key cannot be read does not keep the deletion owed for a file that is not there.
        let dir = app.path().app_data_dir().map_err(|e| {
            log::error!("[QUICK_REPLY] app_data_dir() failed: {e}");
            e.to_string()
        })?;
        if !dir.join(PENDING_QUICK_REPLIES_FILE).exists() {
            log::info!("[QUICK_REPLY] deleted account: no reply waits");
            return Ok(0);
        }
        with_quick_reply_key(app, move |dir, key| {
            remove_quick_replies_of(dir, key, &user_id).map_err(|e| e.to_string())
        })
        .await
        .unwrap_or_else(|| Err("no data directory or no cache key - nothing removed".to_string()))
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let _ = (app, user_id);
        Ok(0)
    }
}

/// The native listener told what became of a quick reply it holds (`canari_push.mm`,
/// `CanariPageSettledQuickReply`), with a [`QuickReplyOutcome`] code. The native side holds the
/// notification response and a background task until then (review of #2843, A1 and H1).
///
/// REGISTERED, NEVER LINKED: this crate is linked into the notification extension too, where
/// `canari_push.mm` is not (`page_ring.rs`).
#[cfg(any(target_os = "ios", test))]
pub(crate) type QuickReplyAckListener =
    extern "C" fn(reply_id: *const std::os::raw::c_char, outcome: i32);

#[cfg(any(target_os = "ios", test))]
static QUICK_REPLY_ACK_LISTENER: std::sync::Mutex<Option<QuickReplyAckListener>> =
    std::sync::Mutex::new(None);

/// Registers (or, with `None`, removes) the native listener of [`QuickReplyAckListener`].
#[cfg(any(target_os = "ios", test))]
pub(crate) fn set_quick_reply_ack_listener(listener: Option<QuickReplyAckListener>) {
    *QUICK_REPLY_ACK_LISTENER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = listener;
    log::debug!(
        "[QUICK_REPLY] acknowledgement listener {}",
        if listener.is_some() {
            "registered"
        } else {
            "removed"
        }
    );
}

/// Tells the native listener what became of `reply_id`, outside the lock. False when nobody could
/// be told.
#[cfg(any(target_os = "ios", test))]
fn tell_quick_reply_settled(reply_id: &str, outcome: QuickReplyOutcome) -> bool {
    let listener = *QUICK_REPLY_ACK_LISTENER
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(listener) = listener else {
        log::error!(
            "[QUICK_REPLY] reply {reply_id} settled ({outcome:?}) and no native listener is \
             registered - its notification response is held until iOS ends the background time"
        );
        return false;
    };
    match std::ffi::CString::new(reply_id) {
        Ok(c) => {
            listener(c.as_ptr(), outcome as i32);
            true
        }
        Err(e) => {
            log::error!("[QUICK_REPLY] reply id {reply_id:?} has a NUL byte, not told: {e}");
            false
        }
    }
}

/// Tells the Android receiver's record what became of `reply_id`
/// (`CanariFirebaseMessagingService.quickReplySettledByPage`): the banner it drew as "sending" at the
/// hand-over is drawn answered only on the page's DURABLE acceptance (sent, or queued in its outbox),
/// "not sent" on a loss or a failure, and left "sending" on a put-back. True when the native side
/// knew the reply and drew it; false when nobody could be told - the page then shows it itself.
#[cfg(target_os = "android")]
fn tell_quick_reply_settled(reply_id: &str, outcome: QuickReplyOutcome) -> bool {
    use jni::objects::JValue;

    let told = crate::commands::notifications::with_native_builder(|env, class| {
        let id = match env.new_string(reply_id) {
            Ok(id) => id,
            Err(e) => {
                log::error!("[QUICK_REPLY] new_string failed: {e} - reply {reply_id} not told");
                return false;
            }
        };
        match env
            .call_static_method(
                class,
                "quickReplySettledByPage",
                "(Ljava/lang/String;I)Z",
                &[(&id).into(), JValue::Int(outcome as i32)],
            )
            .and_then(|v| v.z())
        {
            Ok(told) => told,
            Err(e) => {
                log::error!(
                    "[QUICK_REPLY] quickReplySettledByPage failed: {e} - reply {reply_id} not told"
                );
                false
            }
        }
    });
    if told {
        log::info!("[QUICK_REPLY] reply {reply_id} settled ({outcome:?}) - the banner follows it");
    } else {
        log::warn!(
            "[QUICK_REPLY] reply {reply_id} settled ({outcome:?}) and the native side did not draw it - the page shows it"
        );
    }
    told
}

/// The ids of every reply waiting in `{dir}/pending_quick_replies.ndjson`, read UNDER the lock its
/// take holds, without claiming it - what the Android receiver's sweep weighs its record against
/// ([`unclaimed_quick_replies`]). `None` when the file cannot be read: nothing can then be
/// said lost.
#[cfg(any(target_os = "android", test))]
pub(crate) fn quick_reply_ids_waiting_in(
    dir: &std::path::Path,
    key: &CacheKey,
) -> Option<Vec<String>> {
    let content = {
        let _held = quick_reply_file_lock();
        match std::fs::read_to_string(dir.join(PENDING_QUICK_REPLIES_FILE)) {
            Ok(content) => content,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => {
                log::error!(
                    "[QUICK_REPLY] the waiting replies could not be read: {e} - nothing swept"
                );
                return None;
            }
        }
    };
    Some(
        content
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .filter_map(|l| open_quick_reply(key, l))
            .filter_map(|(_, v)| {
                v.get("replyId")
                    .and_then(|r| r.as_str())
                    .map(str::to_string)
            })
            .collect(),
    )
}

/// THE REPLIES OF `account_id` A PAGE LIFE TOOK AND NEVER SETTLED (Android): recorded by the
/// receiver as handed over, and absent from the file (Kotlin `unclaimedHandedQuickReplies`). Only
/// their ids: the PAGE settles each one from what it holds durably - a reply's id is the message id
/// its send writes, so its outbox entry or its message row says sent, pending or failed, and only a
/// reply it holds nothing of is lost (`quickReplyDrain.ts`, review of #3927: deciding "lost" here
/// drew "retype it" over a reply that had been sent). Asked at an account's first registration in a
/// page life and at its sign-out. `Err` when the native side could not answer: nothing is then
/// settled, the records stay. Empty off Android, where the native side keeps no such record.
#[tauri::command]
pub(crate) async fn unclaimed_quick_replies(account_id: String) -> Result<Vec<String>, String> {
    #[cfg(target_os = "android")]
    {
        let asked = tauri::async_runtime::spawn_blocking(move || {
            let mut answer: Option<String> = None;
            let reached = crate::commands::notifications::with_native_builder(|env, class| {
                let account = match env.new_string(&account_id) {
                    Ok(account) => account,
                    Err(e) => {
                        log::error!("[QUICK_REPLY] new_string failed: {e} - nothing answered");
                        return false;
                    }
                };
                let value = match env
                    .call_static_method(
                        class,
                        "unclaimedHandedQuickReplies",
                        "(Ljava/lang/String;)Ljava/lang/String;",
                        &[(&account).into()],
                    )
                    .and_then(|v| v.l())
                {
                    Ok(value) => value,
                    Err(e) => {
                        log::error!("[QUICK_REPLY] unclaimedHandedQuickReplies failed: {e}");
                        return false;
                    }
                };
                if value.is_null() {
                    // The native side could not read the file, and said so in its own log.
                    return false;
                }
                match env.get_string(&jni::objects::JString::from(value)) {
                    Ok(ids) => {
                        answer = Some(ids.into());
                        true
                    }
                    Err(e) => {
                        log::error!("[QUICK_REPLY] the unclaimed ids could not be read: {e}");
                        false
                    }
                }
            });
            match (reached, answer) {
                (true, Some(ids)) => Ok(ids
                    .lines()
                    .map(str::trim)
                    .filter(|id| !id.is_empty())
                    .map(str::to_string)
                    .collect::<Vec<_>>()),
                _ => Err("the native side could not say which replies are unclaimed".to_string()),
            }
        })
        .await;
        asked.unwrap_or_else(|e| {
            log::error!("[QUICK_REPLY] the unclaimed-replies task failed: {e}");
            Err(format!("the unclaimed-replies task failed: {e}"))
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = account_id;
        Ok(Vec::new())
    }
}

/// The page says what became of quick reply `reply_id` - `outcome` is a [`QuickReplyOutcome`] word,
/// how the queue SETTLED it, never merely "queued" (H1): the native side then ends the background
/// task it held for it, completes the notification response, and tells the user what is not sent
/// (`$lib/mobile/quickReplyDrain`).
///
/// ANSWERS WHETHER THE NATIVE SIDE WAS TOLD (review of #3927): `false` when no listener is
/// registered (iOS), when the Android record of the reply is missing (its hand-over could not record
/// it) or the JNI call failed. The page then shows a loss itself - nobody else would. Off mobile,
/// where no native side exists, `false`.
#[tauri::command]
pub(crate) fn acknowledge_quick_reply(reply_id: String, outcome: String) -> Result<bool, String> {
    log::info!("[QUICK_REPLY] the page settles reply {reply_id}: {outcome}");
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let Some(parsed) = QuickReplyOutcome::parse(&outcome) else {
            log::error!("[QUICK_REPLY] reply {reply_id}: unknown outcome {outcome:?} - not told");
            return Err(format!("unknown outcome {outcome:?}"));
        };
        Ok(tell_quick_reply_settled(&reply_id, parsed))
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let _ = outcome;
        Ok(false)
    }
}

/// THE APP'S OUTBOX TOOK A NATIVE QUICK REPLY OVER (Android): the page adopted its mirror line, or
/// found it already sent. The native side then drops the in-flight record of `reply_id` and removes
/// the pending line its re-post left on the banner of `group_id`
/// (`CanariFirebaseMessagingService.quickReplyTakenByApp`) - nothing native would ever deliver that
/// id again, so the line would stay "not sent yet" for good. Idempotent. `true` when a record was
/// still held; `false` when none was (the handler had decided: the line is cleared all the same) and
/// off Android, where no native side keeps such a record. A JNI failure (no VM, a string that could
/// not be made, the call refused) is an `Err`, never `false`: the page logs it as a failure.
#[tauri::command]
pub(crate) fn release_native_reply(reply_id: String, group_id: String) -> Result<bool, String> {
    log::debug!("[QUICK_REPLY] the app took reply {reply_id} over - releasing its native line");
    #[cfg(target_os = "android")]
    {
        use jni::objects::JValue;
        let mut held: Result<bool, String> = Err("the native builder was not reached".into());
        let reached = crate::commands::notifications::with_native_builder(|env, class| {
            let (id, group) = match (env.new_string(&reply_id), env.new_string(&group_id)) {
                (Ok(id), Ok(group)) => (id, group),
                (a, b) => {
                    let why = format!("new_string failed: {:?}/{:?}", a.err(), b.err());
                    log::error!("[QUICK_REPLY] {why} - reply {reply_id} not released");
                    held = Err(why);
                    return false;
                }
            };
            match env
                .call_static_method(
                    class,
                    "quickReplyTakenByApp",
                    "(Ljava/lang/String;Ljava/lang/String;)Z",
                    &[JValue::Object(&id), JValue::Object(&group)],
                )
                .and_then(|v| v.z())
            {
                Ok(was_held) => {
                    held = Ok(was_held);
                    true
                }
                Err(e) => {
                    log::error!(
                        "[QUICK_REPLY] quickReplyTakenByApp failed: {e} - reply {reply_id} not released"
                    );
                    held = Err(format!("quickReplyTakenByApp failed: {e}"));
                    false
                }
            }
        });
        if !reached {
            log::error!("[QUICK_REPLY] reply {reply_id} not released: {held:?}");
        }
        held
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = group_id;
        Ok(false)
    }
}

#[cfg(test)]
mod session_key_tests {
    use super::session_key_of;

    #[test]
    fn none_is_the_biometric_sign_in() {
        assert_eq!(session_key_of(None), Ok(None));
    }

    #[test]
    fn an_empty_or_blank_key_is_refused_not_taken_for_a_biometric_sign_in() {
        assert!(session_key_of(Some("")).is_err());
        assert!(session_key_of(Some("   ")).is_err());
    }

    #[test]
    fn a_key_is_handed_on_trimmed() {
        assert_eq!(session_key_of(Some(" abc= ")), Ok(Some("abc=")));
    }
}

#[cfg(test)]
mod quick_reply_tests {
    use super::*;

    const KEY: CacheKey = [7u8; 32];

    /// The listener is one process-wide slot: the tests that set it, AND every test whose take drops
    /// another account's reply (which TELLS that slot it was lost), run one at a time - a drop from a
    /// test running beside a listener lands in that listener's record.
    static LISTENER_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    static TOLD: std::sync::Mutex<Vec<(String, i32)>> = std::sync::Mutex::new(Vec::new());

    extern "C" fn record(reply_id: *const std::os::raw::c_char, outcome: i32) {
        let id = unsafe { std::ffi::CStr::from_ptr(reply_id) }
            .to_string_lossy()
            .into_owned();
        TOLD.lock().unwrap().push((id, outcome));
    }

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("quick-reply-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn reply(account: &str, group: &str) -> String {
        format!(
            "{{\"replyId\":\"r-{group}\",\"accountId\":\"{account}\",\"groupId\":\"{group}\",\"text\":\"t\"}}"
        )
    }

    fn append_raw(dir: &std::path::Path, line: &str) {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join(PENDING_QUICK_REPLIES_FILE))
            .unwrap();
        writeln!(f, "{line}").unwrap();
    }

    #[test]
    fn nothing_waits_reads_as_empty() {
        assert!(take_quick_replies_in(&temp_dir("empty"), &KEY, "a").is_empty());
    }

    #[test]
    fn an_android_hand_over_is_sealed_and_taken_by_its_account() {
        let dir = temp_dir("android-hand");
        assert_eq!(
            hand_quick_reply_in(&dir, Some(&KEY), &reply("me", "g1")),
            QuickReplyHandoff::Handed
        );
        assert_eq!(
            hand_quick_reply_in(&dir, Some(&KEY), &reply("me", "g2")),
            QuickReplyHandoff::Handed
        );
        let on_disk = std::fs::read_to_string(dir.join(PENDING_QUICK_REPLIES_FILE)).unwrap();
        assert!(
            !on_disk.contains("\"text\""),
            "a reply is never on disk in the clear"
        );
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "me"),
            vec![reply("me", "g1"), reply("me", "g2")]
        );
    }

    #[test]
    fn the_sweep_reads_the_waiting_ids_without_claiming_them() {
        // Its take drops another account's r-g2 and tells the listener slot: serialised with the
        // tests that set one (`LISTENER_LOCK`).
        let _serial = LISTENER_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let dir = temp_dir("android-waiting");
        assert_eq!(quick_reply_ids_waiting_in(&dir, &KEY), Some(vec![]));
        hand_quick_reply_in(&dir, Some(&KEY), &reply("me", "g1"));
        hand_quick_reply_in(&dir, Some(&KEY), &reply("other", "g2"));
        assert_eq!(
            quick_reply_ids_waiting_in(&dir, &KEY),
            Some(vec!["r-g1".to_string(), "r-g2".to_string()])
        );
        // Read, never claimed: the take still hands the account's reply over.
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "me"),
            vec![reply("me", "g1")]
        );
        assert_eq!(quick_reply_ids_waiting_in(&dir, &KEY), Some(vec![]));
    }

    #[test]
    fn an_android_hand_over_with_no_key_writes_nothing() {
        let dir = temp_dir("android-no-key");
        assert_eq!(
            hand_quick_reply_in(&dir, None, &reply("me", "g1")),
            QuickReplyHandoff::NoKey
        );
        assert!(!dir.join(PENDING_QUICK_REPLIES_FILE).exists());
    }

    #[test]
    fn each_line_is_taken_once_and_was_sealed_on_disk() {
        let dir = temp_dir("once");
        append_quick_replies_in(&dir, &KEY, &[reply("me", "a"), reply("me", "b")]).unwrap();
        let on_disk = std::fs::read_to_string(dir.join(PENDING_QUICK_REPLIES_FILE)).unwrap();
        assert!(
            !on_disk.contains("groupId"),
            "what the user typed is never on disk in the clear"
        );
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "me"),
            vec![reply("me", "a"), reply("me", "b")]
        );
        assert!(take_quick_replies_in(&dir, &KEY, "me").is_empty());
    }

    #[test]
    fn a_reply_put_back_is_taken_again_beside_a_newer_one() {
        let dir = temp_dir("back");
        append_quick_replies_in(&dir, &KEY, &[reply("me", "old")]).unwrap();
        // The native side appends a newer reply after the put-back: both survive, in order.
        append_quick_replies_in(&dir, &KEY, &[reply("me", "new"), "  ".to_string()]).unwrap();
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "me"),
            vec![reply("me", "old"), reply("me", "new")]
        );
    }

    #[test]
    fn another_accounts_reply_is_dropped_and_told_lost() {
        let _serial = LISTENER_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        TOLD.lock().unwrap().clear();
        set_quick_reply_ack_listener(Some(record));
        let dir = temp_dir("account");
        append_quick_replies_in(&dir, &KEY, &[reply("a", "g1"), reply("b", "g2")]).unwrap();
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "b"),
            vec![reply("b", "g2")]
        );
        set_quick_reply_ack_listener(None);
        // The native side holding r-g1 hears it is lost, at once, not at the expiry.
        assert_eq!(
            *TOLD.lock().unwrap(),
            vec![("r-g1".to_string(), QuickReplyOutcome::Lost as i32)]
        );
        // Gone, not waiting for account A: the next take of A finds nothing either.
        assert!(take_quick_replies_in(&dir, &KEY, "a").is_empty());
    }

    fn read_line(account: &str, group: &str) -> String {
        format!(
            "{{\"replyId\":\"m-{group}\",\"accountId\":\"{account}\",\"groupId\":\"{group}\",\"kind\":\"read\",\"at\":7}}"
        )
    }

    #[test]
    fn a_line_without_a_kind_is_a_reply_and_read_is_a_read_mark() {
        let reply_value: serde_json::Value = serde_json::from_str(&reply("me", "g")).unwrap();
        let read_value: serde_json::Value = serde_json::from_str(&read_line("me", "g")).unwrap();
        assert_eq!(quick_reply_kind(&reply_value), QuickReplyKind::Reply);
        assert_eq!(quick_reply_kind(&read_value), QuickReplyKind::Read);
    }

    #[test]
    fn a_read_mark_is_taken_by_its_account_with_its_kind_intact() {
        let dir = temp_dir("read-mark");
        append_quick_replies_in(&dir, &KEY, &[read_line("me", "g1")]).unwrap();
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "me"),
            vec![read_line("me", "g1")]
        );
    }

    #[test]
    fn another_accounts_read_mark_is_dropped_and_nobody_is_told_it_is_lost() {
        let _serial = LISTENER_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        TOLD.lock().unwrap().clear();
        set_quick_reply_ack_listener(Some(record));
        let dir = temp_dir("read-mark-account");
        append_quick_replies_in(&dir, &KEY, &[read_line("a", "g1"), reply("a", "g2")]).unwrap();
        assert!(take_quick_replies_in(&dir, &KEY, "b").is_empty());
        set_quick_reply_ack_listener(None);
        // The reply holds a notification response and is told lost; the read mark holds none.
        assert_eq!(
            *TOLD.lock().unwrap(),
            vec![("r-g2".to_string(), QuickReplyOutcome::Lost as i32)]
        );
    }

    #[test]
    fn plaintext_foreign_key_and_ownerless_lines_are_dropped() {
        let dir = temp_dir("unreadable");
        append_quick_replies_in(&dir, &[9u8; 32], &[reply("me", "other-key")]).unwrap();
        append_quick_replies_in(&dir, &KEY, &["{\"groupId\":\"no-owner\"}".to_string()]).unwrap();
        append_raw(&dir, &reply("me", "plain"));
        assert!(take_quick_replies_in(&dir, &KEY, "me").is_empty());
    }

    #[test]
    fn a_deleted_account_loses_only_its_own_lines() {
        let dir = temp_dir("delete");
        append_quick_replies_in(
            &dir,
            &KEY,
            &[
                reply("gone", "g1"),
                reply("kept", "g2"),
                reply("gone", "g3"),
            ],
        )
        .unwrap();
        // A line this key cannot open names no readable owner: never a licence to delete it.
        append_quick_replies_in(&dir, &[9u8; 32], &[reply("gone", "foreign")]).unwrap();
        assert_eq!(remove_quick_replies_of(&dir, &KEY, "gone").unwrap(), 2);
        assert_eq!(
            take_quick_replies_in(&dir, &KEY, "kept"),
            vec![reply("kept", "g2")],
            "the other account's reply survives the deletion"
        );
        assert_eq!(remove_quick_replies_of(&dir, &KEY, "gone").unwrap(), 0);
    }

    #[test]
    fn a_deletion_with_nothing_waiting_touches_nothing() {
        let dir = temp_dir("delete-empty");
        assert_eq!(remove_quick_replies_of(&dir, &KEY, "gone").unwrap(), 0);
        assert!(!dir.join(PENDING_QUICK_REPLIES_FILE).exists());
    }

    #[test]
    fn the_quick_reply_file_is_not_deleted_whole_with_an_account() {
        assert!(!ACCOUNT_PUSH_FILES.contains(&PENDING_QUICK_REPLIES_FILE));
    }

    #[test]
    fn every_page_outcome_word_parses_to_its_native_code() {
        for (word, code) in [
            ("sent", 0),
            ("failed", 1),
            ("pending", 2),
            ("returned", 3),
            ("lost", 4),
        ] {
            assert_eq!(QuickReplyOutcome::parse(word).map(|o| o as i32), Some(code));
        }
        assert_eq!(QuickReplyOutcome::parse("queued"), None);
    }

    #[test]
    fn releasing_a_native_reply_off_android_is_a_logged_no_op() {
        assert_eq!(release_native_reply("r1".into(), "g1".into()), Ok(false));
    }

    #[test]
    fn a_settlement_reaches_the_native_listener_with_its_code() {
        let _serial = LISTENER_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        TOLD.lock().unwrap().clear();
        set_quick_reply_ack_listener(None);
        assert!(
            !tell_quick_reply_settled("r0", QuickReplyOutcome::Sent),
            "no listener yet"
        );
        set_quick_reply_ack_listener(Some(record));
        assert!(tell_quick_reply_settled("r1", QuickReplyOutcome::Sent));
        assert!(tell_quick_reply_settled("r2", QuickReplyOutcome::Pending));
        set_quick_reply_ack_listener(None);
        assert!(!tell_quick_reply_settled("r3", QuickReplyOutcome::Failed));
        assert_eq!(
            *TOLD.lock().unwrap(),
            vec![("r1".to_string(), 0), ("r2".to_string(), 2)]
        );
    }
}

/// Writes the session context to `{app_data_dir}/push_context.json` so the native background
/// handlers (Android `CanariFirebaseMessagingService`, iOS NSE) can decrypt push notifications.
/// `push_token` is a long-lived Bearer token (empty on desktop) the native side uses to fetch
/// the MLS proto when FCM did not carry it inline.
///
/// The PIN is never seen here. `device_key_b64` is the already-derived 32-byte device key
/// (see `$lib/crypto/deviceKey`), which is the ONLY value that can decrypt `mls.bin`
/// (`[nonce (12) || ciphertext]`, ChaCha20-Poly1305 direct).
///
/// The key goes into the platform keystore under `mls_device_key_{user_id}_{device_id}`, never
/// into the JSON (WP-SEC-1): the background push and the biometric login path
/// (`load_encrypted_with_keystore` path A) read it there, so a failed write is returned.
///
/// **`device_key_b64` IS `None` ON A BIOMETRIC SIGN-IN, AND THE FILE IS WRITTEN ANYWAY** (2026-11-07).
/// That sign-in opened the state with the key it read FROM this keystore entry, so there is no key
/// to write and the entry is already right - but the file is still this session's to write. The
/// call used to be skipped whole in that mode, and a sign-out strips the file to its identity keys
/// (`keep_device_context_only`, no `baseUrl`): a phone that signed out and back in by fingerprint
/// kept the stripped file - every push a generic banner - until a PIN sign-in, which biometric unlock
/// exists to avoid. The file mirrors the SESSION; the key is a separate fact with its own writer.
#[tauri::command]
pub(crate) fn store_push_context(
    device_key_b64: Option<String>,
    user_id: String,
    device_id: String,
    base_url: String,
    push_token: Option<String>,
    // The language CHOSEN IN THE APP, not the one the OS is set to. Every notification the native
    // side composes while the app is closed is written in it - see `set_push_context_locale` for
    // why it is mirrored here rather than read from the platform.
    locale: Option<String>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;

    match session_key_of(device_key_b64.as_deref())? {
        Some(key) => store_session_device_key(key, &user_id, &device_id, &app)?,
        None => log::info!(
            "[PushCtx] store_push_context: no device key (biometric sign-in) - keystore entry left as it is, the session's context written"
        ),
    }

    write_session_push_context(
        &data_dir,
        &user_id,
        &device_id,
        &base_url,
        &push_token.unwrap_or_default(),
        locale,
    )
}

/// What [`store_push_context`] does with the key it was handed: `None` is the biometric sign-in (no
/// key in hand, the keystore entry left alone) and is the ONLY such case. A key that is present but
/// empty is a caller defect - the JS side sends `null` for "no key" - so it is refused, never taken
/// for a biometric sign-in, which would leave the keystore on whatever key it held before.
fn session_key_of(device_key_b64: Option<&str>) -> Result<Option<&str>, String> {
    match device_key_b64 {
        None => Ok(None),
        Some(key) if key.trim().is_empty() => {
            log::error!(
                "[PushCtx] store_push_context: an EMPTY device key was passed - refused (no key is `null`)"
            );
            Err("device_key_b64 is empty - pass null for a session with no key in hand".to_string())
        }
        Some(key) => Ok(Some(key.trim())),
    }
}

/// The keystore half of [`store_push_context`]: puts this session's device key in the entry the
/// background push and the biometric login read. Returns an error only when the write FAILED.
fn store_session_device_key(
    device_key_b64: &str,
    user_id: &str,
    device_id: &str,
    app: &tauri::AppHandle,
) -> Result<(), String> {
    // Validate before writing: a malformed key would poison the keystore,
    // and the failure would only surface much later as an undecryptable notification.
    let key_bytes = mls_core::crypto::decode_base64_to_32_bytes(device_key_b64)
        .map_err(|e| format!("invalid device_key_b64: {e}"))?;

    let alias = crate::commands::at_rest_key::device_key_alias(user_id, device_id);
    // Through the at-rest guard (`store_guarded`): on a migrated phone the entry already holds this
    // key and is not rewritten; during a re-key the session's OLD key is refused, because rows already
    // sit under the new one whose only copy is this entry. A refusal is not an error here: the push
    // context is still written, and the entry holds the key the background push needs once the
    // re-key ends.
    match PluginDeviceKeyStore::new(app.clone()).store_guarded(&key_bytes, &alias) {
        Ok(_) => {}
        // The expected answer during and after a re-key: the entry holds the key of record.
        Err(KeyEntryError::Refused(why @ GuardRefusal::HeldKey(_))) => {
            log::info!("[AT_REST_KEY] store_push_context: keystore left as it is - {why}")
        }
        // NOT expected: a marker nobody can read blocks every keystore write until a reset, and the
        // background push of a new session may be left on an older key.
        Err(KeyEntryError::Refused(why @ GuardRefusal::Unreadable(_))) => {
            log::error!("[AT_REST_KEY] store_push_context: keystore write refused - {why}")
        }
        // WP-SEC-1: the keystore is the ONLY copy of the device key (no JSON fallback). A failed
        // write means background decrypt is dead - returned, not logged and swallowed.
        Err(e @ KeyEntryError::Failed(_)) => {
            return Err(format!(
                "keystore write failed (background decrypt will not work): {e}"
            ))
        }
    }
    Ok(())
}

/// Orders every edit of `push_context.json` made in this process: the three writers
/// (`store_push_context`, `store_device_identity`, `set_push_context_locale`) and the deletion's
/// read-check-delete ([`remove_user_push_files`]).
///
/// WHY. The deletion reads the file to PROVE the deleted account owns it, then removes it. A new
/// sign-in's `store_push_context` landing between the two was deleted on the strength of a proof
/// about the PREVIOUS bytes, leaving that session with no push context until it was stored again
/// (fourth review of #2023). A Tauri command without `async` is not serialised by the runtime: the
/// IPC custom protocol calls it on whatever thread the WebView hands the request to.
static PUSH_CONTEXT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Takes [`PUSH_CONTEXT_LOCK`]. The lock guards an ORDER, not a value: a holder that panicked
/// leaves no half-built data behind it, so a poisoned lock is taken as it is.
pub(crate) fn push_context_guard() -> std::sync::MutexGuard<'static, ()> {
    PUSH_CONTEXT_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The file half of [`store_push_context`], under [`PUSH_CONTEXT_LOCK`]: replaces
/// `push_context.json` with this session's context.
fn write_session_push_context(
    data_dir: &std::path::Path,
    user_id: &str,
    device_id: &str,
    base_url: &str,
    push_token: &str,
    locale: Option<String>,
) -> Result<(), String> {
    let _guard = push_context_guard();
    // This call REPLACES the file, so a locale already mirrored must survive a caller that does not
    // know one - otherwise a device-key refresh silently reverts every background notification to
    // the default language until the user next changes it by hand.
    let locale = locale
        .filter(|l| !l.trim().is_empty())
        .or_else(|| read_push_context_locale(data_dir))
        .unwrap_or_else(|| DEFAULT_PUSH_LOCALE.to_string());

    let json = serde_json::json!({
        "userId": user_id,
        "deviceId": device_id,
        "baseUrl": base_url,
        "pushToken": push_token,
        "locale": locale,
    });
    write_push_context_file(data_dir, &json.to_string())
}

/// Replaces `push_context.json` with `json` and makes the notification extension's copy in the iOS
/// App Group follow it - the ONE writer of the file, called by every edit under [`PUSH_CONTEXT_LOCK`]
/// (the caller holds it).
///
/// **WHY AT THE WRITE, NOT AT A LIFECYCLE EVENT** (the rule `mls.bin` met first, #3040). The copy was
/// made only by `CanariMirrorPushStateToAppGroup` at `didBecomeActive` / `willResignActive`; a
/// process killed in the foreground never resigns, so an account switch in the foreground followed
/// by such a kill left the extension pairing account B's state (which follows every write) with A's
/// context - a generic banner for every push until the app was opened and left again.
pub(crate) fn write_push_context_file(
    data_dir: &std::path::Path,
    json: &str,
) -> Result<(), String> {
    write_push_context_file_then(data_dir, json, follow_push_context_in_extension)
}

/// [`write_push_context_file`] with the follower handed in - the App Group exists only on a device,
/// so a test hands a directory of its own, and the sign-out strip hands the container it was given.
/// The follower runs only once the file is written.
pub(crate) fn write_push_context_file_then(
    data_dir: &std::path::Path,
    json: &str,
    follow: impl FnOnce(&std::path::Path),
) -> Result<(), String> {
    // tmp + rename, as the App Group copy is: native readers in other processes (the extension's
    // copy is made from this file, the Android service reads it) never see half a file - a half
    // read as "no account" would blank a legitimate banner or skip its donation (review of #3938).
    let tmp = data_dir.join(format!("{PUSH_CONTEXT_FILE}.tmp"));
    std::fs::write(&tmp, json)
        .and_then(|()| std::fs::rename(&tmp, data_dir.join(PUSH_CONTEXT_FILE)))
        .map_err(|e| e.to_string())?;
    follow(data_dir);
    Ok(())
}

/// Makes the extension's `push_context.json` follow `data_dir`'s, on iOS; nothing elsewhere, where
/// no extension exists. A failure is logged and not returned: the app's own file IS written, and
/// failing the edit would make the app lose a context it holds for the sake of a copy.
pub(crate) fn follow_push_context_in_extension(data_dir: &std::path::Path) {
    #[cfg(target_os = "ios")]
    match crate::app_group::app_group_dir() {
        Ok(group) => {
            if let Err(e) = sync_push_context_copy(data_dir, &group) {
                log::error!(
                    "[PushCtx] the extension's copy of the push context was not refreshed: {e}"
                );
            }
        }
        Err(e) => log::error!(
            "[PushCtx] no App Group container - the extension's push context was not refreshed: {e}"
        ),
    }
    #[cfg(not(target_os = "ios"))]
    let _ = data_dir;
}

/// `data_dir`'s `push_context.json` copied into `group` atomically (tmp + rename: the extension reads
/// it from another process), or `group`'s copy removed when `data_dir` holds none.
pub(crate) fn sync_push_context_copy(
    data_dir: &std::path::Path,
    group: &std::path::Path,
) -> Result<(), String> {
    let copy = group.join(PUSH_CONTEXT_FILE);
    match std::fs::read(data_dir.join(PUSH_CONTEXT_FILE)) {
        Ok(bytes) => {
            let tmp = group.join(format!("{PUSH_CONTEXT_FILE}.tmp"));
            std::fs::write(&tmp, bytes)
                .and_then(|()| std::fs::rename(&tmp, &copy))
                .map_err(|e| format!("copy {PUSH_CONTEXT_FILE}: {e}"))?;
            log::debug!("[PushCtx] the extension's copy of the push context follows the app's");
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => match std::fs::remove_file(&copy) {
            Ok(()) => {
                log::info!("[PushCtx] no push context in the app - the extension's copy removed");
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("remove the {PUSH_CONTEXT_FILE} copy: {e}")),
        },
        Err(e) => Err(format!("{PUSH_CONTEXT_FILE} unreadable: {e}")),
    }
}

/// The activation mirror's push-context half: [`sync_push_context_copy`] UNDER [`PUSH_CONTEXT_LOCK`],
/// so a mirror cannot read the file before an edit and write its copy after the edit's own - the
/// copy every edit makes is the newest. It only catches up a copy an earlier build left stale.
#[cfg(target_os = "ios")]
fn mirror_push_context_copy(data_dir: &std::path::Path, group: &std::path::Path) -> i32 {
    log::debug!("[PushCtx] activation mirror of the push context into the App Group");
    let _guard = push_context_guard();
    match sync_push_context_copy(data_dir, group) {
        Ok(()) => crate::commands::mls_account_state::MIRROR_OK,
        Err(e) => {
            log::error!("[PushCtx] activation mirror of the push context failed: {e}");
            crate::commands::mls_account_state::MIRROR_FAILED
        }
    }
}

/// The C entry of [`mirror_push_context_copy`], called by `CanariMirrorPushStateToAppGroup`
/// (`canari_push.mm`) with the app data directory. Answers one of the `MIRROR_*` codes of
/// `mls_account_state.rs` (`CANARI_MLS_MIRROR_*` in `canari_rust_bridge.h`), which the caller logs.
///
/// # Safety
/// `data_dir` is null or a valid NUL-terminated string for the duration of the call.
#[cfg(target_os = "ios")]
#[no_mangle]
pub unsafe extern "C" fn canari_ios_mirror_push_context_to_app_group(
    data_dir: *const std::os::raw::c_char,
) -> i32 {
    use crate::commands::mls_account_state::{MIRROR_NO_DIR, MIRROR_NO_GROUP};
    if data_dir.is_null() {
        return MIRROR_NO_DIR;
    }
    // SAFETY: non-null, and NUL-terminated for the call by this function's contract.
    let Ok(dir) = std::ffi::CStr::from_ptr(data_dir).to_str() else {
        return MIRROR_NO_DIR;
    };
    let group = match crate::app_group::app_group_dir() {
        Ok(group) => group,
        Err(e) => {
            log::error!("[PushCtx] activation mirror: no App Group container: {e}");
            return MIRROR_NO_GROUP;
        }
    };
    mirror_push_context_copy(std::path::Path::new(dir), &group)
}

/// Mirrors THIS DEVICE'S IDENTITY, and nothing else, so it survives the WebView losing
/// `localStorage` (Android eviction under storage pressure, a reinstall, a cleared site data).
///
/// WHY IT IS NOT A PART OF `store_push_context`. The MLS credential is `user_id:device_id`, so
/// losing the id does not degrade a feature - it makes this a DIFFERENT device, orphaning the leaf
/// it holds in every group's ratchet tree and forcing a re-enrolment no peer asked for. Its only
/// durable copy was this same file, written exclusively by `store_push_context`, which requires a
/// derived device key, a platform-keystore write that succeeds, and - at its JS call site - an
/// auth-token refresh already back from the network. Not one of those three is a fact about
/// identity, and each of them failing quietly minted a new device: on production (2026-09-12) 138
/// of 361 accounts carried ONE device name under several ids, 40% of iOS accounts and 38% of
/// Android against 12% Windows and 9% macOS - the gap is mobile, which is where eviction happens.
///
/// So this has NO precondition and patches two keys rather than rewriting the file, the way
/// `set_push_context_locale` does for the language. It differs from that one on the absent-file
/// case: a lone locale is a context no reader can use, but a lone identity is precisely what
/// `load_push_context` exists to hand back, so the file IS created here. That costs nothing to the
/// three background readers - `MlsContextLoader.loadPushContext`, the Swift NSE's and the ObjC
/// one all require a non-empty `baseUrl` and return nil without it, exactly as for an absent file.
///
/// `pushToken` is dropped when the user changes. Despite its name it is the AUTH BEARER token (see
/// `store_push_context`), so it is scoped to a user; leaving the previous one beside a new
/// `userId` would let a background fetch authenticate as the account that just signed out.
#[tauri::command]
pub(crate) fn store_device_identity(
    user_id: String,
    device_id: String,
    app: tauri::AppHandle,
) -> Result<(), String> {
    let user_id = user_id.trim().to_string();
    let device_id = device_id.trim().to_string();
    if user_id.is_empty() || device_id.is_empty() {
        return Err("user_id and device_id are both required".to_string());
    }

    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let path = data_dir.join("push_context.json");

    let _guard = push_context_guard();
    let mut ctx: serde_json::Map<String, serde_json::Value> = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => serde_json::Map::new(),
    };

    let same_user = ctx.get("userId").and_then(serde_json::Value::as_str) == Some(user_id.as_str());
    if !same_user {
        ctx.remove("pushToken");
    }

    ctx.insert("userId".to_string(), serde_json::Value::String(user_id));
    ctx.insert("deviceId".to_string(), serde_json::Value::String(device_id));
    write_push_context_file(&data_dir, &serde_json::Value::Object(ctx).to_string())
}

/// The language a background notification falls back to when nothing has been mirrored yet.
/// Matches Paraglide's `baseLocale`.
const DEFAULT_PUSH_LOCALE: &str = "fr";

/// Reads just the mirrored locale out of `push_context.json`, or `None` when the file is absent,
/// unreadable or carries no locale (every device before this field existed).
fn read_push_context_locale(data_dir: &std::path::Path) -> Option<String> {
    let bytes = std::fs::read(data_dir.join("push_context.json")).ok()?;
    let value: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let locale = value.get("locale")?.as_str()?.trim().to_string();
    (!locale.is_empty()).then_some(locale)
}

/// Mirrors the app's CHOSEN language so the native background side can write a notification in it.
///
/// WHY A MIRROR AT ALL. Android's `R.string` resolves against the OS locale and iOS's
/// `preferredLocalizations` against the bundle's - neither is the Français/English choice made
/// inside the app, so a French phone running the app in English produced French notifications.
/// The app's choice lives in the WebView, which is not running when a push arrives; the only way
/// the native side can honour it is if it was written down while the app was open. This is the
/// same posture as `graine_seeds.json`: the WebView is the source of truth, the file is what
/// survives it being closed.
///
/// Patches one key rather than rewriting the file: the locale changes on a settings toggle, which
/// knows nothing about the device key, the push token or the base URL.
#[tauri::command]
pub(crate) fn set_push_context_locale(locale: String, app: tauri::AppHandle) -> Result<(), String> {
    let locale = locale.trim().to_string();
    if locale.is_empty() {
        return Err("locale is empty".to_string());
    }
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let path = data_dir.join("push_context.json");

    // Absent file: the user changed language before ever logging in. Writing a lone locale here
    // would be a push context with no device key, which every reader treats as unusable - so this
    // is not an error, and `store_push_context` picks the value up at login through the read above.
    let _guard = push_context_guard();
    let mut ctx: serde_json::Map<String, serde_json::Value> = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(_) => return Ok(()),
    };
    ctx.insert("locale".to_string(), serde_json::Value::String(locale));
    write_push_context_file(&data_dir, &serde_json::Value::Object(ctx).to_string())
}

/// Reads {app_data_dir}/push_context.json and returns its contents.
/// Used to restore the device ID when localStorage is empty (Android reinstall).
#[tauri::command]
pub(crate) fn load_push_context(app: tauri::AppHandle) -> Option<serde_json::Value> {
    let data_dir = match app.path().app_data_dir() {
        Ok(d) => d,
        Err(e) => {
            log::warn!("[PushCtx] app_data_dir() failed: {e}");
            return None;
        }
    };
    let path = data_dir.join("push_context.json");
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            log::warn!("[PushCtx] read push_context.json: {e}");
            return None;
        }
    };
    match serde_json::from_slice(&bytes) {
        Ok(v) => Some(v),
        Err(e) => {
            log::warn!("[PushCtx] parse push_context.json: {e}");
            None
        }
    }
}

/// The per-install files that hold ONE account's data in the clear and die with that account when it
/// is DELETED: unsent `AppMessage` protos (`store_outbox_mirror`), messages decrypted by a push
/// (`take_fcm_cache`; what a take moved aside, `FCM_CACHE_TAKEN_PREFIX*`, goes with them), the read
/// marks and sent ids the background side handed over. Not `mls.bin`, `graine_seeds.json` or the
/// push secret - kept by this command on purpose. Not the quick replies waiting for the page either:
/// that file can hold ANOTHER account's lines, so only this account's are removed
/// (`remove_quick_replies_of`, `delete_user_quick_replies`). Not the device-notice ledger either:
/// it is shared by every account on the install, so only this account's markers go
/// ([`remove_device_notices_of`]).
const ACCOUNT_PUSH_FILES: [&str; 5] = [
    "outbox_pending.ndjson",
    crate::commands::outbox_mirror::OUTBOX_JOURNAL_FILE,
    FCM_CACHE_FILE,
    "read_watermarks.ndjson",
    "outbox_sent.ndjson",
];

/// The directory of the device-notice ledger (`mobile::device_notice`), in the app data directory on
/// Android and in the App Group container on iOS - where the app and its background engine both
/// reach it. One sub-directory per account ([`device_notices_account_dir`]).
pub(crate) const DEVICE_NOTICES_DIR: &str = "device_notices";

/// The ONE encoder of a device-notice file name: `text`'s SHA-256 in hex, 64 characters whatever
/// its length - no `:` or `|` reaches a path, and no name exceeds the 255-byte limit of the
/// filesystems the ledger lives on (ext4/f2fs on Android, APFS on iOS).
pub(crate) fn device_notice_file_name(text: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The name builds before 1.6.1 gave a device-notice marker, in the ledger's root: `text`'s bytes in
/// hex (read, migrated and deleted, never written - `legacy-compatibility.md`).
pub(crate) fn device_notice_legacy_name(text: &str) -> String {
    text.bytes().map(|b| format!("{b:02x}")).collect()
}

/// `user_id`'s directory in the device-notice ledger under `data_dir`: named by the user id as the
/// keys spell it (lowercase, `canonical_identity`), through [`device_notice_file_name`].
pub(crate) fn device_notices_account_dir(
    data_dir: &std::path::Path,
    user_id: &str,
) -> std::path::PathBuf {
    data_dir
        .join(DEVICE_NOTICES_DIR)
        .join(device_notice_file_name(&user_id.to_ascii_lowercase()))
}

/// Removes `user_id`'s device-notice markers from the ledger under `dir`: its own directory, and
/// the legacy root markers whose key names it (`<hex(userId:)>...`). Another account's are kept.
fn remove_device_notices_of(
    dir: &std::path::Path,
    user_id: &str,
    removed: &mut usize,
    failures: &mut usize,
) {
    crate::commands::storage::remove_entry(
        &device_notices_account_dir(dir, user_id),
        removed,
        failures,
    );
    let prefix = device_notice_legacy_name(&format!("{}:", user_id.to_ascii_lowercase()));
    let Ok(entries) = std::fs::read_dir(dir.join(DEVICE_NOTICES_DIR)) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            crate::commands::storage::remove_entry(&entry.path(), removed, failures);
        }
    }
}

/// Claims, in the device-notice ledger the background engines share, the keys of the "a new device
/// was added to your account" alerts the app has just shown - so a push that later replays the same
/// commit raises no local notification for them - and returns the keys nobody had announced yet.
///
/// Phones only: the ledger exists because a background engine may see the commit first, and only
/// a phone has one. The app calls it from `deviceNoticeWiring.ts` on Android and iOS alone.
#[tauri::command]
pub(crate) fn claim_device_notices(
    app: tauri::AppHandle,
    keys: Vec<String>,
) -> Result<Vec<String>, String> {
    log::debug!("[DEVICE_NOTICE] app claims {} key(s)", keys.len());
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let dir = device_notices_data_dir(&app)?;
        Ok(crate::mobile::device_notice::claim_device_notices(
            &dir, &keys,
        ))
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (app, keys);
        Err(NO_DEVICE_NOTICE_LEDGER.to_string())
    }
}

/// The app's pre-claim of `user_id`'s older devices at registration (`preclaimOldOwnDevices`):
/// records `keys`, then the account's pre-claim marker, without which the background engines
/// announce nothing for it (`mobile::device_notice::preclaim_device_notices`). `complete` is false
/// when a listed device's key ages went unanswered: its keys may be old, so the marker is withheld.
/// Answers whether the marker is in place. Phones only, as [`claim_device_notices`].
#[tauri::command]
pub(crate) fn preclaim_device_notices(
    app: tauri::AppHandle,
    user_id: String,
    keys: Vec<String>,
    complete: bool,
) -> Result<bool, String> {
    log::debug!(
        "[DEVICE_NOTICE] app pre-claims {} key(s), complete={complete}",
        keys.len()
    );
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let dir = device_notices_data_dir(&app)?;
        Ok(crate::mobile::device_notice::preclaim_device_notices(
            &dir, &user_id, &keys, complete,
        ))
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (app, user_id, keys, complete);
        Err(NO_DEVICE_NOTICE_LEDGER.to_string())
    }
}

/// The refusal off a phone, where no background engine shares a device-notice ledger.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const NO_DEVICE_NOTICE_LEDGER: &str = "the device-notice ledger exists on a phone only";

/// The directory that holds the device-notice ledger: the App Group container on iOS, the app data
/// directory on Android.
#[cfg(any(target_os = "android", target_os = "ios"))]
fn device_notices_data_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        crate::app_group::app_group_dir()
    }
    #[cfg(target_os = "android")]
    {
        app.path().app_data_dir().map_err(|e| e.to_string())
    }
}

/// The file that NAMES whose the files above are - removed last, since it is the proof.
pub(crate) const PUSH_CONTEXT_FILE: &str = "push_context.json";

/// Deletes the push-side files of a DELETED account (WP-DEL-LOCAL) - see [`remove_user_push_files`].
///
/// On iOS the App Group container is part of the deletion: every edit of `push_context.json` copies it
/// there ([`write_push_context_file`]) and the notification extension writes its decrypted
/// `fcm_message_cache.ndjson` there, and neither writer ever deletes. With no container the
/// app's own files still go and the error is returned: the mirror resolves the container through
/// the same entitlement, so a container this call cannot reach is one nothing was copied into.
///
/// A SYNCHRONOUS command: on iOS it runs inline in WebKit's URL-scheme callback (wry 0.57 and
/// tauri 2.12 add no thread hop for a sync command), which is the main thread - the thread the
/// mirror runs on at `didBecomeActive` / `willResignActive` - so a mirror cannot copy the context
/// back between this deletion's proof and its removals. Making it `async` would reopen that window.
/// Read from source, not observed on a device.
#[tauri::command]
pub(crate) fn delete_user_push_files(
    app: tauri::AppHandle,
    user_id: String,
) -> Result<usize, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    #[cfg(target_os = "ios")]
    {
        let group = crate::app_group::app_group_dir();
        let removed =
            remove_account_push_and_name_files(&data_dir, group.as_deref().ok(), &user_id);
        if let Err(e) = &group {
            log::error!(
                "[DEL-LOCAL] no App Group container - the extension's copies were not reached: {e}"
            );
        }
        if let Err(e) = &removed {
            log::error!("[DEL-LOCAL] the account's push files were not all removed: {e}");
        }
        let removed = removed?;
        group?;
        Ok(removed)
    }
    #[cfg(not(target_os = "ios"))]
    remove_account_push_and_name_files(&data_dir, None, &user_id)
}

/// The body of [`delete_user_push_files`]: the mirrored names (`display_names.json`) and nicknames
/// (`conversation_nicknames.json`), in the data directory and in `group`, the iOS App Group, then
/// [`remove_user_push_files`].
///
/// The names carry their own owner, so they are removed on THEIR proof, not the context's. A
/// failure there is LOGGED AND CARRIED, never a `?`: an early return would leave
/// `push_context.json` and the outbox - the files the deletion exists for - on the disk of a
/// deleted account. Everything is attempted, then the first error is returned.
pub(crate) fn remove_account_push_and_name_files(
    data_dir: &std::path::Path,
    group: Option<&std::path::Path>,
    user_id: &str,
) -> Result<usize, String> {
    let mut names_error: Option<String> = None;
    for dir in std::iter::once(data_dir).chain(group) {
        if let Err(e) = crate::commands::display_names::remove_display_names_of(dir, user_id) {
            log::error!("[DEL-LOCAL] names copy not removed, the other push files still are: {e}");
            names_error.get_or_insert(e);
        }
        // The nicknames copy carries its owner the same way, and goes on the same proof.
        if let Err(e) =
            crate::commands::conversation_nicknames::remove_conversation_nicknames_of(dir, user_id)
        {
            log::error!(
                "[DEL-LOCAL] nicknames copy not removed, the other push files still are: {e}"
            );
            names_error.get_or_insert(e);
        }
        // The group names copy carries its owner the same way (sealed names, slice B).
        if let Err(e) = crate::commands::group_names::remove_group_names_of(dir, user_id) {
            log::error!(
                "[DEL-LOCAL] group names copy not removed, the other push files still are: {e}"
            );
            names_error.get_or_insert(e);
        }
        // The salon names copy carries its owner the same way (sealed community state, E2c).
        if let Err(e) = crate::commands::channel_names::remove_channel_names_of(dir, user_id) {
            log::error!(
                "[DEL-LOCAL] channel names copy not removed, the other push files still are: {e}"
            );
            names_error.get_or_insert(e);
        }
        // The record of the posts this device displayed carries its owner too, and goes on its proof.
        if let Err(e) = crate::commands::seen_posts::remove_seen_posts_of(dir, user_id) {
            log::error!(
                "[DEL-LOCAL] seen-posts copy not removed, the other push files still are: {e}"
            );
            names_error.get_or_insert(e);
        }
    }
    let removed = remove_user_push_files(data_dir, group, user_id)?;
    match names_error {
        Some(e) => Err(format!(
            "{removed} push file(s) removed, but the names copy was not: {e}"
        )),
        None => Ok(removed),
    }
}

/// The names in [`ACCOUNT_PUSH_FILES`] plus `push_context.json` that can also exist in the iOS App
/// Group container: the extension's own `fcm_message_cache.ndjson` and the mirrored context. The
/// whole account list is swept there, so a file the extension starts keeping later is covered
/// without a second list to forget.
fn extension_account_files() -> impl Iterator<Item = &'static str> {
    ACCOUNT_PUSH_FILES
        .into_iter()
        .chain(std::iter::once(PUSH_CONTEXT_FILE))
}

/// Removes [`ACCOUNT_PUSH_FILES`] and `push_context.json` (`userId`, `deviceId`, the bearer
/// `pushToken`) ONLY WHEN `push_context.json` NAMES `user_id`. An allowlist by owner: none of the
/// NDJSON files carries its account, so the context is the one fact that can prove whose they are.
/// The same names go from `extension_dir` (the iOS App Group container, `None` elsewhere) on the
/// same proof: what is there is a copy of this directory's files or the extension's half of them.
///
/// - names `user_id`: every file goes, the context LAST - a failure keeps the proof for the resume;
/// - names another account: nothing is touched - that account signed in after, the files are its;
/// - absent, unreadable or naming nobody: nothing is touched and it is logged - an unknown owner is
///   never a licence to delete.
///
/// The read, the check and every removal run under [`PUSH_CONTEXT_LOCK`], so a context a new
/// sign-in stores meanwhile is written AFTER the deletion and survives it.
///
/// Returns how many files were removed.
pub(crate) fn remove_user_push_files(
    data_dir: &std::path::Path,
    extension_dir: Option<&std::path::Path>,
    user_id: &str,
) -> Result<usize, String> {
    remove_user_push_files_proved(data_dir, extension_dir, user_id, || {})
}

/// [`remove_user_push_files`], with `after_proof` run once the context has proved `user_id` owns
/// the files and before the first removal, the lock still held: the window the lock closes, which
/// a test fills with a concurrent sign-in.
fn remove_user_push_files_proved(
    data_dir: &std::path::Path,
    extension_dir: Option<&std::path::Path>,
    user_id: &str,
    after_proof: impl FnOnce(),
) -> Result<usize, String> {
    if !crate::commands::storage::is_wipeable_account_id(user_id) {
        log::error!("[DEL-LOCAL] push files: refusing a user id outside the allowlist");
        return Err("invalid user id".to_string());
    }
    let _guard = push_context_guard();
    let context_path = data_dir.join(PUSH_CONTEXT_FILE);
    let bytes = match std::fs::read(&context_path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::warn!(
                "[DEL-LOCAL] push files: no {PUSH_CONTEXT_FILE}, owner unknown - left alone"
            );
            return Ok(0);
        }
        Err(e) => return Err(format!("{PUSH_CONTEXT_FILE} unreadable: {e}")),
    };
    let owner = serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|v| v.get("userId")?.as_str().map(str::to_string))
        .filter(|o| !o.is_empty());
    match owner.as_deref() {
        None => {
            log::warn!(
                "[DEL-LOCAL] push files: {PUSH_CONTEXT_FILE} names no account - owner unknown, left alone"
            );
            return Ok(0);
        }
        Some(o) if o != user_id => {
            log::info!(
                "[DEL-LOCAL] push files belong to another account signed in since - left alone"
            );
            return Ok(0);
        }
        Some(_) => {}
    }
    after_proof();
    let mut removed = 0usize;
    let mut failures = 0usize;
    for name in ACCOUNT_PUSH_FILES {
        crate::commands::storage::remove_entry(&data_dir.join(name), &mut removed, &mut failures);
    }
    for (_, name) in taken_files(data_dir) {
        crate::commands::storage::remove_entry(&data_dir.join(name), &mut removed, &mut failures);
    }
    // The mirror's side files (moved aside, being folded, reported, a temp file): the same account's protos.
    for name in crate::commands::outbox_mirror::mirror_side_files(data_dir) {
        crate::commands::storage::remove_entry(&data_dir.join(name), &mut removed, &mut failures);
    }
    remove_device_notices_of(data_dir, user_id, &mut removed, &mut failures);
    if let Some(dir) = extension_dir {
        let before = removed;
        for name in extension_account_files() {
            crate::commands::storage::remove_entry(&dir.join(name), &mut removed, &mut failures);
        }
        remove_device_notices_of(dir, user_id, &mut removed, &mut failures);
        // What a conflict after a downgrade displaced: this account's too.
        #[cfg(any(target_os = "ios", test))]
        crate::commands::storage::remove_superseded(dir, &mut removed, &mut failures);
        log::info!(
            "[DEL-LOCAL] push files: {} removed from the extension's container",
            removed - before
        );
    }
    if failures == 0 {
        crate::commands::storage::remove_entry(&context_path, &mut removed, &mut failures);
    }
    log::info!("[DEL-LOCAL] push files: {removed} removed, {failures} failed");
    if failures > 0 {
        return Err(format!("{failures} push file(s) could not be removed"));
    }
    Ok(removed)
}

/// The app's own handoff file: read FIRST by every in-app reader, then moved into the Keystore /
/// Keychain (`retrievePushSecret`, `CanariRetrievePushSecret`).
pub(crate) const PENDING_PUSH_SECRET_FILE: &str = "pending_push_secret.txt";

/// The iOS Notification Service Extension's copy, in the App Group container
/// (`NotificationService.loadPushSecret`). The extension has no other way to the secret.
pub(crate) const EXTENSION_PUSH_SECRET_FILE: &str = "push_secret.txt";

/// Writes a freshly minted push secret to EVERY place a reader looks for it, in one call.
///
/// `POST /mls/push/register` invalidates the previous secret the instant it answers, so a copy not
/// written here is a copy the server already refuses. The extension's copy used to be written only
/// by `CanariMirrorPushStateToAppGroup` at `didBecomeActive` / `willResignActive` - and the
/// registration runs just AFTER `didBecomeActive`, so for the whole foreground session (and for
/// ever, when the app left the foreground before the registration answered) the extension
/// presented the previous secret: production 2026-10-12, six iPhones, every avatar, commit
/// catch-up and omitted-proto fetch 403 `[PUSH_SECRET] reason=mismatch`, while the same devices'
/// in-app `refresh-token` calls passed. `extension_dir` is `None` where there is no extension
/// (Android).
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
pub(crate) fn write_push_secret(
    data_dir: &std::path::Path,
    extension_dir: Option<&std::path::Path>,
    secret: &str,
) -> Result<(), String> {
    log::debug!(
        "[PushSecret] storing a new secret (extension copy: {})",
        extension_dir.is_some()
    );
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    std::fs::write(data_dir.join(PENDING_PUSH_SECRET_FILE), secret).map_err(|e| e.to_string())?;
    if let Some(dir) = extension_dir {
        // Temp + rename: the extension reads this file from another process, and must never see
        // it half-written.
        let target = dir.join(EXTENSION_PUSH_SECRET_FILE);
        let tmp = dir.join(format!("{EXTENSION_PUSH_SECRET_FILE}.tmp"));
        std::fs::write(&tmp, secret)
            .and_then(|()| std::fs::rename(&tmp, &target))
            .map_err(|e| {
                log::error!(
                    "[PushSecret] the extension copy was NOT written - every PushSecret fetch the \
                     notification extension makes will 403 until the next activation: {e}"
                );
                format!(
                    "write {}: {e}",
                    crate::commands::storage::loggable_path(&target)
                )
            })?;
    }
    // A SECRET IS THE SERVER'S ANSWER TO A REGISTRATION, so this device is a push destination again
    // - for the session that registered it. LAST, once every copy of the secret is written: a
    // device whose copies are incomplete stays signed out, and its next registration retries all.
    // See `push_registration.rs`.
    crate::commands::push_registration::clear_signed_out_mark(data_dir)
}

/// Stores the pushSecret received from the backend: `pending_push_secret.txt` for the app's own
/// readers (moved into the Keystore / Keychain at the next startup or resume), and on iOS the
/// notification extension's copy in the App Group too - see `write_push_secret` for why both are
/// written here and not left to a lifecycle transition.
#[tauri::command]
pub(crate) fn store_push_secret(
    secret: String,
    confirmed: Option<ConfirmedPushTokens>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        #[cfg(target_os = "ios")]
        {
            let group = crate::app_group::app_group_dir();
            write_push_secret(&data_dir, group.as_deref().ok(), &secret)?;
            if let Some(confirmed) = &confirmed {
                // Best effort and SAID: a confirmation that was not written costs one more
                // `refresh-token` at the next launch, never a registration.
                if let Err(e) = write_confirmed_tokens(&data_dir, confirmed) {
                    log::warn!("[PushSecret] the confirmed tokens were not recorded: {e}");
                }
            }
            if let Err(e) = group {
                log::error!(
                    "[PushSecret] no App Group container - the notification extension keeps a \
                     secret the server refuses: {e}"
                );
                return Err(e);
            }
        }
        #[cfg(target_os = "android")]
        {
            let _ = &confirmed;
            write_push_secret(&data_dir, None, &secret)?;
        }
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (secret, confirmed, app);
    }
    Ok(())
}

/// What the page's `/register` told the server, handed over with the secret that answered it: the
/// server now holds these tokens for this account and device, so the native `refresh-token` need not
/// send them again (`canari_push.mm`, "Push tokens the server CONFIRMED"). `voip` is None when the
/// registration carried none.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConfirmedPushTokens {
    pub user_id: String,
    pub device_id: String,
    pub fcm: String,
    pub voip: Option<String>,
}

/// File of the last FCM token the server confirmed (`canari_push.mm`: `kFcmTokenConfirmedFileName`).
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) const FCM_TOKEN_CONFIRMED_FILE: &str = "fcm_token_confirmed.txt";
/// File of the last PushKit token the server confirmed (`kVoipTokenConfirmedFileName`).
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) const VOIP_TOKEN_CONFIRMED_FILE: &str = "voip_token_confirmed.txt";

/// The confirmation line, the SAME three lines the native side compares against
/// (`CanariTokenConfirmationLine`): user id, device id, token. Naming the account and the device is
/// what lets a sign-out or an account switch need no deletion - another account's registration never
/// equals it.
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) fn confirmed_line(user_id: &str, device_id: &str, token: &str) -> String {
    format!("{user_id}\n{device_id}\n{token}")
}

/// Records the tokens a registration the server answered carried, one temp-and-rename file each.
/// Empty tokens are not written (a confirmation of nothing would match nothing, and say so).
#[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
pub(crate) fn write_confirmed_tokens(
    data_dir: &std::path::Path,
    confirmed: &ConfirmedPushTokens,
) -> Result<(), String> {
    log::debug!(
        "[PushSecret] recording the confirmed tokens (fcm: {}, voip: {})",
        !confirmed.fcm.is_empty(),
        confirmed.voip.is_some()
    );
    let write = |name: &str, token: &str| -> Result<(), String> {
        let target = data_dir.join(name);
        let tmp = data_dir.join(format!("{name}.tmp"));
        std::fs::write(
            &tmp,
            confirmed_line(&confirmed.user_id, &confirmed.device_id, token),
        )
        .and_then(|()| std::fs::rename(&tmp, &target))
        .map_err(|e| format!("write {name}: {e}"))
    };
    if !confirmed.fcm.is_empty() {
        write(FCM_TOKEN_CONFIRMED_FILE, &confirmed.fcm)?;
    }
    if let Some(voip) = confirmed.voip.as_deref().filter(|v| !v.is_empty()) {
        write(VOIP_TOKEN_CONFIRMED_FILE, voip)?;
    }
    Ok(())
}

#[cfg(test)]
mod graine_mirror_tests {
    use super::{
        forget_account_entries, forget_account_in_mirror, remove_former_seed_mirror,
        AccountForgotten, ForgetScope, SeedsStored, Unattributed,
    };
    use super::{
        graine_seed_held, merge_graine_seed, prune_graine_sessions, read_graine_mirror,
        read_graine_seed, reseal_graine_mirror, store_graine_seeds_json, MirrorSeed, MirrorSeedV2,
        GRAINE_MIRROR_SESSIONS_PER_CHANNEL,
    };
    use crate::native_cache::{is_sealed_file, CacheKey};

    /// The install key every test seals under.
    const KEY: CacheKey = [3u8; 32];

    /// A v1 seed at floor 0, of a writer nobody named - what every test below wrote before the
    /// entry carried more.
    fn merge(
        dir: &std::path::Path,
        channel_id: &str,
        session_id: &str,
        seed_b64: &str,
        created_at: i64,
    ) -> Result<usize, String> {
        merge_as(dir, channel_id, session_id, seed_b64, created_at, None)
    }

    /// [`merge`], written by `account` (a label, as `account_label` makes one).
    fn merge_as(
        dir: &std::path::Path,
        channel_id: &str,
        session_id: &str,
        seed_b64: &str,
        created_at: i64,
        account: Option<&str>,
    ) -> Result<usize, String> {
        merge_graine_seed(
            dir,
            &KEY,
            &MirrorSeed {
                channel_id,
                session_id,
                seed_b64,
                created_at,
                first_index: 0,
                v2: None,
                account,
            },
        )
    }

    /// The one native writer both platforms call: a payload that is not an array is -1 - a
    /// different fact from "zero seeds usable" - and an incomplete entry costs only itself.
    #[test]
    fn the_shared_seed_writer_counts_what_it_stored_and_refuses_a_non_array() {
        let dir = std::env::temp_dir().join(format!("graine-seeds-json-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();

        assert_eq!(store_graine_seeds_json(&dir, Some(&KEY), "{}"), None);
        let bundle = serde_json::json!([
            { "channelId": "chan", "sessionId": "s-1", "seedB64": "c2VlZA==", "createdAt": 1 },
            { "channelId": "chan", "sessionId": "", "seedB64": "c2VlZA==", "createdAt": 2 },
        ]);
        assert_eq!(
            store_graine_seeds_json(&dir, Some(&KEY), &bundle.to_string()),
            Some(SeedsStored {
                stored: 1,
                left_to_the_app: 0
            })
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A SEALED STATE RECORD'S SEED IS LEFT OUT OF THE MIRROR, and the ordinary seeds of the same
    /// payload are still stored: it is counted as left to the app, never lost.
    #[test]
    fn a_state_records_seed_is_not_mirrored_and_costs_its_neighbours_nothing() {
        let dir = std::env::temp_dir().join(format!("graine-seeds-state-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        let bundle = serde_json::json!([
            { "channelId": "state1:salon:0b9f6a53-1c2d-4e7f-8a90-123456789abc", "sessionId": "s-state", "seedB64": "c2VlZA==", "createdAt": 1 },
            { "channelId": "chan", "sessionId": "s-1", "seedB64": "c2VlZA==", "createdAt": 2 },
        ]);
        assert_eq!(
            store_graine_seeds_json(&dir, Some(&KEY), &bundle.to_string()),
            Some(SeedsStored {
                stored: 1,
                left_to_the_app: 1
            })
        );
        assert!(matches!(
            read_graine_seed(
                &dir,
                Some(&KEY),
                "state1:salon:0b9f6a53-1c2d-4e7f-8a90-123456789abc",
                "s-state"
            ),
            Ok(None)
        ));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// AT REST THE MIRROR IS SEALED: no seed, channel or session id is readable in the file, and
    /// only the install key reads it back.
    #[test]
    fn the_mirror_is_sealed_on_disk() {
        let dir = mirror_dir("sealed");
        merge(&dir, "chan-visible", "sess-visible", "c2VlZHNlZWQ=", 1).unwrap();
        let bytes = std::fs::read(dir.join("graine_seeds.json")).unwrap();
        assert!(is_sealed_file(&bytes));
        for needle in [&b"chan-visible"[..], b"sess-visible", b"c2VlZHNlZWQ="] {
            assert!(!bytes.windows(needle.len()).any(|w| w == needle));
        }
        assert_eq!(
            graine_seed_held(&dir, Some(&KEY), "chan-visible", "sess-visible"),
            1
        );
        assert_eq!(
            graine_seed_held(&dir, Some(&KEY), "chan-visible", "other"),
            0
        );
        // No key, or another key: unreadable, never "absent".
        assert_eq!(
            graine_seed_held(&dir, None, "chan-visible", "sess-visible"),
            -1
        );
        assert_eq!(
            graine_seed_held(&dir, Some(&[4u8; 32]), "chan-visible", "sess-visible"),
            -1
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// NEVER IN THE CLEAR: a writer with no key writes nothing at all.
    #[test]
    fn a_writer_with_no_key_writes_nothing() {
        let dir = mirror_dir("nokey");
        let bundle = serde_json::json!([
            { "channelId": "chan", "sessionId": "s-1", "seedB64": "c2VlZA==", "createdAt": 1 },
        ]);
        assert_eq!(
            store_graine_seeds_json(&dir, None, &bundle.to_string()),
            None
        );
        assert!(!dir.join("graine_seeds.json").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE UPGRADE: an older build's plaintext mirror is still read, is sealed by the migration
    /// with every session kept, and a second pass changes nothing (idempotent on the file's marker).
    #[test]
    fn a_plaintext_mirror_is_read_then_sealed_once() {
        let dir = mirror_dir("legacy");
        let legacy =
            serde_json::json!({ "chan": { "s-1": { "seed": "c2VlZA==", "createdAt": 1 } } });
        std::fs::write(dir.join("graine_seeds.json"), legacy.to_string()).unwrap();
        // Before the migration both a keyed and an unkeyed reader find the session.
        assert!(read_graine_seed(&dir, None, "chan", "s-1")
            .unwrap()
            .is_some());
        assert!(read_graine_seed(&dir, Some(&KEY), "chan", "s-1")
            .unwrap()
            .is_some());

        assert!(crate::native_cache::seal_legacy_seed_mirror(&dir, &KEY).unwrap());
        let bytes = std::fs::read(dir.join("graine_seeds.json")).unwrap();
        assert!(is_sealed_file(&bytes));
        assert_eq!(read_graine_mirror(&dir, Some(&KEY)).unwrap(), Some(legacy));
        assert!(!crate::native_cache::seal_legacy_seed_mirror(&dir, &KEY).unwrap());
        assert!(!reseal_graine_mirror(&dir, &KEY).unwrap());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A sealed mirror this install's key does not open is rebuilt by the next write - the key
    /// never rotates, so nothing would ever read it - and the new session is kept.
    #[test]
    fn an_unopenable_mirror_is_rebuilt_by_the_next_write() {
        let dir = mirror_dir("foreign");
        std::fs::write(
            dir.join("graine_seeds.json"),
            crate::native_cache::seal_file(
                &[8u8; 32],
                crate::native_cache::Purpose::SeedMirror,
                b"{}",
            ),
        )
        .unwrap();
        merge(&dir, "chan", "s-1", "c2VlZA==", 1).unwrap();
        assert_eq!(graine_seed_held(&dir, Some(&KEY), "chan", "s-1"), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Channel-encryption section 19: the MLS lane and the salon lane absorb seeds at the same
    /// moment. Every writer read the whole map and wrote it back, so the later of two overlapping
    /// writers erased the earlier one's session. Sixteen at once, each its own session: all stay.
    #[test]
    fn concurrent_merges_keep_every_seed() {
        let dir = std::env::temp_dir().join(format!("graine-mirror-race-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();

        let writers: Vec<_> = (0..16)
            .map(|i| {
                let dir = dir.clone();
                std::thread::spawn(move || {
                    merge(&dir, "chan", &format!("s-{i}"), "c2VlZA==", i).unwrap();
                })
            })
            .collect();
        for w in writers {
            w.join().unwrap();
        }

        let root = mirror(&dir);
        assert_eq!(root["chan"].as_object().unwrap().len(), 16);
        // Nothing half-written was left beside it.
        assert!(!dir.join("graine_seeds.json.tmp").exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    fn seed(created_at: i64) -> serde_json::Value {
        serde_json::json!({ "seed": "c2VlZA==", "createdAt": created_at })
    }

    fn mirror_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("graine-mirror-{tag}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn mirror(dir: &std::path::Path) -> serde_json::Value {
        read_graine_mirror(dir, Some(&KEY)).unwrap().unwrap()
    }

    /// Channel-encryption section 21: a frame naming a held session with other bytes is somebody
    /// replacing a seed they did not mint, and every later banner of that session would open under
    /// their key. The held seed stays.
    #[test]
    fn a_held_session_is_never_replaced_by_other_bytes() {
        let dir = mirror_dir("replace");
        merge(&dir, "chan", "s-1", "c2VlZA==", 1).unwrap();

        assert!(merge(&dir, "chan", "s-1", "b3RoZXI=", 2).is_err());

        assert_eq!(mirror(&dir)["chan"]["s-1"]["seed"], "c2VlZA==");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_held_session_is_never_moved_to_another_salon() {
        let dir = mirror_dir("move");
        merge(&dir, "chan-a", "s-1", "c2VlZA==", 1).unwrap();

        assert!(merge(&dir, "chan-b", "s-1", "c2VlZA==", 1).is_err());

        assert!(mirror(&dir).get("chan-b").is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The seed push and the frame on the message carry the SAME seed, often in the same second:
    /// the second copy is a no-op, never a refusal.
    #[test]
    fn the_same_seed_again_is_accepted_and_changes_nothing() {
        let dir = mirror_dir("same");
        merge(&dir, "chan", "s-1", "c2VlZA==", 1).unwrap();

        assert_eq!(merge(&dir, "chan", "s-1", "c2VlZA==", 9), Ok(0));

        assert_eq!(mirror(&dir)["chan"]["s-1"]["createdAt"], 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    fn v2_seed<'a>(minter: &'a str, first_index: u32) -> MirrorSeed<'a> {
        MirrorSeed {
            channel_id: "chan",
            session_id: "s-2",
            seed_b64: "c2VlZA==",
            created_at: 1,
            first_index,
            v2: Some(MirrorSeedV2 {
                minter_user_id: minter,
                signing_public_key_b64: "cGs=",
            }),
            account: None,
        }
    }

    /// Graine v2 (channel-encryption section 21): the entry carries what a push is verified
    /// against, and a copy of a v2 session without it - or naming another minter - is a different
    /// session wearing a held id, refused like other bytes are.
    #[test]
    fn a_v2_session_is_mirrored_whole_and_never_downgraded() {
        let dir = mirror_dir("v2");
        merge_graine_seed(&dir, &KEY, &v2_seed("alice", 0)).unwrap();
        let entry = &mirror(&dir)["chan"]["s-2"];
        assert_eq!(entry["version"], 2);
        assert_eq!(entry["minterUserId"], "alice");
        assert_eq!(entry["signingPk"], "cGs=");

        assert!(merge(&dir, "chan", "s-2", "c2VlZA==", 1).is_err());
        assert!(merge_graine_seed(&dir, &KEY, &v2_seed("mallory", 0)).is_err());
        assert_eq!(mirror(&dir)["chan"]["s-2"]["minterUserId"], "alice");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The floor only ever moves DOWN on a second copy, as in the durable store.
    #[test]
    fn a_second_copy_may_lower_the_floor_and_never_raise_it() {
        let dir = mirror_dir("floor");
        merge_graine_seed(&dir, &KEY, &v2_seed("alice", 10)).unwrap();
        merge_graine_seed(&dir, &KEY, &v2_seed("alice", 20)).unwrap();
        assert_eq!(mirror(&dir)["chan"]["s-2"]["firstIndex"], 10);
        merge_graine_seed(&dir, &KEY, &v2_seed("alice", 4)).unwrap();
        assert_eq!(mirror(&dir)["chan"]["s-2"]["firstIndex"], 4);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The push path's extraction: a v2 entry missing its minter is refused, never mirrored as v1.
    #[test]
    fn the_push_writer_refuses_a_v2_seed_without_its_endorsement_fields() {
        let dir = mirror_dir("v2-json");
        let bundle = serde_json::json!([
            { "channelId": "chan", "sessionId": "s-3", "seedB64": "c2VlZA==", "createdAt": 1,
              "version": 2, "signingPublicKeyB64": "cGs=" },
            { "channelId": "chan", "sessionId": "s-4", "seedB64": "c2VlZA==", "createdAt": 1,
              "firstIndex": 3, "version": 2, "minterUserId": "alice", "signingPublicKeyB64": "cGs=" },
        ]);
        assert_eq!(
            store_graine_seeds_json(&dir, Some(&KEY), &bundle.to_string()),
            Some(SeedsStored {
                stored: 1,
                left_to_the_app: 0
            })
        );
        assert!(mirror(&dir)["chan"].get("s-3").is_none());
        assert_eq!(mirror(&dir)["chan"]["s-4"]["firstIndex"], 3);
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A bundle's seeds (`relayed`) reach the mirror only for a salon THIS ACCOUNT already holds a
    /// session of: native code cannot tell a private salon this viewer may not read from a public
    /// one, so every other relayed seed is left to the app, which reads the same answer from its
    /// queue. Another account's session of the salon, and a session of unknown writer, are not this
    /// account's admission. A seed distributed by its own sender (not relayed) is mirrored as before.
    #[test]
    fn a_relayed_seed_is_mirrored_only_for_a_salon_the_account_already_reads() {
        let dir = mirror_dir("relayed");
        merge_as(&dir, "read-salon", "s-held", "c2VlZA==", 1, Some("acct-a")).unwrap();
        merge_as(&dir, "b-salon", "s-b-held", "c2VlZA==", 1, Some("acct-b")).unwrap();
        merge(&dir, "legacy-salon", "s-old", "c2VlZA==", 1).unwrap();
        let seeds = serde_json::json!([
            { "channelId": "read-salon", "sessionId": "s-a", "seedB64": "c2VlZA==", "createdAt": 2, "relayed": true, "account": "acct-a" },
            { "channelId": "other-salon", "sessionId": "s-b", "seedB64": "c2VlZA==", "createdAt": 3, "relayed": true, "account": "acct-a" },
            { "channelId": "b-salon", "sessionId": "s-d", "seedB64": "c2VlZA==", "createdAt": 3, "relayed": true, "account": "acct-a" },
            { "channelId": "legacy-salon", "sessionId": "s-e", "seedB64": "c2VlZA==", "createdAt": 3, "relayed": true, "account": "acct-a" },
            { "channelId": "new-salon", "sessionId": "s-c", "seedB64": "c2VlZA==", "createdAt": 4, "account": "acct-a" },
        ]);
        assert_eq!(
            store_graine_seeds_json(&dir, Some(&KEY), &seeds.to_string()),
            Some(SeedsStored {
                stored: 2,
                left_to_the_app: 3
            }),
            "three relayed seeds left to the app, reported apart from the two stored"
        );
        // The keys the Kotlin absorber reads.
        let reported: serde_json::Value = serde_json::from_str(
            &SeedsStored {
                stored: 2,
                left_to_the_app: 3,
            }
            .to_json(),
        )
        .unwrap();
        assert_eq!(reported, serde_json::json!({ "stored": 2, "leftToApp": 3 }));
        assert!(mirror(&dir)["read-salon"].get("s-a").is_some());
        assert!(mirror(&dir).get("other-salon").is_none());
        assert!(
            mirror(&dir)["b-salon"].get("s-d").is_none(),
            "acct-b's admission is not acct-a's"
        );
        assert!(
            mirror(&dir)["legacy-salon"].get("s-e").is_none(),
            "an unattributed entry admits nobody"
        );
        assert!(mirror(&dir)["new-salon"].get("s-c").is_some());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// EVERY WRITER LABELS ITS ENTRY: the page's account and the push decrypt's stamp both reach the
    /// `accounts` list, a second account writing the same session is added to it, and the same
    /// writer again changes nothing.
    #[test]
    fn each_writer_labels_the_entry_it_writes() {
        let dir = mirror_dir("labels");
        merge_as(&dir, "chan", "s-1", "c2VlZA==", 1, Some("acct-a")).unwrap();
        assert_eq!(
            mirror(&dir)["chan"]["s-1"]["accounts"],
            serde_json::json!(["acct-a"])
        );
        let pushed = serde_json::json!([
            { "channelId": "chan", "sessionId": "s-1", "seedB64": "c2VlZA==", "createdAt": 1, "account": "acct-b" },
            { "channelId": "chan", "sessionId": "s-2", "seedB64": "c2VlZA==", "createdAt": 2, "account": "acct-b" },
        ]);
        assert_eq!(
            store_graine_seeds_json(&dir, Some(&KEY), &pushed.to_string()),
            Some(SeedsStored {
                stored: 2,
                left_to_the_app: 0
            })
        );
        let held = mirror(&dir);
        assert_eq!(
            held["chan"]["s-1"]["accounts"],
            serde_json::json!(["acct-a", "acct-b"])
        );
        assert_eq!(
            held["chan"]["s-2"]["accounts"],
            serde_json::json!(["acct-b"])
        );
        assert!(held["chan"]["s-1"].get("unattributed").is_none());
        let before = std::fs::read(dir.join("graine_seeds.json")).unwrap();
        assert_eq!(
            merge_as(&dir, "chan", "s-1", "c2VlZA==", 1, Some("acct-a")),
            Ok(0)
        );
        assert_eq!(
            std::fs::read(dir.join("graine_seeds.json")).unwrap(),
            before,
            "not rewritten"
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE PER-ACCOUNT WIPE IS AN ALLOWLIST BY LABEL: an entry the account alone wrote goes, one it
    /// shares keeps the other writer, another account's entry and an entry of unknown writer are
    /// untouched, and a channel left empty is dropped.
    #[test]
    fn the_account_wipe_removes_only_what_that_account_alone_wrote() {
        let dir = mirror_dir("wipe");
        merge_as(&dir, "only-b", "s-b", "c2VlZA==", 1, Some("acct-b")).unwrap();
        merge_as(&dir, "shared", "s-ab", "c2VlZA==", 1, Some("acct-a")).unwrap();
        merge_as(&dir, "shared", "s-ab", "c2VlZA==", 1, Some("acct-b")).unwrap();
        merge_as(&dir, "shared", "s-a", "c2VlZA==", 2, Some("acct-a")).unwrap();
        merge(&dir, "shared", "s-old", "c2VlZA==", 3).unwrap();

        let done = forget_account_in_mirror(
            &dir,
            &KEY,
            "acct-b",
            ForgetScope::Everything,
            Unattributed::Keep,
        )
        .unwrap();
        assert_eq!(
            done,
            AccountForgotten {
                removed: 1,
                unlabelled: 1,
                unattributed_kept: 1,
                unattributed_dropped: 0,
                channels_dropped: 1,
            }
        );
        let held = mirror(&dir);
        assert!(
            held.get("only-b").is_none(),
            "B's channel went with its one entry"
        );
        assert_eq!(
            held["shared"]["s-ab"]["accounts"],
            serde_json::json!(["acct-a"])
        );
        assert_eq!(
            held["shared"]["s-a"]["accounts"],
            serde_json::json!(["acct-a"])
        );
        assert!(
            held["shared"].get("s-old").is_some(),
            "unknown writer: never judged"
        );
        assert_eq!(
            graine_seed_held(&dir, Some(&KEY), "shared", "s-ab"),
            1,
            "A still opens the shared session's pushes"
        );
        // Idempotent: a resumed wipe finds nothing of B left and writes nothing.
        let before = std::fs::read(dir.join("graine_seeds.json")).unwrap();
        let again = forget_account_in_mirror(
            &dir,
            &KEY,
            "acct-b",
            ForgetScope::Everything,
            Unattributed::Keep,
        )
        .unwrap();
        assert_eq!((again.removed, again.unlabelled), (0, 0));
        assert_eq!(
            std::fs::read(dir.join("graine_seeds.json")).unwrap(),
            before
        );
        std::fs::remove_dir_all(&dir).ok();
    }

    /// THE LEGACY DECISION: an entry written before the label is never read as an account's. A
    /// later write labels it AND keeps the mark that it had a writer nobody can name, so that
    /// writer's wipe drops its label and leaves the entry - it may be the other account's.
    #[test]
    fn a_legacy_entry_is_never_taken_as_one_accounts() {
        let dir = mirror_dir("legacy-label");
        // The shape every build before the label wrote.
        let legacy = serde_json::json!({ "chan": { "s-1": { "seed": "c2VlZA==", "createdAt": 1, "firstIndex": 0 } } });
        std::fs::write(dir.join("graine_seeds.json"), legacy.to_string()).unwrap();

        // Nobody's wipe touches it.
        let done = forget_account_in_mirror(
            &dir,
            &KEY,
            "acct-a",
            ForgetScope::Everything,
            Unattributed::Keep,
        )
        .unwrap();
        assert_eq!((done.removed, done.unattributed_kept), (0, 1));
        assert!(mirror(&dir)["chan"].get("s-1").is_some());

        // A's next write of the session labels it and keeps the mark.
        merge_as(&dir, "chan", "s-1", "c2VlZA==", 1, Some("acct-a")).unwrap();
        let entry = mirror(&dir)["chan"]["s-1"].clone();
        assert_eq!(entry["accounts"], serde_json::json!(["acct-a"]));
        assert_eq!(entry["unattributed"], true);

        // A's wipe drops A's label and keeps the entry.
        let done = forget_account_in_mirror(
            &dir,
            &KEY,
            "acct-a",
            ForgetScope::Everything,
            Unattributed::Keep,
        )
        .unwrap();
        assert_eq!((done.removed, done.unlabelled), (0, 1));
        let entry = mirror(&dir)["chan"]["s-1"].clone();
        assert_eq!(entry["accounts"], serde_json::json!([]));
        assert_eq!(entry["seed"], "c2VlZA==");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A malformed channel or session entry names no writer and is left as it is.
    #[test]
    fn the_account_wipe_leaves_malformed_entries() {
        let mut root = serde_json::json!({
            "odd-chan": 7,
            "chan": { "s-odd": "not an entry", "s-1": { "seed": "c2VlZA==", "accounts": ["acct-a"] } },
        });
        let map = root.as_object_mut().unwrap();
        let done =
            forget_account_entries(map, "acct-a", ForgetScope::Everything, Unattributed::Keep);
        assert_eq!(done.removed, 1);
        assert_eq!(map["odd-chan"], 7);
        assert_eq!(map["chan"]["s-odd"], "not an entry");
    }

    /// The retention sweep names sessions, not channels: they sit wherever they sit. Entries of
    /// unknown writer go, as every named session went before the label.
    #[test]
    fn forgets_named_sessions_across_channels_and_drops_empty_ones() {
        let mut root = serde_json::json!({
            "chan-a": { "s-1": seed(1), "s-2": seed(2) },
            "chan-b": { "s-3": seed(3) },
        });
        let map = root.as_object_mut().unwrap();
        let ids: std::collections::HashSet<&str> = ["s-1", "s-3"].into_iter().collect();

        let done = forget_account_entries(
            map,
            "acct-a",
            ForgetScope::Sessions(&ids),
            Unattributed::Drop,
        );

        assert_eq!(done.gone(), 2);
        assert_eq!(done.channels_dropped, 1);
        // chan-b held nothing else, so the entry goes rather than staying as an empty object.
        assert!(!map.contains_key("chan-b"));
        assert_eq!(map["chan-a"].as_object().unwrap().len(), 1);
        assert!(map["chan-a"].get("s-2").is_some());
    }

    #[test]
    fn an_id_naming_nothing_changes_nothing() {
        let mut root = serde_json::json!({ "chan-a": { "s-1": seed(1) } });
        let map = root.as_object_mut().unwrap();
        let ids: std::collections::HashSet<&str> = ["ghost"].into_iter().collect();

        let done = forget_account_entries(
            map,
            "acct-a",
            ForgetScope::Sessions(&ids),
            Unattributed::Drop,
        );

        assert_eq!(done, AccountForgotten::default());
        assert!(map["chan-a"].get("s-1").is_some());
    }

    /// ONE ACCOUNT LEAVING A COMMUNITY, or sweeping a session, takes only its own label: account B
    /// still reads the salon and would never mirror a held session again (`already-held`). An entry
    /// it alone wrote goes, another salon is untouched.
    #[test]
    fn leaving_a_salon_or_sweeping_a_session_keeps_what_another_account_reads() {
        let labelled = |accounts: serde_json::Value| serde_json::json!({ "seed": "c2VlZA==", "createdAt": 1, "accounts": accounts });
        let mut root = serde_json::json!({
            "salon": {
                "s-ab": labelled(serde_json::json!(["acct-a", "acct-b"])),
                "s-a": labelled(serde_json::json!(["acct-a"])),
                "s-old": seed(1),
            },
            "other": { "s-x": labelled(serde_json::json!(["acct-a"])) },
        });
        let map = root.as_object_mut().unwrap();

        let done = forget_account_entries(
            map,
            "acct-a",
            ForgetScope::Channel("salon"),
            Unattributed::Drop,
        );
        assert_eq!(
            (done.removed, done.unlabelled, done.unattributed_dropped),
            (1, 1, 1)
        );
        assert_eq!(
            map["salon"]["s-ab"]["accounts"],
            serde_json::json!(["acct-b"])
        );
        assert!(map["salon"].get("s-a").is_none());
        assert!(
            map["salon"].get("s-old").is_none(),
            "unknown writer: goes, as before the label"
        );
        assert!(
            map["other"].get("s-x").is_some(),
            "another salon is out of scope"
        );

        // B's sweep of the shared session then takes it: B was its last writer.
        let ids: std::collections::HashSet<&str> = ["s-ab"].into_iter().collect();
        let done = forget_account_entries(
            map,
            "acct-b",
            ForgetScope::Sessions(&ids),
            Unattributed::Drop,
        );
        assert_eq!((done.removed, done.channels_dropped), (1, 1));
        assert!(!map.contains_key("salon"));
    }

    /// THE INSTALL'S ONLY ACCOUNT takes its entries of unknown writer with it: nobody else can be
    /// their writer, and no other exit will ever run for a deleted account. Another account's
    /// labelled entry - one an earlier account left - stays.
    #[test]
    fn the_only_accounts_wipe_also_takes_the_entries_of_unknown_writer() {
        let dir = mirror_dir("alone");
        merge(&dir, "chan", "s-old", "c2VlZA==", 1).unwrap();
        merge(&dir, "chan", "s-relabelled", "c2VlZA==", 2).unwrap();
        merge_as(&dir, "chan", "s-relabelled", "c2VlZA==", 2, Some("acct-a")).unwrap();
        merge_as(&dir, "chan", "s-a", "c2VlZA==", 3, Some("acct-a")).unwrap();
        merge_as(&dir, "chan", "s-z", "c2VlZA==", 4, Some("acct-z")).unwrap();

        let done = forget_account_in_mirror(
            &dir,
            &KEY,
            "acct-a",
            ForgetScope::Everything,
            Unattributed::Drop,
        )
        .unwrap();
        assert_eq!(
            (
                done.removed,
                done.unattributed_dropped,
                done.unattributed_kept
            ),
            (1, 2, 0)
        );
        let held = mirror(&dir);
        assert_eq!(held["chan"].as_object().unwrap().len(), 1);
        assert!(held["chan"].get("s-z").is_some());
        std::fs::remove_dir_all(&dir).ok();
    }

    /// PRODUCTION, 2026-11-16 (channel-encryption section 27): a salon session minted while the
    /// iPhone was shut opened from its frame in the extension, the next push read it from the
    /// mirror, and the push 12 s later - the app had just come to the foreground - found no seed.
    /// The extension writes the App Group copy, and the app becoming active copied its OWN file over
    /// it, which had never seen that seed (`sync_seed_mirror_copy`, gone). What remains of the app's
    /// copy since the floor reached `1.7.0` is a DELETE (`remove_former_seed_mirror`, called by
    /// `seed_mirror_home` and `migrate_legacy_files` on iOS): this pins that it takes the app's file
    /// alone - its stale lock with it - and leaves the group's copy byte-identical, the extension's
    /// seeds and its writers' lock included. The iOS call sites are
    /// pinned by `iosMlsMirror.test.ts`.
    #[test]
    fn deleting_the_apps_former_mirror_leaves_the_groups_seeds_whole() {
        let app = mirror_dir("ext-app");
        let group = mirror_dir("ext-group");
        merge_as(&app, "chan", "s-old", "c2VlZA==", 1, Some("acct-a")).unwrap();
        merge_as(&group, "chan", "s-old", "c2VlZA==", 1, Some("acct-a")).unwrap();
        // The extension opens a frame while the app is shut, into the App Group copy.
        merge_as(&group, "chan", "s-new", "bmV3", 2, Some("acct-a")).unwrap();
        let group_mirror = std::fs::read(group.join("graine_seeds.json")).unwrap();
        assert!(app.join("graine_seeds.lock").exists());
        assert!(group.join("graine_seeds.lock").exists());

        assert_eq!(remove_former_seed_mirror(&app, &group), Ok(true));
        // Idempotent - and a second pass finds no stale lock to remove either.
        assert_eq!(remove_former_seed_mirror(&app, &group), Ok(false));

        // The former copy is gone, its lock with it...
        assert!(!app.join("graine_seeds.json").exists());
        assert!(!app.join("graine_seeds.lock").exists());
        // ...and the App Group's copy is untouched to the byte, its writers' lock still in place.
        assert_eq!(
            std::fs::read(group.join("graine_seeds.json")).unwrap(),
            group_mirror
        );
        assert!(group.join("graine_seeds.lock").exists());
        assert_eq!(graine_seed_held(&group, Some(&KEY), "chan", "s-new"), 1);
        assert_eq!(graine_seed_held(&group, Some(&KEY), "chan", "s-old"), 1);
        std::fs::remove_dir_all(&app).ok();
        std::fs::remove_dir_all(&group).ok();
    }

    /// The App Group's mirror is the one mirror: a call that resolves its directory as the "former"
    /// one - the same path, or another spelling of it - deletes nothing there.
    #[test]
    fn the_former_mirror_delete_never_resolves_the_app_groups_directory() {
        let group = mirror_dir("ext-same");
        merge_as(&group, "chan", "s-1", "c2VlZA==", 1, Some("acct-a")).unwrap();
        let before = std::fs::read(group.join("graine_seeds.json")).unwrap();

        assert!(remove_former_seed_mirror(&group, &group).is_err());
        assert!(remove_former_seed_mirror(&group.join("."), &group).is_err());

        assert_eq!(
            std::fs::read(group.join("graine_seeds.json")).unwrap(),
            before
        );
        assert!(group.join("graine_seeds.lock").exists());
        std::fs::remove_dir_all(&group).ok();
    }

    #[test]
    fn keeps_the_newest_and_drops_a_session_with_no_date_first() {
        let mut sessions = serde_json::Map::new();
        for i in 0..GRAINE_MIRROR_SESSIONS_PER_CHANNEL {
            sessions.insert(format!("s-{i}"), seed(1_000 + i as i64));
        }
        // Undated, so it sorts oldest: a malformed entry is the first thing to go, never something
        // that survives a bound it cannot be measured against.
        sessions.insert(
            "s-undated".to_string(),
            serde_json::json!({ "seed": "c2VlZA==" }),
        );

        let dropped = prune_graine_sessions(&mut sessions);

        assert_eq!(dropped, 1);
        assert_eq!(sessions.len(), GRAINE_MIRROR_SESSIONS_PER_CHANNEL);
        assert!(!sessions.contains_key("s-undated"));
    }
}

#[cfg(test)]
mod push_secret_tests {
    use super::{
        confirmed_line, write_confirmed_tokens, write_push_secret, ConfirmedPushTokens,
        EXTENSION_PUSH_SECRET_FILE, FCM_TOKEN_CONFIRMED_FILE, PENDING_PUSH_SECRET_FILE,
        VOIP_TOKEN_CONFIRMED_FILE,
    };

    fn dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("push-secret-{tag}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn read(dir: &std::path::Path, name: &str) -> String {
        std::fs::read_to_string(dir.join(name)).unwrap()
    }

    /// Production 2026-10-12: the extension's copy followed only a lifecycle transition, so after a
    /// registration it held the secret the server had just invalidated. Every rotation must reach
    /// both copies in the same call - the second rotation is the case that used to diverge.
    #[test]
    fn every_rotation_reaches_the_extension_copy_in_the_same_call() {
        let app = dir("app");
        let group = dir("group");

        write_push_secret(&app, Some(&group), "first").unwrap();
        assert_eq!(read(&app, PENDING_PUSH_SECRET_FILE), "first");
        assert_eq!(read(&group, EXTENSION_PUSH_SECRET_FILE), "first");

        write_push_secret(&app, Some(&group), "second").unwrap();
        assert_eq!(read(&app, PENDING_PUSH_SECRET_FILE), "second");
        assert_eq!(read(&group, EXTENSION_PUSH_SECRET_FILE), "second");
        // Temp + rename leaves nothing beside the file the extension reads.
        assert_eq!(std::fs::read_dir(&group).unwrap().count(), 1);
    }

    fn confirmed(voip: Option<&str>) -> ConfirmedPushTokens {
        ConfirmedPushTokens {
            user_id: "u1".into(),
            device_id: "d1".into(),
            fcm: "fcm-token".into(),
            voip: voip.map(str::to_string),
        }
    }

    #[test]
    fn the_confirmation_line_is_user_device_token_on_three_lines() {
        // The native side compares against this exact shape (`CanariTokenConfirmationLine`).
        assert_eq!(confirmed_line("u1", "d1", "t"), "u1\nd1\nt");
    }

    #[test]
    fn a_registration_records_the_tokens_it_sent() {
        let app = dir("confirmed");
        write_confirmed_tokens(&app, &confirmed(Some("voip-token"))).unwrap();
        assert_eq!(read(&app, FCM_TOKEN_CONFIRMED_FILE), "u1\nd1\nfcm-token");
        assert_eq!(read(&app, VOIP_TOKEN_CONFIRMED_FILE), "u1\nd1\nvoip-token");
    }

    #[test]
    fn a_registration_without_a_voip_token_records_no_voip_confirmation() {
        let app = dir("confirmed-no-voip");
        write_confirmed_tokens(&app, &confirmed(None)).unwrap();
        assert!(app.join(FCM_TOKEN_CONFIRMED_FILE).exists());
        assert!(!app.join(VOIP_TOKEN_CONFIRMED_FILE).exists());
    }

    #[test]
    fn without_an_extension_only_the_app_handoff_is_written() {
        let app = dir("android");
        write_push_secret(&app, None, "only").unwrap();
        assert_eq!(read(&app, PENDING_PUSH_SECRET_FILE), "only");
        assert!(!app.join(EXTENSION_PUSH_SECRET_FILE).exists());
    }

    #[test]
    fn an_unwritable_extension_copy_is_an_error_not_a_silent_success() {
        let app = dir("app-err");
        let missing = app.join("no-such-group");
        assert!(write_push_secret(&app, Some(&missing), "s").is_err());
        // The app's own readers still get the secret: their copy is written first.
        assert_eq!(read(&app, PENDING_PUSH_SECRET_FILE), "s");
    }
}

#[cfg(test)]
mod delete_user_push_files_tests {
    use super::{remove_user_push_files, ACCOUNT_PUSH_FILES, PUSH_CONTEXT_FILE};

    fn dir_with(tag: &str, context: Option<&str>) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("canari_del_push_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for f in ACCOUNT_PUSH_FILES {
            std::fs::write(dir.join(f), b"{}\n").unwrap();
        }
        std::fs::write(dir.join("mls.bin"), b"x").unwrap();
        std::fs::write(dir.join("graine_seeds.json"), b"[]").unwrap();
        if let Some(c) = context {
            std::fs::write(dir.join(PUSH_CONTEXT_FILE), c).unwrap();
        }
        dir
    }

    fn untouched(dir: &std::path::Path) -> bool {
        ACCOUNT_PUSH_FILES.iter().all(|f| dir.join(f).exists())
    }

    /// The context names the deleted account: its plaintext files and the context go, the
    /// per-install files stay.
    #[test]
    fn removes_the_files_the_context_proves_are_the_deleted_accounts() {
        let dir = dir_with(
            "own",
            Some(r#"{"userId":"a.b@x.fr","deviceId":"d","pushToken":"t"}"#),
        );
        std::fs::write(
            dir.join("fcm_message_cache.taken.3.ndjson"),
            b"{}
",
        )
        .unwrap();
        assert_eq!(remove_user_push_files(&dir, None, "a.b@x.fr").unwrap(), 7);
        assert!(!dir.join("fcm_message_cache.taken.3.ndjson").exists());
        for f in ACCOUNT_PUSH_FILES {
            assert!(!dir.join(f).exists(), "{f}");
        }
        assert!(!dir.join(PUSH_CONTEXT_FILE).exists());
        assert!(dir.join("mls.bin").exists());
        assert!(dir.join("graine_seeds.json").exists());
        // Idempotent: a resumed wipe finds no context and touches nothing.
        assert_eq!(remove_user_push_files(&dir, None, "a.b@x.fr").unwrap(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Another account signed in since: the files are its own, nothing is touched.
    #[test]
    fn never_touches_files_another_account_owns() {
        let dir = dir_with("other", Some(r#"{"userId":"b","deviceId":"d"}"#));
        assert_eq!(remove_user_push_files(&dir, None, "a").unwrap(), 0);
        assert!(untouched(&dir));
        assert!(dir.join(PUSH_CONTEXT_FILE).exists());
        // A prefix of the owner is another account too.
        assert_eq!(remove_user_push_files(&dir, None, "b_").unwrap(), 0);
        assert!(untouched(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// No context, a malformed one, or one naming nobody: the owner is unknown, nothing goes.
    #[test]
    fn an_unknown_owner_is_never_a_licence_to_delete() {
        for (tag, ctx) in [
            ("none", None),
            ("garbage", Some("not json")),
            ("anon", Some(r#"{"locale":"fr"}"#)),
            ("empty", Some(r#"{"userId":""}"#)),
        ] {
            let dir = dir_with(tag, ctx);
            assert_eq!(remove_user_push_files(&dir, None, "a").unwrap(), 0, "{tag}");
            assert!(untouched(&dir), "{tag}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// What the iOS App Group container holds once the mirror and the extension have run: the
    /// mirrored context and the extension's decrypted cache (the deleted account's), and the
    /// per-install copies the deletion keeps.
    fn extension_container(dir: &std::path::Path, context: &str) -> std::path::PathBuf {
        let group = dir.join("app_group");
        std::fs::create_dir_all(&group).unwrap();
        std::fs::write(group.join(PUSH_CONTEXT_FILE), context).unwrap();
        std::fs::write(group.join(super::FCM_CACHE_FILE), b"{}\n").unwrap();
        // The device-notice ledger the extension claims in, shared by the accounts on the install:
        // a directory per account, and a legacy root marker (`hex(userId:...)`) of each.
        for user in ["a", "b"] {
            let account = super::device_notices_account_dir(&group, user);
            std::fs::create_dir_all(&account).unwrap();
            std::fs::write(account.join("preclaimed"), b"").unwrap();
            let legacy = super::device_notice_legacy_name(&format!("{user}:d|ff"));
            std::fs::write(group.join(super::DEVICE_NOTICES_DIR).join(legacy), b"").unwrap();
        }
        for kept in ["mls.bin", "graine_seeds.json", "push_secret.txt"] {
            std::fs::write(group.join(kept), b"x").unwrap();
        }
        group
    }

    /// The defect: the App Group copy of `push_context.json` (userId, deviceId, the bearer
    /// pushToken) and the extension's decrypted cache outlived the account's deletion, because the
    /// mirror never deletes and the deletion never looked there. Both go now, on the same proof.
    #[test]
    fn removes_the_deleted_accounts_copies_from_the_extensions_container() {
        let ctx = r#"{"userId":"a","deviceId":"d","pushToken":"t"}"#;
        let dir = dir_with("group_own", Some(ctx));
        let group = extension_container(&dir, ctx);
        assert_eq!(remove_user_push_files(&dir, Some(&group), "a").unwrap(), 10);
        assert!(!group.join(PUSH_CONTEXT_FILE).exists());
        assert!(!group.join(super::FCM_CACHE_FILE).exists());
        // Only the deleted account's device notices go; the other account's stay.
        let ledger = group.join(super::DEVICE_NOTICES_DIR);
        assert!(!super::device_notices_account_dir(&group, "a").exists());
        assert!(!ledger
            .join(super::device_notice_legacy_name("a:d|ff"))
            .exists());
        assert!(super::device_notices_account_dir(&group, "b").exists());
        assert!(ledger
            .join(super::device_notice_legacy_name("b:d|ff"))
            .exists());
        for kept in ["mls.bin", "graine_seeds.json", "push_secret.txt"] {
            assert!(group.join(kept).exists(), "{kept}");
        }
        assert!(!dir.join(PUSH_CONTEXT_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The store's quarantine (what a conflict after a downgrade displaced: the seed mirror, the
    /// push cache, the device notices) belongs to the account that was signed in, so its deletion
    /// takes it with the rest - nothing of a removed account stays on the phone.
    #[test]
    fn the_deletion_takes_the_stores_quarantine_too() {
        let ctx = r#"{"userId":"a","deviceId":"d","pushToken":"t"}"#;
        let dir = dir_with("group_quarantine", Some(ctx));
        let group = extension_container(&dir, ctx);
        let quarantine = group.join(crate::backup_exclusion::SUPERSEDED_DIR);
        std::fs::create_dir_all(quarantine.join("device_notices")).unwrap();
        std::fs::write(quarantine.join("graine_seeds.json"), b"v1").unwrap();
        assert_eq!(remove_user_push_files(&dir, Some(&group), "a").unwrap(), 11);
        assert!(!quarantine.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The container is reached on the app's proof only: another owner, or none, leaves it whole.
    #[test]
    fn never_touches_the_extensions_container_without_the_proof() {
        for (tag, ctx) in [
            ("group_other", Some(r#"{"userId":"b","deviceId":"d"}"#)),
            ("group_none", None),
        ] {
            let dir = dir_with(tag, ctx);
            let group = extension_container(&dir, r#"{"userId":"b","deviceId":"d"}"#);
            assert_eq!(
                remove_user_push_files(&dir, Some(&group), "a").unwrap(),
                0,
                "{tag}"
            );
            assert!(group.join(PUSH_CONTEXT_FILE).exists(), "{tag}");
            assert!(group.join(super::FCM_CACHE_FILE).exists(), "{tag}");
            let _ = std::fs::remove_dir_all(&dir);
        }
    }

    /// A copy the container refuses to give up keeps the app's context - the proof the resumed
    /// deletion needs to come back for it.
    #[cfg(unix)]
    #[test]
    fn a_container_copy_that_stays_keeps_the_proof() {
        let ctx = r#"{"userId":"a","deviceId":"d"}"#;
        let dir = dir_with("group_fail", Some(ctx));
        // A FILE where the container should be: every removal under it fails with ENOTDIR,
        // which is not "not found".
        let group = dir.join("not_a_dir");
        std::fs::write(&group, b"x").unwrap();
        assert!(remove_user_push_files(&dir, Some(&group), "a").is_err());
        assert!(dir.join(PUSH_CONTEXT_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// An unreadable names copy is reported, and never keeps the deleted account's context and
    /// outbox on disk: every other file is still removed.
    #[test]
    fn a_names_copy_that_cannot_be_read_does_not_stop_the_rest() {
        let dir = dir_with("names", Some(r#"{"userId":"a","deviceId":"d"}"#));
        // A directory where the file should be: reading it fails with something other than
        // "not found", which is the case a `?` used to turn into an early return.
        std::fs::create_dir_all(dir.join(crate::commands::display_names::DISPLAY_NAMES_FILE))
            .unwrap();
        let err = super::remove_account_push_and_name_files(&dir, None, "a").unwrap_err();
        assert!(err.contains("6 push file(s) removed"), "{err}");
        for f in ACCOUNT_PUSH_FILES {
            assert!(!dir.join(f).exists(), "{f}");
        }
        assert!(!dir.join(PUSH_CONTEXT_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The names copy of the deleted account goes with the rest, in both directories.
    #[test]
    fn removes_the_deleted_accounts_names_copy_too() {
        use crate::commands::display_names::{merge_display_names, DISPLAY_NAMES_FILE};
        let dir = dir_with("names_ok", Some(r#"{"userId":"a","deviceId":"d"}"#));
        let group = dir.join("group");
        let names = std::collections::HashMap::from([("1".repeat(64), "Alice".to_string())]);
        use crate::commands::conversation_nicknames::{
            merge_conversation_nicknames, NicknameChange, CONVERSATION_NICKNAMES_FILE,
        };
        merge_display_names(&dir, "a", &names, &std::collections::HashMap::new(), &[]).unwrap();
        merge_display_names(&group, "a", &names, &std::collections::HashMap::new(), &[]).unwrap();
        let nick = [NicknameChange {
            scope: "g".into(),
            member_id: "1".repeat(64),
            nickname: Some("Lili".into()),
        }];
        merge_conversation_nicknames(&dir, "a", &nick, &[], &[]).unwrap();
        merge_conversation_nicknames(&group, "a", &nick, &[], &[]).unwrap();
        let seen = [crate::commands::seen_posts::SeenPost {
            post_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa".into(),
            published_at: 1.0,
        }];
        crate::commands::seen_posts::replace_seen_posts(&dir, "a", &seen).unwrap();
        crate::commands::seen_posts::replace_seen_posts(&group, "a", &seen).unwrap();
        assert_eq!(
            super::remove_account_push_and_name_files(&dir, Some(&group), "a").unwrap(),
            6
        );
        assert!(!dir
            .join(crate::commands::seen_posts::SEEN_POSTS_FILE)
            .exists());
        assert!(!group
            .join(crate::commands::seen_posts::SEEN_POSTS_FILE)
            .exists());
        assert!(!dir.join(DISPLAY_NAMES_FILE).exists());
        assert!(!group.join(DISPLAY_NAMES_FILE).exists());
        assert!(!dir.join(CONVERSATION_NICKNAMES_FILE).exists());
        assert!(!group.join(CONVERSATION_NICKNAMES_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The salon names copy (sealed community state, E2c) goes with a deleted account's, and a copy of
    /// another account stays.
    #[test]
    fn removes_the_deleted_accounts_channel_names_copy_too() {
        use crate::commands::channel_names::{
            replace_channel_names, SalonNames, CHANNEL_NAMES_FILE,
        };
        let set = std::collections::BTreeMap::from([(
            "s1".to_string(),
            SalonNames {
                workspace: "W".into(),
                name: "n".into(),
            },
        )]);
        let key: crate::native_cache::CacheKey = [3u8; 32];
        let dir = dir_with("chan_names", Some(r#"{"userId":"a","deviceId":"d"}"#));
        replace_channel_names(&dir, "a", &key, &set).unwrap();
        super::remove_account_push_and_name_files(&dir, None, "a").unwrap();
        assert!(!dir.join(CHANNEL_NAMES_FILE).exists());
        let other = dir_with("chan_names_other", Some(r#"{"userId":"a","deviceId":"d"}"#));
        replace_channel_names(&other, "b", &key, &set).unwrap();
        super::remove_account_push_and_name_files(&other, None, "a").unwrap();
        assert!(other.join(CHANNEL_NAMES_FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&other);
    }

    /// An id outside the allowlist is refused before anything is read.
    #[test]
    fn refuses_an_id_outside_the_allowlist() {
        let dir = dir_with("bad", Some(r#"{"userId":"../x"}"#));
        assert!(remove_user_push_files(&dir, None, "../x").is_err());
        assert!(untouched(&dir));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod fcm_cache_take_tests {
    use super::{
        ack_fcm_cache_in, fcm_cache_waiting, take_fcm_cache_in, FcmCacheTake, FCM_CACHE_FILE,
    };
    use crate::native_cache::{seal_line, CacheKey, Purpose};

    const KEY: CacheKey = [5u8; 32];

    fn dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("fcm-take-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&d).ok();
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn ids(take: &FcmCacheTake) -> Vec<String> {
        take.entries
            .iter()
            .map(|e| e["messageId"].as_str().unwrap().to_string())
            .collect()
    }

    /// A line as this build's native writers append it: sealed.
    fn push(d: &std::path::Path, id: &str) {
        let line = seal_line(
            &KEY,
            Purpose::PushCache,
            &format!("{{\"messageId\":\"{id}\"}}"),
        );
        std::fs::write(d.join(FCM_CACHE_FILE), format!("{line}\n")).unwrap();
    }

    /// THE UPGRADE: lines an older build wrote in the clear are still taken beside sealed ones,
    /// and the ack deletes the file - which is their migration.
    #[test]
    fn plaintext_lines_of_an_older_build_are_taken_beside_sealed_ones() {
        let d = dir("mixed");
        let sealed = seal_line(&KEY, Purpose::PushCache, "{\"messageId\":\"new\"}");
        std::fs::write(
            d.join(FCM_CACHE_FILE),
            format!("{{\"messageId\":\"old\"}}\n{sealed}\n"),
        )
        .unwrap();
        let take = take_fcm_cache_in(&d, Some(&KEY));
        assert_eq!(ids(&take), vec!["old", "new"]);
        assert_eq!(ack_fcm_cache_in(&d, &take.files), 1);
        assert_eq!(files_in(&d), 0);
        std::fs::remove_dir_all(&d).ok();
    }

    /// At rest a cached message's text is not in the file.
    #[test]
    fn a_sealed_line_carries_no_text() {
        let d = dir("text");
        let line = seal_line(
            &KEY,
            Purpose::PushCache,
            "{\"messageId\":\"a\",\"content\":\"bonjour\"}",
        );
        std::fs::write(d.join(FCM_CACHE_FILE), format!("{line}\n")).unwrap();
        let raw = std::fs::read_to_string(d.join(FCM_CACHE_FILE)).unwrap();
        assert!(!raw.contains("bonjour") && !raw.contains("messageId"));
        let take = take_fcm_cache_in(&d, Some(&KEY));
        assert_eq!(take.entries[0]["content"], "bonjour");
        std::fs::remove_dir_all(&d).ok();
    }

    /// With no key, a file holding a sealed line is NOT handed over - so never acknowledged and
    /// deleted unread - and a later take with the key gets it.
    #[test]
    fn a_take_with_no_key_keeps_a_sealed_file_for_a_take_that_can_read_it() {
        let d = dir("nokey");
        push(&d, "a");
        let blind = take_fcm_cache_in(&d, None);
        assert!(blind.entries.is_empty() && blind.files.is_empty());
        assert_eq!(ids(&take_fcm_cache_in(&d, Some(&KEY))), vec!["a"]);
        std::fs::remove_dir_all(&d).ok();
    }

    /// A sealed line another key wrote is dropped - this install will never open it - and costs
    /// only itself.
    #[test]
    fn a_line_this_key_does_not_open_costs_only_itself() {
        let d = dir("foreign");
        let foreign = seal_line(&[6u8; 32], Purpose::PushCache, "{\"messageId\":\"x\"}");
        let mine = seal_line(&KEY, Purpose::PushCache, "{\"messageId\":\"a\"}");
        std::fs::write(d.join(FCM_CACHE_FILE), format!("{foreign}\n{mine}\n")).unwrap();
        let take = take_fcm_cache_in(&d, Some(&KEY));
        assert_eq!(ids(&take), vec!["a"]);
        assert_eq!(take.files.len(), 1);
        std::fs::remove_dir_all(&d).ok();
    }

    fn files_in(d: &std::path::Path) -> usize {
        std::fs::read_dir(d).unwrap().count()
    }

    /// THE KEY IS READ ONLY FOR SOMETHING TO OPEN (1.8.4-alpha.7: an empty take read the keystore
    /// every 5 s). Waiting: the live cache, or a taken file never acknowledged - nothing else.
    #[test]
    fn only_a_live_cache_or_an_unacknowledged_take_is_waiting() {
        let d = dir("waiting");
        assert!(!fcm_cache_waiting(&d), "an empty directory");
        std::fs::write(d.join("read_watermarks.ndjson"), "{}\n").unwrap();
        assert!(
            !fcm_cache_waiting(&d),
            "another hand-off is not the push cache"
        );
        push(&d, "a");
        assert!(fcm_cache_waiting(&d), "the live cache");
        let take = take_fcm_cache_in(&d, Some(&KEY));
        assert!(
            fcm_cache_waiting(&d),
            "taken, not acknowledged: handed over again"
        );
        ack_fcm_cache_in(&d, &take.files);
        assert!(!fcm_cache_waiting(&d), "acknowledged");
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn the_take_reads_the_key_only_behind_the_waiting_gate() {
        let source = include_str!("push.rs");
        let take = &source[source.find("async fn take_fcm_cache(").unwrap()..];
        let gate = take.find("fcm_cache_waiting(&dir)").expect("the gate");
        let read = take.find("app_cache_key(&app)").expect("the key read");
        assert!(
            gate < read,
            "the presence is checked before the keystore is read"
        );
    }

    /// The defect: the cache was deleted before the frontend persisted it, so a process death in
    /// between lost it. A take that is never acknowledged must be handed over again.
    #[test]
    fn an_unacknowledged_take_is_handed_over_again() {
        let d = dir("replay");
        push(&d, "a");
        assert_eq!(ids(&take_fcm_cache_in(&d, Some(&KEY))), vec!["a"]);
        // The process dies here, with no ack. A push arrives before the next boot.
        push(&d, "b");
        let second = take_fcm_cache_in(&d, Some(&KEY));
        assert_eq!(ids(&second), vec!["a", "b"]);
        assert!(!d.join(FCM_CACHE_FILE).exists());
        assert_eq!(ack_fcm_cache_in(&d, &second.files), 2);
        assert_eq!(files_in(&d), 0);
        assert!(take_fcm_cache_in(&d, Some(&KEY)).entries.is_empty());
        std::fs::remove_dir_all(&d).ok();
    }

    /// A native write that lands in a taken file AFTER it was read makes it larger than the size
    /// handed over: the ack keeps it, and the next take hands the late line over.
    #[test]
    fn a_line_written_after_the_read_is_never_deleted_unread() {
        let d = dir("late");
        push(&d, "a");
        let take = take_fcm_cache_in(&d, Some(&KEY));
        let taken = d.join(&take.files[0].name);
        let mut body = std::fs::read_to_string(&taken).unwrap();
        body.push_str("{\"messageId\":\"late\"}\n");
        std::fs::write(&taken, body).unwrap();
        assert_eq!(ack_fcm_cache_in(&d, &take.files), 0);
        assert_eq!(ids(&take_fcm_cache_in(&d, Some(&KEY))), vec!["a", "late"]);
        std::fs::remove_dir_all(&d).ok();
    }

    /// An ack deletes only the taken files it names, and nothing that is not a taken file.
    #[test]
    fn an_ack_deletes_only_the_taken_files_it_names() {
        let d = dir("names");
        push(&d, "a");
        let first = take_fcm_cache_in(&d, Some(&KEY));
        push(&d, "b");
        // The live file was taken by a second take nobody has acknowledged yet.
        std::fs::rename(
            d.join(FCM_CACHE_FILE),
            d.join("fcm_message_cache.taken.9.ndjson"),
        )
        .unwrap();
        assert_eq!(ack_fcm_cache_in(&d, &first.files), 1);
        assert!(d.join("fcm_message_cache.taken.9.ndjson").exists());
        let forged = vec![super::FcmTakenFile {
            name: "mls.bin".to_string(),
            bytes: 1,
        }];
        std::fs::write(d.join("mls.bin"), b"x").unwrap();
        assert_eq!(ack_fcm_cache_in(&d, &forged), 0);
        assert!(d.join("mls.bin").exists());
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn nothing_to_take_is_empty() {
        let d = dir("empty");
        let t = take_fcm_cache_in(&d, Some(&KEY));
        assert!(t.entries.is_empty());
        assert!(t.files.is_empty());
        std::fs::remove_dir_all(&d).ok();
    }

    /// A line that will not parse costs only itself, as it did before.
    #[test]
    fn an_unparsable_line_costs_only_itself() {
        let d = dir("garbage");
        std::fs::write(
            d.join(FCM_CACHE_FILE),
            "not json\n\n{\"messageId\":\"a\"}\n",
        )
        .unwrap();
        assert_eq!(ids(&take_fcm_cache_in(&d, Some(&KEY))), vec!["a"]);
        std::fs::remove_dir_all(&d).ok();
    }
}

#[cfg(test)]
mod push_context_lock_tests {
    use super::{
        remove_user_push_files_proved, write_session_push_context, PUSH_CONTEXT_FILE,
        PUSH_CONTEXT_LOCK,
    };

    fn owner(dir: &std::path::Path) -> Option<String> {
        let bytes = std::fs::read(dir.join(PUSH_CONTEXT_FILE)).ok()?;
        let v: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        v.get("userId")?.as_str().map(str::to_string)
    }

    /// A new sign-in storing its context inside the deletion's window - after the proof, before
    /// the removals - is held until the deletion is done, and its context survives it.
    #[test]
    fn a_sign_in_during_the_deletion_keeps_its_push_context() {
        let dir = std::env::temp_dir().join(format!("canari_push_ctx_lock_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        write_session_push_context(&dir, "deleted", "d1", "https://x", "t1", None).unwrap();

        let mut sign_in = None;
        let removed = remove_user_push_files_proved(&dir, None, "deleted", || {
            // The proof and the removals are one critical section.
            assert!(PUSH_CONTEXT_LOCK.try_lock().is_err());
            let d = dir.clone();
            sign_in = Some(std::thread::spawn(move || {
                write_session_push_context(&d, "new", "d2", "https://x", "t2", None)
            }));
        })
        .unwrap();
        sign_in.unwrap().join().unwrap().unwrap();

        assert_eq!(
            removed, 1,
            "only the deleted account's context was there to remove"
        );
        assert_eq!(owner(&dir).as_deref(), Some("new"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod push_context_copy_tests {
    use super::{sync_push_context_copy, write_push_context_file_then, PUSH_CONTEXT_FILE};

    fn scratch(tag: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let root =
            std::env::temp_dir().join(format!("canari_push_ctx_copy_{tag}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (app, group) = (root.join("app"), root.join("group"));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(&group).unwrap();
        (app, group)
    }

    /// Every edit is followed into the extension's directory, with the bytes the edit wrote.
    #[test]
    fn an_edit_is_followed_into_the_extension_copy() {
        let (app, group) = scratch("follow");
        write_push_context_file_then(&app, r#"{"userId":"b"}"#, |dir| {
            sync_push_context_copy(dir, &group).unwrap()
        })
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(group.join(PUSH_CONTEXT_FILE)).unwrap(),
            r#"{"userId":"b"}"#
        );
        assert!(!group.join(format!("{PUSH_CONTEXT_FILE}.tmp")).exists());
    }

    /// A write that failed is not followed: the copy never runs ahead of the app's file.
    #[test]
    fn a_failed_edit_is_not_followed() {
        let (app, _) = scratch("fail");
        let mut followed = false;
        let refused = write_push_context_file_then(&app.join("missing"), "{}", |_| followed = true);
        assert!(refused.is_err());
        assert!(!followed);
    }

    /// The app holding no context leaves the extension none either - never the previous account's.
    #[test]
    fn no_context_in_the_app_removes_the_extension_copy() {
        let (app, group) = scratch("remove");
        std::fs::write(group.join(PUSH_CONTEXT_FILE), r#"{"userId":"a"}"#).unwrap();
        sync_push_context_copy(&app, &group).unwrap();
        assert!(!group.join(PUSH_CONTEXT_FILE).exists());
        // ...and an absent copy is nothing to remove.
        sync_push_context_copy(&app, &group).unwrap();
    }
}
