#[cfg(mobile)]
use tauri::Manager;
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

#[cfg(mobile)]
mod mobile;

mod asr;
mod commands;
mod error;
mod kit;
mod models;
#[cfg(any(mobile, test))]
mod temp_audio;

pub use error::{Error, Result};
pub use kit::{KitFault, KitProgress, KitStatus};
pub use models::{
    KitAnswer, SpeechAnswer, SpeechAvailability, SpeechCapability, SpeechEngine, SpeechRefusal,
};

#[cfg(mobile)]
use mobile::Speech;

/// Extension to reach the system's offline speech recogniser. Mobile only: there is no desktop
/// implementation (the commands answer `Error::Unsupported` there, and the page never asks).
#[cfg(mobile)]
pub trait SpeechExt<R: Runtime> {
    fn speech(&self) -> &Speech<R>;
}

#[cfg(mobile)]
impl<R: Runtime, T: Manager<R>> SpeechExt<R> for T {
    fn speech(&self) -> &Speech<R> {
        self.state::<Speech<R>>().inner()
    }
}

/// Initializes the plugin. NOTHING here ever reaches a network recogniser: Android uses
/// `createOnDeviceSpeechRecognizer`, iOS sets `requiresOnDeviceRecognition`, and both refuse as
/// `language-pack-missing` rather than fall back (charter principle 1, `docs/wiki/frontend/voice-transcription-native.md`).
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("speech")
        .invoke_handler(tauri::generate_handler![
            commands::speech_availability,
            commands::transcribe,
            commands::speech_kit_status,
            commands::speech_kit_download,
            commands::speech_kit_cancel,
            commands::speech_kit_remove
        ])
        .setup(|_app, _api| {
            #[cfg(mobile)]
            {
                // A note left by a process that died mid-transcription is plaintext: no call exists
                // yet, so everything in the directory is a leftover.
                match _app.path().app_cache_dir() {
                    Ok(dir) => {
                        temp_audio::purge(&dir.join(temp_audio::SUBDIR));
                    }
                    Err(e) => log::warn!("speech: cache directory unavailable, no purge: {e}"),
                }
                let speech = mobile::init(_app, _api)?;
                _app.manage(speech);
            }
            Ok(())
        })
        .build()
}
