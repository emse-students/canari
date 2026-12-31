use serde::{Deserialize, Serialize};

/// Why the system recogniser declined, as the NATIVE side knows it. A refusal is an ANSWER the page
/// turns into a sentence, never a crash and never a reason to try another recogniser: the audio of a
/// message never goes to a server (charter principle 1).
///
/// - `LanguagePackMissing`: the offline pack of the language is not installed (or the system would
///   have to use its network recogniser, which is refused).
/// - `PermissionDenied`: the system's speech or microphone permission was declined.
/// - `OsTooOld`: Android before 13, which cannot read a file offline.
/// - `NoSpeech`: the recogniser heard nothing it could write down.
/// - `Failed`: anything else; the native log carries the reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SpeechRefusal {
    LanguagePackMissing,
    PermissionDenied,
    OsTooOld,
    NoSpeech,
    Failed,
}

/// What `transcribe` answers: the text, or a typed refusal. Deserialising here is the type boundary:
/// an answer the native side invents and this enum does not name fails the command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SpeechAnswer {
    Text { text: String },
    Refused { refusal: SpeechRefusal },
}

/// What `speech_availability` answers: whether this phone has an offline recogniser that can read a
/// file at all. A missing LANGUAGE pack is not part of it (that is a refusal at transcription time,
/// which the user reads and can act on).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechAvailability {
    pub available: bool,
}

/// Which engine a phone transcribes with. EXPLICIT and chosen once, by `choose_engine`: the page is
/// told, the logs name it, and a refusal of the chosen engine is the answer (never a retry on the other).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SpeechEngine {
    /// The platform's own offline recogniser (Android 13+, iOS): no model of ours, no download.
    System,
    /// Telegram's TinyASR over a hash-pinned pack (`crate::kit`): where the platform has no
    /// recogniser that reads a file (Android 12 and earlier).
    Tinyasr,
}

/// What `speech_availability` answers: whether this phone can transcribe at all, and with which engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SpeechCapability {
    pub available: bool,
    pub engine: Option<SpeechEngine>,
}

/// The ONE place the engine is chosen. The system recogniser wins wherever the platform has one (the
/// owner chose it on 2026-12-16 and it carries no model of ours); TinyASR is for the phones without one,
/// and only while the shipped manifest is a TinyASR kit (`kit_usable`), so the whisper rollback manifest
/// makes it vanish rather than run something it was not built for.
#[cfg_attr(not(mobile), allow(dead_code))]
pub fn choose_engine(system_available: bool, kit_usable: bool) -> SpeechCapability {
    let engine = if system_available {
        Some(SpeechEngine::System)
    } else if kit_usable {
        Some(SpeechEngine::Tinyasr)
    } else {
        None
    };
    SpeechCapability {
        available: engine.is_some(),
        engine,
    }
}

/// What the kit commands answer: no `fault` is success. A fault is an ANSWER the page types, never a
/// rejection to parse.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct KitAnswer {
    pub fault: Option<crate::kit::KitFault>,
}

/// The longest audio file handed to the recogniser (a 45 minute note at 16 kHz mono, 16 bit). A
/// bound, so a hostile page cannot fill the cache directory.
pub const MAX_WAV_BYTES: usize = 90 * 1024 * 1024;

/// The size of the canonical WAV header the page writes (`encodeWav16` on the web side); the native
/// side skips exactly this many bytes to reach the samples.
pub const WAV_HEADER_BYTES: usize = 44;

/// Checks that `bytes` are a canonical 16 kHz mono 16 bit PCM WAV of a bounded size, the only form the
/// native side reads. Returns the refusal reason.
pub fn check_wav(bytes: &[u8]) -> Result<(), &'static str> {
    if bytes.len() <= WAV_HEADER_BYTES {
        return Err("audio is empty");
    }
    if bytes.len() > MAX_WAV_BYTES {
        return Err("audio is too long");
    }
    if &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" || &bytes[12..16] != b"fmt " {
        return Err("audio is not a WAV file");
    }
    let format = u16::from_le_bytes([bytes[20], bytes[21]]);
    let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
    let rate = u32::from_le_bytes([bytes[24], bytes[25], bytes[26], bytes[27]]);
    let bits = u16::from_le_bytes([bytes[34], bytes[35]]);
    if format != 1 || channels != 1 || rate != 16_000 || bits != 16 {
        return Err("audio is not 16 kHz mono 16 bit PCM");
    }
    if &bytes[36..40] != b"data" {
        return Err("audio has no data chunk where expected");
    }
    Ok(())
}

/// A BCP 47 tag shaped like `fr` or `en-GB`: letters and digits in groups of at most eight, short
/// overall. It reaches a platform `Locale`, so nothing else passes.
pub fn check_language(tag: &str) -> Result<(), &'static str> {
    if tag.is_empty() || tag.len() > 16 {
        return Err("language tag has a bad length");
    }
    let mut groups = tag.split('-');
    let primary = groups.next().unwrap_or("");
    if !(2..=3).contains(&primary.len()) || !primary.chars().all(|c| c.is_ascii_lowercase()) {
        return Err("language tag has a bad primary subtag");
    }
    for g in groups {
        if g.is_empty() || g.len() > 8 || !g.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err("language tag has a bad subtag");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(samples: usize) -> Vec<u8> {
        let data = (samples * 2) as u32;
        let mut b = Vec::new();
        b.extend_from_slice(b"RIFF");
        b.extend_from_slice(&(36 + data).to_le_bytes());
        b.extend_from_slice(b"WAVEfmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&1u16.to_le_bytes());
        b.extend_from_slice(&16_000u32.to_le_bytes());
        b.extend_from_slice(&32_000u32.to_le_bytes());
        b.extend_from_slice(&2u16.to_le_bytes());
        b.extend_from_slice(&16u16.to_le_bytes());
        b.extend_from_slice(b"data");
        b.extend_from_slice(&data.to_le_bytes());
        b.extend(std::iter::repeat_n(0u8, samples * 2));
        b
    }

    #[test]
    fn every_refusal_round_trips_under_its_wire_name() {
        for (refusal, wire) in [
            (SpeechRefusal::LanguagePackMissing, "language-pack-missing"),
            (SpeechRefusal::PermissionDenied, "permission-denied"),
            (SpeechRefusal::OsTooOld, "os-too-old"),
            (SpeechRefusal::NoSpeech, "no-speech"),
            (SpeechRefusal::Failed, "failed"),
        ] {
            let json = format!(r#"{{"refusal":"{wire}"}}"#);
            let parsed: SpeechAnswer = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed, SpeechAnswer::Refused { refusal });
            assert_eq!(serde_json::to_string(&parsed).unwrap(), json);
        }
    }

    #[test]
    fn the_engine_is_chosen_once_system_first_and_never_without_a_kit() {
        assert_eq!(
            choose_engine(true, true),
            SpeechCapability {
                available: true,
                engine: Some(SpeechEngine::System)
            }
        );
        assert_eq!(
            choose_engine(true, false),
            SpeechCapability {
                available: true,
                engine: Some(SpeechEngine::System)
            }
        );
        assert_eq!(
            choose_engine(false, true),
            SpeechCapability {
                available: true,
                engine: Some(SpeechEngine::Tinyasr)
            }
        );
        assert_eq!(
            choose_engine(false, false),
            SpeechCapability {
                available: false,
                engine: None
            }
        );
        assert_eq!(
            serde_json::to_string(&SpeechEngine::Tinyasr).unwrap(),
            "\"tinyasr\""
        );
        assert_eq!(
            serde_json::to_string(&SpeechEngine::System).unwrap(),
            "\"system\""
        );
    }

    #[test]
    fn a_text_answer_round_trips() {
        let parsed: SpeechAnswer = serde_json::from_str(r#"{"text":"bonjour"}"#).unwrap();
        assert_eq!(
            parsed,
            SpeechAnswer::Text {
                text: "bonjour".into()
            }
        );
    }

    #[test]
    fn an_unknown_refusal_or_an_empty_answer_is_refused() {
        assert!(serde_json::from_str::<SpeechAnswer>(r#"{"refusal":"network"}"#).is_err());
        assert!(serde_json::from_str::<SpeechAnswer>(r#"{}"#).is_err());
    }

    #[test]
    fn a_canonical_wav_passes_and_anything_else_is_named() {
        assert_eq!(check_wav(&wav(100)), Ok(()));
        assert_eq!(check_wav(&wav(0)), Err("audio is empty"));
        let mut not_riff = wav(100);
        not_riff[0] = b'X';
        assert_eq!(check_wav(&not_riff), Err("audio is not a WAV file"));
        let mut stereo = wav(100);
        stereo[22] = 2;
        assert_eq!(
            check_wav(&stereo),
            Err("audio is not 16 kHz mono 16 bit PCM")
        );
        let mut rate = wav(100);
        rate[24] = 0x44;
        assert_eq!(check_wav(&rate), Err("audio is not 16 kHz mono 16 bit PCM"));
        let mut no_data = wav(100);
        no_data[36] = b'L';
        assert_eq!(
            check_wav(&no_data),
            Err("audio has no data chunk where expected")
        );
    }

    #[test]
    fn an_over_long_audio_is_refused() {
        let mut big = wav(10);
        big.resize(MAX_WAV_BYTES + 1, 0);
        assert_eq!(check_wav(&big), Err("audio is too long"));
    }

    #[test]
    fn language_tags_are_bcp47_shaped_or_refused() {
        for ok in ["fr", "en", "en-GB", "fr-FR", "zh-Hans-CN"] {
            assert_eq!(check_language(ok), Ok(()), "{ok}");
        }
        for bad in [
            "",
            "f",
            "FR",
            "fr_FR",
            "fr-",
            "en-GB-\"x",
            "fr-FR-123456789",
            "../../x",
        ] {
            assert!(check_language(bad).is_err(), "{bad}");
        }
    }
}
