use serde::{ser::Serializer, Serialize};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
    /// The request itself is malformed: refused before any native call, with the reason named.
    #[error("transcription request refused: {0}")]
    BadRequest(&'static str),
    /// The temporary audio file could not be written or read back.
    #[cfg(mobile)]
    #[error("transcription audio file: {0}")]
    Io(#[from] std::io::Error),
    /// The app's cache directory could not be resolved.
    #[cfg(mobile)]
    #[error("transcription cache directory unavailable")]
    NoCacheDir,
    /// The app's data directory (where the kit lives) could not be resolved.
    #[cfg(mobile)]
    #[error("speech kit data directory unavailable")]
    NoDataDir,
    #[cfg(not(mobile))]
    #[error("the system speech recogniser is only available on mobile")]
    Unsupported,
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(self.to_string().as_ref())
    }
}
