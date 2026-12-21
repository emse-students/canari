use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// A note's audio written to the app's cache directory for the native recogniser to read, deleted
/// when this value is dropped: on every path out of the command (an answer, a refusal, an error, the
/// page giving up), so a note's sound never outlives the one transcription that asked for it.
pub struct TempAudio {
    path: PathBuf,
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

impl TempAudio {
    /// Writes `bytes` under `dir` (created if missing) with a name no other call shares.
    pub fn write(dir: &Path, bytes: &[u8]) -> std::io::Result<Self> {
        log::debug!("speech: writing a temporary audio file, {} bytes", bytes.len());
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
    fn two_writes_never_share_a_name() {
        let dir = scratch("names");
        let a = TempAudio::write(&dir, b"a").unwrap();
        let b = TempAudio::write(&dir, b"b").unwrap();
        assert_ne!(a.path(), b.path());
        drop((a, b));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
