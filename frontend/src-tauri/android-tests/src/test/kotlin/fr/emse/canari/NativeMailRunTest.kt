package fr.emse.canari

import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.NativeEraseReason
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeMailMode
import fr.emse.canari.mail.NativeMailPorts
import fr.emse.canari.mail.NativeMailUnreadable
import fr.emse.canari.mail.NativeMailRun
import fr.emse.canari.mail.NativeRunEnd
import fr.emse.canari.mail.NativeStopped
import fr.emse.canari.mail.NativeVaultRecord
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * THE NATIVE RUN AGAINST A FAKE SERVER (lot 4b, the review of #4213): the real loop of
 * `mail/NativeMailRun.kt`, its ports faked - every answer the server could give, and what the run
 * does about it, with no Android and no network.
 */
class NativeMailRunTest {
    private class Fake : NativeMailPorts {
        var armed = true
        var stopped = false
        var cursor: String? = """{"v":1,"account":"ada@etu.emse.fr","highest":100}"""
        val requests = mutableListOf<String>()
        val erased = mutableListOf<NativeEraseReason>()
        val notified = mutableListOf<List<NativeInboxItem>>()
        val pauses = mutableListOf<Long>()

        /** `attempt` and `pause`, in the order the run called them. */
        val rhythm = mutableListOf<String>()
        var vaultOpens = 0

        /** The estate's mail switch, by the ask's number (1-based); every sign-in asks it first. */
        var mode: (Int) -> NativeMailMode = { NativeMailMode.ON }
        var modeAsks = 0

        /** The sign-ins asked of the server (the switch is asked before each). */
        val signIns get() = requests.count { it == "AuthRequest" }

        /** The sign-in's answer, by the sign-in's number (1-based). */
        var auth: (Int) -> JSONObject = { ok("AuthResponse", """{"authToken":[{"_content":"t"}]}""") }
        var createWaitSet: () -> JSONObject = { ok("CreateWaitSetResponse", """{"waitSet":"w1","seq":"0"}""") }

        /** The wait's answer, by the wait's number (1-based). */
        var wait: (Int) -> JSONObject = { stopped = true; throw NativeStopped() }
        var search: (String?) -> JSONObject = { ok("SearchResponse", """{"m":[],"more":false}""") }

        /** The notices shown (the durable list), what the recheck was asked, and what it cleared. */
        val shown = mutableListOf<Long>()
        val checkQueries = mutableListOf<String>()
        val cleared = mutableListOf<List<Long>>()
        val lines = mutableListOf<String>()
        val debugLines = mutableListOf<String>()
        val errorLines = mutableListOf<String>()

        /** The recheck's answer, by its query. */
        var check: (String) -> JSONObject = { ok("SearchResponse", """{"m":[],"more":false}""") }

        /** Stops the run at its Nth pause (the ladder would otherwise loop for ever). */
        var stopAtPause = 1

        /** The monotonic clock, and how long each wait holds on it (a normal wait: the full 300 s). */
        var clock = 0L
        var waitHoldsMs = 300_000L

        /** Whether a stopped run may release its wait set (a forget: not). */
        var releaseAllowed = true

        /** What the release after a stop does. */
        var release: () -> JSONObject = { ok("DestroyWaitSetResponse", "{}") }

        private fun count(name: String) = requests.count { it == name }

        override fun call(body: JSONObject, token: String?): JSONObject {
            checkStopped()
            val name = body.keys().next()
            requests += name
            return when (name) {
                "AuthRequest" -> auth(count(name))
                "CreateWaitSetRequest" -> createWaitSet()
                "WaitSetRequest" -> {
                    clock += waitHoldsMs
                    wait(count(name))
                }
                "SearchRequest" -> {
                    val query = body.getJSONObject(name).getString("query")
                    if (query.contains("item:")) {
                        requests[requests.size - 1] = "SearchRequest(check)"
                        checkQueries += query
                        check(query)
                    } else {
                        search(body.getJSONObject(name).optJSONObject("cursor")?.getString("id"))
                    }
                }
                else -> kotlin.error("unexpected $name")
            }
        }

        override fun callAfterStop(body: JSONObject, token: String): JSONObject {
            requests += body.keys().next()
            return release()
        }

        override fun releaseAllowed() = releaseAllowed

        override fun elapsedMs() = clock

        override fun mailMode(): NativeMailMode {
            checkStopped()
            modeAsks++
            return mode(modeAsks)
        }

        override fun openVault(): NativeVaultRecord? {
            vaultOpens++
            return if (armed) NativeVaultRecord("ada@etu.emse.fr", "pw") else null
        }

        override fun stillArmed() = armed

        override fun eraseVault(reason: NativeEraseReason) {
            erased += reason
            armed = false
        }

        override fun readCursor() = cursor

        override fun writeCursor(text: String): Boolean {
            cursor = text
            return true
        }

        override fun notify(fresh: List<NativeInboxItem>) {
            notified += fresh
            shown += fresh.map { it.id.toLong() }
        }

        override fun shownNotices(): List<Long> = shown.toList()

        override fun clearNotices(gone: List<Long>): MailGroupSummary {
            cleared += gone
            shown.removeAll(gone.toSet())
            return if (shown.isEmpty()) MailGroupSummary.CANCEL else MailGroupSummary.KEEP
        }

        override fun attemptStarting() {
            rhythm += "attempt"
        }

        override fun pause(ms: Long) {
            rhythm += "pause"
            pauses += ms
            if (pauses.size >= stopAtPause) {
                stopped = true
                throw NativeStopped()
            }
        }

        override fun checkStopped() {
            if (stopped) throw NativeStopped()
        }

        override fun log(line: String) {
            lines += line
        }

        override fun debug(line: String) {
            debugLines += line
        }

        override fun error(line: String) {
            errorLines += line
        }
    }

    companion object {
        fun ok(name: String, inner: String) = JSONObject("""{"Body":{"$name":$inner}}""")
        fun fault(code: String) = JSONObject("""{"Body":{"Fault":{"Detail":{"Error":{"Code":"$code"}}}}}""")
        fun page(vararg ids: Int, more: Boolean) = ok(
            "SearchResponse",
            """{"m":[${ids.joinToString(",") { """{"id":"$it","f":"u","su":"s","e":[{"t":"f","a":"b@c.fr"}]}""" }}],"more":$more}""",
        )
    }

    @Test
    fun `a copy erased while the run waits ends the run after that wait, with nothing more asked`() {
        // Review B1: the erase lands during the blocking wait; the run answers it at the wait's end.
        val fake = Fake()
        fake.wait = { fake.armed = false; ok("WaitSetResponse", """{"seq":"1","a":[{"id":"x"}]}""") }
        assertEquals(NativeRunEnd.DISARMED, NativeMailRun(fake).watch())
        assertEquals(listOf("AuthRequest", "CreateWaitSetRequest", "SearchRequest", "WaitSetRequest"), fake.requests)
        assertTrue(fake.notified.isEmpty())
    }

    @Test
    fun `a refused password at sign-in erases the copy and ends the run`() {
        val fake = Fake()
        fake.auth = { fault("account.AUTH_FAILED") }
        assertEquals(NativeRunEnd.REFUSED, NativeMailRun(fake).watch())
        assertEquals(listOf(NativeEraseReason.REFUSED), fake.erased)
    }

    @Test
    fun `a password change required at sign-in is a refusal - the copy goes and the run ends`() {
        // Review of #4213, P3-4: never a retry - the sealed password cannot sign in until changed.
        val fake = Fake()
        fake.auth = { fault("account.CHANGE_PASSWORD") }
        assertEquals(NativeRunEnd.REFUSED, NativeMailRun(fake).watch())
        assertEquals(listOf(NativeEraseReason.REFUSED), fake.erased)
    }

    @Test
    fun `a closed account at sign-in erases the copy and the cursor, as the page's D8`() {
        // Review I1.
        val fake = Fake()
        fake.auth = { fault("account.NO_SUCH_ACCOUNT") }
        assertEquals(NativeRunEnd.ACCOUNT_CLOSED, NativeMailRun(fake).watch())
        assertEquals(listOf(NativeEraseReason.ACCOUNT_CLOSED), fake.erased)
    }

    @Test
    fun `an inactive account ends the run and erases nothing`() {
        val fake = Fake()
        fake.auth = { fault("account.ACCOUNT_INACTIVE") }
        assertEquals(NativeRunEnd.UNAVAILABLE, NativeMailRun(fake).watch())
        assertTrue(fake.erased.isEmpty())
    }

    @Test
    fun `a session refused before any wait is a failure that pauses, never a sign-in loop`() {
        // Review I2: signing in again and again on a session that lapses at once locks an account.
        val fake = Fake()
        fake.createWaitSet = { fault("service.AUTH_EXPIRED") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals(1, fake.pauses.size)
        assertEquals(1, fake.requests.count { it == "AuthRequest" })
    }

    @Test
    fun `a session that lapses after a normal wait signs in again at once, from a freshly opened copy`() {
        // Review I2 and minor 9: the copy is opened at EACH sign-in, never held for the run.
        val fake = Fake()
        fake.wait = { n ->
            if (n == 1) ok("WaitSetResponse", """{"seq":"1"}""") else fault("service.AUTH_EXPIRED")
        }
        fake.auth = { n ->
            if (n == 2) {
                fake.stopped = true
                throw NativeStopped()
            }
            ok("AuthResponse", """{"authToken":[{"_content":"t"}]}""")
        }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertTrue(fake.pauses.isEmpty())
        assertEquals(2, fake.vaultOpens)
    }

    @Test
    fun `a stopped run releases its wait set on a connection the stop does not refuse`() {
        val fake = Fake()
        fake.wait = { n ->
            if (n == 1) ok("WaitSetResponse", """{"seq":"1"}""") else { fake.stopped = true; throw NativeStopped() }
        }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals("DestroyWaitSetRequest", fake.requests.last())
    }

    @Test
    fun `a forgotten run leaves without releasing its wait set`() {
        // Second round, 1: the release must never hold a forget up.
        val fake = Fake()
        fake.releaseAllowed = false
        fake.wait = { n ->
            if (n == 1) ok("WaitSetResponse", """{"seq":"1"}""") else { fake.stopped = true; throw NativeStopped() }
        }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertTrue("DestroyWaitSetRequest" !in fake.requests)
    }

    @Test
    fun `after a transport failure the stale wait set is not released`() {
        val fake = Fake()
        fake.wait = { throw java.io.IOException("reset") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertTrue("DestroyWaitSetRequest" !in fake.requests)
    }

    @Test
    fun `every attempt starts by telling the network flag, so an arrival before the pause is not lost`() {
        // 2026-12-06: the wifi returned 3 ms after a failed wait and before its pause began.
        val fake = Fake()
        fake.wait = { throw java.io.IOException("UnknownHost") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        // The sign-in turn, the wait that failed, and only then the pause that reads the flag.
        assertEquals(listOf("attempt", "attempt", "pause"), fake.rhythm)
    }

    @Test
    fun `a wait answered empty without blocking is a failure on the ladder, never a tight loop`() {
        // Second round, minor 8: the server answers at once, again and again.
        val fake = Fake()
        fake.waitHoldsMs = 10
        fake.stopAtPause = 3
        fake.wait = { ok("WaitSetResponse", """{"seq":"1"}""") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals(listOf(2_000L, 4_000L, 8_000L), fake.pauses)
        assertEquals(3, fake.requests.count { it == "WaitSetRequest" })
    }

    @Test
    fun `a change answered at once is read at once - the floor bounds empty answers only`() {
        val fake = Fake()
        fake.waitHoldsMs = 10
        fake.wait = { n ->
            if (n == 1) ok("WaitSetResponse", """{"seq":"1","a":[{"id":"x"}]}""") else { fake.stopped = true; throw NativeStopped() }
        }
        fake.search = { page(101, 100, more = false) }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertTrue(fake.pauses.isEmpty())
        assertEquals(1, fake.notified.size)
    }

    @Test
    fun `a notice whose mail was read elsewhere is cancelled at the next wake-up, the summary with the last`() {
        // Owner question 2026-12-01: a mail read in the webmail left its notice in the shade for good.
        val fake = Fake()
        fake.wait = { n ->
            when (n) {
                1, 2 -> ok("WaitSetResponse", """{"seq":"$n","a":[{"id":"x"}]}""")
                else -> { fake.stopped = true; throw NativeStopped() }
            }
        }
        // The delivery's wake lists 101 unread; the second wake is the read in the webmail.
        fake.search = { page(101, 100, more = false) }
        // 101 is no longer unread in the inbox: the check answers nothing for it.
        fake.check = { ok("SearchResponse", """{"m":[],"more":false}""") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals(listOf(listOf(101L)), fake.cleared)
        assertTrue(fake.shown.isEmpty())
        assertEquals(listOf("inid:\"2\" item:{101}"), fake.checkQueries)
        assertTrue(fake.lines.any { it.contains("checked 1, cancelled 1") && it.contains("summary cancelled") })
    }

    @Test
    fun `the recheck runs once at the start of a run, before the delta, and asks for exactly the listed ids`() {
        val fake = Fake()
        fake.shown += listOf(90L, 95L)
        // 95 is still unread in the inbox; 90 was read.
        fake.check = { ok("SearchResponse", """{"m":[{"id":"95","f":"u"},{"id":"90","f":""}],"more":false}""") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals(
            listOf("AuthRequest", "CreateWaitSetRequest", "SearchRequest(check)", "SearchRequest", "WaitSetRequest", "DestroyWaitSetRequest"),
            fake.requests,
        )
        assertEquals(listOf("inid:\"2\" item:{90,95}"), fake.checkQueries)
        assertEquals(listOf(listOf(90L)), fake.cleared)
        assertEquals(listOf(95L), fake.shown)
        assertTrue(fake.lines.any { it.contains("checked 2, cancelled 1") && it.contains("summary kept") })
    }

    @Test
    fun `nothing shown asks nothing, and a check that changes nothing logs at debug only`() {
        val fake = Fake()
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertTrue(fake.checkQueries.isEmpty())

        val kept = Fake()
        kept.shown += 95L
        kept.check = { ok("SearchResponse", """{"m":[{"id":"95","f":"u"}],"more":false}""") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(kept).watch())
        assertTrue(kept.cleared.isEmpty())
        assertTrue(kept.lines.none { it.startsWith("recheck") })
        assertTrue(kept.debugLines.any { it.contains("checked 1") })
    }

    @Test
    fun `an empty wake rechecks nothing - only a change does`() {
        val fake = Fake()
        fake.shown += 95L
        fake.check = { ok("SearchResponse", """{"m":[{"id":"95","f":"u"}],"more":false}""") }
        fake.wait = { n -> if (n == 1) ok("WaitSetResponse", """{"seq":"1"}""") else { fake.stopped = true; throw NativeStopped() } }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        // The start's recheck only.
        assertEquals(1, fake.checkQueries.size)
    }

    @Test
    fun `a refused or unprovable recheck cancels nothing and the watch goes on`() {
        val refused = Fake()
        refused.shown += 95L
        refused.check = { fault("mail.QUERY_PARSE_ERROR") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(refused).watch())
        assertTrue(refused.cleared.isEmpty())
        assertTrue(refused.pauses.isEmpty())
        assertTrue("WaitSetRequest" in refused.requests)
        assertTrue(refused.errorLines.any { it.startsWith("recheck") })

        val partial = Fake()
        partial.shown += listOf(95L, 96L)
        partial.check = { ok("SearchResponse", """{"m":[{"id":"96","f":"u"}],"more":true}""") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(partial).watch())
        assertTrue(partial.cleared.isEmpty())
        assertTrue(partial.errorLines.any { it.contains("partial page") })
    }

    @Test
    fun `a lapsed session at the recheck goes to the run's ladder like any call`() {
        val fake = Fake()
        fake.shown += 95L
        fake.check = { fault("service.AUTH_EXPIRED") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        // Before any wait: a failure that pauses, never a sign-in loop.
        assertEquals(1, fake.pauses.size)
        assertTrue(fake.cleared.isEmpty())
    }
    @Test
    fun `the mail switch off at the estate erases every copy and ends the run with no sign-in`() {
        // Re-review of #4213, P3-3: a phone rebooted after the mail was turned off, its app never opened.
        val fake = Fake()
        fake.mode = { NativeMailMode.OFF }
        assertEquals(NativeRunEnd.MAIL_OFF, NativeMailRun(fake).watch())
        assertEquals(0, fake.signIns)
        assertTrue(fake.requests.isEmpty())
        assertEquals(listOf(NativeEraseReason.MAIL_OFF), fake.erased)
    }

    @Test
    fun `an unreachable estate makes no sign-in - a transport failure on the ladder`() {
        val fake = Fake()
        fake.mode = { throw java.io.IOException("unreachable") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals(0, fake.signIns)
        assertEquals(1, fake.pauses.size)
        assertTrue(fake.erased.isEmpty())
    }

    @Test
    fun `an answer that is not the version document makes no sign-in - retried, never read as on`() {
        val fake = Fake()
        fake.mode = { throw NativeMailUnreadable("version HTTP 503") }
        assertEquals(NativeRunEnd.STOPPED, NativeMailRun(fake).watch())
        assertEquals(0, fake.signIns)
        assertEquals(1, fake.pauses.size)
        assertTrue(fake.erased.isEmpty())
    }

    @Test
    fun `a copy with no estate to ask ends the run with no sign-in and erases nothing`() {
        val fake = Fake()
        fake.mode = { NativeMailMode.NO_ESTATE }
        assertEquals(NativeRunEnd.NO_ESTATE, NativeMailRun(fake).watch())
        assertEquals(0, fake.signIns)
        assertTrue(fake.erased.isEmpty())
        // Said at ERROR level (the port), not as an info line carrying the word.
        assertTrue(fake.errorLines.any { it.contains("no estate") })
        assertTrue(fake.lines.none { it.contains("no estate") })
    }

    @Test
    fun `the switch is asked again before every sign-in - off at the second ends a running watch`() {
        // A watch nobody opened learns the switch at its next sign-in (the session lapsed), never later.
        val fake = Fake()
        fake.wait = { n ->
            if (n == 1) ok("WaitSetResponse", """{"seq":"1"}""") else fault("service.AUTH_EXPIRED")
        }
        fake.mode = { n -> if (n == 1) NativeMailMode.ON else NativeMailMode.OFF }
        assertEquals(NativeRunEnd.MAIL_OFF, NativeMailRun(fake).watch())
        assertEquals(2, fake.modeAsks)
        assertEquals(1, fake.signIns)
        assertEquals(listOf(NativeEraseReason.MAIL_OFF), fake.erased)
    }
}
