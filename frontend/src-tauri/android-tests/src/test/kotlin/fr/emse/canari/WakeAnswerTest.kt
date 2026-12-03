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
        assertEquals(Outcome.Failed("transport", unanswered = true), WakeAnswer.classify(null, null, null))
        assertEquals(Outcome.Failed("http-403"), WakeAnswer.classify(403, null, null))
        assertEquals(Outcome.Failed("http-502", unanswered = true), WakeAnswer.classify(502, "frame", frame))
        assertEquals(Outcome.Failed("unknown-status"), WakeAnswer.classify(200, "later", null))
        assertEquals(Outcome.Failed("unknown-status"), WakeAnswer.classify(200, null, frame))
        assertEquals(Outcome.Failed("frame-without-fields"), WakeAnswer.classify(200, "frame", null))
        assertEquals(
            Outcome.Failed("frame-without-type"),
            WakeAnswer.classify(200, "frame", mapOf("groupId" to "g1")),
        )
    }

    /**
     * ONLY A SERVER ANSWER ENDS A HOLD (2026-12-03, review of #4398). A fetch that never started (a
     * pool backlog, a missing context), never got an answer (transport, every deadline phase) or got
     * one that answers nothing about the row (5xx, 408, 429) is UNANSWERED and stays held: a burst of
     * held wakes on a four-thread pool ends in `deadline-queued` for most of them, and those were
     * never fetched. A 4xx or an answer the client cannot read is a verdict.
     */
    @Test
    fun `a fetch that never started or never got an answer is unanswered`() {
        assertTrue(WakeAnswer.classify(null, null, null).let { it is Outcome.Failed && it.unanswered })
        listOf(WakeAnswer.PHASE_CONNECTING, "awaiting-response", "reading-body", "queued").forEach {
            assertEquals(Outcome.Failed("deadline-$it", unanswered = true), WakeAnswer.deadline(it))
        }
        assertEquals(Outcome.Failed("deadline-queued", unanswered = true), WakeAnswer.notStarted("deadline-queued"))
        listOf(500, 502, 503, 408, 429).forEach {
            assertTrue("$it", (WakeAnswer.classify(it, null, null) as Outcome.Failed).unanswered)
        }
        listOf(WakeAnswer.classify(403, null, null), WakeAnswer.classify(404, null, null), WakeAnswer.classify(200, "later", null)).forEach {
            assertFalse((it as Outcome.Failed).unanswered)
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
