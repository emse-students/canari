use tauri::{command, ipc::InvokeBody, ipc::Request, AppHandle, Runtime};

#[cfg(mobile)]
use tauri::Manager;

#[cfg(mobile)]
use crate::SpeechExt;
use crate::{SpeechAnswer, SpeechAvailability};

/// Whether this phone can transcribe a file offline at all (Android 13 or later with the on-device
/// recogniser, iOS). The page hides "Transcrire" on `false`.
#[command]
pub(crate) async fn speech_availability<R: Runtime>(
    app: AppHandle<R>,
) -> crate::Result<SpeechAvailability> {
    log::debug!("speech: availability asked");
    #[cfg(mobile)]
    {
        app.speech().availability().await
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// Transcribes a voice note on the device. The request BODY is the note as a 16 kHz mono 16 bit WAV
/// (raw bytes: a base64 string would add a third to a file that can be tens of megabytes), the
/// `language` header is a BCP 47 tag. The audio is written to the cache directory for the native side,
/// read by the system recogniser in on-device mode, and deleted whatever happens.
#[command]
pub(crate) async fn transcribe<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> crate::Result<SpeechAnswer> {
    let InvokeBody::Raw(bytes) = request.body() else {
        log::warn!("speech: transcribe refused, the body is not raw bytes");
        return Err(crate::Error::BadRequest("audio must be sent as raw bytes"));
    };
    let language = request
        .headers()
        .get("language")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if let Err(reason) = crate::models::check_language(language) {
        log::warn!("speech: transcribe refused: {reason}");
        return Err(crate::Error::BadRequest(reason));
    }
    if let Err(reason) = crate::models::check_wav(bytes) {
        log::warn!("speech: transcribe refused: {reason}");
        return Err(crate::Error::BadRequest(reason));
    }
    log::debug!("speech: transcribe accepted, {} bytes", bytes.len());
    #[cfg(mobile)]
    {
        let dir = app
            .path()
            .app_cache_dir()
            .map_err(|_| crate::Error::NoCacheDir)?
            .join(crate::temp_audio::SUBDIR);
        let audio = crate::temp_audio::TempAudio::write(&dir, bytes)?;
        let path = audio.path().to_string_lossy().into_owned();
        let answer = app.speech().transcribe(path, language.to_string()).await;
        match &answer {
            Ok(SpeechAnswer::Text { text }) => {
                log::debug!("speech: transcribed, {} chars", text.chars().count())
            }
            Ok(SpeechAnswer::Refused { refusal }) => {
                log::warn!("speech: the recogniser refused: {refusal:?}")
            }
            Err(e) => log::warn!("speech: the plugin call failed: {e}"),
        }
        // `audio` drops here, after the native side is done with the file.
        drop(audio);
        answer
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}
