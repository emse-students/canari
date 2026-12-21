package app.tauri.speech

/**
 * The rules of the offline recogniser that need nothing from Android, so a JVM test can run them
 * (`android-tests/.../SpeechRulesTest.kt` compiles this directory). The numeric codes are
 * `android.speech.SpeechRecognizer.ERROR_*`, spelled out because this file must not import Android.
 */

/** The wire names of a refusal, the same set as `SpeechRefusal` in the plugin's `models.rs`. */
object SpeechRefusals {
    const val LANGUAGE_PACK_MISSING = "language-pack-missing"
    const val PERMISSION_DENIED = "permission-denied"
    const val OS_TOO_OLD = "os-too-old"
    const val NO_SPEECH = "no-speech"
    const val FAILED = "failed"
}

/** Maps a `SpeechRecognizer.ERROR_*` code to the typed refusal the page reads. */
fun refusalForError(code: Int): String =
    when (code) {
        // ERROR_SPEECH_TIMEOUT, ERROR_NO_MATCH
        6, 7 -> SpeechRefusals.NO_SPEECH
        // ERROR_INSUFFICIENT_PERMISSIONS
        9 -> SpeechRefusals.PERMISSION_DENIED
        // ERROR_LANGUAGE_NOT_SUPPORTED, ERROR_LANGUAGE_UNAVAILABLE
        12, 13 -> SpeechRefusals.LANGUAGE_PACK_MISSING
        // Everything else, the network codes included: an on-device recogniser should never raise
        // them, and when one does it is a defect to read in the log, never a reason to go online.
        else -> SpeechRefusals.FAILED
    }

/** Whether a language tag in the system's list (`fr-FR`) answers the one asked for (`fr`). */
fun languageMatches(asked: String, listed: String): Boolean {
    val a = asked.lowercase().replace('_', '-').substringBefore('-')
    val l = listed.lowercase().replace('_', '-').substringBefore('-')
    return a.isNotEmpty() && a == l
}

/** Where the offline pack of a language stands, from `RecognitionSupport`'s two lists. */
enum class LanguagePack { INSTALLED, DOWNLOADABLE, ABSENT }

/** `INSTALLED` goes ahead; the other two are the same refusal for now (the system's settings hold the pack). */
fun languagePackState(
    asked: String,
    installed: List<String>,
    supported: List<String>,
): LanguagePack =
    when {
        installed.any { languageMatches(asked, it) } -> LanguagePack.INSTALLED
        supported.any { languageMatches(asked, it) } -> LanguagePack.DOWNLOADABLE
        else -> LanguagePack.ABSENT
    }

/** The canonical WAV header the page writes (`encodeWav16`): the samples start after this many bytes. */
const val WAV_HEADER_BYTES = 44

/** A file the page names must sit directly under our own cache directory, never elsewhere. */
fun isUnder(parentCanonical: String, childCanonical: String): Boolean =
    childCanonical.startsWith(parentCanonical.trimEnd('/') + "/")
