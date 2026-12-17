package fr.emse.canari

import fr.emse.canari.mail.NATIVE_PAGE_AUTH_FAULT_KINDS
import fr.emse.canari.mail.NATIVE_PAGE_FAULT_KINDS
import fr.emse.canari.mail.NativeCursor
import fr.emse.canari.mail.NativeFaultOrigin
import fr.emse.canari.mail.nativeAddress
import fr.emse.canari.mail.pageFaultKind
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeInboxPage
import fr.emse.canari.mail.NativeMailFault
import fr.emse.canari.mail.NativeMailMode
import fr.emse.canari.mail.nativeMailModeOf
import fr.emse.canari.mail.NativeMailUnreadable
import fr.emse.canari.mail.NativeNoticeTexts
import fr.emse.canari.mail.NativeVaultRecord
import fr.emse.canari.mail.armMailOp
import fr.emse.canari.mail.authTokenOf
import fr.emse.canari.mail.claimMailOp
import fr.emse.canari.mail.faultCodeOf
import fr.emse.canari.mail.forgetMailOp
import fr.emse.canari.mail.guardedMailOp
import fr.emse.canari.mail.inboxPageOf
import fr.emse.canari.mail.nativeAuthRequest
import fr.emse.canari.mail.nativeBaselineOf
import fr.emse.canari.mail.nativeCreateWaitSetRequest
import fr.emse.canari.mail.nativeCursorOf
import fr.emse.canari.mail.nativeCursorText
import fr.emse.canari.mail.nativeDeltaStep
import fr.emse.canari.mail.nativeFaultOf
import fr.emse.canari.mail.nativeInboxPageRequest
import fr.emse.canari.mail.nativeIsReactionFragment
import fr.emse.canari.mail.nativeItemNumber
import fr.emse.canari.mail.nativeNextHighest
import fr.emse.canari.mail.nativeNoticeOf
import fr.emse.canari.mail.nativeRetryDelayMs
import fr.emse.canari.mail.nativeVaultAad
import fr.emse.canari.mail.nativeVaultFileName
import fr.emse.canari.mail.nativeVaultPlaintext
import fr.emse.canari.mail.nativeVaultRecordOf
import fr.emse.canari.mail.nativeVaultUserOf
import fr.emse.canari.mail.nativeWaitSetRequest
import fr.emse.canari.mail.soapEnvelope
import fr.emse.canari.mail.waitAnswerOf
import fr.emse.canari.mail.waitSetOf
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * THE NATIVE WATCHER SPEAKS THE PAGE'S PROTOCOL (mail lot 4b): the same requests as
 * `zimbraRequests.ts`, the answers in the shapes MEASURED on Partage on 2026-11-28 (a string `seq`
 * of "0", a wake `{a: [{id, changeid}], waitSet, seq}`), the same cursor file byte for byte, the same
 * delta proof, and the same notice words. A drift between the two watchers fails here.
 */
class NativeMailWatchTest {
    private fun body(name: String, inner: String) = JSONObject("{\"Body\":{\"$name\":$inner}}")

    @Test
    fun `the requests are the page's`() {
        assertEquals(
            JSONObject("""{"AuthRequest":{"_jsns":"urn:zimbraAccount","account":{"by":"name","_content":"ada@etu.emse.fr"},"password":{"_content":"pw"}}}""").toString(),
            JSONObject(nativeAuthRequest("ada@etu.emse.fr", "pw").toString()).toString(),
        )
        val create = nativeCreateWaitSetRequest("ada@etu.emse.fr").getJSONObject("CreateWaitSetRequest")
        assertEquals("m", create.getString("defTypes"))
        assertEquals("ada@etu.emse.fr", create.getJSONObject("add").getJSONArray("a").getJSONObject(0).getString("name"))
        val wait = nativeWaitSetRequest("ws1", "0").getJSONObject("WaitSetRequest")
        // 300 s, not the page's 60: no relay idle close on the native path, the longest hold measured.
        assertEquals(listOf("ws1", "0", 1, 300), listOf(wait.get("waitSet"), wait.get("seq"), wait.get("block"), wait.get("timeout")))
        val first = nativeInboxPageRequest(null).getJSONObject("SearchRequest")
        assertEquals("inid:\"2\"", first.getString("query"))
        assertEquals(listOf("message", "idDesc", 0, 50), listOf(first.get("types"), first.get("sortBy"), first.get("offset"), first.get("limit")))
        assertFalse(first.has("cursor"))
        val next = nativeInboxPageRequest("120").getJSONObject("SearchRequest").getJSONObject("cursor")
        assertEquals(listOf("120", "120"), listOf(next.get("id"), next.get("sortVal")))
        assertEquals(0, nativeInboxPageRequest("120").getJSONObject("SearchRequest").getInt("offset"))
    }

    @Test
    fun `the envelope carries the token only when there is one`() {
        val bare = soapEnvelope(JSONObject().put("NoOpRequest", JSONObject()), null)
        assertFalse(bare.has("Header"))
        val signed = soapEnvelope(JSONObject().put("NoOpRequest", JSONObject()), "tok")
        assertEquals("tok", signed.getJSONObject("Header").getJSONObject("context").getJSONObject("authToken").getString("_content"))
    }

    @Test
    fun `the measured answers are read`() {
        assertEquals("tok", authTokenOf(body("AuthResponse", """{"authToken":[{"_content":"tok"}]}""")))
        val ws = waitSetOf(body("CreateWaitSetResponse", """{"waitSet":"ws1","defTypes":"m","seq":"0"}"""))
        assertEquals(listOf("ws1", "0"), listOf(ws.id, ws.seq))
        val wake = waitAnswerOf(body("WaitSetResponse", """{"a":[{"id":"acc","changeid":"101"}],"waitSet":"ws1","seq":"7"}"""))
        assertEquals("7", wake.seq)
        assertTrue(wake.changed)
        assertFalse(wake.canceled)
        val idle = waitAnswerOf(body("WaitSetResponse", """{"waitSet":"ws1","seq":"7"}"""))
        assertFalse(idle.changed)
        assertTrue(waitAnswerOf(body("WaitSetResponse", """{"waitSet":"ws1","seq":"0","canceled":true}""")).canceled)
        try {
            waitAnswerOf(body("SearchResponse", "{}"))
            fail("a wait answered with something else is unreadable")
        } catch (_: NativeMailUnreadable) {
        }
    }

    @Test
    fun `a fault is classified as the page classifies it`() {
        val fault = JSONObject("""{"Body":{"Fault":{"Code":{"Value":"soap:Sender"},"Detail":{"Error":{"Code":"admin.NO_SUCH_WAITSET"}}}}}""")
        assertEquals("admin.NO_SUCH_WAITSET", faultCodeOf(fault))
        assertNull(faultCodeOf(body("AuthResponse", "{}")))
        val call = NativeFaultOrigin.CALL
        val auth = NativeFaultOrigin.AUTH
        assertEquals(NativeMailFault.WAIT_LOST, nativeFaultOf("admin.NO_SUCH_WAITSET", call))
        assertEquals(NativeMailFault.BAD_CREDENTIALS, nativeFaultOf("account.AUTH_FAILED", auth))
        assertEquals(NativeMailFault.BAD_CREDENTIALS, nativeFaultOf("account.CHANGE_PASSWORD", auth))
        assertEquals(NativeMailFault.SESSION_EXPIRED, nativeFaultOf("service.AUTH_EXPIRED", call))
        assertEquals(NativeMailFault.SESSION_EXPIRED, nativeFaultOf("service.AUTH_REQUIRED", call))
        assertEquals(NativeMailFault.OTHER, nativeFaultOf("service.FAILURE", call))
        // Review I1: the page's D8 - NO_SUCH_ACCOUNT answered TO THE SIGN-IN is a closed account;
        // answered to another call it is an ordinary not-found. ACCOUNT_INACTIVE is unavailable.
        assertEquals(NativeMailFault.ACCOUNT_CLOSED, nativeFaultOf("account.NO_SUCH_ACCOUNT", auth))
        assertEquals(NativeMailFault.OTHER, nativeFaultOf("account.NO_SUCH_ACCOUNT", call))
        assertEquals(NativeMailFault.UNAVAILABLE, nativeFaultOf("account.ACCOUNT_INACTIVE", auth))
        assertEquals("account_closed", pageFaultKind("account.NO_SUCH_ACCOUNT", auth))
        assertEquals("not_found", pageFaultKind("account.NO_SUCH_ACCOUNT", call))
        assertEquals("server", pageFaultKind("service.FAILURE", call))
    }

    @Test
    fun `the native fault table is the page's - both held to the one contract`() {
        // `libs/contracts/mail-fault-kinds.json`, which `mailErrors.test.ts` holds the page's table to.
        val file = java.io.File(System.getProperty("user.dir"), "../../../libs/contracts/mail-fault-kinds.json")
        assertTrue("the contract is at ${file.canonicalPath}", file.exists())
        val contract = JSONObject(file.readText())
        fun mapOf(o: JSONObject): Map<String, String> = o.keys().asSequence().associateWith { o.getString(it) }
        assertEquals(mapOf(contract.getJSONObject("call")), NATIVE_PAGE_FAULT_KINDS)
        assertEquals(mapOf(contract.getJSONObject("auth")), NATIVE_PAGE_AUTH_FAULT_KINDS)
    }

    @Test
    fun `a forget wins over the arms sent before it, and over none sent after it`() {
        // Second round, 2: the forget is ordered on ARRIVAL, not when the executor reaches it.
        val order = fr.emse.canari.mail.NativeVaultOrder()
        val before = order.armSent()
        order.forgetSent()
        val after = order.armSent()
        // The executor runs them in arrival order: the early arm, (the forget's erase), the late arm.
        assertFalse(order.sealIf(before) { true })
        assertTrue(order.eraseIf(null) {})
        assertTrue(order.sealIf(after) { true })
    }

    @Test
    fun `the run's own erase never removes a copy written after the one it opened`() {
        // Second round, minor 1.
        val order = fr.emse.canari.mail.NativeVaultOrder()
        val seenAtOpen = order.writeSeen()
        assertTrue(order.sealIf(order.armSent()) { true })
        var erased = false
        assertFalse(order.eraseIf(seenAtOpen) { erased = true })
        assertFalse(erased)
        assertTrue(order.eraseIf(order.writeSeen()) { erased = true })
        assertTrue(erased)
    }

    @Test
    fun `a failed seal is not a write`() {
        val order = fr.emse.canari.mail.NativeVaultOrder()
        val seen = order.writeSeen()
        assertFalse(order.sealIf(order.armSent()) { false })
        assertEquals(seen, order.writeSeen())
    }

    @Test
    fun `one address normalisation, the page's`() {
        assertEquals("ada@etu.emse.fr", nativeAddress("  Ada@Etu.EMSE.fr "))
        assertEquals(nativeAddress("ADA@etu.emse.fr"), nativeAddress("ada@etu.emse.fr"))
    }

    @Test
    fun `the cursor file is the page's, byte for byte, and another mailbox's is not this one's`() {
        // What the page's JSON.stringify({v, account, highest}) writes.
        val pageText = """{"v":1,"account":"ada@etu.emse.fr","highest":11}"""
        assertEquals(NativeCursor("ada@etu.emse.fr", 11), nativeCursorOf(pageText, "Ada@etu.emse.fr"))
        assertEquals(pageText, nativeCursorText(NativeCursor("Ada@etu.emse.fr", 11)))
        assertNull(nativeCursorOf(pageText, "bob@etu.emse.fr"))
        assertNull(nativeCursorOf(null, "ada@etu.emse.fr"))
        assertNull(nativeCursorOf("not json", "ada@etu.emse.fr"))
        assertNull(nativeCursorOf("""{"v":2,"account":"ada@etu.emse.fr","highest":11}""", "ada@etu.emse.fr"))
        assertNull(nativeCursorOf("""{"v":1,"account":"ada@etu.emse.fr","highest":-1}""", "ada@etu.emse.fr"))
    }

    private fun item(id: String, unread: Boolean = true) = NativeInboxItem(id, "-$id", "Sender $id", "s$id@emse.fr", "Subject $id", unread)

    @Test
    fun `the delta stops at the first id at or below the cursor, and pages by the last id`() {
        val cursor = NativeCursor("ada@etu.emse.fr", 10)
        val proven = nativeDeltaStep(NativeInboxPage(listOf(item("12"), item("11"), item("10"), item("9")), more = true), cursor)
        assertEquals(listOf("12", "11"), proven.above.map { it.id })
        assertTrue(proven.proven)
        assertNull(proven.nextAfter)
        val full = nativeDeltaStep(NativeInboxPage(listOf(item("30"), item("acc:99"), item("29")), more = true), cursor)
        assertEquals(listOf("30", "29"), full.above.map { it.id })
        assertEquals("29", full.nextAfter)
        assertNull(nativeDeltaStep(NativeInboxPage(listOf(item("30")), more = false), cursor).nextAfter)
        assertEquals(30L, nativeNextHighest(cursor, full.above))
        assertEquals(10L, nativeNextHighest(cursor, emptyList()))
    }

    @Test
    fun `the baseline is the first numeric id, 0 for an empty inbox`() {
        assertEquals(7L, nativeBaselineOf(NativeInboxPage(listOf(item("acc2:99"), item("7")), more = false)))
        assertEquals(0L, nativeBaselineOf(NativeInboxPage(emptyList(), more = false)))
        assertNull(nativeItemNumber("acc:1"))
        assertNull(nativeItemNumber(""))
        assertEquals(42L, nativeItemNumber("42"))
    }

    @Test
    fun `a search page is read in the measured message shape`() {
        val page = inboxPageOf(body("SearchResponse", """{"more":true,"m":[
            {"cid":"-12","cm":true,"d":12000,"e":[{"t":"f","a":"prof@emse.fr","p":"La Prof"}],"f":"u","fr":"…","id":"12","l":"2","rev":5,"s":100,"sf":"12","su":"Examen"},
            {"cid":"-11","d":11000,"e":[{"t":"t","a":"me@emse.fr"}],"f":"","id":"11","l":"2","su":""}]}"""))
        assertTrue(page.more)
        assertEquals(NativeInboxItem("12", "-12", "La Prof", "prof@emse.fr", "Examen", unread = true, fragment = "…"), page.items[0])
        assertEquals(NativeInboxItem("11", "-11", null, null, null, unread = false), page.items[1])
    }

    @Test
    fun `a reaction's fallback sentence is told from a mail - the page's isReactionNotice cases`() {
        for (reaction in listOf(
            "\uD83D\uDC4D Ana Martin reacted to your message:",
            "Ana Martin reacted to your message: ...",
            "Ana a r\u00e9agi \u00e0 votre message :",
            "Ana a r\u00e9agi \u00e0 ton message : > Salut",
            "Ana reacted via Gmail",
            "Ana a r\u00e9agi avec \uD83D\uDC4D",
            "Ana reacted with \uD83D\uDC4D\uD83D\uDC4D",
            "Ana reacted via Gmail.",
            "Ana\u00a0reacted via Gmail\u00a0",
            "\uD83D\uDC4D\uD83C\uDFFD Ana reacted via Gmail... Re: sujet",
        )) assertTrue(reaction, nativeIsReactionFragment(reaction))
        for (mail in listOf(
            "Ana reacted to your message: she liked the plan",
            "Ana reacted via Gmail. Aussi, la r\u00e9union est annul\u00e9e",
            "> Ana reacted via Gmail",
            "3 Ana reacted via Gmail",
            "Ana reacted via Gmail, la r\u00e9union est annul\u00e9e",
            "FYI, Ana reacted to your message:",
            "Ana a r\u00e9agi avec enthousiasme \u00e0 ton projet",
            "Ana reacted via Gmail and wrote a long answer",
            "Un a deux trois quatre cinq six sept reacted to your message:",
            "Salut, \u00e7a va ?",
            "",
        )) assertFalse(mail, nativeIsReactionFragment(mail))
        assertFalse(nativeIsReactionFragment(null))
    }

    @Test
    fun `a notice says the sender and the subject, never the body, and opens the conversation`() {
        val texts = NativeNoticeTexts("Expéditeur inconnu", "(sans objet)", "Nouveau mail")
        val n = nativeNoticeOf(item("12"), texts)!!.getOrThrow()
        assertEquals(listOf("Sender 12", "Subject 12", "Nouveau mail", "fr.emse.canari://mail/-12"), listOf(n.title, n.body, n.publicTitle, n.link))
        assertEquals(12, n.itemId)
        val bare = nativeNoticeOf(NativeInboxItem("13", null, null, null, null, true), texts)!!.getOrThrow()
        assertEquals(listOf("Expéditeur inconnu", "(sans objet)", "fr.emse.canari://mail"), listOf(bare.title, bare.body, bare.link))
        assertEquals("a@emse.fr", nativeNoticeOf(NativeInboxItem("14", null, null, "a@emse.fr", "s", true), texts)!!.getOrThrow().title)
        assertNull(nativeNoticeOf(item("acc:1"), texts))
        assertTrue(nativeNoticeOf(NativeInboxItem("15", "a/b", null, null, null, true), texts)!!.isFailure)
    }

    @Test
    fun `the retry ladder is the page's`() {
        assertEquals(listOf(2_000L, 4_000L, 8_000L, 256_000L, 300_000L, 300_000L), listOf(1, 2, 3, 8, 9, 50).map(::nativeRetryDelayMs))
    }

    @Test
    fun `the sealed copy is named as Rust erases it, and opens only as its account`() {
        assertEquals("vault_u1.bin", nativeVaultFileName("u1"))
        assertNull(nativeVaultFileName("../u1"))
        assertNull(nativeVaultFileName(""))
        assertEquals("u1", nativeVaultUserOf("vault_u1.bin"))
        assertNull(nativeVaultUserOf("cursor_u1.json"))
        assertNull(nativeVaultUserOf("vault_u1.bin.tmp"))
        assertNull(nativeVaultUserOf("vault_a/b.bin"))
        assertFalse(nativeVaultAad("u1").contentEquals(nativeVaultAad("u2")))
        val record = NativeVaultRecord("Ada@etu.emse.fr", "p\"w")
        assertEquals(NativeVaultRecord("ada@etu.emse.fr", "p\"w"), nativeVaultRecordOf(nativeVaultPlaintext(record)))
        assertNull(nativeVaultRecordOf("{}".toByteArray()))
        assertNull(nativeVaultRecordOf("x".toByteArray()))
    }

    @Test
    fun `a mail watch op that throws reaches its failure handler, never the thread`() {
        // An exception uncaught on any Android thread kills the whole app process (salvaged review of lot 5).
        val failures = mutableListOf<String>()
        guardedMailOp({ failures.add(it.javaClass.simpleName) }) { throw IllegalStateException("x") }.run()
        guardedMailOp({ failures.add(it.javaClass.simpleName) }) { throw StackOverflowError() }.run()
        var ran = false
        guardedMailOp({ failures.add("unexpected") }) { ran = true }.run()
        assertEquals(listOf("IllegalStateException", "StackOverflowError"), failures)
        assertTrue(ran)
    }

    @Test
    fun `an OutOfMemoryError is rethrown, and an interrupt is put back`() {
        val failures = mutableListOf<String>()
        assertThrows(OutOfMemoryError::class.java) {
            guardedMailOp({ failures.add("swallowed") }) { throw OutOfMemoryError() }.run()
        }
        assertTrue(failures.isEmpty())
        guardedMailOp({ failures.add(it.javaClass.simpleName) }) { throw InterruptedException() }.run()
        assertTrue(Thread.interrupted()) // read AND cleared: the flag was put back for the thread
        assertEquals(listOf("InterruptedException"), failures)
    }

    @Test
    fun `a claim answers handed, and a claim that throws answers claim-failed with the hold let go`() {
        val replies = mutableListOf<Pair<String, String>>()
        var holds = false
        claimMailOp("claim-1", { holds = it }, { assertTrue(holds) }, { k, c -> replies.add(k to c) }, {}).run()
        assertEquals(listOf("handed" to "claim-1"), replies)
        assertTrue(holds)

        replies.clear()
        holds = false
        val threw = mutableListOf<Throwable>()
        claimMailOp("claim-2", { holds = it }, { throw IllegalStateException("join") }, { k, c -> replies.add(k to c) }, { threw.add(it) }).run()
        assertEquals(listOf("claim-failed" to "claim-2"), replies)
        assertFalse(holds)
        assertEquals(1, threw.size)
    }

    @Test
    fun `an arm answers ok or failed, and an arm that throws answers failed`() {
        val replies = mutableListOf<Pair<String, String>>()
        armMailOp({ true }, { k, c -> replies.add(k to c) }, {}).run()
        armMailOp({ false }, { k, c -> replies.add(k to c) }, {}).run()
        val threw = mutableListOf<Throwable>()
        armMailOp({ throw IllegalStateException("keystore") }, { k, c -> replies.add(k to c) }, { threw.add(it) }).run()
        assertEquals(listOf("armed" to "ok", "armed" to "failed", "armed" to "failed"), replies)
        assertEquals(1, threw.size)
    }

    @Test
    fun `a forget that throws still tells the service, and one that returns leaves it to its body`() {
        var told = 0
        forgetMailOp({}, { told++ }, {}).run()
        assertEquals(0, told)
        val threw = mutableListOf<Throwable>()
        forgetMailOp({ throw IllegalStateException("erase") }, { told++ }, { threw.add(it) }).run()
        assertEquals(1, told)
        assertEquals(1, threw.size)
    }

    @Test
    fun `the estate's mail switch is read from the version document, absent or unknown read as off`() {
        assertEquals(NativeMailMode.ON, nativeMailModeOf("""{"version":"1.9.0","mail":{"mode":"on"}}"""))
        assertEquals(NativeMailMode.OFF, nativeMailModeOf("""{"version":"1.9.0","mail":{"mode":"off"}}"""))
        // The contract (version.service.ts): an absent or unknown value is off - an older server has no mail.
        assertEquals(NativeMailMode.OFF, nativeMailModeOf("""{"version":"1.7.0"}"""))
        assertEquals(NativeMailMode.OFF, nativeMailModeOf("""{"version":"1.9.0","mail":{"mode":"ON"}}"""))
        assertEquals(NativeMailMode.OFF, nativeMailModeOf("""{"version":"1.9.0","mail":"on"}"""))
        // Not a version document (the page's `parseServerVersionInfo` rule: a non-blank `version`):
        // no answer, retried - never read as either, so never an erase.
        for (body in listOf("<html>502</html>", "{}", """{"message":"x"}""", """{"version":"  ","mail":{"mode":"off"}}""")) {
            try {
                nativeMailModeOf(body)
                throw AssertionError("$body was read as a switch")
            } catch (_: NativeMailUnreadable) {
            }
        }
    }
}
