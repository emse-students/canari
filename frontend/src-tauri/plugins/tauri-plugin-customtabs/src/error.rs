use serde::{ser::Serializer, Serialize};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[cfg(mobile)]
    #[error(transparent)]
    PluginInvoke(#[from] tauri::plugin::mobile::PluginInvokeError),
    /// The payer page address is not an https Lydia address: refused before any native call.
    #[error("payer page refused: {0}")]
    PaymentUrlRefused(&'static str),
    #[cfg(not(mobile))]
    #[error("Custom Tabs / ASWebAuthenticationSession are only available on mobile")]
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
