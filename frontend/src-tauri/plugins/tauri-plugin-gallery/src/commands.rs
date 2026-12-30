use std::io::Write;
use std::path::PathBuf;

use base64::Engine;
use tauri::{command, AppHandle, Manager, Runtime};

#[cfg(mobile)]
use crate::GalleryExt;

/// What `save_video` answers: `saved`, or `denied` when the member refused gallery access.
#[derive(serde::Serialize)]
pub struct SaveVideoAnswer {
    pub status: String,
}

/// The prefix every staged file carries in the app cache, so the start-up sweep finds them and
/// nothing else (`sweep_staged`).
const STAGED_PREFIX: &str = "gallery-";

/// The cache directory a file waits in while another app reads it from the share sheet. Its name is
/// also the app's FileProvider path (`res/xml/file_paths.xml`), which exposes this directory alone.
const SHARE_OUT_DIR: &str = "share_out";

/// The file, in the app cache root and OUTSIDE `share_out/` (so no FileProvider path reaches it),
/// that records the token of the ONE share Canari is making. Android's share intake
/// (`IncomingShare.kt`, `SHARE_OUT_TOKEN_FILE`) takes a file of Canari's own provider back only when
/// its path carries this exact token, and consumes it: an app that never received the file cannot
/// name it, and a token is taken once.
const SHARE_OUT_TOKEN_FILE: &str = "share_out.token";

/// A fresh share token: 16 random bytes, lowercase hex (32 characters) - one path segment, never
/// guessable, and the shape `ShareRules.isShareOutToken` accepts on the Kotlin side.
fn new_share_token() -> std::io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(std::io::Error::other)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Where a share's file goes: `share_out/<token>/<name>`, and the token file recording it, written
/// to a `.tmp` and renamed into place so the intake never reads half of one.
fn place_share_out(cache: &std::path::Path, token: &str, name: &str) -> std::io::Result<PathBuf> {
    let dir = cache.join(SHARE_OUT_DIR).join(token);
    std::fs::create_dir_all(&dir)?;
    let tmp = cache.join(format!("{SHARE_OUT_TOKEN_FILE}.tmp"));
    std::fs::write(&tmp, token)?;
    std::fs::rename(&tmp, cache.join(SHARE_OUT_TOKEN_FILE))?;
    Ok(dir.join(name))
}

/// A staging session id is the frontend's `crypto.randomUUID()`: a plain token, never a path.
fn valid_session(session: &str) -> bool {
    (1..=64).contains(&session.len())
        && session
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The file a session stages into: a reel saved to the gallery, a file shared out, or a document
/// written through its provider. `.mp4` until `save_video` renames it to the extension of the name it is given, because iOS Photos reads the container
/// off the extension of the URL it is given; the other two never read the staged file's name.
fn staged_path<R: Runtime>(app: &AppHandle<R>, session: &str) -> crate::Result<PathBuf> {
    if !valid_session(session) {
        return Err(crate::Error::BadSession);
    }
    let dir = app.path().app_cache_dir()?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(format!("{STAGED_PREFIX}{session}.mp4")))
}

/// Whether the launch sweep (`sweep_staged`) empties `share_out/` and its token.
///
/// NOT ON ANDROID, where it would race the intake: a cold start BY a share intent (the OS killed
/// Canari while the receiving app held the URI, and that app shares it back) runs this plugin setup
/// on tao's `main` thread, spawned from `super.onCreate` and unordered against
/// `MainActivity.onCreate`'s capture thread - so the sweep could delete the token, or the file,
/// before `IncomingShare` claims it, and the member would see the take-back refused. There the
/// launch sweep is `IncomingShare.sweepSharedOutOnce`'s, at the process's first `onResume` (after
/// both share doors, `onCreate` and `onNewIntent`), which keeps `share_out/` when a capture began. iOS's intake is a separate
/// extension process that copies before the app starts, so its launch sweep stays here.
const SWEEP_SHARE_OUT_AT_LAUNCH: bool = !cfg!(target_os = "android");

/// Removes every staged file left in the app cache, and (except on Android, see
/// `SWEEP_SHARE_OUT_AT_LAUNCH`) the last file shared out. Called once at start-up, when no save or
/// share can be in flight, so neither leaves a decrypted file behind for longer than one launch.
pub(crate) fn sweep_staged<R: Runtime>(app: &AppHandle<R>) {
    let Ok(dir) = app.path().app_cache_dir() else {
        log::warn!("[gallery] sweep: the app cache directory is unknown");
        return;
    };
    sweep_cache(&dir, SWEEP_SHARE_OUT_AT_LAUNCH);
}

/// `sweep_staged` on the cache root `dir`: the interrupted saves always, `share_out/` and its token
/// only when `share_out` is set.
fn sweep_cache(dir: &std::path::Path, share_out: bool) {
    if share_out {
        empty_share_out(dir);
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        // No cache directory yet: nothing was ever staged.
        log::debug!("[gallery] sweep: no cache directory");
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name.to_string_lossy().starts_with(STAGED_PREFIX) {
            continue;
        }
        match std::fs::remove_file(entry.path()) {
            Ok(()) => {
                log::warn!("[gallery] sweep: removed a save interrupted by a restart: {name:?}")
            }
            Err(e) => log::warn!("[gallery] sweep: {name:?} was not removed: {e}"),
        }
    }
}

/// Appends one base64 chunk of the video to the session's staged file.
///
/// WHY CHUNKS, AND WHY BASE64: on Android every IPC call travels through `postMessage` as JSON -
/// Tauri never uses its custom-protocol transport there, the WebView cannot read a request body - so
/// a raw `Uint8Array` would arrive as a JSON array of numbers, several times the video's size in one
/// string. A chunk of base64 is a third larger than its bytes and bounded.
///
/// `offset` is where the chunk starts. `0` creates (or truncates) the file; any other value must
/// equal the bytes already staged, or the call is refused (`OutOfOrder`) rather than writing a
/// video with a hole or a duplicate in it.
#[command]
pub(crate) async fn append_video_chunk<R: Runtime>(
    app: AppHandle<R>,
    session: String,
    offset: u64,
    data: String,
) -> crate::Result<u64> {
    let path = staged_path(&app, &session)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.as_bytes())
        .map_err(|_| crate::Error::BadChunk)?;
    let mut file = if offset == 0 {
        log::debug!("[gallery] stage {session}: start");
        std::fs::File::create(&path)?
    } else {
        let staged = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        if staged != offset {
            log::error!("[gallery] stage {session}: chunk at {offset}, {staged} bytes staged");
            return Err(crate::Error::OutOfOrder { offset, staged });
        }
        std::fs::OpenOptions::new().append(true).open(&path)?
    };
    file.write_all(&bytes)?;
    Ok(offset + bytes.len() as u64)
}

/// Hands the session's staged file to the phone's gallery under `name`, then removes it.
///
/// The bytes go through a FILE because both platforms import one (`MediaStore` copies a stream,
/// `PHAssetCreationRequest` reads a URL). The copy is removed whatever the outcome: a decrypted reel
/// must not outlive its save.
#[command]
pub(crate) async fn save_video<R: Runtime>(
    app: AppHandle<R>,
    session: String,
    name: String,
    mime: Option<String>,
) -> crate::Result<SaveVideoAnswer> {
    if !valid_name(&name) {
        return Err(crate::Error::BadName);
    }
    // A reel is an MP4 and a client older than feed videos names no type; a type that is not a
    // plain `type/subtype` is refused, never forwarded.
    let mime = mime.unwrap_or_else(|| "video/mp4".to_string());
    if !valid_mime(&mime) {
        return Err(crate::Error::BadName);
    }
    let staged = staged_path(&app, &session)?;
    let path = match renamed_to_extension_of(&staged, &name) {
        Ok(path) => path,
        Err(e) => {
            remove_staged(&staged);
            return Err(e.into());
        }
    };
    log::debug!("[gallery] save_video {session} as {name} ({mime})");
    #[cfg(mobile)]
    let outcome = app
        .gallery()
        .save_video(path.to_string_lossy().into_owned(), name, mime)
        .map(|o| SaveVideoAnswer { status: o.status });
    #[cfg(not(mobile))]
    let outcome = {
        let _ = (name, mime);
        Err(crate::Error::Unsupported)
    };
    remove_staged(&path);
    outcome
}

/// The staged file under the extension of `name` (`.mov`, `.webm`...): iOS Photos reads the
/// container off the extension of the URL it is given, so an MOV must not wait under `.mp4`. The
/// extension is a short alphanumeric token or the file keeps its own.
fn renamed_to_extension_of(staged: &std::path::Path, name: &str) -> std::io::Result<PathBuf> {
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| (1..=5).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric()));
    let Some(ext) = ext else {
        return Ok(staged.to_path_buf());
    };
    let target = staged.with_extension(ext.to_ascii_lowercase());
    if target != staged {
        std::fs::rename(staged, &target)?;
    }
    Ok(target)
}

/// Removes a session's staged file - the frontend's answer to a save that failed before
/// `save_video` was reached.
#[command]
pub(crate) async fn discard_video<R: Runtime>(
    app: AppHandle<R>,
    session: String,
) -> crate::Result<()> {
    log::debug!("[gallery] discard_video {session}");
    remove_staged(&staged_path(&app, &session)?);
    Ok(())
}

/// A file name the page chose, used as the last segment of a cache path: never a path itself.
fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 200 && !name.contains(['/', '\\']) && !name.contains("..")
}

/// A name handed to the Downloads writer. Rust never builds a path from it (the staged copy is
/// addressed by session), and Kotlin's `DownloadFile.safeName` reduces it to a last path segment,
/// drops reserved characters and leading dots, and caps its length, so a user's `v1..2.pdf` or a long
/// accented name must pass here: only what Kotlin cannot repair is refused - empty, NUL, absurdly long.
fn valid_download_name(name: &str) -> bool {
    !name.trim().is_empty() && !name.contains('\0') && name.len() <= 1024
}

/// A plain `type/subtype`, as the receiving app is told: nothing that could carry parameters or
/// anything else into the intent.
fn valid_mime(mime: &str) -> bool {
    let Some((kind, sub)) = mime.split_once('/') else {
        return false;
    };
    let token = |t: &str| {
        !t.is_empty()
            && t.len() <= 64
            && t.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
    };
    token(kind) && token(sub)
}

/// Deletes whatever the last share left in `share_out/` (each share's `<token>/` directory) and the
/// token recording it, under the app cache root `cache`. A file shared out cannot be deleted when the
/// sheet closes - the receiving app may still be reading it, on its own schedule - so it stays until
/// Canari's own intake takes it back (which deletes it), the next share, the next sign-out or the
/// next launch, and nothing else ever accumulates there. The names are NOT logged: they are the
/// member's attachment names.
fn empty_share_out(cache: &std::path::Path) {
    // The token, and the `.tmp` a share interrupted before its rename may have left.
    for file in [
        SHARE_OUT_TOKEN_FILE.to_string(),
        format!("{SHARE_OUT_TOKEN_FILE}.tmp"),
    ] {
        match std::fs::remove_file(cache.join(&file)) {
            Ok(()) => log::debug!("[gallery] share_out: a share token file was removed"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => log::warn!("[gallery] share_out: a share token file was not removed: {e}"),
        }
    }
    let Ok(entries) = std::fs::read_dir(cache.join(SHARE_OUT_DIR)) else {
        log::debug!("[gallery] share_out: nothing to empty");
        return;
    };
    let (mut removed, mut kept) = (0u32, 0u32);
    for entry in entries.flatten() {
        let path = entry.path();
        let gone = if path.is_dir() {
            std::fs::remove_dir_all(&path)
        } else {
            std::fs::remove_file(&path)
        };
        match gone {
            Ok(()) => removed += 1,
            Err(e) => {
                kept += 1;
                log::warn!("[gallery] share_out: an entry was not removed: {e}");
            }
        }
    }
    log::debug!("[gallery] share_out: {removed} removed, {kept} left");
}

/// Empties `share_out/` at sign-out: the decrypted file the last share left must not outlive the
/// session it was decrypted in. The next share and the next launch empty it too.
#[command]
pub(crate) async fn discard_shared_out<R: Runtime>(app: AppHandle<R>) -> crate::Result<()> {
    log::debug!("[gallery] discard_shared_out");
    empty_share_out(&app.path().app_cache_dir()?);
    Ok(())
}

/// Opens the system share sheet on a text (a message, a link).
#[command]
pub(crate) async fn share_text<R: Runtime>(app: AppHandle<R>, text: String) -> crate::Result<()> {
    log::debug!("[gallery] share_text: {} chars", text.len());
    #[cfg(mobile)]
    {
        app.gallery().share_text(text)
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, text);
        Err(crate::Error::Unsupported)
    }
}

/// Opens the system share sheet on the session's staged file, under `name` and `mime`.
///
/// The staged file is MOVED into `share_out/<token>/` (emptied first: one file shared out at a time),
/// under the one cache directory the app's FileProvider exposes, because the receiving app reads it
/// through a `content://` grant (Android) or a file URL (iOS) after this call has returned. The
/// token is fresh and recorded (`SHARE_OUT_TOKEN_FILE`): Canari's own intake takes the file back
/// only under it. It stays there until that intake, the next share, a sign-out or the next launch
/// (`empty_share_out`). The staged copy is removed on every path that does not move it.
#[command]
pub(crate) async fn share_staged<R: Runtime>(
    app: AppHandle<R>,
    session: String,
    name: String,
    mime: String,
) -> crate::Result<()> {
    let staged = staged_path(&app, &session)?;
    if !valid_name(&name) {
        remove_staged(&staged);
        return Err(crate::Error::BadName);
    }
    if !valid_mime(&mime) {
        remove_staged(&staged);
        return Err(crate::Error::BadMime);
    }
    let cache = app.path().app_cache_dir()?;
    empty_share_out(&cache);
    let target = match new_share_token().and_then(|token| place_share_out(&cache, &token, &name)) {
        Ok(target) => target,
        Err(e) => {
            log::error!("[gallery] share_staged: no share directory could be made: {e}");
            remove_staged(&staged);
            return Err(e.into());
        }
    };
    if let Err(e) = std::fs::rename(&staged, &target) {
        log::error!("[gallery] share_staged {session}: the staged file was not moved: {e}");
        remove_staged(&staged);
        return Err(e.into());
    }
    // The name is the member's attachment name: the size and the type say enough.
    let size = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    log::debug!("[gallery] share_staged {session}: {size} bytes, {mime}");
    #[cfg(mobile)]
    {
        app.gallery()
            .share_file(target.to_string_lossy().into_owned(), mime)
    }
    #[cfg(not(mobile))]
    {
        let _ = target;
        Err(crate::Error::Unsupported)
    }
}

/// What `save_staged_document_as` and `take_save_outcome` answer.
///
/// `status` is `saved` (the member picked a place and the bytes are in it, `written` of them),
/// `cancelled` (the picker was dismissed, the staged copy is gone), `failed` (the copy failed; a
/// document proven new and empty was removed), `overwrite_lost` (the member picked a document that
/// held data and the overwrite failed half-way: the old content is gone) or `busy` (another save is
/// still pending: refused, never replaced) for the first; and `saved`, `failed`, `overwrite_lost`,
/// `abandoned` or `none` for the second, which tells what the member must still be told. A failure
/// to even start is a command error. `id` is the save's id (the staging session) when known.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DocumentSaved {
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub written: Option<u64>,
    /// The size the document's provider states once the stream is closed (`OpenableColumns.SIZE`);
    /// absent when it states none. A picker's `File` takes its length from it, so a value short of
    /// `written` is a document that reads back short when it is picked again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded: Option<u64>,
    /// What the document itself holds (a read descriptor's size, no provider cache between), asked
    /// right after `recorded`: the pair tells a provider whose record lags (the file is whole) from
    /// a file that is short. Absent when the document could not be opened for reading.
    #[serde(default, rename = "onDisk", skip_serializing_if = "Option::is_none")]
    pub on_disk: Option<u64>,
}

/// Opens the Android save picker for the session's staged file and copies the bytes into the
/// document the member picks, THROUGH THE PROCESS BEING KILLED.
///
/// WHY NOT `plugin-dialog`'s `save` plus a write: Tauri keeps the picker's result callback in
/// memory only, so a process the OS killed while the picker was open (a one-time microphone grant
/// expiring kills it about a minute after the grant) never gets the result, and the picker had
/// already created the document EMPTY. Here the staged file is moved to a private pending
/// directory first (outside `sweep_staged`'s reach), the launcher is owned by the activity (which
/// the registry re-delivers the result to once it is recreated) and the copy is finished from the
/// pending record. The outcome of a save nobody was waiting for is read back with
/// `take_save_outcome`.
///
/// WHY THE PROVIDER'S OWN STREAM: `plugin-fs`'s `writeFile` detaches the descriptor, which tells
/// the provider "closed" BEFORE a byte is written, so the Downloads provider recorded 0 bytes.
/// Measured on the Mi 9T, 2026-11-04 (`docs/wiki/frontend/mobile.md`).
#[command]
pub(crate) async fn save_staged_document_as<R: Runtime>(
    app: AppHandle<R>,
    session: String,
    name: String,
    mime: Option<String>,
) -> crate::Result<DocumentSaved> {
    let staged = staged_path(&app, &session)?;
    log::info!("[gallery] save_staged_document_as {session}");
    if !valid_download_name(&name) {
        log::error!("[gallery] save_staged_document_as {session}: refused a name that is not a last segment");
        remove_staged(&staged);
        return Err(crate::Error::BadName);
    }
    let mime = mime.unwrap_or_else(|| "application/octet-stream".to_owned());
    if !valid_mime(&mime) {
        log::error!("[gallery] save_staged_document_as {session}: refused a malformed mime type");
        remove_staged(&staged);
        return Err(crate::Error::BadMime);
    }
    #[cfg(target_os = "android")]
    let outcome = app
        .gallery()
        .save_document_as(session.clone(), staged.to_string_lossy().into_owned(), name, mime)
        .await;
    #[cfg(not(target_os = "android"))]
    let outcome: crate::Result<DocumentSaved> = {
        let _ = (name, mime);
        Err(crate::Error::AndroidOnly)
    };
    match &outcome {
        // One fact, one accusing line: a recorded size short of the bytes written (or none) is
        // said once, by the page (`fileDownload.ts`), which is the layer that knows the member's save.
        Ok(a) => log::debug!("[gallery] save_staged_document_as {session}: {}", a.status),
        Err(e) => log::error!("[gallery] save_staged_document_as {session} failed: {e}"),
    }
    // The native side moved the file into its pending directory; what is left is a failure's
    // staged copy (the launch never happened), which must not outlive the call.
    remove_staged(&staged);
    outcome
}

/// What the member must still be told about a save (`status`: `saved`, `failed`, `overwrite_lost`,
/// `abandoned` or `none`), taken ONCE: at start (what a dead page missed) or by a live page
/// acknowledging its own save with `id`, which takes that save's outcome and no other. Whoever takes
/// it first says it. Android only.
#[command]
pub(crate) async fn take_save_outcome<R: Runtime>(
    app: AppHandle<R>,
    id: Option<String>,
) -> crate::Result<DocumentSaved> {
    log::info!("[gallery] take_save_outcome, acknowledging a live save: {}", id.is_some());
    #[cfg(target_os = "android")]
    {
        let outcome = app.gallery().take_save_outcome(id);
        match &outcome {
            Ok(a) => log::debug!("[gallery] take_save_outcome: {}", a.status),
            Err(e) => log::error!("[gallery] take_save_outcome failed: {e}"),
        }
        outcome
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, id);
        Err(crate::Error::AndroidOnly)
    }
}

/// What `save_staged_download` answers. `status` is `saved` (the file is in the shared Downloads
/// collection under `name`, the one MediaStore kept) or `unsupported` (Android 9 and below have no
/// `MediaStore.Downloads`: the page keeps the save dialog there).
#[derive(serde::Serialize, serde::Deserialize)]
pub struct DownloadSaved {
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub written: Option<u64>,
    /// The `content://` row MediaStore published, handed back to `open_download` for the Open action.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uri: Option<String>,
}

/// Saves the session's staged file into the shared Downloads collection (`MediaStore.Downloads`)
/// with no picker, then removes the staged copy on every path.
///
/// WHY: the save dialog is another activity, and Android ends the process of an app holding a
/// microphone or camera grant "only this time" when it leaves the foreground. This path never leaves
/// the app (`docs/wiki/frontend/mobile.md`).
#[command]
pub(crate) async fn save_staged_download<R: Runtime>(
    app: AppHandle<R>,
    session: String,
    name: String,
    mime: String,
) -> crate::Result<DownloadSaved> {
    let staged = staged_path(&app, &session)?;
    if !valid_download_name(&name) {
        log::error!("[gallery] save_staged_download {session}: refused name");
        remove_staged(&staged);
        return Err(crate::Error::BadName);
    }
    if !valid_mime(&mime) {
        log::error!("[gallery] save_staged_download {session}: refused type");
        remove_staged(&staged);
        return Err(crate::Error::BadMime);
    }
    let size = std::fs::metadata(&staged).map(|m| m.len()).unwrap_or(0);
    log::debug!("[gallery] save_staged_download {session}: {size} bytes staged, {mime}");
    #[cfg(target_os = "android")]
    let outcome = app
        .gallery()
        .save_download(staged.to_string_lossy().into_owned(), name, mime);
    #[cfg(not(target_os = "android"))]
    let outcome: crate::Result<DownloadSaved> = {
        let _ = (name, mime);
        Err(crate::Error::AndroidOnly)
    };
    match &outcome {
        Ok(a) => log::debug!("[gallery] save_staged_download {session}: {}", a.status),
        Err(e) => log::error!("[gallery] save_staged_download {session} failed: {e}"),
    }
    remove_staged(&staged);
    outcome
}

/// What `open_download` answers: `opened`, or `refused` (the address is not a MediaStore Downloads
/// row, or the row is not this app's). A refusal is an answer, typed, never an error string.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct OpenDownloadAnswer {
    pub status: String,
}

/// Whether `uri` has the shape of a MediaStore Downloads row (`content://media/<volume>/downloads/<id>`),
/// the only address `open_download` ever hands to another app. Mirrors `DownloadRow.kt`, which
/// repeats the check where the intent is built and then also asks MediaStore who owns the row.
fn valid_downloads_row(uri: &str) -> bool {
    uri.len() <= 256
        && ["content://media/external_primary/downloads/", "content://media/external/downloads/"]
            .iter()
            .any(|prefix| {
                uri.strip_prefix(prefix)
                    .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
            })
}

/// Opens a file the app saved into Downloads (`uri` is the `content://` row `save_staged_download`
/// answered) with whichever installed app handles its type, read access granted for that one row.
/// Only a row this app put there is opened: anything else answers `refused`. Android only; the page
/// offers it as the Open action of the "saved into Downloads" notice.
#[command]
pub(crate) async fn open_download<R: Runtime>(
    app: AppHandle<R>,
    uri: String,
) -> crate::Result<OpenDownloadAnswer> {
    log::info!("[gallery] open_download");
    if !valid_downloads_row(&uri) {
        log::warn!("[gallery] open_download: refused an address that is not a Downloads row");
        return Ok(OpenDownloadAnswer {
            status: "refused".to_owned(),
        });
    }
    #[cfg(target_os = "android")]
    {
        let outcome = app.gallery().open_download(uri);
        match &outcome {
            Ok(a) => log::debug!("[gallery] open_download: {}", a.status),
            Err(e) => log::error!("[gallery] open_download failed: {e}"),
        }
        outcome
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, uri);
        Err(crate::Error::AndroidOnly)
    }
}

fn remove_staged(path: &std::path::Path) {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            log::debug!("[gallery] {} was not staged", path.display());
        }
        Err(e) => log::warn!(
            "[gallery] the staged copy {} was not removed: {e}",
            path.display()
        ),
    }
}

/// One conversation suggested in the phone's share sheet, as the page sends it: the id
/// (`c:<conversation id>`, Android's shortcut id and iOS's `conversationIdentifier`), the name
/// shown, and the deep link a tap from Android's launcher opens (iOS ignores it). The native side
/// validates each and drops a malformed one (`ShareTargets.kt`, `ShareSuggestions.swift`).
#[derive(serde::Serialize, serde::Deserialize)]
pub struct ShareTarget {
    pub id: String,
    pub label: String,
    pub link: String,
    /// WHICH picture to draw (an id, never bytes). Without this field serde dropped the page's
    /// `avatar` before the native side saw it, so no shortcut picture ever travelled this way.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<ShareTargetAvatar>,
}

/// The picture of a [`ShareTarget`]: `kind` is `user` (a person's photo) or `media` (a public
/// media object), `id` names it; `has_photo` is true only when the page KNOWS the user has a photo,
/// so the native side drops its remembered "no photo" (`avatar-presence`, `AvatarAbsence.kt`).
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareTargetAvatar {
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub has_photo: bool,
}

/// What a publish left: the suggestions the platform lists afterwards (`present`), and the stale
/// ones it could not remove (`leftover`, still recorded natively) - when that is not 0 the page
/// must not believe the set is the one it asked for.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct PublishAnswer {
    pub present: u32,
    pub leftover: u32,
}

/// Replaces the conversations the phone's share sheet suggests (sharing lot S5) with `targets`,
/// most recent first. Answers what the platform holds afterwards and what it left. Android
/// publishes sharing shortcuts (`ShareTargets.kt`); iOS donates one `INSendMessageIntent` per
/// target under one group identifier, after deleting that group (`ShareSuggestions.swift`).
///
/// The labels are conversation names: they are NOT logged, only their count.
#[command]
pub(crate) async fn publish_share_targets<R: Runtime>(
    app: AppHandle<R>,
    targets: Vec<ShareTarget>,
) -> crate::Result<PublishAnswer> {
    log::debug!(
        "[gallery] publish_share_targets: {} target(s)",
        targets.len()
    );
    #[cfg(mobile)]
    {
        app.gallery().publish_share_targets(targets)
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, targets);
        Err(crate::Error::Unsupported)
    }
}

/// Removes every conversation this app suggested to the phone's share sheet - at sign-out, and when
/// the member turns the suggestions off. Returns how many were removed (on iOS, how many the last
/// donation left: the platform deletes a donation group without counting it).
#[command]
pub(crate) async fn clear_share_targets<R: Runtime>(app: AppHandle<R>) -> crate::Result<u32> {
    log::debug!("[gallery] clear_share_targets");
    #[cfg(mobile)]
    {
        app.gallery().clear_share_targets().map(|o| o.removed)
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// Removes what the message notifications handed the system about conversations - at sign-out,
/// beside `clear_share_targets`: they carry a sender's or a conversation's name and a face, and
/// nothing of an account stays with the system for the next one. On Android the `chat_<group>`
/// conversation shortcuts, and the answer is how many were removed; on iOS the interactions the
/// notification extension donated for its communication notifications (one donation group), and
/// the answer is 0: the platform deletes a group without counting it.
#[command]
pub(crate) async fn clear_conversation_shortcuts<R: Runtime>(
    app: AppHandle<R>,
) -> crate::Result<u32> {
    log::debug!("[gallery] clear_conversation_shortcuts");
    #[cfg(mobile)]
    {
        app.gallery()
            .clear_conversation_shortcuts()
            .map(|o| o.removed)
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// Restates, for every group the page knows, the public media id of its picture (group id -> media
/// id), so a message notification posted with the app closed can draw the GROUP in its header
/// circle and never the sender (2026-12-15). Independent of the share suggestions: it covers every
/// group, not the few the share sheet lists. Android keeps it (erased with
/// `clear_conversation_shortcuts` at sign-out) and answers how many it holds; iOS draws no group
/// image in its notifications and answers the count without keeping it.
#[command]
pub(crate) async fn publish_group_pictures<R: Runtime>(
    app: AppHandle<R>,
    pictures: std::collections::HashMap<String, String>,
) -> crate::Result<u32> {
    log::debug!("[gallery] publish_group_pictures: {}", pictures.len());
    #[cfg(mobile)]
    {
        app.gallery()
            .publish_group_pictures(pictures)
            .map(|o| o.held)
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, pictures);
        Err(crate::Error::Unsupported)
    }
}

/// Hands the notification path the DECRYPTED picture of an encrypted group (owner, 2026-12-30): the
/// push path posts with the app closed and holds no key, so the page, which does, writes the bytes
/// into the same file cache a public picture is fetched into, under the same media id. Android only
/// keeps it; iOS draws no group image in its notifications and answers without keeping it.
#[command]
pub(crate) async fn cache_group_picture<R: Runtime>(
    app: AppHandle<R>,
    media_id: String,
    data: String,
) -> crate::Result<u32> {
    log::debug!(
        "[gallery] cache_group_picture: {} base64 chars",
        data.len()
    );
    #[cfg(mobile)]
    {
        app.gallery()
            .cache_group_picture(media_id, data)
            .map(|o| o.held)
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, media_id, data);
        Err(crate::Error::Unsupported)
    }
}

/// The camera permission as the OS holds it, answered without asking the member (Android only; the
/// WebView cannot tell a refused permission from a busy camera).
#[command]
pub(crate) async fn camera_permission<R: Runtime>(app: AppHandle<R>) -> crate::Result<String> {
    log::debug!("[gallery] camera_permission");
    #[cfg(mobile)]
    {
        app.gallery().camera_permission().map(|p| p.state)
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// Opens this app's page in the system settings.
#[command]
pub(crate) async fn open_app_settings<R: Runtime>(app: AppHandle<R>) -> crate::Result<()> {
    log::debug!("[gallery] open_app_settings");
    #[cfg(mobile)]
    {
        app.gallery().open_app_settings()
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    /// A scratch app cache, unique per test, removed by the caller.
    fn scratch(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "gallery-share-out-{tag}-{}",
            super::new_share_token().unwrap()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_share_token_is_32_lowercase_hex_and_fresh_each_time() {
        let a = super::new_share_token().unwrap();
        let b = super::new_share_token().unwrap();
        assert_eq!(a.len(), 32);
        assert!(a
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert_ne!(a, b);
    }

    #[test]
    fn a_share_goes_under_its_token_and_records_it() {
        let cache = scratch("place");
        let token = super::new_share_token().unwrap();
        let target = super::place_share_out(&cache, &token, "vocal.m4a").unwrap();
        assert_eq!(
            target,
            cache.join("share_out").join(&token).join("vocal.m4a")
        );
        let recorded = std::fs::read_to_string(cache.join(super::SHARE_OUT_TOKEN_FILE)).unwrap();
        assert_eq!(recorded, token);
        assert!(!cache
            .join(format!("{}.tmp", super::SHARE_OUT_TOKEN_FILE))
            .exists());
        std::fs::remove_dir_all(&cache).unwrap();
    }

    #[test]
    fn the_android_launch_sweep_leaves_a_pending_share_out_to_the_intake() {
        // A cold start BY the share intent: the intake must still find the token and the file.
        let cache = scratch("launch");
        let token = super::new_share_token().unwrap();
        let target = super::place_share_out(&cache, &token, "vocal.m4a").unwrap();
        std::fs::write(&target, b"plaintext").unwrap();
        let staged = cache.join(format!("{}x.mp4", super::STAGED_PREFIX));
        std::fs::write(&staged, b"video").unwrap();
        super::sweep_cache(&cache, false);
        assert!(!staged.exists(), "an interrupted save is still swept");
        assert!(target.exists());
        let recorded = std::fs::read_to_string(cache.join(super::SHARE_OUT_TOKEN_FILE)).unwrap();
        assert_eq!(recorded, token);
        // Elsewhere the launch sweep empties it.
        super::sweep_cache(&cache, true);
        assert!(!cache.join(super::SHARE_OUT_TOKEN_FILE).exists());
        assert!(!cache.join("share_out").join(&token).exists());
        std::fs::remove_dir_all(&cache).unwrap();
    }

    #[test]
    fn emptying_share_out_revokes_the_token_and_deletes_every_share() {
        let cache = scratch("empty");
        let token = super::new_share_token().unwrap();
        let target = super::place_share_out(&cache, &token, "photo.jpg").unwrap();
        std::fs::write(&target, b"plaintext").unwrap();
        let tmp = cache.join(format!("{}.tmp", super::SHARE_OUT_TOKEN_FILE));
        std::fs::write(&tmp, &token).unwrap();
        super::empty_share_out(&cache);
        assert!(!cache.join(super::SHARE_OUT_TOKEN_FILE).exists());
        assert!(!tmp.exists());
        assert!(!cache.join("share_out").join(&token).exists());
        // A second empty on nothing is quiet, not an error.
        super::empty_share_out(&cache);
        std::fs::remove_dir_all(&cache).unwrap();
    }

    #[test]
    fn share_target_avatar_survives_into_the_payload_sent_to_mobile() {
        let page = r#"[{"id":"c:a","label":"A","link":"l","avatar":{"kind":"user","id":"u1","hasPhoto":true}},
            {"id":"c:b","label":"B","link":"l","avatar":{"kind":"media","id":"m1"}},
            {"id":"c:c","label":"C","link":"l"}]"#;
        let targets: Vec<super::ShareTarget> = serde_json::from_str(page).unwrap();
        let sent = serde_json::to_value(&targets).unwrap();
        assert_eq!(sent[0]["avatar"]["kind"], "user");
        assert_eq!(sent[0]["avatar"]["id"], "u1");
        assert_eq!(sent[0]["avatar"]["hasPhoto"], true);
        assert_eq!(sent[1]["avatar"]["hasPhoto"], false);
        assert!(sent[2].get("avatar").is_none());
    }

    #[test]
    fn a_save_answer_names_the_save_it_is_for_and_the_typed_refusals() {
        // The page matches an outcome to its own save by `id`; `busy` and `overwrite_lost` are typed
        // statuses, never error prose the page would have to read.
        for status in ["busy", "overwrite_lost", "failed"] {
            let raw = format!(r#"{{"status":"{status}","id":"s-1","name":"a.txt"}}"#);
            let answer: super::DocumentSaved = serde_json::from_str(&raw).unwrap();
            assert_eq!(answer.status, status);
            assert_eq!(answer.id.as_deref(), Some("s-1"));
            let sent = serde_json::to_value(&answer).unwrap();
            assert_eq!(sent["id"], "s-1");
        }
        let none: super::DocumentSaved = serde_json::from_str(r#"{"status":"none"}"#).unwrap();
        assert!(serde_json::to_value(&none).unwrap().get("id").is_none());
    }

    #[test]
    fn a_document_write_carries_the_size_its_provider_records_when_it_states_one() {
        // The Kotlin side puts `recorded` only when the provider answers `OpenableColumns.SIZE`.
        let stated: super::DocumentSaved =
            serde_json::from_str(r#"{"status":"saved","written":4,"recorded":0}"#).unwrap();
        assert_eq!((stated.written, stated.recorded), (Some(4), Some(0)));
        let silent: super::DocumentSaved = serde_json::from_str(r#"{"status":"saved","written":4}"#).unwrap();
        assert_eq!(silent.recorded, None);
        assert_eq!(silent.on_disk, None);
        let held: super::DocumentSaved =
            serde_json::from_str(r#"{"status":"saved","written":4,"recorded":0,"onDisk":4}"#).unwrap();
        assert_eq!(held.on_disk, Some(4));
        assert_eq!(serde_json::to_value(&held).unwrap()["onDisk"], 4);
        // And the page gets no `recorded` key for a provider that states none.
        assert!(serde_json::to_value(&silent)
            .unwrap()
            .get("recorded")
            .is_none());
    }

    use super::{
        renamed_to_extension_of, valid_download_name, valid_downloads_row, valid_mime, valid_name, valid_session,
    };

    #[test]
    fn a_session_is_a_token_never_a_path() {
        assert!(valid_session("0f8b8f8e-6d1c-4b3e-9a51-2d4f1c9e7a10"));
        assert!(!valid_session(""));
        assert!(!valid_session("../escape"));
        assert!(!valid_session("a/b"));
        assert!(!valid_session(&"a".repeat(65)));
    }

    #[test]
    fn a_shared_name_is_a_last_segment_never_a_path() {
        assert!(valid_name("photo.jpg"));
        assert!(valid_name("Rapport final.pdf"));
        assert!(!valid_name(""));
        assert!(!valid_name("../mls.bin"));
        assert!(!valid_name("a/b.png"));
        assert!(!valid_name("a\\b.png"));
        assert!(!valid_name(&"a".repeat(201)));
    }

    #[test]
    fn a_download_name_is_refused_only_for_what_kotlin_cannot_repair() {
        // A user's own file names: the save dialog accepted them, so the Downloads path must too.
        assert!(valid_download_name("v1..2.pdf"));
        assert!(valid_download_name("photo..jpg"));
        assert!(valid_download_name(&"\u{e9}".repeat(150))); // 300 bytes, over valid_name's 200
        assert!(!valid_download_name(""));
        assert!(!valid_download_name("   "));
        assert!(!valid_download_name("a\0b.png"));
        assert!(!valid_download_name(&"a".repeat(1025)));
    }

    #[test]
    fn a_staged_file_takes_the_extension_of_the_saved_name() {
        let dir = std::env::temp_dir().join(format!("gallery-ext-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let staged = dir.join("gallery-s.mp4");
        std::fs::write(&staged, b"x").unwrap();
        let moved =
            renamed_to_extension_of(&staged, "canari-video-2026-11-06-abcd1234.MOV").unwrap();
        assert_eq!(moved, dir.join("gallery-s.mov"));
        assert!(moved.exists() && !staged.exists());
        // A name with no usable extension leaves the file where it is.
        assert_eq!(renamed_to_extension_of(&moved, "noext").unwrap(), moved);
        assert_eq!(
            renamed_to_extension_of(&moved, "a.way-too-long").unwrap(),
            moved
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_shared_mime_is_a_plain_type_and_subtype() {
        assert!(valid_mime("image/jpeg"));
        assert!(valid_mime(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        ));
        assert!(valid_mime("image/svg+xml"));
        assert!(!valid_mime("image"));
        assert!(!valid_mime("text/plain; charset=utf-8"));
        assert!(!valid_mime("/png"));
        assert!(!valid_mime("image/"));
    }

    #[test]
    fn only_a_downloads_row_address_is_opened() {
        assert!(valid_downloads_row("content://media/external_primary/downloads/1234"));
        assert!(valid_downloads_row("content://media/external/downloads/7"));
        // A document, a picture row, a file path and a hostile string are all refused.
        assert!(!valid_downloads_row("content://media/external_primary/images/media/1234"));
        assert!(!valid_downloads_row("content://com.android.providers.downloads.documents/document/msf%3A121"));
        assert!(!valid_downloads_row("content://media/external_primary/downloads/"));
        assert!(!valid_downloads_row("content://media/external_primary/downloads/12a"));
        assert!(!valid_downloads_row("content://media/external_primary/downloads/1\n2"));
        assert!(!valid_downloads_row("file:///sdcard/Download/a.pdf"));
        assert!(!valid_downloads_row(""));
    }
}
