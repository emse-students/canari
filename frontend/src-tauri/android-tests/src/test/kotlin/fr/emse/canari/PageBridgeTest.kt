package fr.emse.canari

import fr.emse.canari.bridge.ArgType
import fr.emse.canari.bridge.PAGE_BRIDGE_ASKS
import fr.emse.canari.bridge.PAGE_BRIDGE_METHODS
import fr.emse.canari.bridge.PageBridgeMessage
import fr.emse.canari.bridge.WAKE_SESSION_NONE
import fr.emse.canari.bridge.answerScript
import fr.emse.canari.bridge.pageBridgeMessageAccepted
import fr.emse.canari.bridge.matchesSignature
import fr.emse.canari.bridge.pageBridgeScript
import fr.emse.canari.bridge.parsePageBridgeMessage
import fr.emse.canari.bridge.ringerModeScript
import fr.emse.canari.mail.mailBridgeOrigins
import java.io.File
import org.json.JSONObject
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
    fun aMessageForTheFourLaterBridgesFromAnotherOriginIsRefused() {
        for (bridge in listOf("canariIme", "canariPrivacyScreen", "canariCamera", "canariDeviceLock")) {
            assertTrue(bridge in PAGE_BRIDGE_METHODS)
            assertFalse(bridge, pageBridgeMessageAccepted(true, "https://example.org", release))
            assertFalse(bridge, pageBridgeMessageAccepted(false, "http://tauri.localhost", release))
        }
    }

    @Test
    fun anAskNeedsAnIdAndADocumentNonceAndAFireCarriesNeither() {
        fun call(json: String) = (parsePageBridgeMessage(json) as PageBridgeMessage.Call).call
        assertTrue(call("""{"b":"canariDeviceLock","m":"unlockedAndActive","a":[],"i":4,"n":99}""").matchesSignature())
        assertFalse(call("""{"b":"canariDeviceLock","m":"unlockedAndActive","a":[],"i":4}""").matchesSignature())
        assertFalse(call("""{"b":"canariPrivacyScreen","m":"set","a":[true],"n":99}""").matchesSignature())
    }

    @Test
    fun theScriptsTheShellRunsInThePageCarryNumbersAndBooleansOnly() {
        assertEquals("window.__canariRinger=2;window.dispatchEvent(new CustomEvent('canari:ringer'));", ringerModeScript(2))
        assertEquals("window.__canariRinger=-1;window.dispatchEvent(new CustomEvent('canari:ringer'));", ringerModeScript(-1))
        assertEquals("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(3,77,true);", answerScript(3, 77, true))
        // A text answer is a JSON string literal: a quote, a backslash or a newline cannot end the script.
        assertEquals("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(4,5,\"{\\\"a\\\":1}\");", answerScript(4, 5, "{\"a\":1}"))
        assertEquals("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(4,5,\"\");", answerScript(4, 5, ""))
        // canariWakes.begin answers the session as a bare integer, and -1 when it cannot be begun.
        assertEquals("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(6,7,12);", answerScript(6, 7, 12L))
        assertEquals("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(6,7,-1);", answerScript(6, 7, WAKE_SESSION_NONE))
        // A newline, a backslash, a quote and the JS line separators are all escaped inside the literal.
        for (raw in listOf("a\nb", "a\\b", "a\"b", "a\u2028b", "a\u2029b", "</script>")) {
            val s = answerScript(1, 2, raw)
            val literal = s.removePrefix("window.__canariBridgeAnswer&&window.__canariBridgeAnswer(1,2,").removeSuffix(");")
            assertTrue(raw, s.endsWith(");"))
            assertFalse(raw, literal.contains('\n') || literal.contains('\u2028') || literal.contains('\u2029'))
            // The literal decodes back to exactly what was sent.
            assertEquals(raw, org.json.JSONArray("[" + literal + "]").getString(0))
        }
    }

    // ---- the shared contract: libs/contracts/android-page-bridges.json ----

    private fun contract(): JSONObject =
        JSONObject(File(System.getProperty("user.dir"), "../../../libs/contracts/android-page-bridges.json").readText())

    private fun typeOf(name: String): ArgType = when (name) {
        "string" -> ArgType.STRING
        "int" -> ArgType.INT
        "bool" -> ArgType.BOOL
        "number" -> ArgType.NUMBER
        else -> throw AssertionError("unknown argument type $name")
    }

    private fun sample(t: ArgType): String = when (t) {
        ArgType.STRING -> "\"x\""
        ArgType.INT -> "7"
        ArgType.BOOL -> "true"
        ArgType.NUMBER -> "7.5"
    }

    private fun wrong(t: ArgType): String = when (t) {
        ArgType.STRING -> "1"
        ArgType.INT -> "\"x\""
        ArgType.BOOL -> "\"true\""
        ArgType.NUMBER -> "null"
    }

    private fun message(bridge: String, method: String, args: List<String>, ask: Boolean) =
        """{"b":"$bridge","m":"$method","a":[${args.joinToString(",")}]${if (ask) ""","i":5,"n":9""" else ""}}"""

    private fun call(text: String) = (parsePageBridgeMessage(text) as PageBridgeMessage.Call).call

    @Test
    fun theKotlinTableIsTheContract() {
        val bridges = contract().getJSONObject("bridges")
        assertEquals(bridges.keySet(), PAGE_BRIDGE_METHODS.keys)
        for (bridge in bridges.keySet()) {
            val methods = bridges.getJSONObject(bridge)
            assertEquals("methods of $bridge", methods.keySet(), PAGE_BRIDGE_METHODS.getValue(bridge).keys)
            for (method in methods.keySet()) {
                val spec = methods.getJSONObject(method)
                val types = (0 until spec.getJSONArray("args").length()).map { typeOf(spec.getJSONArray("args").getString(it)) }
                assertEquals("$bridge.$method", types, PAGE_BRIDGE_METHODS.getValue(bridge).getValue(method))
                assertEquals("$bridge.$method asks", spec.optBoolean("ask", false), (bridge to method) in PAGE_BRIDGE_ASKS)
            }
        }
    }

    @Test
    fun everyContractMethodDecodesWithItsTypesAndOnlyWithThem() {
        val bridges = contract().getJSONObject("bridges")
        var checked = 0
        for (bridge in bridges.keySet()) {
            val methods = bridges.getJSONObject(bridge)
            for (method in methods.keySet()) {
                val spec = methods.getJSONObject(method)
                val types = (0 until spec.getJSONArray("args").length()).map { typeOf(spec.getJSONArray("args").getString(it)) }
                val ask = spec.optBoolean("ask", false)
                assertTrue("$bridge.$method", call(message(bridge, method, types.map(::sample), ask)).matchesSignature())
                // An id on a notification, or none on a request, is refused.
                assertFalse("$bridge.$method id", call(message(bridge, method, types.map(::sample), !ask)).matchesSignature())
                // One argument short or over.
                if (types.isNotEmpty()) assertFalse("$bridge.$method short", call(message(bridge, method, types.dropLast(1).map(::sample), ask)).matchesSignature())
                assertFalse("$bridge.$method over", call(message(bridge, method, types.map(::sample) + "1", ask)).matchesSignature())
                // Each argument of another type, one at a time: refused, never coerced.
                for (i in types.indices) {
                    val args = types.mapIndexed { j, t -> if (j == i) wrong(t) else sample(t) }
                    assertFalse("$bridge.$method arg $i", call(message(bridge, method, args, ask)).matchesSignature())
                }
                checked++
            }
        }
        assertTrue("the contract is not empty", checked > 20)
    }

    @Test
    fun anIntegerIsNeverAFractionAndAnUnknownMethodIsRefused() {
        assertFalse(call("""{"b":"canariBack","m":"setOverlayDepth","a":[1.5]}""").matchesSignature())
        assertFalse(call("""{"b":"canariBack","m":"nope","a":[]}""").matchesSignature())
        assertFalse(call("""{"b":"canariMail","m":"set","a":["x"]}""").matchesSignature())
    }
}
