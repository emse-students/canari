//! Hands the WebView a file the SYSTEM picker copied into the app's sandbox, then deletes the copy.
//!
//! WHY THIS EXISTS (user, 2026-10-02, iPhone): in the iOS app the composer's "+" opened Canari's
//! menu, and its "Photos et videos" then opened a SECOND, native one (Phototheque / Prendre une
//! photo / Choisir les fichiers). That second sheet is WebKit's: `WKFileUploadPanel` shows it for
//! every `<input type="file">` that accepts images or videos (Canari has no `capture` input since
//! 2026-10-11: its camera is the in-app overlay, never the system one), and no
//! `accept` value a page can write skips it. So the photo library is opened natively instead,
//! through `tauri-plugin-dialog`'s `PHPickerViewController`, which COPIES each pick into
//! `Library/Caches` (and the document picker, `asCopy`, into `tmp/`). These commands are the read
//! half: the page names the copy, asks what it is (`inspect_picked_file`), reads it by RANGES
//! (`read_picked_file_range`) and releases it (`release_picked_file`).
//!
//! A PICKED FILE NEVER CROSSES INTO THE WEBVIEW WHOLE (2026-12-14). It did: a whole-file `fs::read`
//! returned as one IPC body, so a 1.8 GB video (3:36, 4K60 HEVC, the original PHPicker hands back)
//! went through Rust and the WebView at once, the WebContent process died under memory pressure and
//! the page rebooted - the compression that was to shrink it never ran. The page now holds a HANDLE
//! (the copy's path, which only this module resolves) and reads at most [`MAX_RANGE_BYTES`] at a
//! time: ONE path for every size, so a file of any size costs the WebView one slice at a time.
//!
//! A COMMAND THAT READS AND DELETES A PATH THE PAGE NAMES TAKES AN ALLOWLIST, NEVER A DENYLIST, AND
//! THE ALLOWLIST IS PICKER COPIES ONLY ([`is_picker_copy`]): a file whose parent is a
//! `canari-pick-*` directory DIRECTLY under the canonical caches (or temporary) directory, or a file
//! under the share inbox. NOT the whole cache: it also holds the WebView's own files and the gallery's
//! decrypted staging, none of which the page may read or delete by name. `..` or a symlink cannot
//! reach another file because the CANONICAL path is compared. The same predicate decides what the
//! startup sweep may remove. The share inbox holds the copies of a share INTO Canari (Android, and iOS
//! once the app has carried the Share Extension's copies out of the App Group) - see
//! `docs/wiki/frontend/sharing.md`.
//! See `docs/wiki/frontend/modules/chat.md` (the attachment menu).

use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

/// The most bytes ONE `read_picked_file_range` answers. A bound the page cannot raise: a request over
/// it is REFUSED (`RangeTooLarge`), never clamped, so a caller that forgot to slice fails at once
/// instead of working on a small file and dying on a large one.
pub(crate) const MAX_RANGE_BYTES: u64 = 8 * 1024 * 1024;

/// The largest `moov` box read to find a video's duration. A longer one gives no duration (`None`):
/// the page then learns it from the encoder, which reads the same box by ranges.
const MAX_MOOV_BYTES: u64 = 32 * 1024 * 1024;

/// The most top-level boxes `mp4_duration_ms` walks before it gives up: a real file has a handful
/// before its `moov`; a file of millions of 8-byte boxes would cost one read each.
const MAX_TOP_LEVEL_BOXES: usize = 4096;

/// Why a picked-file command refused, TYPED so the page classifies it at the throw (it never reads a
/// message): serialized as `{ "kind": "...", ... }`.
#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub(crate) enum PickedFileError {
    /// The path is not under a picker directory.
    OutsidePickerDirs,
    /// The copy is gone: a release already done, or a cancel after the finish - a normal end of a race.
    NotFound,
    /// The file cannot be opened, measured or read (purged by the OS, replaced by a newer share).
    Unreadable { reason: String },
    /// The slice asked for is longer than `max`.
    RangeTooLarge { max: u64 },
    /// The slice starts at or after the end of the file.
    RangeOutOfBounds { size: u64 },
}

impl PickedFileError {
    fn unreadable(e: &std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::NotFound {
            return Self::NotFound;
        }
        Self::Unreadable {
            // The error KIND, never its text: an OS message may quote a path.
            reason: format!("{:?}", e.kind()),
        }
    }
}

/// What the page learns of a picked file BEFORE it reads a byte.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PickedFileInfo {
    /// The copy's size in bytes.
    pub size: u64,
    /// A video's length, read from its `mvhd` box; `None` for a file that is not an MP4 or QuickTime
    /// container, or whose header is out of reach.
    pub duration_ms: Option<u64>,
}

/// Whether `name` is the name of a directory the picker made for one copy.
pub(crate) fn is_pick_dir_name(name: &std::ffi::OsStr) -> bool {
    name.to_string_lossy().starts_with(PICK_DIR_PREFIX)
}

/// Whether `dir` (canonical) is a pick directory: named for a pick AND directly under one of
/// `roots` (the canonical cache and temporary directories). THE ONE PREDICATE for "a directory this
/// module may delete", shared by the commands and the startup sweep.
pub(crate) fn is_pick_dir(dir: &Path, roots: &[PathBuf]) -> bool {
    dir.file_name().is_some_and(is_pick_dir_name)
        && dir
            .parent()
            .is_some_and(|parent| roots.iter().any(|r| r == parent))
}

/// Whether `path` (CANONICAL) is a picker copy: a file in a pick directory, or a file strictly under
/// the share inbox (a subdirectory is not one). `<cache>/x`, `<cache>/other/x` and a path that resolved out of a pick directory
/// (a symlink, `..`) all fail, component-wise.
pub(crate) fn is_picker_copy(path: &Path, roots: &[PathBuf], inbox: Option<&Path>) -> bool {
    if let Some(parent) = path.parent() {
        if is_pick_dir(parent, roots) {
            return true;
        }
    }
    // Only a FILE strictly under the inbox: a directory (or the inbox itself) is never a copy.
    inbox.is_some_and(|inbox| path != inbox && path.starts_with(inbox) && path.is_file())
}

/// Turns what the dialog plugin returned - a `file://` URL on iOS, a plain path elsewhere - into a
/// path. A URL is percent-decoded by the URL parser, so a name with a space is found.
pub(crate) fn picked_path(raw: &str) -> Result<PathBuf, String> {
    if raw.starts_with("file://") {
        let url = tauri::Url::parse(raw).map_err(|e| format!("not a file URL: {e}"))?;
        return url
            .to_file_path()
            .map_err(|_| "file URL without a local path".to_string());
    }
    Ok(PathBuf::from(raw))
}

/// The directories a system picker makes its `canari-pick-*` directory in, canonical: the caches
/// directory, and the temporary one when the caches could not be used. A directory that cannot be
/// resolved is left out and said at warn level: it only narrows what can be read.
fn pick_parents<R: Runtime>(app: &AppHandle<R>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for (name, dir) in [
        ("cache", app.path().cache_dir()),
        ("temp", app.path().temp_dir()),
    ] {
        match dir.and_then(|d| d.canonicalize().map_err(tauri::Error::from)) {
            Ok(d) => roots.push(d),
            Err(e) => log::warn!("[PickedFiles] {name} directory unresolved: {e}"),
        }
    }
    roots
}

/// The app cache's `shared_inbox`, canonical; `None` before the first share (nothing to read there,
/// and nothing wrong) or when unresolved (said at warn level).
fn shared_inbox_root<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let inbox = app.path().app_cache_dir().ok()?.join(SHARED_INBOX);
    match inbox.canonicalize() {
        Ok(d) => Some(d),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => {
            log::warn!("[PickedFiles] shared inbox unresolved: {e}");
            None
        }
    }
}

/// Once the last copy of a share is read or discarded, its `shared_inbox/<id>/` is empty: removed
/// here rather than left for the next process's sweep. Only a directory DIRECTLY under the inbox, and
/// only when empty (`remove_dir` refuses one that is not, so a copy still waiting is never touched);
/// nobody writes into a share's directory once its manifest is handed over, which is the only way the
/// page learns its id.
pub(crate) fn remove_emptied_share_dir(file: &Path, inbox: &Path) {
    let Some(dir) = file.parent() else { return };
    if dir.parent() != Some(inbox) {
        return;
    }
    // The directory's name is the share id the extension or `IncomingShare.kt` made: an id, never a
    // name the sender chose.
    let id = dir.file_name().unwrap_or_default().to_string_lossy();
    match std::fs::remove_dir(dir) {
        Ok(()) => log::debug!("[PickedFiles] emptied share directory removed: share {id}"),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::DirectoryNotEmpty | std::io::ErrorKind::NotFound
            ) => {}
        Err(e) => log::warn!("[PickedFiles] emptied share directory kept ({e}): share {id}"),
    }
}

/// The prefix of the directory the patched iOS picker (`patches/tauri-plugin-dialog`) makes for EACH
/// pick under the app cache: one directory per pick is what keeps two picks of the same file name
/// from overwriting each other.
pub(crate) const PICK_DIR_PREFIX: &str = "canari-pick-";

/// Once a pick's copy is read or discarded its `canari-pick-<uuid>/` directory is empty: removed
/// here, never left to accumulate. Only a directory so named, and only when empty (`remove_dir`
/// refuses one that is not).
pub(crate) fn remove_emptied_pick_dir(file: &Path) {
    let Some(dir) = file.parent() else { return };
    if !dir.file_name().is_some_and(is_pick_dir_name) {
        return;
    }
    match std::fs::remove_dir(dir) {
        Ok(()) => log::debug!("[PickedFiles] emptied pick directory removed"),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::DirectoryNotEmpty | std::io::ErrorKind::NotFound
            ) => {}
        Err(e) => log::warn!("[PickedFiles] emptied pick directory kept ({e})"),
    }
}

/// What a log line may say of a picked or shared copy: the id of the share it belongs to, or that
/// it is a picker's copy - NEVER its path. A shared copy is named `<index>_<sender's file name>` and
/// a picker's copy keeps the photo's or document's own name, and a file name is content a log line
/// does not carry (`docs/wiki/frontend/mobile.md`, "What a native log line may carry").
pub(crate) fn copy_label(file: &Path, inbox: Option<&Path>) -> String {
    match (file.parent(), inbox) {
        (Some(dir), Some(inbox)) if dir.parent() == Some(inbox) => format!(
            "a copy of share {}",
            dir.file_name().unwrap_or_default().to_string_lossy()
        ),
        _ => "a picker copy".to_string(),
    }
}

/// The directory under the app cache that `IncomingShare.kt` copies shared streams into - and, on
/// iOS, the name of the Share Extension's directory in the App Group, whose share directories the
/// app moves under the app cache by the same name.
pub(crate) const SHARED_INBOX: &str = "shared_inbox";

/// The canonical form of `path` when it lies under a picker directory; an error (logged) otherwise.
fn allowed_path<R: Runtime>(app: &AppHandle<R>, path: &str) -> Result<PathBuf, PickedFileError> {
    let requested = picked_path(path).map_err(|e| {
        log::error!("[PickedFiles] a picked path is not a path: {e}");
        PickedFileError::Unreadable {
            reason: "NotAPath".to_string(),
        }
    })?;
    let canonical = requested.canonicalize().map_err(|e| {
        // A copy already released is the normal end of a race (a cancel after the finish).
        if e.kind() == std::io::ErrorKind::NotFound {
            log::info!("[PickedFiles] a picked copy is gone");
        } else {
            log::error!("[PickedFiles] a picked file is unreadable: {:?}", e.kind());
        }
        PickedFileError::unreadable(&e)
    })?;
    if !is_picker_copy(
        &canonical,
        &pick_parents(app),
        shared_inbox_root(app).as_deref(),
    ) {
        // The path is the page's, and may name anything: said without it.
        log::error!("[PickedFiles] refused a path that is not a picker copy");
        return Err(PickedFileError::OutsidePickerDirs);
    }
    Ok(canonical)
}

/// `len` bytes of the file at `path` from `offset`, bounded.
///
/// A request over [`MAX_RANGE_BYTES`] is refused whole; one starting at or past the end is refused
/// (`RangeOutOfBounds`); one that runs past the end is cut at it, as `Blob.slice` does. Reads exactly
/// what it returns: the file is never read whole.
pub(crate) fn read_range(path: &Path, offset: u64, len: u64) -> Result<Vec<u8>, PickedFileError> {
    if len > MAX_RANGE_BYTES {
        log::error!("[PickedFiles] refused a slice of {len} bytes (max {MAX_RANGE_BYTES})");
        return Err(PickedFileError::RangeTooLarge {
            max: MAX_RANGE_BYTES,
        });
    }
    let mut file = std::fs::File::open(path).map_err(|e| PickedFileError::unreadable(&e))?;
    let size = file
        .metadata()
        .map_err(|e| PickedFileError::unreadable(&e))?
        .len();
    if offset >= size && len > 0 {
        log::error!("[PickedFiles] refused a slice at {offset}, past the end ({size} bytes)");
        return Err(PickedFileError::RangeOutOfBounds { size });
    }
    let end = offset.saturating_add(len).min(size);
    let want = end.saturating_sub(offset);
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| PickedFileError::unreadable(&e))?;
    let mut bytes = Vec::with_capacity(want as usize);
    file.take(want)
        .read_to_end(&mut bytes)
        .map_err(|e| PickedFileError::unreadable(&e))?;
    Ok(bytes)
}

/// The size of `path` and, for an MP4 or QuickTime container, its duration. Reads a few box headers
/// and the `moov` box only - never the media data.
pub(crate) fn inspect(path: &Path) -> Result<PickedFileInfo, PickedFileError> {
    let size = std::fs::metadata(path)
        .map_err(|e| PickedFileError::unreadable(&e))?
        .len();
    let duration_ms = match mp4_duration_ms(path, size) {
        Ok(d) => d,
        Err(e) => {
            // The duration is an optimisation for the page (refusing a too-long video before reading
            // it): a header out of reach leaves it to the encoder, and is said.
            log::warn!(
                "[PickedFiles] the duration could not be read: {:?}",
                e.kind()
            );
            None
        }
    };
    Ok(PickedFileInfo { size, duration_ms })
}

/// Reads `buf.len()` bytes at `at`; `Ok(false)` when the file ends first.
fn read_at(file: &mut std::fs::File, at: u64, buf: &mut [u8]) -> std::io::Result<bool> {
    file.seek(SeekFrom::Start(at))?;
    match file.read_exact(buf) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(e) => Err(e),
    }
}

/// The duration, in ms, in the `mvhd` box of the file's `moov` (ISO BMFF: MP4, MOV, M4V). `None`
/// when the file has no `moov` or it is not readable as one. Walks TOP-LEVEL boxes by seeking over
/// their payloads, so a `moov` after a 1.8 GB `mdat` costs one seek.
fn mp4_duration_ms(path: &Path, size: u64) -> std::io::Result<Option<u64>> {
    let mut file = std::fs::File::open(path)?;
    let mut at = 0u64;
    let mut walked = 0usize;
    while at.saturating_add(8) <= size {
        walked += 1;
        if walked > MAX_TOP_LEVEL_BOXES {
            log::debug!("[PickedFiles] no moov within {MAX_TOP_LEVEL_BOXES} boxes: no duration");
            return Ok(None);
        }
        let mut head = [0u8; 8];
        if !read_at(&mut file, at, &mut head)? {
            return Ok(None);
        }
        let mut box_len = u64::from(u32::from_be_bytes([head[0], head[1], head[2], head[3]]));
        let kind = [head[4], head[5], head[6], head[7]];
        let mut header_len = 8u64;
        if box_len == 1 {
            let mut large = [0u8; 8];
            if !read_at(&mut file, at + 8, &mut large)? {
                return Ok(None);
            }
            box_len = u64::from_be_bytes(large);
            header_len = 16;
        } else if box_len == 0 {
            box_len = size - at;
        }
        if box_len < header_len {
            return Ok(None);
        }
        if &kind == b"moov" {
            let payload = box_len - header_len;
            if payload > MAX_MOOV_BYTES || at.checked_add(box_len).is_none_or(|end| end > size) {
                return Ok(None);
            }
            let mut moov = vec![0u8; payload as usize];
            if !read_at(&mut file, at + header_len, &mut moov)? {
                return Ok(None);
            }
            return Ok(mvhd_duration_ms(&moov));
        }
        // A `largesize` can name any u64: an overflow is a corrupt file, not a panic.
        let Some(next) = at.checked_add(box_len) else {
            log::debug!("[PickedFiles] a box length overflows the file offset: no duration");
            return Ok(None);
        };
        at = next;
    }
    Ok(None)
}

/// The duration in ms of the `mvhd` box among the children of a `moov` payload.
fn mvhd_duration_ms(moov: &[u8]) -> Option<u64> {
    let mut at = 0usize;
    while at + 8 <= moov.len() {
        let len = u32::from_be_bytes(moov[at..at + 4].try_into().ok()?) as usize;
        if len < 8 || at + len > moov.len() {
            return None;
        }
        if &moov[at + 4..at + 8] == b"mvhd" {
            let body = &moov[at + 8..at + len];
            let version = *body.first()?;
            // After version (1) and flags (3): v0 has 32-bit creation and modification times, v1 64-bit.
            let (timescale_at, duration_len) = if version == 1 { (20, 8) } else { (12, 4) };
            let timescale =
                u32::from_be_bytes(body.get(timescale_at..timescale_at + 4)?.try_into().ok()?);
            let duration_bytes = body.get(timescale_at + 4..timescale_at + 4 + duration_len)?;
            let duration = if duration_len == 8 {
                u64::from_be_bytes(duration_bytes.try_into().ok()?)
            } else {
                u64::from(u32::from_be_bytes(duration_bytes.try_into().ok()?))
            };
            if timescale == 0 {
                return None;
            }
            return Some(duration.saturating_mul(1000) / u64::from(timescale));
        }
        at += len;
    }
    None
}

/// What the page needs to know of a picked or shared copy before reading it: its size and, for a
/// video, its duration. One INFO line, by label and measures, never by name.
#[tauri::command]
pub(crate) async fn inspect_picked_file<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<PickedFileInfo, PickedFileError> {
    let canonical = allowed_path(&app, &path)?;
    let info = inspect(&canonical)?;
    let label = copy_label(&canonical, shared_inbox_root(&app).as_deref());
    let known = info.duration_ms.is_some();
    log::info!(
        "[PickedFiles] inspected {label}: {} bytes, duration known {known}",
        info.size
    );
    Ok(info)
}

/// A slice of a picked copy as a raw IPC body: `len` bytes from `offset`, at most
/// [`MAX_RANGE_BYTES`]. Refuses (and reads nothing) when the canonical path is outside the picker
/// directories. NOT logged per call: a slice is one of thousands, and the page logs the read once.
#[tauri::command]
pub(crate) async fn read_picked_file_range<R: Runtime>(
    app: AppHandle<R>,
    path: String,
    offset: u64,
    len: u64,
) -> Result<tauri::ipc::Response, PickedFileError> {
    let canonical = allowed_path(&app, &path)?;
    let bytes = read_range(&canonical, offset, len)?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Deletes the picker's copy at `path` and the directory made for it: the page is done with it (its
/// bytes were sliced and sent, the member cancelled, the pick failed, or it is over the upload
/// ceiling and was never read). Idempotent: a copy already gone is a release done.
///
/// The same allowlist as every command here, so it can delete nothing they could not read.
#[tauri::command]
pub(crate) async fn release_picked_file<R: Runtime>(
    app: AppHandle<R>,
    path: String,
) -> Result<(), PickedFileError> {
    let canonical = match allowed_path(&app, &path) {
        Ok(c) => c,
        // Already released: `canonicalize` finds nothing. Said, not failed - a second release (a
        // cancel after the finish) is the normal end of a race, not an error.
        Err(PickedFileError::NotFound) => {
            log::info!("[PickedFiles] a copy was already released");
            return Ok(());
        }
        Err(e) => return Err(e),
    };
    release_copy(&canonical, shared_inbox_root(&app).as_deref())
}

/// Deletes one already-validated copy, then the directory emptied by it (a share's, a pick's).
/// Split from the command so the deletion itself is testable without an app handle.
pub(crate) fn release_copy(canonical: &Path, inbox: Option<&Path>) -> Result<(), PickedFileError> {
    let label = copy_label(canonical, inbox);
    std::fs::remove_file(canonical).map_err(|e| {
        log::error!("[PickedFiles] {label} not deleted: {:?}", e.kind());
        PickedFileError::unreadable(&e)
    })?;
    log::info!("[PickedFiles] released {label}");
    if let Some(inbox) = inbox {
        remove_emptied_share_dir(canonical, inbox);
    }
    remove_emptied_pick_dir(canonical);
    Ok(())
}

/// Starts the orphan sweep for a page that is starting to load. THE LIST IS TAKEN HERE, before the
/// page can pick, and the deletion (possibly seconds for a multi-GB copy) runs in a blocking task
/// that removes ONLY that list: a pick made by the new page while it runs is never in it, so it can
/// never be deleted by the sweep. A panic of the task is logged, never lost. BOTH roots the picker
/// may have used are swept: the caches directory, and the temporary one it falls back to.
#[cfg(target_os = "ios")]
pub(crate) fn start_orphan_sweep<R: Runtime>(app: &AppHandle<R>) {
    let mut roots = Vec::new();
    for (name, dir) in [
        ("cache", app.path().cache_dir()),
        ("temp", app.path().temp_dir()),
    ] {
        match dir {
            Ok(dir) if !roots.contains(&dir) => roots.push(dir),
            Ok(_) => {}
            Err(e) => {
                log::warn!("[PickedFiles] no {name} directory to sweep for orphan picks: {e}")
            }
        }
    }
    let orphans = snapshot_orphan_pick_dirs(&roots);
    log::info!(
        "[PickedFiles] {} orphan pick directory(ies) to remove",
        orphans.len()
    );
    if orphans.is_empty() {
        return;
    }
    let task = tauri::async_runtime::spawn_blocking(move || {
        remove_pick_dirs(&roots, &orphans);
    });
    tauri::async_runtime::spawn(async move {
        if let Err(e) = task.await {
            log::error!("[PickedFiles] the orphan sweep task failed: {e}");
        }
    });
}

/// The `canari-pick-*` directories directly under one of `roots` RIGHT NOW: copies a page that died
/// (or an app that was killed) mid-pick never released. ALLOWLIST: only a directory so named,
/// directly under a root. Taken before the new page can pick, so it holds no live pick.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn snapshot_orphan_pick_dirs(roots: &[PathBuf]) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for root in roots {
        let entries = match std::fs::read_dir(root) {
            Ok(e) => e,
            Err(e) => {
                log::warn!(
                    "[PickedFiles] a root could not be listed for orphan picks: {:?}",
                    e.kind()
                );
                continue;
            }
        };
        // The commands' own predicate: a directory named for a pick, directly under a root.
        found.extend(
            entries
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.is_dir() && is_pick_dir(path, roots)),
        );
    }
    found
}

/// Deletes the directories of a [`snapshot_orphan_pick_dirs`] list, each re-checked against the
/// allowlist; a failure to remove one is logged and the sweep goes on. Returns how many were removed.
#[cfg(any(target_os = "ios", test))]
pub(crate) fn remove_pick_dirs(roots: &[PathBuf], dirs: &[PathBuf]) -> usize {
    let mut removed = 0;
    for dir in dirs {
        if !is_pick_dir(dir, roots) {
            log::warn!("[PickedFiles] a directory outside the allowlist was not removed");
            continue;
        }
        match std::fs::remove_dir_all(dir) {
            Ok(()) => removed += 1,
            Err(e) => log::warn!(
                "[PickedFiles] an orphan pick directory stays: {:?}",
                e.kind()
            ),
        }
    }
    if removed > 0 {
        log::info!("[PickedFiles] {removed} orphan pick directory(ies) removed");
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_emptied_share_directory_goes_and_nothing_else_does() {
        let root = std::env::temp_dir().join(format!("canari-emptied-{}", std::process::id()));
        let inbox = root.join(SHARED_INBOX);
        let (empty, full, deep) = (inbox.join("a"), inbox.join("b"), inbox.join("c").join("d"));
        for d in [&empty, &full, &deep] {
            std::fs::create_dir_all(d).expect("dir");
        }
        std::fs::write(full.join("kept.png"), b"x").expect("file");

        remove_emptied_share_dir(&empty.join("0_gone.png"), &inbox);
        remove_emptied_share_dir(&full.join("0_gone.png"), &inbox);
        remove_emptied_share_dir(&deep.join("0_gone.png"), &inbox);
        remove_emptied_share_dir(&inbox.join("loose.png"), &inbox);

        assert!(!empty.exists(), "the emptied share directory is removed");
        assert!(
            full.join("kept.png").exists(),
            "a share still holding a copy is kept"
        );
        assert!(
            deep.exists(),
            "nothing deeper than a share directory is touched"
        );
        assert!(inbox.exists(), "the inbox itself is never removed");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_emptied_pick_directory_goes_and_no_other_does() {
        let root = std::env::temp_dir().join(format!("canari-pickdir-{}", std::process::id()));
        let pick = root.join(format!("{PICK_DIR_PREFIX}A1"));
        let other = root.join("not-a-pick");
        let full = root.join(format!("{PICK_DIR_PREFIX}B2"));
        for d in [&pick, &other, &full] {
            std::fs::create_dir_all(d).expect("dir");
        }
        std::fs::write(full.join("kept.heic"), b"x").expect("file");

        remove_emptied_pick_dir(&pick.join("IMG_0001.heic"));
        remove_emptied_pick_dir(&other.join("IMG_0001.heic"));
        remove_emptied_pick_dir(&full.join("IMG_0001.heic"));

        assert!(!pick.exists(), "the emptied pick directory is removed");
        assert!(
            other.exists(),
            "a directory not named as a pick's is never touched"
        );
        assert!(
            full.join("kept.heic").exists(),
            "a pick directory still holding a copy is kept"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_copy_is_named_by_its_share_id_never_by_its_file_name() {
        let inbox = Path::new("/var/app/Library/Caches/fr.emse.canari/shared_inbox");
        let shared = inbox.join("4F1C-AB").join("0_Holiday plans.pdf");
        assert_eq!(copy_label(&shared, Some(inbox)), "a copy of share 4F1C-AB");
        let picked = Path::new("/var/app/Library/Caches/IMG_0001.heic");
        assert_eq!(copy_label(picked, Some(inbox)), "a picker copy");
        assert_eq!(copy_label(&shared, None), "a picker copy");
    }

    /// A real cache with a pick directory, a bystander directory, a loose file, a share inbox: the
    /// predicate is fed CANONICAL paths exactly as `allowed_path` feeds it.
    fn cache_fixture(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("canari-allow-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let cache = root.join("cache");
        for d in [
            cache.join(format!("{PICK_DIR_PREFIX}a")),
            cache.join("other"),
            cache.join(SHARED_INBOX).join("share-1"),
        ] {
            std::fs::create_dir_all(d).unwrap();
        }
        for f in [
            cache
                .join(format!("{PICK_DIR_PREFIX}a"))
                .join("IMG_0001.heic"),
            cache.join("other").join("x"),
            cache.join("x"),
            cache.join(SHARED_INBOX).join("share-1").join("0_a.png"),
        ] {
            std::fs::write(f, b"x").unwrap();
        }
        let canonical = cache.canonicalize().unwrap();
        (root, canonical.clone(), canonical.join(SHARED_INBOX))
    }

    #[test]
    fn only_a_picker_copy_is_allowed_never_the_rest_of_the_cache() {
        let (root, cache, inbox) = cache_fixture("rest");
        let roots = vec![cache.clone()];
        let allowed = |p: PathBuf| is_picker_copy(&p.canonicalize().unwrap(), &roots, Some(&inbox));
        assert!(allowed(
            cache
                .join(format!("{PICK_DIR_PREFIX}a"))
                .join("IMG_0001.heic")
        ));
        assert!(allowed(
            cache.join(SHARED_INBOX).join("share-1").join("0_a.png")
        ));
        // The WebView's own files, the gallery's staging: anything else in the cache.
        assert!(!allowed(cache.join("other").join("x")));
        assert!(!allowed(cache.join("x")));
        // `..` out of a pick directory resolves to a file directly in the cache.
        assert!(!allowed(
            cache
                .join(format!("{PICK_DIR_PREFIX}a"))
                .join("..")
                .join("x")
        ));
        // The inbox itself, and a directory under it, are not copies.
        assert!(!is_picker_copy(&inbox, &roots, Some(&inbox)));
        assert!(!allowed(cache.join(SHARED_INBOX).join("share-1")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_a_pick_directory_is_refused() {
        let (root, cache, inbox) = cache_fixture("link");
        let pick = cache.join(format!("{PICK_DIR_PREFIX}a"));
        std::os::unix::fs::symlink(cache.join("other").join("x"), pick.join("link")).unwrap();
        let resolved = pick.join("link").canonicalize().unwrap();
        assert!(!is_picker_copy(&resolved, &[cache], Some(&inbox)));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_pick_directory_must_be_directly_under_a_root_and_named_for_a_pick() {
        let roots = vec![PathBuf::from("/var/app/Library/Caches")];
        assert!(is_pick_dir(
            Path::new("/var/app/Library/Caches/canari-pick-1"),
            &roots
        ));
        assert!(!is_pick_dir(
            Path::new("/var/app/Library/Caches/other/canari-pick-1"),
            &roots
        ));
        assert!(!is_pick_dir(
            Path::new("/var/app/Library/CachesEvil/canari-pick-1"),
            &roots
        ));
        assert!(!is_pick_dir(
            Path::new("/var/app/Library/Caches/pick-1"),
            &roots
        ));
        assert!(!is_pick_dir(Path::new("/tmp/canari-pick-1"), &[]));
    }

    #[test]
    fn a_plain_path_is_kept() {
        assert_eq!(
            picked_path("/tmp/a b.jpg").unwrap(),
            PathBuf::from("/tmp/a b.jpg")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_file_url_is_percent_decoded() {
        assert_eq!(
            picked_path("file:///private/var/tmp/a%20b.mov").unwrap(),
            PathBuf::from("/private/var/tmp/a b.mov")
        );
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("canari-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        dir
    }

    #[test]
    fn a_slice_is_exactly_what_was_asked_and_the_tail_is_cut_at_the_end() {
        let dir = scratch("range-ok");
        let file = dir.join("clip.mov");
        std::fs::write(&file, (0u8..=99).collect::<Vec<_>>()).expect("file");

        assert_eq!(read_range(&file, 10, 5).unwrap(), vec![10, 11, 12, 13, 14]);
        assert_eq!(read_range(&file, 95, 50).unwrap(), vec![95, 96, 97, 98, 99]);
        assert_eq!(read_range(&file, 0, 0).unwrap(), Vec::<u8>::new());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_slice_past_the_end_is_refused_with_the_size() {
        let dir = scratch("range-oob");
        let file = dir.join("clip.mov");
        std::fs::write(&file, [1u8; 10]).expect("file");

        assert_eq!(
            read_range(&file, 10, 1),
            Err(PickedFileError::RangeOutOfBounds { size: 10 })
        );
        assert_eq!(
            read_range(&file, u64::MAX, 4),
            Err(PickedFileError::RangeOutOfBounds { size: 10 })
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_oversized_slice_is_refused_never_clamped() {
        let dir = scratch("range-big");
        let file = dir.join("clip.mov");
        std::fs::write(&file, [1u8; 10]).expect("file");

        assert_eq!(
            read_range(&file, 0, MAX_RANGE_BYTES + 1),
            Err(PickedFileError::RangeTooLarge {
                max: MAX_RANGE_BYTES
            })
        );
        assert_eq!(read_range(&file, 0, MAX_RANGE_BYTES).unwrap().len(), 10);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_is_a_typed_not_found() {
        let missing = std::env::temp_dir().join("canari-range-missing-file.mov");
        assert_eq!(read_range(&missing, 0, 1), Err(PickedFileError::NotFound));
    }

    /// A box: 4-byte size, 4-byte type, payload.
    fn bx(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut out = ((payload.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    fn mvhd_v0(timescale: u32, duration: u32) -> Vec<u8> {
        let mut body = vec![0u8; 4]; // version 0, flags
        body.extend_from_slice(&[0u8; 8]); // creation, modification
        body.extend_from_slice(&timescale.to_be_bytes());
        body.extend_from_slice(&duration.to_be_bytes());
        bx(b"mvhd", &body)
    }

    #[test]
    fn a_duration_is_read_from_a_moov_that_follows_the_media_data() {
        let dir = scratch("dur");
        let file = dir.join("clip.mov");
        let mut bytes = bx(b"ftyp", b"qt  \0\0\0\0");
        bytes.extend(bx(b"mdat", &vec![0u8; 4096]));
        bytes.extend(bx(b"moov", &mvhd_v0(600, 129_600))); // 216 s
        std::fs::write(&file, &bytes).expect("file");

        let info = inspect(&file).unwrap();
        assert_eq!(info.size, bytes.len() as u64);
        assert_eq!(info.duration_ms, Some(216_000));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_version_one_mvhd_and_a_file_that_is_no_container_are_both_handled() {
        let dir = scratch("dur-v1");
        let v1 = dir.join("v1.mp4");
        let mut body = vec![1u8, 0, 0, 0];
        body.extend_from_slice(&[0u8; 16]);
        body.extend_from_slice(&1000u32.to_be_bytes());
        body.extend_from_slice(&90_500u64.to_be_bytes());
        std::fs::write(&v1, bx(b"moov", &bx(b"mvhd", &body))).expect("file");
        assert_eq!(inspect(&v1).unwrap().duration_ms, Some(90_500));

        let text = dir.join("notes.txt");
        std::fs::write(&text, b"hello, this is no container").expect("file");
        assert_eq!(inspect(&text).unwrap().duration_ms, None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hostile_box_length_or_a_flood_of_boxes_gives_no_duration_and_no_panic() {
        let dir = scratch("dur-hostile");
        let large = |kind: &[u8; 4], len: u64| {
            let mut b = 1u32.to_be_bytes().to_vec();
            b.extend_from_slice(kind);
            b.extend_from_slice(&len.to_be_bytes());
            b
        };
        // A second box whose largesize overflows the offset (the first is 24 bytes long).
        let mut overflow = bx(b"free", &[0u8; 16]);
        overflow.extend(large(b"free", u64::MAX));
        let a = dir.join("overflow.mp4");
        std::fs::write(&a, overflow).expect("file");
        assert_eq!(inspect(&a).unwrap().duration_ms, None);

        // A moov whose largesize overflows `at + len`.
        let mut moov = bx(b"free", &[0u8; 16]);
        moov.extend(large(b"moov", u64::MAX));
        let b = dir.join("moov.mp4");
        std::fs::write(&b, moov).expect("file");
        assert_eq!(inspect(&b).unwrap().duration_ms, None);

        // A moov behind more boxes than are ever walked is not looked for.
        let mut flood = Vec::new();
        for _ in 0..(MAX_TOP_LEVEL_BOXES + 10) {
            flood.extend(bx(b"free", &[]));
        }
        flood.extend(bx(b"moov", &mvhd_v0(1000, 5000)));
        let c = dir.join("flood.mp4");
        std::fs::write(&c, flood).expect("file");
        assert_eq!(inspect(&c).unwrap().duration_ms, None);
        // Control: the same moov right behind a few boxes IS found, so the flood above is what hides it.
        let mut few = bx(b"free", &[]);
        few.extend(bx(b"moov", &mvhd_v0(1000, 5000)));
        let d = dir.join("few.mp4");
        std::fs::write(&d, few).expect("file");
        assert_eq!(inspect(&d).unwrap().duration_ms, Some(5000));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_orphan_sweep_removes_pick_directories_and_nothing_else() {
        let cache = scratch("sweep");
        let pick = cache.join(format!("{PICK_DIR_PREFIX}A1"));
        let other = cache.join("WebKit");
        for d in [&pick, &other] {
            std::fs::create_dir_all(d).expect("dir");
        }
        std::fs::write(pick.join("big.mov"), b"x").expect("file");
        std::fs::write(other.join("keep.db"), b"x").expect("file");
        std::fs::write(cache.join(format!("{PICK_DIR_PREFIX}file")), b"x").expect("file");

        let roots = vec![cache.clone()];
        let snapshot = snapshot_orphan_pick_dirs(&roots);
        assert_eq!(snapshot, vec![pick.clone()]);
        assert_eq!(remove_pick_dirs(&roots, &snapshot), 1);

        assert!(!pick.exists(), "the orphan pick directory goes");
        assert!(
            other.join("keep.db").exists(),
            "another directory is never touched"
        );
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn both_roots_are_swept_and_a_directory_outside_them_never_is() {
        let cache = scratch("sweep-cache");
        let tmp = scratch("sweep-tmp");
        let elsewhere = scratch("sweep-else");
        let dirs: Vec<PathBuf> = [&cache, &tmp, &elsewhere]
            .iter()
            .map(|root| root.join(format!("{PICK_DIR_PREFIX}x")))
            .collect();
        for d in &dirs {
            std::fs::create_dir_all(d).expect("dir");
        }
        let roots = vec![cache.clone(), tmp.clone()];
        let snapshot = snapshot_orphan_pick_dirs(&roots);
        assert_eq!(snapshot.len(), 2, "the cache one and the temporary one");
        // A forged entry outside the roots is refused again at removal.
        let mut forged = snapshot.clone();
        forged.push(dirs[2].clone());
        assert_eq!(remove_pick_dirs(&roots, &forged), 2);
        assert!(!dirs[0].exists() && !dirs[1].exists());
        assert!(dirs[2].exists());
        for r in [&cache, &tmp, &elsewhere] {
            let _ = std::fs::remove_dir_all(r);
        }
    }

    #[test]
    fn a_pick_made_after_the_snapshot_survives_the_sweep() {
        let cache = scratch("sweep-race");
        let orphan = cache.join(format!("{PICK_DIR_PREFIX}old"));
        std::fs::create_dir_all(&orphan).expect("dir");
        std::fs::write(orphan.join("big.mov"), b"x").expect("file");

        let roots = vec![cache.clone()];
        let snapshot = snapshot_orphan_pick_dirs(&roots);

        // The new page picks while the (slow) deletion is still to run.
        let fresh = cache.join(format!("{PICK_DIR_PREFIX}new"));
        std::fs::create_dir_all(&fresh).expect("dir");
        std::fs::write(fresh.join("live.mov"), b"x").expect("file");

        assert_eq!(remove_pick_dirs(&roots, &snapshot), 1);
        assert!(!orphan.exists(), "the orphan goes");
        assert!(
            fresh.join("live.mov").exists(),
            "a later pick is never swept"
        );
        let _ = std::fs::remove_dir_all(&cache);
    }

    #[test]
    fn the_error_kinds_cross_the_bridge_as_a_tag() {
        let json = serde_json::to_string(&PickedFileError::RangeTooLarge { max: 5 }).unwrap();
        assert_eq!(json, r#"{"kind":"range-too-large","max":5}"#);
        let json = serde_json::to_string(&PickedFileError::OutsidePickerDirs).unwrap();
        assert_eq!(json, r#"{"kind":"outside-picker-dirs"}"#);
        let json = serde_json::to_string(&PickedFileError::NotFound).unwrap();
        assert_eq!(json, r#"{"kind":"not-found"}"#);
    }

    #[test]
    fn a_release_deletes_the_copy_and_its_emptied_directory() {
        let root = std::env::temp_dir().join(format!("canari-release-{}", std::process::id()));
        let pick = root.join(format!("{PICK_DIR_PREFIX}abc"));
        std::fs::create_dir_all(&pick).unwrap();
        let file = pick.join("IMG_0001.heic");
        std::fs::write(&file, b"bytes").unwrap();
        assert!(release_copy(&file, None).is_ok());
        assert!(!file.exists(), "the copy is deleted");
        assert!(!pick.exists(), "its emptied pick directory goes with it");
        assert!(
            release_copy(&file, None).is_err(),
            "a second delete of the file itself reports"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
