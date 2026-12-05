package fr.emse.canari

import fr.emse.canari.push.WakeAnswer
import fr.emse.canari.push.WakeAnswer.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a wake-up push's fetch became: a frame to dispatch, a row already gone, or a failure. */
class WakeAnswerTest {

    private val frame = mapOf("type" to "message", "groupId" to "g1", "queuedMessageId" to "q1")

    @Test
    fun `a frame answer is dispatched as the full push it stands for`() {
        assertEquals(Outcome.Frame(frame), WakeAnswer.classify(200, "frame", frame))
    }

    @Test
    fun `a gone answer is an answer, not a failure`() {
        assertEquals(Outcome.Gone, WakeAnswer.classify(200, "gone", null))
    }

    @Test
    fun `every other answer is a failure that names its stage`() {
        assertEquals(Outcome.Failed("transport", WakeAnswer.Cause.SILENCE), WakeAnswer.classify(null, null, null))
        assertEquals(Outcome.Failed("http-403"), WakeAnswer.classify(403, null, null))
        assertEquals(Outcome.Failed("http-502", WakeAnswer.Cause.SILENCE), WakeAnswer.classify(502, "frame", frame))
        assertEquals(Outcome.Failed("unknown-status"), WakeAnswer.classify(200, "later", null))
        assertEquals(Outcome.Failed("unknown-status"), WakeAnswer.classify(200, null, frame))
        assertEquals(Outcome.Failed("frame-without-fields"), WakeAnswer.classify(200, "frame", null))
        assertEquals(
            Outcome.Failed("frame-without-type"),
            WakeAnswer.classify(200, "frame", mapOf("groupId" to "g1")),
        )
    }

    /**
     * ONLY A SERVER ANSWER ENDS A HOLD, AND ONLY THE NETWORK'S SILENCE IS BLAMED ON IT (reviews of
     * #4398). No response, or a 5xx, 408 or 429: the network's SILENCE. A window that closed first -
     * every deadline phase, a budget spent waiting for a thread - is our own WINDOW. Both are held.
     * A device fault or a defect is a FAULT, accused and never held; a 4xx or an answer the client
     * cannot read is a VERDICT.
     */
    @Test
    fun `every failure carries its cause, decided where it was thrown`() {
        listOf(500, 502, 503, 408, 429).forEach {
            assertEquals("$it", WakeAnswer.Cause.SILENCE, (WakeAnswer.classify(it, null, null) as Outcome.Failed).cause)
        }
        listOf(WakeAnswer.PHASE_CONNECTING, "awaiting-response", "reading-body", "queued").forEach {
            assertEquals(Outcome.Failed("deadline-$it", WakeAnswer.Cause.WINDOW), WakeAnswer.deadline(it))
        }
        assertEquals(Outcome.Failed("untried", WakeAnswer.Cause.WINDOW), WakeAnswer.window("untried"))
        listOf("no-push-context", "no-push-secret", "uncaught", "unreadable-body", "not-scheduled").forEach {
            val fault = WakeAnswer.fault(it)
            assertEquals(WakeAnswer.Cause.FAULT, fault.cause)
            assertFalse("a fault is not held: $it", fault.held)
        }
        assertTrue(WakeAnswer.classify(null, null, null).let { it is Outcome.Failed && it.held })
        assertTrue(WakeAnswer.deadline("queued").held)
        listOf(WakeAnswer.classify(403, null, null), WakeAnswer.classify(404, null, null), WakeAnswer.classify(200, "later", null)).forEach {
            assertEquals(WakeAnswer.Cause.VERDICT, (it as Outcome.Failed).cause)
            assertFalse(it.held)
        }
    }

    @Test
    fun `a frame that is itself a wake is refused, or the dispatcher would fetch again`() {
        assertEquals(
            Outcome.Failed("frame-is-a-wake"),
            WakeAnswer.classify(200, "frame", mapOf("type" to WakeAnswer.WAKE_TYPE)),
        )
    }
}
