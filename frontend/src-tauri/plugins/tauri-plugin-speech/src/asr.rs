#![cfg_attr(not(mobile), allow(dead_code))]
//! TinyASR as the engine of `transcribe`: a WAV in, the text out, entirely in this process.
//!
//! The engine is Telegram's TinyASR crate, pinned in `Cargo.toml`. It reads the three kit files
//! (`crate::kit`) from disk and runs on ONE thread (measured 0.10 x audio on a Mi 9T; four threads
//! gain 0.03 x for three more busy cores on a phone). Nothing here touches a network.

use crate::models::{SpeechAnswer, SpeechRefusal, WAV_HEADER_BYTES};
use std::path::Path;

/// How much audio is pushed between two draws of the text, in samples (5 s at 16 kHz): the same grain
/// as the web engine, and small enough that the pieces are pulled as they finish.
const PUSH_SAMPLES: usize = 80_000;

/// The samples of a canonical 16 kHz mono 16 bit WAV (already checked by `models::check_wav`), as the
/// engine reads them: floats in [-1, 1).
pub fn wav_samples(wav: &[u8]) -> Vec<f32> {
    wav[WAV_HEADER_BYTES.min(wav.len())..]
        .chunks_exact(2)
        .map(|b| f32::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0)
        .collect()
}

/// Joins recognised words the way the web engine does (`joinWords`): a space before a word unless it is
/// written joined to the previous one (Khmer syllables, Chinese characters).
pub fn join_words(words: &[tinyasr::Word]) -> String {
    let mut out = String::new();
    for (i, word) in words.iter().enumerate() {
        if i > 0 && !word.join {
            out.push(' ');
        }
        out.push_str(&word.text);
    }
    out
}

/// The text of a finished recognition, or the refusal it amounts to: nothing recognised is `no-speech`.
pub fn answer_of(words: &[tinyasr::Word]) -> SpeechAnswer {
    let text = join_words(words);
    let text = text.trim();
    if text.is_empty() {
        log::warn!("speech: the engine wrote nothing down");
        return SpeechAnswer::Refused {
            refusal: SpeechRefusal::NoSpeech,
        };
    }
    SpeechAnswer::Text {
        text: text.to_string(),
    }
}

/// Transcribes `wav` in `language` (a primary tag such as `fr`) with the kit files at `pack`, `vad` and
/// `para`. BLOCKING and CPU-bound: call it from a blocking task. A model the engine refuses, or a language
/// the pack does not hold, is `failed` and logged as an error; there is no second engine to try.
pub fn transcribe_wav(
    pack: &Path,
    vad: &Path,
    para: &Path,
    wav: &[u8],
    language: &str,
) -> SpeechAnswer {
    log::debug!(
        "speech: tinyasr starts, {} bytes of audio, language {language:?}",
        wav.len()
    );
    let mut models = match tinyasr::Models::load_file(pack, vad) {
        Ok(models) => models,
        Err(e) => {
            log::error!("speech: the TinyASR pack was refused by the engine: {e}");
            return SpeechAnswer::Refused {
                refusal: SpeechRefusal::Failed,
            };
        }
    };
    if let Err(e) = models.set_para_file(Some(para)) {
        // Punctuation only: the text is still right without it, and the user is told by the log.
        log::warn!("speech: the punctuation model was refused, text will be unpunctuated: {e}");
    }
    let mut file = match tinyasr::Transcription::new(&models, language, tinyasr::DEFAULT_BEAM) {
        Ok(file) => file,
        Err(e) => {
            log::error!("speech: TinyASR cannot start a recognition: {e}");
            return SpeechAnswer::Refused {
                refusal: SpeechRefusal::Failed,
            };
        }
    };
    let samples = wav_samples(wav);
    let mut words: Vec<tinyasr::Word> = Vec::new();
    for piece in samples.chunks(PUSH_SAMPLES) {
        file.push(piece);
        for done in file.by_ref() {
            words.extend(done);
        }
    }
    file.finish();
    for done in file.by_ref() {
        words.extend(done);
    }
    log::debug!("speech: tinyasr finished, {} words", words.len());
    answer_of(&words)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, join: bool) -> tinyasr::Word {
        tinyasr::Word {
            text: text.into(),
            start: 0.0,
            end: 0.0,
            join,
        }
    }

    #[test]
    fn samples_skip_the_header_and_scale_to_unit_range() {
        let mut wav = vec![0u8; WAV_HEADER_BYTES];
        for s in [0i16, 16384, -32768, 32767] {
            wav.extend_from_slice(&s.to_le_bytes());
        }
        let samples = wav_samples(&wav);
        assert_eq!(samples, vec![0.0, 0.5, -1.0, 32767.0 / 32768.0]);
    }

    #[test]
    fn an_odd_trailing_byte_is_dropped_not_misread() {
        let mut wav = vec![0u8; WAV_HEADER_BYTES];
        wav.extend_from_slice(&[1, 0, 9]);
        assert_eq!(wav_samples(&wav).len(), 1);
    }

    #[test]
    fn words_join_with_a_space_unless_written_joined() {
        let words = [
            word("Bonjour,", false),
            word("le", false),
            word("mon", false),
            word("de", true),
        ];
        assert_eq!(join_words(&words), "Bonjour, le monde");
        assert_eq!(join_words(&[]), "");
    }

    #[test]
    fn nothing_recognised_is_no_speech_and_text_is_trimmed() {
        assert_eq!(
            answer_of(&[]),
            SpeechAnswer::Refused {
                refusal: SpeechRefusal::NoSpeech
            }
        );
        assert_eq!(
            answer_of(&[word("  ", false)]),
            SpeechAnswer::Refused {
                refusal: SpeechRefusal::NoSpeech
            }
        );
        assert_eq!(
            answer_of(&[word("oui.", false)]),
            SpeechAnswer::Text {
                text: "oui.".into()
            }
        );
    }

    #[test]
    fn a_missing_pack_is_a_failure_the_engine_reports_not_a_panic() {
        let dir = tempfile::tempdir().unwrap();
        let none = dir.path().join("absent");
        let wav = vec![0u8; WAV_HEADER_BYTES + 64];
        assert_eq!(
            transcribe_wav(&none, &none, &none, &wav, "fr"),
            SpeechAnswer::Refused {
                refusal: SpeechRefusal::Failed
            }
        );
    }

    /// THE REAL ENGINE ON A REAL CLIP, run by hand (never in CI: it needs the 32 MB pack): fetch and
    /// inflate the kit files into a directory (the manifest's hashes), then
    ///
    /// `CANARI_TINYASR_DIR=<dir> CANARI_TINYASR_PACK=en-es-it-pt.tzf CANARI_TINYASR_LANG=en
    ///  CANARI_TINYASR_WAV=<16 kHz mono 16 bit wav> cargo test real_engine -- --ignored --nocapture`
    #[test]
    #[ignore = "needs the real kit files and a clip, see the doc comment"]
    fn real_engine_transcribes_a_real_clip() {
        let var = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k} is not set"));
        let dir = std::path::PathBuf::from(var("CANARI_TINYASR_DIR"));
        let wav = std::fs::read(var("CANARI_TINYASR_WAV")).unwrap();
        crate::models::check_wav(&wav).expect("the clip must be a canonical 16 kHz mono WAV");
        let started = std::time::Instant::now();
        let answer = transcribe_wav(
            &dir.join(var("CANARI_TINYASR_PACK")),
            &dir.join("silero_vad.onnx"),
            &dir.join("tinypar.tpar"),
            &wav,
            &var("CANARI_TINYASR_LANG"),
        );
        println!("TRANSCRIPT {answer:?} in {:?}", started.elapsed());
        assert!(matches!(answer, SpeechAnswer::Text { .. }), "{answer:?}");
    }

    #[test]
    fn the_vendored_engine_is_the_version_the_packs_were_built_for() {
        assert_eq!(tinyasr::version(), 10);
    }
}
