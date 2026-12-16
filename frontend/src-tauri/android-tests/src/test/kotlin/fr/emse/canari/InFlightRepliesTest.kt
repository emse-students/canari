package fr.emse.canari

import fr.emse.canari.push.InFlightReplies
import fr.emse.canari.push.InFlightReplies.Decision
import org.junit.Assert.assertEquals
import org.junit.Test

/** A quick reply whose process died before its decision: the next process ends the spinner. */
class InFlightRepliesTest {
    private val entry = InFlightReplies.Entry("reply-1", "group-a", "hello", 10L, 5L, 6L)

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
}
