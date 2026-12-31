use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// A note's audio written to the app's cache directory for the native recogniser to read, deleted
/// when this value is dropped: on every path out of the command (an answer, a refusal, an error, the
/// page giving up), so a note's sound never outlives the one transcription that asked for it.
pub struct TempAudio {
    path: PathBuf,
}

/// The cache subdirectory every note's audio lives in, and the only one `purge` touches.
#[cfg(mobile)]
pub const SUBDIR: &str = "speech";

static COUNTER: AtomicU64 = AtomicU64::new(0);

impl TempAudio {
    /// Writes `bytes` under `dir` (created if missing) with a name no other call shares.
    pub fn write(dir: &Path, bytes: &[u8]) -> std::io::Result<Self> {
        log::debug!(
            "speech: writing a temporary audio file, {} bytes",
            bytes.len()
        );
        std::fs::create_dir_all(dir)?;
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = dir.join(format!("speech-{}-{n}.wav", std::process::id()));
        std::fs::write(&path, bytes)?;
        Ok(Self { path })
    }

    /// The file the native side reads.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

/// Deletes every file `TempAudio` could have left in `dir`: a process that died mid-transcription
/// leaves a plaintext voice note there. Run at the plugin's setup, before any call can exist, so
/// anything found is a leftover by construction (a proof, not a clock). Only `speech-*.wav` names go.
pub fn purge(dir: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        log::debug!("speech: no leftover directory to purge");
        return 0;
    };
    let mut removed = 0;
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with("speech-") && name.ends_with(".wav") {
            match std::fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) => log::warn!("speech: leftover audio not removed: {:?}", e.kind()),
            }
        }
    }
    log::debug!("speech: purged {removed} leftover audio file(s)");
    removed
}

impl Drop for TempAudio {
    fn drop(&mut self) {
        match std::fs::remove_file(&self.path) {
            Ok(()) => log::debug!("speech: temporary audio file removed"),
            Err(e) => log::warn!("speech: temporary audio file not removed: {:?}", e.kind()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!("canari-speech-test-{}-{tag}", std::process::id()))
    }

    #[test]
    fn the_file_exists_while_held_and_is_gone_after() {
        let dir = scratch("drop");
        let audio = TempAudio::write(&dir, b"abc").unwrap();
        let path = audio.path().to_path_buf();
        assert_eq!(std::fs::read(&path).unwrap(), b"abc");
        drop(audio);
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn purge_removes_leftover_notes_and_nothing_else() {
        let dir = scratch("purge");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("speech-1-0.wav"), b"old note").unwrap();
        std::fs::write(dir.join("speech-1-1.wav"), b"old note").unwrap();
        std::fs::write(dir.join("keep.txt"), b"other").unwrap();
        assert_eq!(purge(&dir), 2);
        assert!(!dir.join("speech-1-0.wav").exists());
        assert!(dir.join("keep.txt").exists());
        assert_eq!(purge(&dir.join("missing")), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_writes_never_share_a_name() {
        let dir = scratch("names");
        let a = TempAudio::write(&dir, b"a").unwrap();
        let b = TempAudio::write(&dir, b"b").unwrap();
        assert_ne!(a.path(), b.path());
        drop((a, b));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
