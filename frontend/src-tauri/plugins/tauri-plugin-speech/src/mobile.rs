use serde::{de::DeserializeOwned, Serialize};
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::{SpeechAnswer, SpeechAvailability};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_speech);

/// Registers the platform plugin class: Kotlin `SpeechPlugin` (on-device `SpeechRecognizer`) on
/// Android, Swift `SpeechPlugin` (`SFSpeechRecognizer`, on-device only) on iOS.
pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> crate::Result<Speech<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.tauri.speech", "SpeechPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_speech)?;
    Ok(Speech(handle))
}

/// Access to the system's offline speech recogniser.
pub struct Speech<R: Runtime>(PluginHandle<R>);

#[derive(Serialize)]
struct TranscribePayload {
    path: String,
    language: String,
}

impl<R: Runtime> Speech<R> {
    /// Whether this phone has an offline recogniser that can read a file.
    pub async fn availability(&self) -> crate::Result<SpeechAvailability> {
        self.0
            .run_mobile_plugin_async("availability", ())
            .await
            .map_err(Into::into)
    }

    /// Transcribes the WAV at `path` in `language`, on the device, and answers the text or a typed
    /// refusal. ASYNC: a long note takes a while and the blocking call would pin a runtime worker.
    pub async fn transcribe(&self, path: String, language: String) -> crate::Result<SpeechAnswer> {
        self.0
            .run_mobile_plugin_async("transcribe", TranscribePayload { path, language })
            .await
            .map_err(Into::into)
    }
}
