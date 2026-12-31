#![cfg_attr(not(mobile), allow(dead_code))]
//! The TinyASR kit on the phone: which files the engine needs, where they live, and how they get there.
//!
//! THE MANIFEST IS THE WEB'S OWN (`frontend/src/lib/transcription/assets.manifest.json`, included at
//! compile time), so the page and the phone pin the very same bytes: a pack is downloaded from our own
//! origin, its size and SHA-256 are checked BEFORE anything is kept, and it is inflated under a bound.
//! One file per pack, never a mirror, never a third party (charter principle 1: a host that learns who
//! transcribes learns who sends voice notes).
//!
//! On disk, per kit version: `<name>` (the inflated file the engine reads) and `<name>.ok` (written LAST,
//! holding the pinned SHA-256 and the inflated length). A file is "installed" only when both agree, so a
//! kill mid-download leaves nothing that looks complete.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// The web's manifest, the one source of every size and hash below.
const MANIFEST_JSON: &str = include_str!("../../../../src/lib/transcription/assets.manifest.json");

/// The origins the kit may be fetched from: the estate's own hosts, the same ones the app's CSP
/// (`connect-src` in `tauri.conf.json`) lets the page reach; a test pins the two lists together. An
/// ALLOWLIST: the page names the origin, so a hostile page must not be able to name any other.
pub const KIT_ORIGINS: [&str; 4] = [
    "https://canari.emse.fr",
    "https://canari-emse.fr",
    "https://www.canari-emse.fr",
    "https://dev.canari-emse.fr",
];

/// The subdirectory of the app's data directory that holds every kit version.
pub const KIT_SUBDIR: &str = "speech-kit";

/// Why a kit operation ended without the kit. The same names as the web kit's faults
/// (`TranscriptionKitFault`), so the page types a failure without reading a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum KitFault {
    /// The user cancelled.
    Aborted,
    /// This build cannot run the engine the manifest names (the whisper rollback manifest).
    Unsupported,
    /// The server could not be reached, or answered with an error that is not "not found".
    Unreachable,
    /// The server answered, and the file is not there.
    NotFound,
    /// The bytes are not the pinned ones (size, hash or inflated bound). Never kept.
    Integrity,
    /// The device has no room, or a write was refused.
    Storage,
}

/// One file of the manifest.
#[derive(Debug, Clone, Deserialize)]
pub struct KitFile {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Deserialize)]
struct RawManifest {
    version: String,
    engine: String,
    packs: BTreeMap<String, String>,
    vad: String,
    punctuation: String,
    files: Vec<KitFile>,
}

/// The kit as the manifest describes it.
#[derive(Debug, Clone)]
pub struct Kit {
    pub version: String,
    packs: BTreeMap<String, String>,
    vad: String,
    punctuation: String,
    files: Vec<KitFile>,
}

/// What is installed, in the shape the page's `KitStatus` reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitStatus {
    /// Every file the language needs is installed.
    pub ready: bool,
    /// Compressed bytes still to fetch (what the consent names).
    pub missing_bytes: u64,
    /// Bytes on disk, every language: what a removal frees.
    pub stored_bytes: u64,
}

/// Download progress, sent over the command's channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitProgress {
    pub loaded_bytes: u64,
    pub total_bytes: u64,
}

impl Kit {
    /// The manifest compiled into this build. An engine other than `tinyasr` (the whisper rollback) is
    /// `Unsupported`: the rollback never makes the phone run an engine it was not built for.
    pub fn bundled() -> Result<Kit, KitFault> {
        Kit::from_json(MANIFEST_JSON)
    }

    /// Parses a manifest. Public so a test states the one it means.
    pub fn from_json(json: &str) -> Result<Kit, KitFault> {
        let raw: RawManifest = serde_json::from_str(json).map_err(|e| {
            log::error!("speech: the kit manifest does not parse: {e}");
            KitFault::Unsupported
        })?;
        if raw.engine != "tinyasr" {
            log::warn!(
                "speech: the kit manifest names engine {:?}, not tinyasr",
                raw.engine
            );
            return Err(KitFault::Unsupported);
        }
        let kit = Kit {
            version: raw.version,
            packs: raw.packs,
            vad: raw.vad,
            punctuation: raw.punctuation,
            files: raw.files,
        };
        // Every gzip file lands under its base name: two sharing one would overwrite each other. (The
        // WebAssembly builds of the manifest are the web's, never fetched here, and need no such name.)
        let mut names = std::collections::BTreeSet::new();
        for file in kit.files.iter().filter(|f| f.path.ends_with(".gz")) {
            if inflated_name(&file.path).is_none() || !names.insert(file.path.rsplit('/').next()) {
                log::error!(
                    "speech: the kit manifest has an unusable path {:?}",
                    file.path
                );
                return Err(KitFault::Unsupported);
            }
        }
        if !kit
            .version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        {
            log::error!("speech: the kit version is not a plain name");
            return Err(KitFault::Unsupported);
        }
        Ok(kit)
    }

    /// The files a run in `language` needs: its pack, the VAD and the punctuation model. The page sends
    /// a bare tag (`fr`, `en`); a region subtag is ignored. A language the kit holds no pack for is an
    /// error, never a guess.
    pub fn files_for(&self, language: &str) -> Result<Vec<&KitFile>, KitFault> {
        let primary = language.split('-').next().unwrap_or("");
        let Some(pack) = self.packs.get(primary) else {
            log::warn!("speech: the kit has no pack for {language:?}");
            return Err(KitFault::Unsupported);
        };
        let mut out = Vec::new();
        for path in [pack, &self.vad, &self.punctuation] {
            let Some(file) = self.files.iter().find(|f| &f.path == path) else {
                log::error!("speech: the manifest names {path:?} but does not list it");
                return Err(KitFault::Unsupported);
            };
            if inflated_name(&file.path).is_none() {
                log::error!("speech: the kit file {path:?} is not a plain gzip file");
                return Err(KitFault::Unsupported);
            }
            out.push(file);
        }
        Ok(out)
    }

    /// The pack's primary tag for `language`, as the engine is told it.
    pub fn engine_language(language: &str) -> &str {
        language.split('-').next().unwrap_or("")
    }

    /// The directory of this kit version under the app's data directory.
    pub fn dir(&self, root: &Path) -> PathBuf {
        root.join(KIT_SUBDIR).join(&self.version)
    }

    /// Where `file` is served: `<origin>/transcription/<version>/<path>`.
    pub fn url(&self, origin: &str, file: &KitFile) -> String {
        format!("{origin}/transcription/{}/{}", self.version, file.path)
    }

    /// The paths of the engine's three inputs for `language`, in the order `(pack, vad, punctuation)`.
    pub fn engine_paths(&self, root: &Path, language: &str) -> Result<[PathBuf; 3], KitFault> {
        let files = self.files_for(language)?;
        let dir = self.dir(root);
        let path_of = |f: &KitFile| dir.join(inflated_name(&f.path).unwrap_or_default());
        Ok([path_of(files[0]), path_of(files[1]), path_of(files[2])])
    }
}

/// The checked origin for a kit URL: one of `KIT_ORIGINS`, nothing else (no path, no port, no
/// other scheme).
pub fn checked_origin(origin: &str) -> Result<&'static str, &'static str> {
    let trimmed = origin.trim_end_matches('/');
    KIT_ORIGINS
        .iter()
        .find(|allowed| **allowed == trimmed)
        .copied()
        .ok_or("the kit origin is not one of the estate's hosts")
}

/// `fr-de.tzf` for `tinyasr/fr-de.tzf.gz`: the file the engine reads. `None` when the path is not a
/// plain `.gz` file name under a directory.
fn inflated_name(path: &str) -> Option<String> {
    let base = path.rsplit('/').next()?;
    let stem = base.strip_suffix(".gz")?;
    if stem.is_empty() || stem.starts_with('.') || stem.contains(['\\', ':']) {
        return None;
    }
    Some(stem.to_string())
}

/// The most a gzip file of `compressed_bytes` may inflate to: 8 times its size, never less than 16 MiB.
/// The SAME bound as the web's `inflateLimit` (`gunzip.ts`), derived from the pinned compressed size:
/// model files compress about 1:1 to 1:2, a bomb compresses 1000:1.
pub fn inflate_limit(compressed_bytes: u64) -> u64 {
    (16 * 1024 * 1024).max(compressed_bytes.saturating_mul(8))
}

/// Lowercase hex SHA-256 of `bytes`.
#[cfg(test)]
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Inflates the gzip file `src` into `dst`, refusing output past `limit` bytes. Returns the inflated
/// length. A refusal removes the partial `dst`.
pub fn inflate_file(src: &Path, dst: &Path, limit: u64) -> Result<u64, KitFault> {
    log::debug!("speech: inflating {:?}, limit {limit}", src.file_name());
    let input = std::fs::File::open(src).map_err(|e| {
        log::error!(
            "speech: the downloaded pack cannot be read back: {:?}",
            e.kind()
        );
        KitFault::Storage
    })?;
    let mut decoder = flate2::read::GzDecoder::new(std::io::BufReader::new(input));
    let mut out = std::fs::File::create(dst).map_err(|e| {
        log::error!(
            "speech: the inflated file cannot be created: {:?}",
            e.kind()
        );
        KitFault::Storage
    })?;
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    let result = loop {
        let n = match decoder.read(&mut buf) {
            Ok(0) => break Ok(total),
            Ok(n) => n,
            Err(e) => {
                log::error!("speech: the pack is not a valid gzip file: {:?}", e.kind());
                break Err(KitFault::Integrity);
            }
        };
        total += n as u64;
        if total > limit {
            log::error!("speech: a pack inflates past its bound of {limit} bytes");
            break Err(KitFault::Integrity);
        }
        if let Err(e) = out.write_all(&buf[..n]) {
            log::error!("speech: writing the inflated file failed: {:?}", e.kind());
            break Err(KitFault::Storage);
        }
    };
    drop(out);
    if result.is_err() {
        let _ = std::fs::remove_file(dst);
    }
    result
}

/// The marker of an installed file: its pinned hash and its inflated length.
fn marker_text(file: &KitFile, inflated_len: u64) -> String {
    format!("{} {inflated_len}\n", file.sha256)
}

/// Inflated length recorded by a valid marker for `file`, or `None` when the file is not installed
/// (no marker, another hash, or the inflated file's length is not the recorded one).
fn installed_len(dir: &Path, file: &KitFile) -> Option<u64> {
    let name = inflated_name(&file.path)?;
    let marker = std::fs::read_to_string(dir.join(format!("{name}.ok"))).ok()?;
    let (hash, len) = marker.trim().split_once(' ')?;
    let len: u64 = len.parse().ok()?;
    if hash != file.sha256 {
        return None;
    }
    let actual = std::fs::metadata(dir.join(&name)).ok()?.len();
    (actual == len).then_some(len)
}

/// What is installed and what `language` still needs. Reads only the disk: no request.
pub fn status(kit: &Kit, root: &Path, language: &str) -> Result<KitStatus, KitFault> {
    let needed = kit.files_for(language)?;
    let dir = kit.dir(root);
    let missing_bytes = needed
        .iter()
        .filter(|f| installed_len(&dir, f).is_none())
        .map(|f| f.bytes)
        .sum::<u64>();
    let stored_bytes = kit
        .files
        .iter()
        .filter_map(|f| installed_len(&dir, f))
        .sum::<u64>();
    Ok(KitStatus {
        ready: missing_bytes == 0,
        missing_bytes,
        stored_bytes,
    })
}

/// Deletes every kit version but the current one, and any half-written file of it. A user who never
/// transcribes again does not keep a superseded model.
pub fn purge_stale(kit: &Kit, root: &Path) {
    let base = root.join(KIT_SUBDIR);
    let Ok(entries) = std::fs::read_dir(&base) else {
        log::debug!("speech: no kit directory to purge");
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_name().to_string_lossy() != kit.version.as_str() {
            log::debug!("speech: removing a superseded kit directory");
            if let Err(e) = std::fs::remove_dir_all(&path) {
                log::warn!("speech: a superseded kit was not removed: {:?}", e.kind());
            }
            continue;
        }
        let Ok(inner) = std::fs::read_dir(&path) else {
            continue;
        };
        for file in inner.flatten() {
            if file.file_name().to_string_lossy().ends_with(".part") {
                let _ = std::fs::remove_file(file.path());
            }
        }
    }
}

/// Deletes the whole kit, every version and language. Idempotent.
pub fn remove_all(root: &Path) -> Result<(), KitFault> {
    log::debug!("speech: removing the kit");
    match std::fs::remove_dir_all(root.join(KIT_SUBDIR)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => {
            log::warn!("speech: the kit could not be removed: {:?}", e.kind());
            Err(KitFault::Storage)
        }
    }
}

/// One download at a time: a second is refused rather than interleaved over the same files.
static DOWNLOADING: AtomicBool = AtomicBool::new(false);
/// The token of the download the page cancelled. A cancel names ITS download (the page makes a fresh token
/// per download), so one that lands before the download starts still stops it, and a stale one can never
/// stop a later download: no ordering between the two IPC calls is assumed.
static CANCELLED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Asks the download made with `token` to stop at its next chunk.
pub fn request_cancel(token: &str) {
    log::debug!("speech: kit download cancel requested");
    match CANCELLED.lock() {
        Ok(mut cancelled) => *cancelled = Some(token.to_string()),
        Err(e) => log::error!("speech: the cancel flag is poisoned: {e}"),
    }
}

fn cancelled(token: &str) -> bool {
    CANCELLED
        .lock()
        .map(|c| c.as_deref() == Some(token))
        .unwrap_or(false)
}

struct DownloadGuard;

impl DownloadGuard {
    fn take() -> Option<DownloadGuard> {
        if DOWNLOADING.swap(true, Ordering::SeqCst) {
            return None;
        }
        Some(DownloadGuard)
    }
}

impl Drop for DownloadGuard {
    fn drop(&mut self) {
        DOWNLOADING.store(false, Ordering::SeqCst);
    }
}

/// Downloads and installs every file `language` still needs from `base` (an already checked origin),
/// reporting progress. Each file is kept ONLY after its size and SHA-256 match the manifest; a drop
/// mid-way keeps the files already installed, the next call fetches the rest.
///
/// Nothing here is a fallback: one URL per file, no mirror, no redirect followed. A host that does not
/// serve the kit is `NotFound`, an answer the user reads, never another host.
pub async fn install(
    kit: &Kit,
    root: &Path,
    base: &str,
    language: &str,
    token: &str,
    mut on_progress: impl FnMut(KitProgress),
) -> Result<(), KitFault> {
    log::debug!("speech: kit install requested for {language:?}");
    let Some(_guard) = DownloadGuard::take() else {
        log::warn!("speech: a kit download is already running, this one is refused");
        return Err(KitFault::Unsupported);
    };
    let needed = kit.files_for(language)?;
    let dir = kit.dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| {
        log::error!(
            "speech: the kit directory cannot be created: {:?}",
            e.kind()
        );
        KitFault::Storage
    })?;
    purge_stale(kit, root);
    let todo: Vec<&KitFile> = needed
        .into_iter()
        .filter(|f| installed_len(&dir, f).is_none())
        .collect();
    let total_bytes: u64 = todo.iter().map(|f| f.bytes).sum();
    if todo.is_empty() {
        log::debug!("speech: the kit is already installed");
        on_progress(KitProgress {
            loaded_bytes: 0,
            total_bytes: 0,
        });
        return Ok(());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(40))
        .build()
        .map_err(|e| {
            log::error!("speech: the download client cannot be built: {e}");
            KitFault::Unreachable
        })?;
    let mut loaded_before: u64 = 0;
    for file in todo {
        let url = kit.url(base, file);
        fetch_one(&client, &url, file, &dir, token, |loaded| {
            on_progress(KitProgress {
                loaded_bytes: loaded_before + loaded,
                total_bytes,
            })
        })
        .await?;
        loaded_before += file.bytes;
    }
    log::info!("speech: the kit for {language:?} is installed");
    Ok(())
}

/// Fetches one file to `<name>.gz.part`, verifies it, inflates it under its bound and writes the marker.
async fn fetch_one(
    client: &reqwest::Client,
    url: &str,
    file: &KitFile,
    dir: &Path,
    token: &str,
    mut on_loaded: impl FnMut(u64),
) -> Result<(), KitFault> {
    log::debug!("speech: fetching {:?}", file.path);
    let name = inflated_name(&file.path).ok_or(KitFault::Unsupported)?;
    let gz_part = dir.join(format!("{name}.gz.part"));
    let out_part = dir.join(format!("{name}.part"));
    let result = fetch_verified(client, url, file, &gz_part, token, &mut on_loaded).await;
    let result = match result {
        Ok(()) => {
            let (src, dst, limit) = (gz_part.clone(), out_part.clone(), inflate_limit(file.bytes));
            tauri::async_runtime::spawn_blocking(move || inflate_file(&src, &dst, limit))
                .await
                .map_err(|e| {
                    log::error!("speech: the inflate task failed: {e}");
                    KitFault::Storage
                })
                .and_then(|r| r)
        }
        Err(e) => Err(e),
    };
    let _ = std::fs::remove_file(&gz_part);
    let inflated = match result {
        Ok(len) => len,
        Err(e) => {
            let _ = std::fs::remove_file(&out_part);
            return Err(e);
        }
    };
    let finish = std::fs::rename(&out_part, dir.join(&name))
        .and_then(|()| std::fs::write(dir.join(format!("{name}.ok")), marker_text(file, inflated)));
    finish.map_err(|e| {
        log::error!(
            "speech: the installed file could not be finalised: {:?}",
            e.kind()
        );
        let _ = std::fs::remove_file(&out_part);
        KitFault::Storage
    })
}

/// Streams `url` into `part`, refusing more bytes than the manifest says, and checks the size and hash.
async fn fetch_verified(
    client: &reqwest::Client,
    url: &str,
    file: &KitFile,
    part: &Path,
    token: &str,
    on_loaded: &mut impl FnMut(u64),
) -> Result<(), KitFault> {
    let mut response = client.get(url).send().await.map_err(|e| {
        log::warn!("speech: the kit server could not be reached: {e}");
        KitFault::Unreachable
    })?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        log::warn!("speech: the host does not serve {:?}", file.path);
        return Err(KitFault::NotFound);
    }
    if !status.is_success() {
        log::warn!(
            "speech: the kit server answered {status} for {:?}",
            file.path
        );
        return Err(KitFault::Unreachable);
    }
    let mut out = std::fs::File::create(part).map_err(|e| {
        log::error!(
            "speech: the download file cannot be created: {:?}",
            e.kind()
        );
        KitFault::Storage
    })?;
    let mut hasher = Sha256::new();
    let mut received: u64 = 0;
    loop {
        if cancelled(token) {
            log::debug!("speech: kit download cancelled");
            return Err(KitFault::Aborted);
        }
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(e) => {
                log::warn!("speech: the kit download broke off: {e}");
                return Err(KitFault::Unreachable);
            }
        };
        received += chunk.len() as u64;
        if received > file.bytes {
            log::error!("speech: {:?} is larger than its pinned size", file.path);
            return Err(KitFault::Integrity);
        }
        hasher.update(&chunk);
        // Short local writes inside an async task: a 64 KiB chunk to flash is not worth a thread hop.
        out.write_all(&chunk).map_err(|e| {
            log::error!("speech: writing the download failed: {:?}", e.kind());
            KitFault::Storage
        })?;
        on_loaded(received);
    }
    drop(out);
    if received != file.bytes {
        log::error!(
            "speech: {:?} is {received} bytes, the manifest pins {}",
            file.path,
            file.bytes
        );
        return Err(KitFault::Integrity);
    }
    if hex(&hasher.finalize()) != file.sha256 {
        log::error!("speech: {:?} does not match its pinned SHA-256", file.path);
        return Err(KitFault::Integrity);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn gzip(bytes: &[u8]) -> Vec<u8> {
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        enc.write_all(bytes).unwrap();
        enc.finish().unwrap()
    }

    /// A manifest of three tiny files whose hashes the test computes from its own bytes.
    fn tiny_kit(pack: &[u8], vad: &[u8], para: &[u8]) -> (Kit, [Vec<u8>; 3]) {
        let gz = [gzip(pack), gzip(vad), gzip(para)];
        let entry = |path: &str, bytes: &Vec<u8>| {
            format!(
                r#"{{"path":"{path}","bytes":{},"sha256":"{}"}}"#,
                bytes.len(),
                sha256_hex(bytes)
            )
        };
        let json = format!(
            r#"{{"version":"v9","engine":"tinyasr","model":"tinyasr",
            "packs":{{"fr":"tinyasr/fr.tzf.gz"}},"vad":"tinyasr/v.onnx.gz","punctuation":"tinyasr/p.tpar.gz",
            "files":[{},{},{}]}}"#,
            entry("tinyasr/fr.tzf.gz", &gz[0]),
            entry("tinyasr/v.onnx.gz", &gz[1]),
            entry("tinyasr/p.tpar.gz", &gz[2])
        );
        (Kit::from_json(&json).unwrap(), gz)
    }

    /// Serves `routes` (path suffix -> status, body) over plain HTTP on a loopback port until dropped.
    fn serve(routes: Vec<(String, u16, Vec<u8>)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buf = [0u8; 2048];
                let n = std::io::Read::read(&mut stream, &mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                let (code, body) = routes
                    .iter()
                    .find(|(suffix, _, _)| path.ends_with(suffix.as_str()))
                    .map(|(_, c, b)| (*c, b.clone()))
                    .unwrap_or((404, Vec::new()));
                // A 302 carries its body as the Location, and no body of its own.
                let (location, body) = if code == 302 {
                    (
                        format!("Location: {}\r\n", String::from_utf8_lossy(&body)),
                        Vec::new(),
                    )
                } else {
                    (String::new(), body)
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {code} X\r\n{location}Content-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body);
            }
        });
        format!("http://{addr}")
    }

    /// Runs a future to the end, ONE AT A TIME: the download is single-flight by design, so two tests
    /// installing at once would refuse each other.
    fn run<T>(f: impl std::future::Future<Output = T>) -> T {
        static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        tauri::async_runtime::block_on(f)
    }

    #[test]
    fn the_bundled_manifest_is_the_web_one_and_names_the_french_pack() {
        let kit = Kit::bundled().expect("the shipped manifest is a tinyasr kit");
        let files = kit.files_for("fr").unwrap();
        assert_eq!(files[0].path, "tinyasr/fr-de.tzf.gz");
        assert_eq!(files[0].bytes, 32_274_593);
        assert_eq!(
            files[0].sha256,
            "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226"
        );
        assert_eq!(kit.files_for("fr-FR").unwrap()[0].path, files[0].path);
        assert_eq!(
            kit.files_for("en").unwrap()[0].path,
            "tinyasr/en-es-it-pt.tzf.gz"
        );
        assert!(matches!(kit.files_for("de"), Err(KitFault::Unsupported)));
    }

    #[test]
    fn a_whisper_manifest_is_not_a_native_kit() {
        let json = r#"{"version":"v2","engine":"whisper","packs":{},"vad":"","punctuation":"","files":[]}"#;
        assert_eq!(Kit::from_json(json).unwrap_err(), KitFault::Unsupported);
    }

    #[test]
    fn two_files_with_one_base_name_are_refused() {
        let json = r#"{"version":"v1","engine":"tinyasr","packs":{"fr":"a/x.gz"},"vad":"b/x.gz","punctuation":"c/y.gz",
          "files":[{"path":"a/x.gz","bytes":1,"sha256":"00"},{"path":"b/x.gz","bytes":1,"sha256":"00"},{"path":"c/y.gz","bytes":1,"sha256":"00"}]}"#;
        assert_eq!(Kit::from_json(json).unwrap_err(), KitFault::Unsupported);
    }

    #[test]
    fn the_origin_must_be_one_of_the_estates_hosts() {
        assert_eq!(
            checked_origin("https://canari-emse.fr"),
            Ok("https://canari-emse.fr")
        );
        assert_eq!(
            checked_origin("https://dev.canari-emse.fr/"),
            Ok("https://dev.canari-emse.fr")
        );
        for bad in [
            "http://canari-emse.fr",
            "https://evil.example",
            "https://canari-emse.fr.evil.example",
            "https://canari-emse.fr:8443",
            "https://canari-emse.fr/x",
            "",
        ] {
            assert!(checked_origin(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_allowed_origins_are_the_ones_the_csp_lets_the_page_reach() {
        let conf = include_str!("../../../tauri.conf.json");
        for origin in KIT_ORIGINS {
            assert!(
                conf.contains(&format!(" {origin} ")),
                "{origin} is not in the CSP"
            );
        }
    }

    #[test]
    fn the_inflate_bound_matches_the_web_rule() {
        assert_eq!(inflate_limit(1), 16 * 1024 * 1024);
        assert_eq!(inflate_limit(32_274_593), 32_274_593 * 8);
    }

    #[test]
    fn a_gzip_bomb_is_refused_past_its_bound_and_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("bomb.gz");
        std::fs::write(&src, gzip(&vec![0u8; 5 * 1024 * 1024])).unwrap();
        let dst = dir.path().join("out");
        assert_eq!(
            inflate_file(&src, &dst, 1024 * 1024),
            Err(KitFault::Integrity)
        );
        assert!(!dst.exists());
        assert_eq!(
            inflate_file(&src, &dst, 6 * 1024 * 1024),
            Ok(5 * 1024 * 1024)
        );
    }

    #[test]
    fn a_file_that_is_not_gzip_is_an_integrity_fault() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("x.gz");
        std::fs::write(&src, b"not gzip at all").unwrap();
        assert_eq!(
            inflate_file(&src, &dir.path().join("o"), 1 << 20),
            Err(KitFault::Integrity)
        );
    }

    #[test]
    fn install_verifies_inflates_and_reports_what_is_installed() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        let base = serve(vec![
            ("/v9/tinyasr/fr.tzf.gz".into(), 200, gz[0].clone()),
            ("/v9/tinyasr/v.onnx.gz".into(), 200, gz[1].clone()),
            ("/v9/tinyasr/p.tpar.gz".into(), 200, gz[2].clone()),
        ]);
        let root = tempfile::tempdir().unwrap();
        assert!(!status(&kit, root.path(), "fr").unwrap().ready);
        let mut last = None;
        run(install(&kit, root.path(), &base, "fr", "t", |p| {
            last = Some(p)
        }))
        .unwrap();
        let s = status(&kit, root.path(), "fr").unwrap();
        assert!(s.ready);
        assert_eq!(s.missing_bytes, 0);
        assert_eq!(s.stored_bytes, (10 + 9 + 10) as u64);
        let last = last.unwrap();
        assert_eq!(last.loaded_bytes, last.total_bytes);
        let [pack, vad, para] = kit.engine_paths(root.path(), "fr").unwrap();
        assert_eq!(std::fs::read(pack).unwrap(), b"PACK-bytes");
        assert_eq!(std::fs::read(vad).unwrap(), b"VAD-bytes");
        assert_eq!(std::fs::read(para).unwrap(), b"PARA-bytes");
        // A second call has nothing to fetch (the server is not even consulted).
        run(install(
            &kit,
            root.path(),
            "http://127.0.0.1:1",
            "fr",
            "t",
            |_| {},
        ))
        .unwrap();
    }

    #[test]
    fn bytes_that_are_not_the_pinned_ones_are_refused_and_never_kept() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        // A VALID gzip file of the same length with other content: only the SHA-256 can tell it from the
        // pinned one (a flipped byte would be caught by gzip's own checksum, proving nothing about ours).
        let tampered = gzip(b"EVIL-bytes");
        assert_eq!(tampered.len(), gz[0].len());
        let base = serve(vec![("/v9/tinyasr/fr.tzf.gz".into(), 200, tampered)]);
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            run(install(&kit, root.path(), &base, "fr", "t", |_| {})),
            Err(KitFault::Integrity)
        );
        assert!(!status(&kit, root.path(), "fr").unwrap().ready);
        let leftovers: Vec<_> = std::fs::read_dir(kit.dir(root.path()))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(leftovers.is_empty(), "left behind: {leftovers:?}");
    }

    #[test]
    fn a_longer_or_shorter_body_than_the_pinned_size_is_an_integrity_fault() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        for body in [
            [gz[0].clone(), vec![0]].concat(),
            gz[0][..gz[0].len() - 1].to_vec(),
        ] {
            let base = serve(vec![("/v9/tinyasr/fr.tzf.gz".into(), 200, body)]);
            let root = tempfile::tempdir().unwrap();
            assert_eq!(
                run(install(&kit, root.path(), &base, "fr", "t", |_| {})),
                Err(KitFault::Integrity)
            );
        }
    }

    #[test]
    fn a_missing_file_is_not_found_and_a_dead_host_is_unreachable() {
        let (kit, _) = tiny_kit(b"a", b"b", b"c");
        let root = tempfile::tempdir().unwrap();
        let base = serve(vec![]);
        assert_eq!(
            run(install(&kit, root.path(), &base, "fr", "t", |_| {})),
            Err(KitFault::NotFound)
        );
        let base = serve(vec![("/v9/tinyasr/fr.tzf.gz".into(), 503, vec![])]);
        assert_eq!(
            run(install(&kit, root.path(), &base, "fr", "t", |_| {})),
            Err(KitFault::Unreachable)
        );
        assert_eq!(
            run(install(
                &kit,
                root.path(),
                "http://127.0.0.1:1",
                "fr",
                "t",
                |_| {}
            )),
            Err(KitFault::Unreachable)
        );
    }

    #[test]
    fn a_redirect_is_not_followed_even_to_a_host_that_serves_the_right_bytes() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        let elsewhere = serve(vec![("/stolen".into(), 200, gz[0].clone())]);
        let base = serve(vec![(
            "/v9/tinyasr/fr.tzf.gz".into(),
            302,
            format!("{elsewhere}/stolen").into_bytes(),
        )]);
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            run(install(&kit, root.path(), &base, "fr", "t", |_| {})),
            Err(KitFault::Unreachable)
        );
    }

    #[test]
    fn a_marker_with_another_hash_or_a_cut_file_is_not_installed() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        let base = serve(vec![
            ("/v9/tinyasr/fr.tzf.gz".into(), 200, gz[0].clone()),
            ("/v9/tinyasr/v.onnx.gz".into(), 200, gz[1].clone()),
            ("/v9/tinyasr/p.tpar.gz".into(), 200, gz[2].clone()),
        ]);
        let root = tempfile::tempdir().unwrap();
        run(install(&kit, root.path(), &base, "fr", "t", |_| {})).unwrap();
        let dir = kit.dir(root.path());
        std::fs::write(dir.join("fr.tzf"), b"PACK").unwrap();
        assert!(!status(&kit, root.path(), "fr").unwrap().ready);
        std::fs::write(dir.join("fr.tzf"), b"PACK-bytes").unwrap();
        std::fs::write(dir.join("fr.tzf.ok"), "deadbeef 10\n").unwrap();
        assert!(!status(&kit, root.path(), "fr").unwrap().ready);
    }

    #[test]
    fn a_cancel_of_this_download_stops_it_even_before_it_starts_and_keeps_nothing() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        let base = serve(vec![("/v9/tinyasr/fr.tzf.gz".into(), 200, gz[0].clone())]);
        let root = tempfile::tempdir().unwrap();
        // The cancel and the install share one turn: the flag is one slot, and another test must not
        // overwrite it in between.
        let result = run(async {
            request_cancel("cancelled-first");
            install(&kit, root.path(), &base, "fr", "cancelled-first", |_| {}).await
        });
        assert_eq!(result, Err(KitFault::Aborted));
        assert!(!status(&kit, root.path(), "fr").unwrap().ready);
        assert!(std::fs::read_dir(kit.dir(root.path()))
            .unwrap()
            .next()
            .is_none());
    }

    #[test]
    fn a_cancel_of_another_download_does_not_stop_this_one() {
        let (kit, gz) = tiny_kit(b"PACK-bytes", b"VAD-bytes", b"PARA-bytes");
        let base = serve(vec![
            ("/v9/tinyasr/fr.tzf.gz".into(), 200, gz[0].clone()),
            ("/v9/tinyasr/v.onnx.gz".into(), 200, gz[1].clone()),
            ("/v9/tinyasr/p.tpar.gz".into(), 200, gz[2].clone()),
        ]);
        let root = tempfile::tempdir().unwrap();
        run(async {
            request_cancel("a-stale-token");
            install(&kit, root.path(), &base, "fr", "fresh-token", |_| {}).await
        })
        .unwrap();
        assert!(status(&kit, root.path(), "fr").unwrap().ready);
    }

    #[test]
    fn purge_stale_drops_other_versions_and_half_files() {
        let (kit, _) = tiny_kit(b"a", b"b", b"c");
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join(KIT_SUBDIR).join("v1");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("x"), b"x").unwrap();
        let cur = kit.dir(root.path());
        std::fs::create_dir_all(&cur).unwrap();
        std::fs::write(cur.join("a.gz.part"), b"x").unwrap();
        std::fs::write(cur.join("keep.tzf"), b"x").unwrap();
        purge_stale(&kit, root.path());
        assert!(!old.exists());
        assert!(!cur.join("a.gz.part").exists());
        assert!(cur.join("keep.tzf").exists());
    }

    #[test]
    fn remove_all_is_idempotent() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join(KIT_SUBDIR).join("v3")).unwrap();
        remove_all(root.path()).unwrap();
        remove_all(root.path()).unwrap();
        assert!(!root.path().join(KIT_SUBDIR).exists());
    }

    #[test]
    fn a_manifest_path_cannot_escape_the_kit_directory() {
        for bad in [
            "tinyasr/..gz",
            "tinyasr/.gz",
            "tinyasr/a\\b.gz",
            "tinyasr/plain",
        ] {
            assert_eq!(inflated_name(bad), None, "{bad}");
        }
        assert_eq!(
            inflated_name("tinyasr/fr-de.tzf.gz").as_deref(),
            Some("fr-de.tzf")
        );
    }
}
