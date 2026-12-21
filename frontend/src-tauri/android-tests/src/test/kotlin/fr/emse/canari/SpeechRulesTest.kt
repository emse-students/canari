package fr.emse.canari

import app.tauri.speech.LanguagePack
import app.tauri.speech.SpeechRefusals
import app.tauri.speech.isUnder
import app.tauri.speech.languageMatches
import app.tauri.speech.languagePackState
import app.tauri.speech.refusalForError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * THE OFFLINE RECOGNISER NEVER FALLS BACK TO A SERVER (charter principle 1): every error the
 * recogniser can raise becomes a typed refusal the page reads, and the network codes are `failed`,
 * never a retry on another engine.
 */
class SpeechRulesTest {
    @Test
    fun `the language errors mean a missing pack`() {
        assertEquals(SpeechRefusals.LANGUAGE_PACK_MISSING, refusalForError(12))
        assertEquals(SpeechRefusals.LANGUAGE_PACK_MISSING, refusalForError(13))
    }

    @Test
    fun `no match and a timeout mean no speech, a permission error means denied`() {
        assertEquals(SpeechRefusals.NO_SPEECH, refusalForError(7))
        assertEquals(SpeechRefusals.NO_SPEECH, refusalForError(6))
        assertEquals(SpeechRefusals.PERMISSION_DENIED, refusalForError(9))
    }

    @Test
    fun `the network and unknown codes are a plain failure`() {
        for (code in listOf(1, 2, 4, 10, 11, 14, 99)) {
            assertEquals(SpeechRefusals.FAILED, refusalForError(code))
        }
    }

    @Test
    fun `a listed regional tag answers the bare language asked for`() {
        assertTrue(languageMatches("fr", "fr-FR"))
        assertTrue(languageMatches("en", "en_GB"))
        assertFalse(languageMatches("fr", "en-US"))
        assertFalse(languageMatches("", "fr-FR"))
    }

    @Test
    fun `only an installed pack goes ahead`() {
        assertEquals(LanguagePack.INSTALLED, languagePackState("fr", listOf("fr-FR"), listOf("fr-FR", "en-US")))
        assertEquals(LanguagePack.DOWNLOADABLE, languagePackState("fr", listOf("en-US"), listOf("fr-FR", "en-US")))
        assertEquals(LanguagePack.ABSENT, languagePackState("fr", emptyList(), listOf("en-US")))
    }

    @Test
    fun `a file outside the cache directory is refused`() {
        assertTrue(isUnder("/data/cache", "/data/cache/speech/a.wav"))
        assertFalse(isUnder("/data/cache", "/data/cache-other/a.wav"))
        assertFalse(isUnder("/data/cache", "/data/files/a.wav"))
    }
}
