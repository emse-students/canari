//! The device half of "a sign-out ends this device's push registration".
//!
//! WHAT IT GUARANTEES. After any sign-out the device stops being a push destination for the account
//! that left, whether or not the server could be told: the OS push token is deleted (Android
//! `FirebaseMessaging.deleteToken`, iOS `-[FIRMessaging deleteTokenWithCompletion:]`), the push
//! secret that authenticates the background paths is erased, and `push_context.json` keeps only
//! what describes the DEVICE (`userId`, `deviceId`, `locale`) - so every native background reader
//! (`MlsContextLoader.loadPushContext`, `CanariLoadPushContext`, the extension's loader), which
//! requires a `baseUrl`, finds no session to decrypt, fetch or re-register for. The server half is
//! core-service's, at `/api/auth/logout` and at every revocation (`docs/wiki/sessions.md`).
//!
//! TWO MARKS, BECAUSE THEY ANSWER TWO QUESTIONS WITH TWO LIFETIMES:
//!
//! - [`SIGNED_OUT_FILE`] - "does an account own this device's pushes?". Written at the sign-out,
//!   removed by the next registration the server ANSWERS (`write_push_secret`). While it exists a
//!   push that still arrives is dropped by the native handlers, never shown.
//! - [`DELETION_OWED_FILE`] - "has the OS token been deleted since the sign-out?". Written at the
//!   sign-out, removed by the native side once the deletion succeeded. An offline sign-out leaves it,
//!   and the deletion is completed at the next launch / foreground (`MainActivity`, the boot
//!   receiver, `CanariSyncFcmTokenIfApnsReady`) and by `startPushService` BEFORE it registers.
//!
//! Durable files, not a timer: whether the deletion is owed is a fact on disk, read by every path
//! that could otherwise re-register the old token. The native side owns the deletion itself and
//! removes the owed mark; this file writes the marks and strips the account's push files.

#[cfg(any(target_os = "android", target_os = "ios"))]
use tauri::Manager;

use crate::commands::push::{
    push_context_guard, EXTENSION_PUSH_SECRET_FILE, PENDING_PUSH_SECRET_FILE, PUSH_CONTEXT_FILE,
};

/// Present while no account owns this device's pushes. Name shared with `PushRegistrationEnd.kt`
/// and `canari_push.mm` - change all three together.
pub(crate) const SIGNED_OUT_FILE: &str = "push_signed_out";

/// Present while the OS push token of the account that left has not been deleted. Name shared with
/// `PushRegistrationEnd.kt` and `canari_push.mm` - change all three together.
pub(crate) const DELETION_OWED_FILE: &str = "push_token_deletion_owed";

/// "Has the system been told to forget what the notifications handed it since the sign-out?" - the
/// iPhone's donated communication-notification interactions, Android's `chat_<group>` shortcuts:
/// names and faces of the account that left (review of #3938). Written at the sign-out with the two
/// marks above, BEFORE the context is stripped, and settled by the page once
/// `clear_conversation_shortcuts` answered; while it says `owed` the erase is asked again at the next
/// launch and before the next session's context is stored. So an app swiped away during the
/// sign-out's FCM step, or a crash between the strip and the erase, still owes it on disk.
///
/// The file holds `owed <n>` or `done <n>`, `n` a count that only ever grows: a settle names the
/// `n` it read before erasing, so an erase begun for one sign-out never settles a later one.
pub(crate) const NOTIFICATION_ERASE_OWED_FILE: &str = "notification_shortcuts_erase_owed";

/// The token the native side mirrors for `get_fcm_token`; the registration that ended named it.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
const FCM_TOKEN_FILE: &str = "fcm_token.txt";

/// The iOS PushKit (VoIP) token `CanariPersistVoipToken` writes and `get_voip_token` reads; the
/// registration that ended named it, so the next one must not send it before PushKit hands a fresh
/// one (`didUpdatePushCredentials` runs at every launch).
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
const VOIP_TOKEN_FILE: &str = "voip_token.txt";

/// The keys of `push_context.json` that describe the DEVICE and outlive a sign-out - an ALLOWLIST,
/// so a key added to the context later is dropped at sign-out until somebody decides it is not the
/// session's. `userId` + `deviceId` are the identity mirror `load_push_context` restores (see
/// `store_device_identity`), `locale` is the language the user chose. `baseUrl` and the bearer
/// `pushToken` belong to the session that ended.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
const DEVICE_CONTEXT_KEYS: [&str; 3] = ["userId", "deviceId", "locale"];

/// The stems of `backup_exclusion::OURS_STEMS` a sign-out removes by name, besides the push secret
/// (its own files above): `Removed` in the table, held equal by a test that walks the whole table.
/// Every entry the stem covers goes (`<stem>` and `<stem>.<anything>`), the `.lock` mutex excepted:
/// it holds no data and is what serialises the removal against a writer.
#[cfg_attr(
    not(any(target_os = "android", target_os = "ios", test)),
    allow(dead_code)
)]
const REMOVED_STEMS: [&str; 3] = ["group_names", "channel_names", "seen_posts"];

/// The prefixes of `backup_exclusion::OURS_PREFIXES` a sign-out removes: the decrypted copy of an
/// encrypted group picture (`sealedgroup_<id>.jpg`, Android `filesDir`), the account's own picture in
/// clear. The public
/// icon caches (`avatar_`, `assologo_`) are kept. Held equal to the table by the test that walks it.
#[cfg_attr(
    not(any(target_os = "android", target_os = "ios", test)),
    allow(dead_code)
)]
const REMOVED_PREFIXES: [&str; 1] = ["sealedgroup_"];

/// Removes from `dir` every entry a [`REMOVED_STEMS`] stem or a [`REMOVED_PREFIXES`] prefix covers.
#[cfg_attr(
    not(any(target_os = "android", target_os = "ios", test)),
    allow(dead_code)
)]
fn remove_declared_removed_names(dir: &std::path::Path, removed: &mut usize, failures: &mut usize) {
    log::debug!("[PushEnd] removing the names a sign-out removes");
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) => {
            log::error!("[PushEnd] a directory was not listed: {:?}", e.kind());
            *failures += 1;
            return;
        }
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let covered = REMOVED_STEMS.iter().any(|s| {
            name == *s
                || name
                    .strip_prefix(s)
                    .is_some_and(|rest| rest.starts_with('.'))
        }) || REMOVED_PREFIXES.iter().any(|p| name.starts_with(p));
        if covered && !name.ends_with(".lock") {
            crate::commands::storage::remove_entry(&entry.path(), removed, failures);
        }
    }
}

/// Android only: the decrypted group pictures are written by Kotlin into `Context.filesDir`, which is
/// `<data dir>/files` - NOT the data directory Tauri calls `app_data_dir()` (`Context.dataDir`,
/// `MlsContextLoader.tauriDataDir`). The removal above never reaches them, so this one does.
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
fn remove_declared_removed_names_in_files_dir(
    data_dir: &std::path::Path,
    removed: &mut usize,
    failures: &mut usize,
) {
    let files_dir = data_dir.join("files");
    if !files_dir.is_dir() {
        log::debug!(
            "[PushEnd] no files directory under the data directory, nothing to strip there"
        );
        return;
    }
    log::debug!("[PushEnd] stripping the Android files directory");
    remove_declared_removed_names(&files_dir, removed, failures);
}

/// Writes both marks and strips this account's push material from `data_dir` (and from
/// `extension_dir`, the iOS App Group container, `None` elsewhere).
///
/// Every step is attempted whatever an earlier one did - a mark that could not be written must not
/// keep the bearer token on disk - and the first error is returned once all of them ran.
///
/// Only the tests call this form - the sign-out runs [`end_push_registration_files_then`] - so it is
/// compiled for them alone; the old `allow(dead_code)` named the desktop and left a warning on Android.
#[cfg(test)]
pub(crate) fn end_push_registration_files(
    data_dir: &std::path::Path,
    extension_dir: Option<&std::path::Path>,
) -> Result<(), String> {
    end_push_registration_files_then(data_dir, extension_dir, || {}).1
}

/// [`end_push_registration_files`], with `after_strip` run once the context has been stripped and
/// [`PUSH_CONTEXT_LOCK`](crate::commands::push::push_context_guard) released: the window a sign-in
/// can land in, which a test fills with one. Also answers the ERASE TICKET: the count this sign-out
/// wrote into [`NOTIFICATION_ERASE_OWED_FILE`], `None` when that write failed - the page's erase
/// carries it, and only a ticket proves which mark a later "nothing owed" is about.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
fn end_push_registration_files_then(
    data_dir: &std::path::Path,
    extension_dir: Option<&std::path::Path>,
    after_strip: impl FnOnce(),
) -> (Option<u64>, Result<(), String>) {
    log::info!("[PushEnd] ending this device's push registration");
    let mut first_error: Option<String> = None;
    let mut note = |what: &str, e: String| {
        log::error!("[PushEnd] {what}: {e}");
        first_error.get_or_insert(format!("{what}: {e}"));
    };

    if let Err(e) = std::fs::create_dir_all(data_dir) {
        note("data directory not created", e.to_string());
    }
    for mark in [SIGNED_OUT_FILE, DELETION_OWED_FILE] {
        if let Err(e) = std::fs::write(data_dir.join(mark), b"1") {
            note(&format!("{mark} not written"), e.to_string());
        }
    }
    let erase_ticket = match mark_notification_erase_owed(data_dir) {
        Ok(ticket) => Some(ticket),
        Err(e) => {
            note(&format!("{NOTIFICATION_ERASE_OWED_FILE} not written"), e);
            None
        }
    };
    if let Err(e) = keep_device_context_only(data_dir, extension_dir) {
        note("push context not stripped", e);
    }
    after_strip();
    let mut removed = 0usize;
    let mut failures = 0usize;
    for name in [PENDING_PUSH_SECRET_FILE, FCM_TOKEN_FILE, VOIP_TOKEN_FILE] {
        crate::commands::storage::remove_entry(&data_dir.join(name), &mut removed, &mut failures);
    }
    // The record of the posts this device displayed is the leaving account's (it names its owner): the
    // WebView's erase can be lost with an app swiped away mid sign-out, so Rust's own sign-out ends it
    // too, in the data directory and in the App Group the extension reads.
    for dir in std::iter::once(data_dir).chain(extension_dir) {
        crate::commands::storage::remove_entry(
            &dir.join(crate::commands::seen_posts::SEEN_POSTS_FILE),
            &mut removed,
            &mut failures,
        );
    }
    // The sealed group and salon names (`group_names.json`, `channel_names.json`: owner tagged, the
    // native push title is composed from them) are the leaving account's too: removed HERE, by
    // Rust, whatever the WebView managed before it was killed, and without knowing the account (a
    // sign-out names none). The WebView's `forget_*_names` is the same removal, account-checked,
    // that runs first when it can. Under `group_names`' own lock, so a name learned from a push
    // cannot recreate the file just after it went.
    for dir in std::iter::once(data_dir).chain(extension_dir) {
        let _lock = match crate::commands::group_names::lock_names(dir) {
            Ok(lock) => Some(lock),
            Err(e) => {
                log::error!(
                    "[PushEnd] the group names lock was not taken, removing without it: {e}"
                );
                None
            }
        };
        remove_declared_removed_names(dir, &mut removed, &mut failures);
    }
    #[cfg(target_os = "android")]
    remove_declared_removed_names_in_files_dir(data_dir, &mut removed, &mut failures);
    if let Some(dir) = extension_dir {
        // The extension's secret. NOT its context: the strip above made that copy the stripped
        // file, inside the context lock - removing it here, after the lock, deleted the copy of a
        // sign-in landing in between (review of #3075).
        crate::commands::storage::remove_entry(
            &dir.join(EXTENSION_PUSH_SECRET_FILE),
            &mut removed,
            &mut failures,
        );
        // What a conflict after a downgrade displaced (the store's quarantine): the account that
        // signed out held it, and nothing of a signed-out account stays on the phone.
        #[cfg(any(target_os = "ios", test))]
        crate::commands::storage::remove_superseded(dir, &mut removed, &mut failures);
    }
    if failures > 0 {
        note(
            "push files not removed",
            format!("{failures} file(s) could not be removed"),
        );
    }
    log::info!("[PushEnd] {removed} push file(s) removed, {failures} failed");
    let result = match first_error {
        Some(e) => Err(e),
        None => Ok(()),
    };
    (erase_ticket, result)
}

/// Rewrites `push_context.json` with [`DEVICE_CONTEXT_KEYS`] only, under the context lock. An absent
/// file is nothing to strip; an unreadable one is removed, since nothing proves which keys it holds.
///
/// The extension's copy in `extension_dir` (the iOS App Group, `None` elsewhere) follows in the SAME
/// hold of the lock - the stripped context, or no copy - so no step after the lock touches it, and a
/// sign-in storing its context once the lock is released keeps its copy. The stripped copy carries
/// no `baseUrl`, which every background reader requires: the extension finds no session in it.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
fn keep_device_context_only(
    data_dir: &std::path::Path,
    extension_dir: Option<&std::path::Path>,
) -> Result<(), String> {
    let path = data_dir.join(PUSH_CONTEXT_FILE);
    let _guard = push_context_guard();
    let follow = |dir: &std::path::Path| {
        if let Some(group) = extension_dir {
            if let Err(e) = crate::commands::push::sync_push_context_copy(dir, group) {
                log::error!(
                    "[PushEnd] the extension's push context does not follow the strip: {e}"
                );
            }
        }
    };
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::debug!("[PushEnd] no {PUSH_CONTEXT_FILE} - nothing to strip");
            follow(data_dir);
            return Ok(());
        }
        Err(e) => return Err(format!("{PUSH_CONTEXT_FILE} unreadable: {e}")),
    };
    let Ok(serde_json::Value::Object(ctx)) = serde_json::from_slice::<serde_json::Value>(&bytes)
    else {
        log::error!("[PushEnd] {PUSH_CONTEXT_FILE} is not a JSON object - removed whole");
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
        follow(data_dir);
        return Ok(());
    };
    let kept: serde_json::Map<String, serde_json::Value> = ctx
        .into_iter()
        .filter(|(k, _)| DEVICE_CONTEXT_KEYS.contains(&k.as_str()))
        .collect();
    crate::commands::push::write_push_context_file_then(
        data_dir,
        &serde_json::Value::Object(kept).to_string(),
        follow,
    )
}

/// What [`NOTIFICATION_ERASE_OWED_FILE`] says: `Some((owed, n))`, or `None` when absent. An
/// unreadable or malformed file reads as owed with `n` 0 - nothing proves the erase was done.
fn read_notification_erase(data_dir: &std::path::Path) -> Option<(bool, u64)> {
    let text = match std::fs::read_to_string(data_dir.join(NOTIFICATION_ERASE_OWED_FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
        Err(e) => {
            log::error!(
                "[PushEnd] {NOTIFICATION_ERASE_OWED_FILE} unreadable - the erase stays owed: {e}"
            );
            return Some((true, 0));
        }
    };
    let parsed = text.trim().split_once(' ').and_then(|(state, n)| {
        let n = n.parse::<u64>().ok()?;
        match state {
            "owed" => Some((true, n)),
            "done" => Some((false, n)),
            _ => None,
        }
    });
    if parsed.is_none() {
        log::error!("[PushEnd] {NOTIFICATION_ERASE_OWED_FILE} malformed - the erase stays owed");
    }
    Some(parsed.unwrap_or((true, 0)))
}

/// Writes `owed <n+1>` into [`NOTIFICATION_ERASE_OWED_FILE`], `n` the count it held (0 if none),
/// and answers `n+1`, the sign-out's erase ticket.
fn mark_notification_erase_owed(data_dir: &std::path::Path) -> Result<u64, String> {
    let next = read_notification_erase(data_dir).map_or(0, |(_, n)| n) + 1;
    std::fs::write(
        data_dir.join(NOTIFICATION_ERASE_OWED_FILE),
        format!("owed {next}"),
    )
    .map_err(|e| e.to_string())?;
    Ok(next)
}

/// The count of the erase owed, or `None` when none is.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
fn notification_erase_owed_in(data_dir: &std::path::Path) -> Option<u64> {
    match read_notification_erase(data_dir) {
        Some((true, n)) => Some(n),
        _ => None,
    }
}

/// Settles the erase owed as `n`, and answers whether it did: a file now owing another `n` (a later
/// sign-out) is left owed.
#[cfg_attr(not(any(target_os = "android", target_os = "ios")), allow(dead_code))]
fn settle_notification_erase_in(data_dir: &std::path::Path, n: u64) -> Result<bool, String> {
    if read_notification_erase(data_dir) != Some((true, n)) {
        return Ok(false);
    }
    std::fs::write(
        data_dir.join(NOTIFICATION_ERASE_OWED_FILE),
        format!("done {n}"),
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

/// Whether a sign-out still owes the erase of what the notifications handed the system, as the
/// count the settle must name (`None`: nothing owed). Read by the page at launch, before a session's
/// context is stored, and by the sign-out's own erase. `None` off the phone platforms.
#[tauri::command]
pub(crate) fn notification_shortcuts_erase_owed(app: tauri::AppHandle) -> Option<u64> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        match app.path().app_data_dir() {
            Ok(dir) => notification_erase_owed_in(&dir),
            Err(e) => {
                log::error!("[PushEnd] app_data_dir() failed - the owed erase is not known: {e}");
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

/// Settles the erase [`notification_shortcuts_erase_owed`] answered `owed` for, once
/// `clear_conversation_shortcuts` answered. `false` (logged) when a later sign-out owes another.
#[tauri::command]
pub(crate) fn settle_notification_shortcuts_erase(
    app: tauri::AppHandle,
    owed: u64,
) -> Result<bool, String> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let settled = settle_notification_erase_in(&dir, owed)?;
        let seq = owed;
        if settled {
            log::info!("[PushEnd] the notifications' erase {seq} is done");
        } else {
            log::info!("[PushEnd] erase {seq} done, but a later sign-out owes another - left owed");
        }
        Ok(settled)
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = (app, owed);
        Ok(false)
    }
}

/// Removes [`SIGNED_OUT_FILE`]: the server has just answered a registration, so this device is a
/// push destination again. Called by `write_push_secret`, the one place that answer lands.
pub(crate) fn clear_signed_out_mark(data_dir: &std::path::Path) -> Result<(), String> {
    match std::fs::remove_file(data_dir.join(SIGNED_OUT_FILE)) {
        Ok(()) => {
            log::info!("[PushEnd] a registration was answered - this device receives pushes again");
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => {
            log::error!("[PushEnd] {SIGNED_OUT_FILE} not removed - pushes stay dropped: {e}");
            Err(format!("{SIGNED_OUT_FILE} not removed: {e}"))
        }
    }
}

/// The sign-out causes the client names (`SignOutCause` in `signOutCause.ts`, the SAME closed list -
/// `signOutCause.callSites.test.ts` compares the two), as the `'static` label the log prints.
///
/// What reaches the log is always one of these literals: the command takes a `String` so that a
/// label this build does not know never fails the deregistration, and such a label prints as
/// `unknown` - never the caller's text, so the native log carries nothing a caller supplied.
pub(crate) fn sign_out_cause_label(cause: &str) -> &'static str {
    match cause {
        "chosen" => "chosen",
        "pin-gate" => "pin-gate",
        "platform-gate" => "platform-gate",
        "account-suspended" => "account-suspended",
        "identity-split" => "identity-split",
        "account-deleted" => "account-deleted",
        "session-expired" => "session-expired",
        "device-revoked" => "device-revoked",
        "visitor-ended" => "visitor-ended",
        "account-deleted-in-another-tab" => "account-deleted-in-another-tab",
        _ => "unknown",
    }
}

/// What [`end_push_registration`] answers the page.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PushRegistrationEnd {
    /// Whether the token deletion COMPLETED. `false` is not an error: the deletion is owed
    /// ([`DELETION_OWED_FILE`] stays) and completes before anything registers again.
    deleted: bool,
    /// The count this sign-out wrote into [`NOTIFICATION_ERASE_OWED_FILE`] - `None` when that write
    /// failed, and then the page's erase never skips (see `eraseNotificationShortcuts`).
    erase_ticket: Option<u64>,
    /// The first file step that failed, already logged; the native deletion was still attempted.
    files_error: Option<String>,
}

/// Ends this device's push registration at a sign-out: [`end_push_registration_files`], then the
/// native deletion of the OS token and of the platform-held push secret.
///
/// Answers a [`PushRegistrationEnd`]: a failed file step is in it rather than an `Err`, so the erase
/// ticket written before that failure still reaches the page. `Err` only when the app's data
/// directory is not known. Off the phone platforms: deleted, no ticket, no error.
///
/// `cause` is WHO DECIDED the sign-out (`SignOutCause` in `signOutCause.ts`: the PIN gate's button,
/// the navbar, a revoked device...), logged first: a store build forwards no WebView console to
/// logcat, so this line is the only sign-out line a phone's log carries, and until 2026-11-15 it
/// could not tell a button somebody tapped from a session the server ended. A label for the log,
/// never read to decide anything - and a `String`, so a label this build does not know still ends
/// the registration rather than failing the command.
#[tauri::command]
pub(crate) async fn end_push_registration(
    app: tauri::AppHandle,
    cause: String,
) -> Result<PushRegistrationEnd, String> {
    log::info!(
        "[PushEnd] sign-out decided by: {}",
        sign_out_cause_label(&cause)
    );
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        #[cfg(target_os = "ios")]
        let files = {
            let group = crate::app_group::app_group_dir();
            if let Err(e) = &group {
                log::error!(
                    "[PushEnd] no App Group container - the extension's copies were not reached: {e}"
                );
            }
            end_push_registration_files_then(&data_dir, group.as_deref().ok(), || {})
        };
        #[cfg(target_os = "android")]
        let files = end_push_registration_files_then(&data_dir, None, || {});
        let (erase_ticket, files) = files;
        let deleted = run_native(NativeStep::EndForSignOut).await;
        Ok(PushRegistrationEnd {
            deleted,
            erase_ticket,
            files_error: files.err(),
        })
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        log::debug!("[PushEnd] no push registration on this platform");
        Ok(PushRegistrationEnd {
            deleted: true,
            erase_ticket: None,
            files_error: None,
        })
    }
}

/// Completes a token deletion a sign-out left owed, and answers whether none is owed any more.
/// `startPushService` calls it before registering, so the token of the account that left is never
/// the one registered for the next. Always `true` off the phone platforms.
#[tauri::command]
pub(crate) async fn complete_owed_push_token_deletion(app: tauri::AppHandle) -> bool {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    {
        match app.path().app_data_dir() {
            Ok(dir) if !dir.join(DELETION_OWED_FILE).exists() => return true,
            Ok(_) => {}
            Err(e) => {
                log::error!(
                    "[PushEnd] app_data_dir() failed - the owed deletion is not known: {e}"
                );
                return false;
            }
        }
        log::info!("[PushEnd] a token deletion is owed - completing it before any registration");
        run_native(NativeStep::CompleteOwed).await
    }
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        let _ = app;
        true
    }
}

/// Which native entry point [`run_native`] calls.
#[cfg(any(target_os = "android", target_os = "ios"))]
#[derive(Clone, Copy, Debug)]
enum NativeStep {
    /// Erase the platform-held push secret, then [`NativeStep::CompleteOwed`].
    EndForSignOut,
    /// Delete the OS push token if [`DELETION_OWED_FILE`] says it is owed.
    CompleteOwed,
}

/// Runs `step` on a blocking thread - the deletion waits on the network, which neither the main
/// thread nor an async worker may do - and answers whether the token deletion completed.
#[cfg(any(target_os = "android", target_os = "ios"))]
async fn run_native(step: NativeStep) -> bool {
    match tauri::async_runtime::spawn_blocking(move || native_step(step)).await {
        Ok(done) => done,
        Err(e) => {
            log::error!("[PushEnd] {step:?} did not run - the token deletion stays owed: {e}");
            false
        }
    }
}

/// Android: a static upcall into `fr.emse.canari.PushRegistrationEnd`, through the app's
/// class loader (see `find_app_class`).
#[cfg(target_os = "android")]
fn native_step(step: NativeStep) -> bool {
    let method = match step {
        NativeStep::EndForSignOut => "endForSignOutFromRust",
        NativeStep::CompleteOwed => "completeOwedDeletionFromRust",
    };
    let Some(vm) = crate::android_java_vm() else {
        log::error!("[PushEnd] no JavaVM cached - {method} not called, the deletion stays owed");
        return false;
    };
    let mut env = match vm.attach_current_thread() {
        Ok(env) => env,
        Err(e) => {
            log::error!("[PushEnd] attach_current_thread failed: {e} - the deletion stays owed");
            return false;
        }
    };
    let Some(class) = crate::find_app_class(&mut env, "fr.emse.canari.PushRegistrationEnd") else {
        log::error!("[PushEnd] PushRegistrationEnd not loadable - the deletion stays owed");
        return false;
    };
    match env
        .call_static_method(&class, method, "()Z", &[])
        .and_then(|v| v.z())
    {
        Ok(done) => {
            log::info!("[PushEnd] {method}: token deletion {}", completed(done));
            done
        }
        Err(e) => {
            log::error!("[PushEnd] {method} failed: {e} - the deletion stays owed");
            false
        }
    }
}

/// iOS: a class message to `CanariPushRegistrationEnd` (`canari_push.mm`), through the Objective-C
/// runtime rather than a symbol: `libapp.a` is linked into the notification extension too, which
/// does not carry that class (see `app_group.rs`).
#[cfg(target_os = "ios")]
fn native_step(step: NativeStep) -> bool {
    use objc2::msg_send;
    use objc2::runtime::AnyClass;

    objc2::rc::autoreleasepool(|_| {
        let Some(class) = AnyClass::get(c"CanariPushRegistrationEnd") else {
            log::error!(
                "[PushEnd] CanariPushRegistrationEnd is not loaded - the deletion stays owed"
            );
            return false;
        };
        // SAFETY: both selectors are class methods declared `+ (BOOL)` in canari_push.mm, taking
        // no argument; they block on the FCM completion and must not run on the main thread,
        // which `run_native`'s blocking thread is not.
        let done: bool = unsafe {
            match step {
                NativeStep::EndForSignOut => msg_send![class, endForSignOut],
                NativeStep::CompleteOwed => msg_send![class, completeOwedDeletion],
            }
        };
        log::info!("[PushEnd] {step:?}: token deletion {}", completed(done));
        done
    })
}

/// The log word for a native step's answer.
#[cfg(any(target_os = "android", target_os = "ios"))]
fn completed(done: bool) -> &'static str {
    if done {
        "completed"
    } else {
        "still OWED"
    }
}

#[cfg(test)]
mod tests {
    use super::{
        clear_signed_out_mark, end_push_registration_files, end_push_registration_files_then,
        notification_erase_owed_in, remove_declared_removed_names_in_files_dir,
        settle_notification_erase_in, sign_out_cause_label, DELETION_OWED_FILE, FCM_TOKEN_FILE,
        NOTIFICATION_ERASE_OWED_FILE, REMOVED_PREFIXES, REMOVED_STEMS, SIGNED_OUT_FILE,
        VOIP_TOKEN_FILE,
    };

    /// A known cause prints as itself; anything else prints `unknown`, never the caller's text.
    #[test]
    fn a_sign_out_cause_prints_only_a_label_of_the_closed_list() {
        assert_eq!(sign_out_cause_label("pin-gate"), "pin-gate");
        assert_eq!(sign_out_cause_label("session-expired"), "session-expired");
        assert_eq!(sign_out_cause_label("alice@example.org"), "unknown");
        assert_eq!(sign_out_cause_label(""), "unknown");
    }
    use crate::commands::push::{
        EXTENSION_PUSH_SECRET_FILE, PENDING_PUSH_SECRET_FILE, PUSH_CONTEXT_FILE,
    };

    fn dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("push-end-{tag}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn context(dir: &std::path::Path) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(dir.join(PUSH_CONTEXT_FILE)).unwrap()).unwrap()
    }

    /// The whole sign-out on disk: both marks, the session's keys gone from the context while the
    /// device's stay, the secret hand-off and the token mirror removed, the extension's secret
    /// removed and its context the stripped one - no session left in it.
    #[test]
    fn a_sign_out_keeps_the_device_and_drops_the_session() {
        let app = dir("app");
        let group = dir("group");
        std::fs::write(
            app.join(PUSH_CONTEXT_FILE),
            r#"{"userId":"u-1","deviceId":"d-1","locale":"en","baseUrl":"https://x","pushToken":"bearer","later":"?"}"#,
        )
        .unwrap();
        std::fs::write(app.join(PENDING_PUSH_SECRET_FILE), "secret").unwrap();
        std::fs::write(app.join(FCM_TOKEN_FILE), "token").unwrap();
        std::fs::write(app.join(VOIP_TOKEN_FILE), "voip").unwrap();
        std::fs::write(group.join(EXTENSION_PUSH_SECRET_FILE), "secret").unwrap();
        std::fs::write(group.join(PUSH_CONTEXT_FILE), "{}").unwrap();
        // The record of the displayed posts is the leaving account's, wherever a reader opens it.
        let seen = crate::commands::seen_posts::SEEN_POSTS_FILE;
        std::fs::write(app.join(seen), "{}").unwrap();
        std::fs::write(group.join(seen), "{}").unwrap();

        // And the sealed salon names, the scratch file of a write cut short included.
        let names = crate::commands::channel_names::CHANNEL_NAMES_FILE;
        let names_tmp = crate::commands::channel_names::CHANNEL_NAMES_TMP_FILE;
        for d in [&app, &group] {
            std::fs::write(d.join(names), "{}").unwrap();
            std::fs::write(d.join(names_tmp), "{}").unwrap();
        }

        end_push_registration_files(&app, Some(&group)).unwrap();
        assert!(!app.join(seen).exists());
        assert!(!group.join(seen).exists());
        for d in [&app, &group] {
            assert!(
                !d.join(names).exists(),
                "channel_names.json outlived the sign-out"
            );
            assert!(!d.join(names_tmp).exists());
        }

        assert!(app.join(SIGNED_OUT_FILE).exists());
        assert!(app.join(DELETION_OWED_FILE).exists());
        assert_eq!(
            context(&app),
            serde_json::json!({"userId":"u-1","deviceId":"d-1","locale":"en"})
        );
        assert!(!app.join(PENDING_PUSH_SECRET_FILE).exists());
        assert!(!app.join(FCM_TOKEN_FILE).exists());
        assert!(!app.join(VOIP_TOKEN_FILE).exists());
        assert!(!group.join(EXTENSION_PUSH_SECRET_FILE).exists());
        assert_eq!(context(&group), context(&app));
    }

    /// THE TABLE IS WHAT A SIGN-OUT DOES, ENTRY BY ENTRY AND VARIANT BY VARIANT: every stem and
    /// prefix of `backup_exclusion::OURS_STEMS` / `OURS_PREFIXES` gets one file per name it covers
    /// (`.json`, `.json.tmp`, `.bin`, `.bin.tmp`, `.ndjson`, `.1.ndjson`, `.lock`) in both
    /// directories, and after a sign-out each is gone exactly when the table says `Removed`. A `Kept`
    /// that is really removed, or the reverse, fails here. The one exception is a `.lock` file of a
    /// removed stem: the mutex the removal runs under, which holds no data. The push secret is the
    /// group directory's single `push_secret.txt`.
    #[test]
    fn the_declared_sign_out_fate_of_every_name_is_what_happens() {
        use crate::backup_exclusion::{AtSignOut, OURS_PREFIXES, OURS_STEMS};
        const VARIANTS: [&str; 7] = [
            ".json",
            ".json.tmp",
            ".bin",
            ".bin.tmp",
            ".ndjson",
            ".1.ndjson",
            ".lock",
        ];
        let app = dir("table-app");
        let group = dir("table-group");
        // (file name, kept after a sign-out, only in the group directory)
        let mut files: Vec<(String, bool, bool)> = Vec::new();
        for (stem, _, at) in OURS_STEMS.iter() {
            if *stem == "push_secret" {
                files.push((
                    EXTENSION_PUSH_SECRET_FILE.to_string(),
                    *at == AtSignOut::Kept,
                    true,
                ));
                continue;
            }
            for v in VARIANTS {
                // The context's scratch name is the strip's own: the atomic rewrite renames over it,
                // so it never outlives the strip whatever the declaration says.
                if *stem == "push_context" && v == ".json.tmp" {
                    continue;
                }
                let kept = *at == AtSignOut::Kept || v == ".lock";
                files.push((format!("{stem}{v}"), kept, false));
            }
        }
        for (p, _, at) in OURS_PREFIXES.iter() {
            files.push((format!("{p}x.jpg"), *at == AtSignOut::Kept, false));
        }
        for d in [&app, &group] {
            for (name, _, group_only) in &files {
                if !group_only {
                    std::fs::write(d.join(name), "{}").unwrap();
                }
            }
        }
        std::fs::write(group.join(EXTENSION_PUSH_SECRET_FILE), "{}").unwrap();
        end_push_registration_files(&app, Some(&group)).unwrap();
        for (name, kept, group_only) in &files {
            let dirs: Vec<&std::path::PathBuf> = if *group_only {
                vec![&group]
            } else {
                vec![&app, &group]
            };
            for d in dirs {
                assert_eq!(
                    d.join(name).exists(),
                    *kept,
                    "{name}: the table and the sign-out disagree"
                );
            }
        }
        // The stems this module removes by name ARE the table's `Removed` ones.
        let mut declared: Vec<&str> = OURS_STEMS
            .iter()
            .filter(|(s, _, at)| *at == AtSignOut::Removed && *s != "push_secret")
            .map(|(s, _, _)| *s)
            .collect();
        declared.sort_unstable();
        let mut coded = REMOVED_STEMS.to_vec();
        coded.sort_unstable();
        assert_eq!(declared, coded);
        // And the prefixes it removes ARE the table's `Removed` ones: a decrypted group picture
        // never survives a sign-out, an icon cache always does.
        let declared_prefixes: Vec<&str> = OURS_PREFIXES
            .iter()
            .filter(|(_, _, at)| *at == AtSignOut::Removed)
            .map(|(p, _, _)| *p)
            .collect();
        assert_eq!(declared_prefixes, REMOVED_PREFIXES.to_vec());
    }

    /// The decrypted group pictures live in `<data dir>/files` on Android (Kotlin's `filesDir`): the
    /// sign-out strips THAT directory too, and only the account's pictures in clear - the public icon
    /// caches stay.
    #[test]
    fn a_sign_out_strips_the_decrypted_group_pictures_of_the_android_files_dir() {
        let data = dir("files-dir");
        let files = data.join("files");
        std::fs::create_dir_all(&files).unwrap();
        std::fs::write(files.join("sealedgroup_abc.jpg"), b"x").unwrap();
        std::fs::write(files.join("avatar_u1.jpg"), b"x").unwrap();
        let (mut removed, mut failures) = (0usize, 0usize);
        remove_declared_removed_names_in_files_dir(&data, &mut removed, &mut failures);
        assert_eq!((removed, failures), (1, 0));
        assert!(!files.join("sealedgroup_abc.jpg").exists());
        assert!(files.join("avatar_u1.jpg").exists());
        // No files directory (desktop, a fresh install) is nothing to do, not a failure.
        let bare = dir("files-dir-bare");
        remove_declared_removed_names_in_files_dir(&bare, &mut removed, &mut failures);
        assert_eq!(failures, 0);
    }

    /// A sign-in landing once the strip has released the context lock keeps the extension's copy
    /// of its context: nothing after the strip touches that copy. Failed while the sign-out removed
    /// the copy after the lock (review of #3075).
    #[test]
    fn a_context_stored_after_the_strip_keeps_its_extension_copy() {
        let app = dir("signin-after-strip");
        let group = dir("signin-after-strip-group");
        std::fs::write(
            app.join(PUSH_CONTEXT_FILE),
            r#"{"userId":"u-1","deviceId":"d-1","baseUrl":"https://x","pushToken":"old"}"#,
        )
        .unwrap();
        let fresh = r#"{"userId":"u-2","deviceId":"d-1","baseUrl":"https://x","pushToken":"new"}"#;
        end_push_registration_files_then(&app, Some(&group), || {
            // The sign-in's own edit: the one writer, its copy following it.
            let _guard = crate::commands::push::push_context_guard();
            crate::commands::push::write_push_context_file_then(&app, fresh, |d| {
                crate::commands::push::sync_push_context_copy(d, &group).unwrap()
            })
            .unwrap();
        })
        .1
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(group.join(PUSH_CONTEXT_FILE)).unwrap(),
            fresh
        );
        assert_eq!(
            std::fs::read_to_string(app.join(PUSH_CONTEXT_FILE)).unwrap(),
            fresh
        );
    }

    /// A context removed whole by the strip leaves the extension no copy either.
    #[test]
    fn an_unparsable_context_takes_the_extension_copy_with_it() {
        let app = dir("garbage-group");
        let group = dir("garbage-group-ext");
        std::fs::write(app.join(PUSH_CONTEXT_FILE), "not json").unwrap();
        std::fs::write(group.join(PUSH_CONTEXT_FILE), r#"{"userId":"u-1"}"#).unwrap();
        end_push_registration_files(&app, Some(&group)).unwrap();
        assert!(!group.join(PUSH_CONTEXT_FILE).exists());
    }

    /// A sign-out with nothing registered (never signed in, or signed out twice) still writes the
    /// marks and is not an error.
    #[test]
    fn a_sign_out_with_no_push_files_still_marks_the_device() {
        let app = dir("empty");
        end_push_registration_files(&app, None).unwrap();
        end_push_registration_files(&app, None).unwrap();
        assert!(app.join(SIGNED_OUT_FILE).exists());
        assert!(app.join(DELETION_OWED_FILE).exists());
        assert!(!app.join(PUSH_CONTEXT_FILE).exists());
    }

    /// The sign-out takes the store's quarantine (what a conflict after a downgrade displaced) with
    /// the rest of the account's App Group files: nothing of a signed-out account stays.
    #[test]
    fn a_sign_out_removes_the_stores_quarantine() {
        let app = dir("quarantine");
        let group = dir("quarantine-group");
        let quarantine = group.join(crate::backup_exclusion::SUPERSEDED_DIR);
        std::fs::create_dir_all(&quarantine).unwrap();
        std::fs::write(quarantine.join("fcm_message_cache.ndjson"), b"{}").unwrap();
        end_push_registration_files(&app, Some(&group)).unwrap();
        assert!(!quarantine.exists());
        // Nothing to remove is not an error.
        end_push_registration_files(&app, Some(&group)).unwrap();
    }

    /// A context that is not an object proves nothing about which keys it holds, so it goes.
    #[test]
    fn an_unparsable_context_is_removed_rather_than_kept() {
        let app = dir("garbage");
        std::fs::write(app.join(PUSH_CONTEXT_FILE), "not json").unwrap();
        end_push_registration_files(&app, None).unwrap();
        assert!(!app.join(PUSH_CONTEXT_FILE).exists());
    }

    /// A failed step does not stop the others: a mark that cannot be written (its path is a
    /// directory) is reported, and the other mark, the stripped context and the removed secret
    /// hand-off are all still done.
    #[test]
    fn a_failed_step_is_reported_after_every_other_step_ran() {
        let app = dir("partial");
        let group = dir("partial-group");
        std::fs::write(app.join(PENDING_PUSH_SECRET_FILE), "secret").unwrap();
        std::fs::write(
            app.join(PUSH_CONTEXT_FILE),
            r#"{"userId":"u-1","deviceId":"d-1","pushToken":"bearer"}"#,
        )
        .unwrap();
        std::fs::write(group.join(EXTENSION_PUSH_SECRET_FILE), "secret").unwrap();
        std::fs::create_dir_all(app.join(SIGNED_OUT_FILE).join("blocked")).unwrap();

        assert!(end_push_registration_files(&app, Some(&group)).is_err());
        assert!(app.join(DELETION_OWED_FILE).exists());
        assert_eq!(
            context(&app),
            serde_json::json!({"userId":"u-1","deviceId":"d-1"})
        );
        assert!(!app.join(PENDING_PUSH_SECRET_FILE).exists());
        assert!(!group.join(EXTENSION_PUSH_SECRET_FILE).exists());
    }

    /// The registration answer lifts the signed-out mark and leaves the owed deletion alone - the
    /// two answer different questions.
    #[test]
    fn a_registration_answer_clears_only_the_signed_out_mark() {
        let app = dir("register");
        end_push_registration_files(&app, None).unwrap();
        clear_signed_out_mark(&app).unwrap();
        clear_signed_out_mark(&app).unwrap();
        assert!(!app.join(SIGNED_OUT_FILE).exists());
        assert!(app.join(DELETION_OWED_FILE).exists());
    }

    /// Through the real writer: a new secret is what lifts the mark.
    #[test]
    fn storing_a_new_push_secret_lifts_the_signed_out_mark() {
        let app = dir("secret");
        end_push_registration_files(&app, None).unwrap();
        crate::commands::push::write_push_secret(&app, None, "fresh").unwrap();
        assert!(!app.join(SIGNED_OUT_FILE).exists());
    }

    /// The mark is lifted LAST: a secret whose extension copy could not be written (the copy's path
    /// is a directory here) leaves the device signed out, so the next registration retries it.
    #[test]
    fn a_secret_not_written_everywhere_keeps_the_signed_out_mark() {
        let app = dir("secret-partial");
        let group = dir("secret-partial-group");
        end_push_registration_files(&app, Some(&group)).unwrap();
        std::fs::create_dir_all(group.join(EXTENSION_PUSH_SECRET_FILE).join("blocked")).unwrap();
        assert!(crate::commands::push::write_push_secret(&app, Some(&group), "fresh").is_err());
        assert!(app.join(SIGNED_OUT_FILE).exists());
    }

    /// The sign-out owes the notifications' erase, each sign-out under a count of its own; a settle
    /// names its count, so an erase begun for one sign-out never settles the next one's (review of
    /// #3938).
    #[test]
    fn the_notifications_erase_is_owed_until_settled_by_its_own_sign_out() {
        let app = dir("erase-owed");
        assert_eq!(notification_erase_owed_in(&app), None);
        end_push_registration_files(&app, None).unwrap();
        assert_eq!(notification_erase_owed_in(&app), Some(1));
        // A second sign-out before the first erase settled: the stale settle leaves it owed.
        end_push_registration_files(&app, None).unwrap();
        assert_eq!(notification_erase_owed_in(&app), Some(2));
        assert!(!settle_notification_erase_in(&app, 1).unwrap());
        assert_eq!(notification_erase_owed_in(&app), Some(2));
        assert!(settle_notification_erase_in(&app, 2).unwrap());
        assert_eq!(notification_erase_owed_in(&app), None);
        // The count survives the settle: the next sign-out owes 3, never a count already settled.
        end_push_registration_files(&app, None).unwrap();
        assert_eq!(notification_erase_owed_in(&app), Some(3));
        assert!(!settle_notification_erase_in(&app, 2).unwrap());
    }

    /// The mark is written before the strip: no instant sees the context stripped with no erase
    /// owed, so a crash between the strip and the erase still owes it.
    #[test]
    fn the_notifications_erase_is_owed_before_the_context_is_stripped() {
        let app = dir("erase-before-strip");
        std::fs::write(
            app.join(PUSH_CONTEXT_FILE),
            r#"{"userId":"u-1","deviceId":"d-1","baseUrl":"https://x"}"#,
        )
        .unwrap();
        let mut owed_at_strip = None;
        let (ticket, files) = end_push_registration_files_then(&app, None, || {
            owed_at_strip = notification_erase_owed_in(&app);
        });
        files.unwrap();
        assert_eq!(owed_at_strip, Some(1));
        // The ticket is the count written: what the page's erase carries.
        assert_eq!(ticket, Some(1));
    }

    /// A mark that could not be written gives NO ticket - and the page's erase then never skips.
    #[test]
    fn a_mark_not_written_gives_no_erase_ticket() {
        let app = dir("erase-no-ticket");
        std::fs::create_dir_all(app.join(NOTIFICATION_ERASE_OWED_FILE).join("blocked")).unwrap();
        let (ticket, files) = end_push_registration_files_then(&app, None, || {});
        assert_eq!(ticket, None);
        assert!(files.is_err());
    }

    /// Nothing proves an unreadable mark was settled: it reads as owed.
    #[test]
    fn a_malformed_erase_mark_reads_as_owed() {
        let app = dir("erase-malformed");
        std::fs::write(app.join(NOTIFICATION_ERASE_OWED_FILE), "?").unwrap();
        assert_eq!(notification_erase_owed_in(&app), Some(0));
    }
}
