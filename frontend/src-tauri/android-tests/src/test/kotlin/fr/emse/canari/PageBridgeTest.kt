package fr.emse.canari

import fr.emse.canari.bridge.PageBridgeMessage
import fr.emse.canari.bridge.answerScript
import fr.emse.canari.bridge.pageBridgeMessageAccepted
import fr.emse.canari.bridge.pageBridgeScript
import fr.emse.canari.bridge.parsePageBridgeMessage
import fr.emse.canari.bridge.ringerModeScript
import fr.emse.canari.mail.mailBridgeOrigins
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The six chrome-and-call bridges' transport: who is obeyed, what a message says, what the shim is told. */
class PageBridgeTest {
    private val release = mailBridgeOrigins(debug = false, devHost = "")

    @Test
    fun onlyTheAppsOwnTopFrameIsObeyed() {
        assertTrue(pageBridgeMessageAccepted(true, "http://tauri.localhost", release))
        // A frame of the app's own origin inside the page is not the page.
        assertFalse(pageBridgeMessageAccepted(false, "http://tauri.localhost", release))
        // Any other origin, a lookalike, an absent one: refused.
        assertFalse(pageBridgeMessageAccepted(true, "https://example.org", release))
        assertFalse(pageBridgeMessageAccepted(true, "http://tauri.localhost.evil.example", release))
        assertFalse(pageBridgeMessageAccepted(true, "null", release))
        assertFalse(pageBridgeMessageAccepted(true, null, release))
    }

    @Test
    fun theReleaseBuildListensToOneOriginOnly() {
        assertEquals(setOf("http://tauri.localhost"), release)
        assertFalse("*" in release)
    }

    @Test
    fun aCallIsReadWithItsTypedArguments() {
        val m = parsePageBridgeMessage("""{"b":"canariGestures","m":"setRightBand","a":[120,2000]}""")
        val call = (m as PageBridgeMessage.Call).call
        assertEquals("canariGestures", call.bridge)
        assertEquals("setRightBand", call.method)
        assertEquals(120, call.int(0))
        assertEquals(2000, call.int(1))
        assertNull(call.id)
    }

    @Test
    fun anArgumentOfAnotherTypeIsNeverCoerced() {
        val call = (parsePageBridgeMessage("""{"b":"canariTheme","m":"set","a":[1,"x",true]}""") as PageBridgeMessage.Call).call
        assertNull(call.str(0))
        assertNull(call.int(1))
        assertNull(call.bool(1))
        assertEquals(true, call.bool(2))
        assertNull(call.str(5))
    }

    @Test
    fun aRequestCarriesItsId() {
        val call = (parsePageBridgeMessage("""{"b":"canariCall","m":"isDndRegrantOwed","a":[],"i":7}""") as PageBridgeMessage.Call).call
        assertEquals(7, call.id)
    }

    @Test
    fun everythingElseIsRefusedWithAReason() {
        for (bad in listOf(null, "", "not json", "[]", "{}", """{"b":"x"}""", """{"m":"x"}""", """{"b":"","m":"x"}""")) {
            val m = parsePageBridgeMessage(bad)
            assertTrue("refused: $bad", m is PageBridgeMessage.Refused)
            assertFalse((m as PageBridgeMessage.Refused).why.isEmpty())
        }
    }

    @Test
    fun theShimIsInstalledForTheNamedBridgesOnly() {
        val script = pageBridgeScript("function canariBridgesInstall(){}", listOf("canariTheme", "canariAudio"))
        assertTrue(script.startsWith("function canariBridgesInstall(){}"))
        assertTrue(script.trimEnd().endsWith("""canariBridgesInstall(window,["canariTheme","canariAudio"]);"""))
        assertFalse("canariCall" in script)
    }

    @Test
    fun aNameIsQuotedNeverSplicedAsCode() {
        val script = pageBridgeScript("", listOf("a\");alert(1);(\""))
        assertTrue(script.contains("""["a\");alert(1);(\""]"""))
    }

    @Test
    fun theScriptsTheShellRunsInThePageCarryNumbersAndBooleansOnly() {
        assertEquals("window.__canariRinger=2;", ringerModeScript(2))
        assertEquals("window.__canariRinger=-1;", ringerModeScript(-1))
        assertEquals("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(3,true);", answerScript(3, true))
    }
}
