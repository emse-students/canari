package fr.emse.canari

import fr.emse.canari.push.InFlightReplies
import fr.emse.canari.push.InFlightReplies.Decision
import org.junit.Assert.assertEquals
import org.junit.Test

/** A quick reply whose process died before its decision: the next process ends the spinner. */
class InFlightRepliesTest {
    private val entry = InFlightReplies.Entry("reply-1", "group-a", "hello", 10L, 5L, 6L, "alice", "dead-process")

    @Test
    fun aReplyInTheDeliveredLogIsAnsweredWithItsReceiveTime() {
        assertEquals(Decision.Answered(77L), InFlightReplies.decide(entry, mapOf("reply-1" to 77L)))
    }

    @Test
    fun aReplyNotListedIsRepostedPendingWhichEndsTheSpinner() {
        assertEquals(Decision.RepostPending, InFlightReplies.decide(entry, mapOf("other" to 1L)))
        assertEquals(Decision.RepostPending, InFlightReplies.decide(entry, emptyMap()))
    }

    @Test
    fun anUnreadableLogNeverTakesAReplyForDelivered() {
        assertEquals(Decision.RepostPending, InFlightReplies.decide(entry, null))
    }

    @Test
    fun theLogParsesBothLineShapesAndSkipsBlanks() {
        val parsed = InFlightReplies.parseDelivered("a\n\nb\t123\n c \t x\n")
        assertEquals(mapOf("a" to 0L, "b" to 123L, "c" to 0L), parsed)
    }

    private fun A(id: String) = InFlightReplies.SignedIn.Account(id)

    private fun rec(id: String, account: String, process: String) =
        InFlightReplies.Entry(id, "g", "t", 1L, 1L, 1L, account, process)

    /** The process a reply starts runs its handler and its sweep side by side: never the sweep's. */
    @Test
    fun aRecordOfThisProcessIsALiveHandlersAndIsNeverSwept() {
        val plan = InFlightReplies.plan(listOf(rec("live", "alice", "me")), "me", A("alice"))
        assertEquals(emptyList<InFlightReplies.Entry>(), plan.decide)
        assertEquals(emptyList<InFlightReplies.Entry>(), plan.drop)
    }

    @Test
    fun aDeadProcessesRecordOfTheSignedInAccountIsDecided() {
        val dead = rec("dead", "alice", "old")
        val plan = InFlightReplies.plan(listOf(dead, rec("live", "alice", "me")), "me", A("alice"))
        assertEquals(listOf(dead), plan.decide)
    }

    @Test
    fun aRecordOfAnotherAccountOrNobodyIsDroppedNeverRePosted() {
        val other = rec("other", "alice", "old")
        assertEquals(listOf(other), InFlightReplies.plan(listOf(other), "me", A("bob")).drop)
        assertEquals(listOf(other), InFlightReplies.plan(listOf(other), "me", InFlightReplies.SignedIn.Nobody).drop)
        assertEquals(emptyList<InFlightReplies.Entry>(), InFlightReplies.plan(listOf(other), "me", A("bob")).decide)
    }

    /** An unreadable account proves nothing: the records stay for the next start. */
    @Test
    fun anUnreadableAccountKeepsEveryRecordForTheNextStart() {
        val plan = InFlightReplies.plan(listOf(rec("dead", "alice", "old")), "me", InFlightReplies.SignedIn.Unknown)
        assertEquals(emptyList<InFlightReplies.Entry>(), plan.decide)
        assertEquals(emptyList<InFlightReplies.Entry>(), plan.drop)
    }
}
