use tauri::{command, ipc::Channel, ipc::InvokeBody, ipc::Request, AppHandle, Runtime};

#[cfg(mobile)]
use tauri::Manager;

use crate::kit::{KitProgress, KitStatus};
#[cfg(mobile)]
use crate::SpeechExt;
use crate::{KitAnswer, SpeechAnswer, SpeechCapability};

#[cfg(mobile)]
use crate::{SpeechEngine, SpeechRefusal};

/// Whether this phone can transcribe a file offline at all, and with WHICH engine: the platform's own
/// recogniser where it has one (Android 13+, iOS), TinyASR where it has none. The page hides "Transcrire"
/// when `available` is false and draws the model steps (consent, download, removal) only for `tinyasr`.
#[command]
pub(crate) async fn speech_availability<R: Runtime>(
    app: AppHandle<R>,
) -> crate::Result<SpeechCapability> {
    log::debug!("speech: availability asked");
    #[cfg(mobile)]
    {
        let capability = capability(&app).await?;
        log::info!("speech: engine for this phone is {:?}", capability.engine);
        Ok(capability)
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// Asks the platform, then chooses the engine (`models::choose_engine`, the one place it is decided).
#[cfg(mobile)]
async fn capability<R: Runtime>(app: &AppHandle<R>) -> crate::Result<SpeechCapability> {
    let system = app.speech().availability().await?.available;
    let kit_usable = crate::kit::Kit::bundled().is_ok();
    let capability = crate::models::choose_engine(system, kit_usable);
    if capability.engine == Some(SpeechEngine::Tinyasr) {
        log::info!("speech: the platform has no file recogniser, TinyASR is the engine");
    } else if capability.engine.is_none() {
        log::warn!("speech: no engine: the platform has none and the kit is not a TinyASR one");
    }
    Ok(capability)
}

/// The app's data directory: where the kit lives (kept across launches, excluded from backup like the
/// rest of the app's private files).
#[cfg(mobile)]
fn data_dir<R: Runtime>(app: &AppHandle<R>) -> crate::Result<std::path::PathBuf> {
    app.path()
        .app_data_dir()
        .map_err(|_| crate::Error::NoDataDir)
}

/// What the kit still needs for `language`: no request, only the disk.
#[command]
pub(crate) async fn speech_kit_status<R: Runtime>(
    app: AppHandle<R>,
    language: String,
) -> crate::Result<KitStatus> {
    log::debug!("speech: kit status asked for {language:?}");
    #[cfg(mobile)]
    {
        crate::models::check_language(&language).map_err(crate::Error::BadRequest)?;
        let kit = crate::kit::Kit::bundled().map_err(|_| crate::Error::BadRequest("no kit"))?;
        let root = data_dir(&app)?;
        crate::kit::purge_stale(&kit, &root);
        crate::kit::status(&kit, &root, &language)
            .map_err(|_| crate::Error::BadRequest("the kit has no pack for this language"))
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, language);
        Err(crate::Error::Unsupported)
    }
}

/// Downloads and installs the pack `language` needs from `origin` (one of the estate's hosts, checked),
/// reporting progress on `on_progress`. `token` names this download for a later cancel. The answer carries a typed `fault` or none: never a rejection.
#[command]
pub(crate) async fn speech_kit_download<R: Runtime>(
    app: AppHandle<R>,
    language: String,
    origin: String,
    token: String,
    on_progress: Channel<KitProgress>,
) -> crate::Result<KitAnswer> {
    log::debug!("speech: kit download asked for {language:?}");
    #[cfg(mobile)]
    {
        crate::models::check_language(&language).map_err(crate::Error::BadRequest)?;
        let base = crate::kit::checked_origin(&origin).map_err(|reason| {
            log::warn!("speech: kit download refused: {reason}");
            crate::Error::BadRequest(reason)
        })?;
        let kit = crate::kit::Kit::bundled().map_err(|_| crate::Error::BadRequest("no kit"))?;
        let root = data_dir(&app)?;
        let result = crate::kit::install(&kit, &root, base, &language, &token, |progress| {
            if let Err(e) = on_progress.send(progress) {
                log::debug!("speech: a progress report had nobody to read it: {e}");
            }
        })
        .await;
        match result {
            Ok(()) => Ok(KitAnswer { fault: None }),
            Err(fault) => {
                if fault == crate::kit::KitFault::Aborted {
                    log::debug!("speech: kit download ended by the user");
                } else {
                    log::warn!("speech: kit download failed: {fault:?}");
                }
                Ok(KitAnswer { fault: Some(fault) })
            }
        }
    }
    #[cfg(not(mobile))]
    {
        let _ = (app, language, origin, token, on_progress);
        Err(crate::Error::Unsupported)
    }
}

/// Stops the kit download made with `token` at its next chunk. Idempotent; a token no download carries
/// is a no-op (and never stops a later download, which has a token of its own).
#[command]
pub(crate) async fn speech_kit_cancel(token: String) -> crate::Result<()> {
    crate::kit::request_cancel(&token);
    Ok(())
}

/// Deletes the kit from this phone, every language. Transcripts the user kept are text and stay.
#[command]
pub(crate) async fn speech_kit_remove<R: Runtime>(app: AppHandle<R>) -> crate::Result<KitAnswer> {
    log::debug!("speech: kit removal asked");
    #[cfg(mobile)]
    {
        let root = data_dir(&app)?;
        Ok(KitAnswer {
            fault: crate::kit::remove_all(&root).err(),
        })
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}

/// One TinyASR run at a time: the engine holds the model in memory, and two runs would double it.
#[cfg(mobile)]
static ENGINE_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Runs the TinyASR engine over the note, off the async runtime (it is CPU-bound for seconds).
#[cfg(mobile)]
async fn transcribe_with_tinyasr<R: Runtime>(
    app: &AppHandle<R>,
    wav: &[u8],
    language: &str,
) -> crate::Result<SpeechAnswer> {
    use std::sync::atomic::Ordering;
    let kit = crate::kit::Kit::bundled().map_err(|_| crate::Error::BadRequest("no kit"))?;
    let root = data_dir(app)?;
    let status = crate::kit::status(&kit, &root, language)
        .map_err(|_| crate::Error::BadRequest("the kit has no pack for this language"))?;
    if !status.ready {
        // The page downloads before it asks: reaching here means the pack was removed in between.
        log::warn!("speech: TinyASR asked to transcribe but its pack is not installed");
        return Ok(SpeechAnswer::Refused {
            refusal: SpeechRefusal::LanguagePackMissing,
        });
    }
    let [pack, vad, para] = kit
        .engine_paths(&root, language)
        .map_err(|_| crate::Error::BadRequest("the kit has no pack for this language"))?;
    if ENGINE_BUSY.swap(true, Ordering::SeqCst) {
        log::warn!("speech: a TinyASR run is already going, this one is refused");
        return Ok(SpeechAnswer::Refused {
            refusal: SpeechRefusal::Failed,
        });
    }
    struct Free;
    impl Drop for Free {
        fn drop(&mut self) {
            ENGINE_BUSY.store(false, std::sync::atomic::Ordering::SeqCst);
        }
    }
    let _free = Free;
    let wav = wav.to_vec();
    let tag = crate::kit::Kit::engine_language(language).to_string();
    let answer = tauri::async_runtime::spawn_blocking(move || {
        crate::asr::transcribe_wav(&pack, &vad, &para, &wav, &tag)
    })
    .await;
    match answer {
        Ok(answer) => Ok(answer),
        Err(e) => {
            log::error!("speech: the TinyASR task died: {e}");
            Ok(SpeechAnswer::Refused {
                refusal: SpeechRefusal::Failed,
            })
        }
    }
}

/// Transcribes a voice note on the device. The request BODY is the note as a 16 kHz mono 16 bit WAV
/// (raw bytes: a base64 string would add a third to a file that can be tens of megabytes), the
/// `language` header is a BCP 47 tag. On a phone with a system recogniser the audio is written to the
/// cache directory for it and deleted whatever happens; otherwise TinyASR reads it in memory and nothing
/// is written. The engine is the one `speech_availability` named: a refusal is the answer, never a retry
/// on the other engine.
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
        let engine = capability(&app).await?.engine;
        let answer = match engine {
            None => {
                log::warn!("speech: transcribe asked on a phone with no engine");
                Ok(SpeechAnswer::Refused {
                    refusal: SpeechRefusal::OsTooOld,
                })
            }
            Some(SpeechEngine::Tinyasr) => transcribe_with_tinyasr(&app, bytes, language).await,
            Some(SpeechEngine::System) => {
                let dir = app
                    .path()
                    .app_cache_dir()
                    .map_err(|_| crate::Error::NoCacheDir)?
                    .join(crate::temp_audio::SUBDIR);
                let audio = crate::temp_audio::TempAudio::write(&dir, bytes)?;
                let path = audio.path().to_string_lossy().into_owned();
                let answer = app.speech().transcribe(path, language.to_string()).await;
                // `audio` drops here, after the native side is done with the file.
                drop(audio);
                answer
            }
        };
        match &answer {
            Ok(SpeechAnswer::Text { text }) => {
                log::debug!("speech: transcribed, {} chars", text.chars().count())
            }
            Ok(SpeechAnswer::Refused { refusal }) => {
                log::warn!("speech: the recogniser refused: {refusal:?}")
            }
            Err(e) => log::warn!("speech: the plugin call failed: {e}"),
        }
        answer
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Err(crate::Error::Unsupported)
    }
}
