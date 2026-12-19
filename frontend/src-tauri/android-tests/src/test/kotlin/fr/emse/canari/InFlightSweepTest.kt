package fr.emse.canari

import fr.emse.canari.push.InFlightReplies
import fr.emse.canari.push.InFlightReplies.SignedIn
import fr.emse.canari.push.InFlightSweep
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The record-then-decide sequence of a native quick reply, driven end to end on a map standing in
 * for the SharedPreferences file (#4974 items 5 and 8). A process killed mid-handler is a test that
 * never calls `clear`; the next process is a sweep with another process id.
 */
class InFlightSweepTest {
    private class Prefs : InFlightSweep.Records {
        val map = linkedMapOf<String, String>()
        override fun all() = map.toMap()
        override fun put(replyId: String, json: String): Boolean { map[replyId] = json; return true }
        override fun remove(replyId: String): Boolean { map.remove(replyId); return true }
    }

    private class Screen : InFlightSweep.Banner {
        val answered = mutableListOf<Pair<String, Long>>()
        val reposted = mutableListOf<String>()
        override fun answered(entry: InFlightReplies.Entry, receivedAt: Long) { answered += entry.replyId to receivedAt }
        override fun repostPending(entry: InFlightReplies.Entry): Long? { reposted += entry.replyId; return null }
    }

    private val log = object : InFlightSweep.Logger {
        val lines = mutableListOf<String>()
        override fun d(msg: String) { lines += "D $msg" }
        override fun i(msg: String) { lines += "I $msg" }
        override fun w(msg: String) { lines += "W $msg" }
        override fun e(msg: String) { lines += "E $msg" }
    }

    private fun entry(id: String, account: String, process: String) =
        InFlightReplies.Entry(id, "group-a", "secret text", 10L, 5L, 6L, account, process)

    // ---- item 8: a record naming another account than the signed-in file ----

    @Test
    fun aRecordOfAnotherAccountIsDroppedUnreadAndNeverRePosted() {
        val prefs = Prefs()
        InFlightSweep.record(prefs, entry("r1", "alice", "dead"), log)
        val screen = Screen()
        InFlightSweep.sweep(prefs, "me", SignedIn.Account("bob"), { emptyMap() }, screen, log)
        assertEquals(emptyMap<String, String>(), prefs.map)
        assertEquals(emptyList<String>(), screen.reposted)
        assertEquals(emptyList<Pair<String, Long>>(), screen.answered)
        assertEquals(true, log.lines.any { it.startsWith("W sweepAtStart: reply id=r1") && "no longer signed in" in it })
    }

    @Test
    fun anUnreadableSignedInFileKeepsTheRecordForTheNextStart() {
        val prefs = Prefs()
        InFlightSweep.record(prefs, entry("r1", "alice", "dead"), log)
        val screen = Screen()
        InFlightSweep.sweep(prefs, "me", SignedIn.Unknown, { emptyMap() }, screen, log)
        assertEquals(setOf("r1"), prefs.map.keys)
        assertEquals(emptyList<String>(), screen.reposted)
        assertEquals(true, log.lines.any { it.startsWith("W sweepAtStart: the signed-in account could not be read") })
    }

    // ---- item 5: the handler killed between the record and the decision ----

    @Test
    fun aHandlerKilledAfterTheRecordIsDecidedByTheNextProcessAndRepostedPending() {
        val prefs = Prefs()
        InFlightSweep.record(prefs, entry("r1", "alice", "dead"), log) // enqueue ran, then the kill: no clear
        val screen = Screen()
        InFlightSweep.sweep(prefs, "me", SignedIn.Account("alice"), { emptyMap() }, screen, log)
        assertEquals(listOf("r1"), screen.reposted)
        assertEquals(emptyMap<String, String>(), prefs.map)
    }

    @Test
    fun aKilledHandlersReplyFoundDeliveredAnswersItsBannerWithTheServerTime() {
        val prefs = Prefs()
        InFlightSweep.record(prefs, entry("r1", "alice", "dead"), log)
        val screen = Screen()
        InFlightSweep.sweep(prefs, "me", SignedIn.Account("alice"), { mapOf("r1" to 77L) }, screen, log)
        assertEquals(listOf("r1" to 77L), screen.answered)
        assertEquals(emptyList<String>(), screen.reposted)
        assertEquals(emptyMap<String, String>(), prefs.map)
    }

    @Test
    fun theRecordSurvivesTheRoundTripWithEveryFieldTheBannerIsRedrawnFrom() {
        val prefs = Prefs()
        val e = entry("r1", "alice", "dead")
        InFlightSweep.record(prefs, e, log)
        assertEquals(e, InFlightSweep.decode("r1", prefs.map.getValue("r1"), log))
    }

    @Test
    fun aSweepIsIdempotentAndNeverTouchesALiveHandlersRecord() {
        val prefs = Prefs()
        InFlightSweep.record(prefs, entry("dead", "alice", "old"), log)
        InFlightSweep.record(prefs, entry("live", "alice", "me"), log)
        val screen = Screen()
        repeat(2) { InFlightSweep.sweep(prefs, "me", SignedIn.Account("alice"), { emptyMap() }, screen, log) }
        assertEquals(listOf("dead"), screen.reposted)
        assertEquals(setOf("live"), prefs.map.keys)
    }

    @Test
    fun aBannerThatThrowsKeepsItsRecordForTheNextStartAndSaysSo() {
        val prefs = Prefs()
        InFlightSweep.record(prefs, entry("r1", "alice", "dead"), log)
        val boom = object : InFlightSweep.Banner {
            override fun answered(entry: InFlightReplies.Entry, receivedAt: Long) {}
            override fun repostPending(entry: InFlightReplies.Entry): Long? = throw IllegalStateException("x")
        }
        InFlightSweep.sweep(prefs, "me", SignedIn.Account("alice"), { null }, boom, log)
        assertEquals(setOf("r1"), prefs.map.keys)
        assertEquals(true, log.lines.any { it.startsWith("E sweepAtStart: reply id=r1") })
    }

    // ---- the handler's own order: record BEFORE the work, clear AFTER the decision ----

    private class Journal : InFlightSweep.Records {
        val events = mutableListOf<String>()
        val map = linkedMapOf<String, String>()
        override fun all() = map.toMap()
        override fun put(replyId: String, json: String): Boolean { events += "record"; map[replyId] = json; return true }
        override fun remove(replyId: String): Boolean { events += "clear"; map.remove(replyId); return true }
    }

    @Test
    fun theRecordIsWrittenBeforeTheSendAndClearedAfterTheDecision() {
        val j = Journal()
        InFlightSweep.around(j, entry("r1", "alice", "me"), log) {
            j.events += "send"
            assertEquals(setOf("r1"), j.map.keys)
            j.events += "decide"
        }
        assertEquals(listOf("record", "send", "decide", "clear"), j.events)
    }

    @Test
    fun anEarlyReturnOrAThrowInTheHandlerStillClears() {
        val j = Journal()
        fun early(): Int { InFlightSweep.around(j, entry("r1", "alice", "me"), log) { return 1 }; return 0 }
        assertEquals(1, early())
        assertEquals(emptyMap<String, String>(), j.map)
        try {
            InFlightSweep.around(j, entry("r2", "alice", "me"), log) { throw IllegalStateException("drain") }
        } catch (_: IllegalStateException) {}
        assertEquals(emptyMap<String, String>(), j.map)
    }
}
