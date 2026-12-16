package fr.emse.canari

import fr.emse.canari.push.WakeAnswer
import fr.emse.canari.push.WakeAnswer.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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

    // ---- WP-W4: the envelope wake (`wakeVersion` 2) ----

    private val welcomeRequest = mapOf(
        "type" to "welcome_request_pending",
        "groupId" to "g1",
        "requesterUserId" to "u2",
        "requesterDeviceId" to "d2",
    )

    @Test
    fun `an envelope is answered push, and a push answer carries the full push's data map`() {
        assertEquals(
            Outcome.Frame(welcomeRequest),
            WakeAnswer.classify(200, "push", welcomeRequest, WakeAnswer.Source.ENVELOPE),
        )
        assertEquals(Outcome.Gone, WakeAnswer.classify(200, "gone", null, WakeAnswer.Source.ENVELOPE))
    }

    @Test
    fun `each wake kind refuses the other kind's answer, so a mixed up route is a failure not a frame`() {
        // An envelope fetch answered `frame` and a queued fetch answered `push` are both defects.
        assertEquals(Outcome.Failed("unknown-status"), WakeAnswer.classify(200, "frame", frame, WakeAnswer.Source.ENVELOPE))
        assertEquals(Outcome.Failed("unknown-status"), WakeAnswer.classify(200, "push", welcomeRequest))
    }

    @Test
    fun `an envelope that carries a type the router has no branch for is refused, not sent down the MLS ladder`() {
        assertEquals(
            Outcome.Failed("push-unknown-type"),
            WakeAnswer.classify(200, "push", mapOf("type" to "message", "groupId" to "g1"), WakeAnswer.Source.ENVELOPE),
        )
        assertEquals(
            Outcome.Failed("push-is-a-wake"),
            WakeAnswer.classify(200, "push", mapOf("type" to WakeAnswer.WAKE_TYPE), WakeAnswer.Source.ENVELOPE),
        )
        assertEquals(Outcome.Failed("push-without-fields"), WakeAnswer.classify(200, "push", null, WakeAnswer.Source.ENVELOPE))
        assertEquals(Outcome.Failed("push-without-type"), WakeAnswer.classify(200, "push", emptyMap(), WakeAnswer.Source.ENVELOPE))
        WakeAnswer.ENVELOPE_TYPES.forEach {
            assertTrue("$it is an envelope type", WakeAnswer.classify(200, "push", mapOf("type" to it), WakeAnswer.Source.ENVELOPE) is Outcome.Frame)
        }
    }

    @Test
    fun `the failure causes are those of a queued wake - an envelope's silence is held, its 4xx is not`() {
        val silent = WakeAnswer.classify(null, null, null, WakeAnswer.Source.ENVELOPE) as Outcome.Failed
        assertTrue(silent.held)
        val refused = WakeAnswer.classify(403, null, null, WakeAnswer.Source.ENVELOPE) as Outcome.Failed
        assertFalse(refused.held)
    }

    @Test
    fun `a wake names exactly one id, and the request carries that id's parameter`() {
        assertEquals(
            WakeAnswer.Ref(WakeAnswer.Source.QUEUED, "q1"),
            WakeAnswer.refOf(mapOf("type" to "wake", "queuedMessageId" to "q1")),
        )
        assertEquals(
            WakeAnswer.Ref(WakeAnswer.Source.ENVELOPE, "e1"),
            WakeAnswer.refOf(mapOf("type" to "wake", "envelopeId" to "e1", "queuedMessageId" to "")),
        )
        assertNull("none", WakeAnswer.refOf(mapOf("type" to "wake")))
        assertNull("both", WakeAnswer.refOf(mapOf("queuedMessageId" to "q1", "envelopeId" to "e1")))
        assertEquals("envelope=e1", WakeAnswer.Ref(WakeAnswer.Source.ENVELOPE, "e1").tag)
        assertEquals("queued=q1", WakeAnswer.Ref(WakeAnswer.Source.QUEUED, "q1").tag)

        assertEquals(
            "messageId=q%261&userId=u1&deviceId=d1&silent=true",
            WakeAnswer.query(WakeAnswer.Ref(WakeAnswer.Source.QUEUED, "q&1"), "u1", "d1", silent = true),
        )
        // The server refuses `messageId` and `envelopeId` together, and an envelope stores its own silence.
        assertEquals(
            "envelopeId=e1&userId=u1&deviceId=d1",
            WakeAnswer.query(WakeAnswer.Ref(WakeAnswer.Source.ENVELOPE, "e1"), "u1", "d1", silent = true),
        )
    }

    @Test
    fun `an envelope is dispatched only for the account that owned the wake at arrival`() {
        assertTrue(WakeAnswer.sameAccount("u1", "u1"))
        assertFalse("switched", WakeAnswer.sameAccount("u1", "u2"))
        assertFalse("signed out since", WakeAnswer.sameAccount("u1", null))
        assertFalse("unreadable at arrival binds nobody", WakeAnswer.sameAccount(null, "u1"))
        assertFalse(WakeAnswer.sameAccount(null, null))
    }

    /**
     * A WOKEN MEMBER'S PHONE ADMITS ITS REQUESTER IN ARRIVAL ORDER. The welcome-request envelope's
     * fetch is slower than the salon push that arrived after it; its answer is classified as a frame
     * of the admission type and dispatched INSIDE its own release, so the lane sees the admission
     * before the salon push - the same turn a queued Welcome gets.
     */
    @Test
    fun `a welcome request fetched as an envelope runs its admission in its arrival turn`() {
        val lane = mutableListOf<String>()
        val order = fr.emse.canari.push.WakeOrder(20_000L) { _, _ -> }
        val welcome = order.arrive { lane += "not-loaded" }
        assertFalse(order.inOrder { lane += "salon" })
        val answer = WakeAnswer.classify(200, "push", welcomeRequest, WakeAnswer.Source.ENVELOPE)
        order.settle(welcome) {
            val fields = (answer as Outcome.Frame).fields
            assertEquals("welcome_request_pending", fields["type"])
            order.inOrder { lane += "admission:${fields["requesterUserId"]}:${fields["requesterDeviceId"]}" }
        }
        assertEquals(listOf("admission:u2:d2", "salon"), lane)
    }

    // ---- #4963 review: the failure line and the dispatch verdict ----

    @Test
    fun `a failed envelope in front draws no line, in the background it draws one on the silent channel`() {
        val none = WakeAnswer.FailureLine.NONE
        // In front: the full push was dropped silently by the guard, the open app has the content.
        assertEquals(none, WakeAnswer.failureLine(envelope = true, silent = false, foreground = true, mentionsOnly = false))
        // Background: an envelope carries no level, so a muted or mentions-only conversation must not ring.
        assertEquals(WakeAnswer.FailureLine.QUIET, WakeAnswer.failureLine(envelope = true, silent = false, foreground = false, mentionsOnly = false))
        assertEquals(none, WakeAnswer.failureLine(envelope = true, silent = true, foreground = false, mentionsOnly = false))
        // A queued row keeps what it always did: its level decides, in front or not.
        assertEquals(WakeAnswer.FailureLine.LOUD, WakeAnswer.failureLine(envelope = false, silent = false, foreground = false, mentionsOnly = false))
        assertEquals(WakeAnswer.FailureLine.QUIET, WakeAnswer.failureLine(envelope = false, silent = false, foreground = false, mentionsOnly = true))
        assertEquals(none, WakeAnswer.failureLine(envelope = false, silent = true, foreground = false, mentionsOnly = false))
    }

    @Test
    fun `the dispatch verdict mirrors the router's guards with the same foreground guard`() {
        val social = mapOf("type" to "social")
        val reaction = mapOf("type" to "social", "reaction" to "true")
        val channel = mapOf("type" to "channel")
        assertEquals(WakeAnswer.Dispatch.DROPPED_SIGNED_OUT, WakeAnswer.dispatchVerdict(true, false, social))
        // In front: a post acts, a reaction, a salon message and an admission do not.
        assertEquals(WakeAnswer.Dispatch.DRAWS, WakeAnswer.dispatchVerdict(false, true, social))
        assertEquals(WakeAnswer.Dispatch.HELD_FOR_FRONT, WakeAnswer.dispatchVerdict(false, true, reaction))
        assertEquals(WakeAnswer.Dispatch.HELD_FOR_FRONT, WakeAnswer.dispatchVerdict(false, true, channel))
        assertEquals(WakeAnswer.Dispatch.HELD_FOR_FRONT, WakeAnswer.dispatchVerdict(false, true, welcomeRequest))
        assertEquals(WakeAnswer.Dispatch.SILENT, WakeAnswer.dispatchVerdict(false, true, mapOf("type" to "channel_read")))
        // In the background: drawn, or handled with nothing drawn.
        assertEquals(WakeAnswer.Dispatch.DRAWS, WakeAnswer.dispatchVerdict(false, false, channel))
        assertEquals(WakeAnswer.Dispatch.SILENT, WakeAnswer.dispatchVerdict(false, false, welcomeRequest))
        assertEquals(WakeAnswer.Dispatch.SILENT, WakeAnswer.dispatchVerdict(false, false, social + ("silent" to "true")))
    }

    // ---- #4963 delta review: what is ledgered, and the verdict table tied to the types ----

    @Test
    fun `only a push that draws is ledgered, never the admission nor a salon read`() {
        listOf("social", "form_reminder", "channel").forEach { assertTrue("$it", WakeAnswer.ledgered(it)) }
        listOf("welcome_request_pending", "channel_read", "message", null).forEach {
            assertFalse("$it", WakeAnswer.ledgered(it))
        }
    }

    /**
     * EVERY ENVELOPE TYPE HAS ONE DECIDED VERDICT IN THE BACKGROUND, and the table's keys are
     * [WakeAnswer.ENVELOPE_TYPES] itself: a type added to the list without a decision here fails, and
     * `pushWakeCompiled.test.ts` ties the same list to the branches of `routePush`.
     */
    @Test
    fun `the verdict of every envelope type is decided, and the table is the type list`() {
        val expected = mapOf(
            "social" to WakeAnswer.Dispatch.DRAWS,
            "form_reminder" to WakeAnswer.Dispatch.DRAWS,
            "channel" to WakeAnswer.Dispatch.DRAWS,
            "channel_read" to WakeAnswer.Dispatch.SILENT,
            "welcome_request_pending" to WakeAnswer.Dispatch.SILENT,
        )
        assertEquals(WakeAnswer.ENVELOPE_TYPES, expected.keys)
        assertEquals("one table", WakeAnswer.ROUTES.keys, expected.keys)
        expected.forEach { (type, verdict) ->
            assertEquals(type, verdict, WakeAnswer.dispatchVerdict(false, false, mapOf("type" to type)))
        }
        // Everything silent is also never ledgered; everything ledgered draws.
        expected.forEach { (type, verdict) ->
            if (WakeAnswer.ledgered(type)) assertEquals(type, WakeAnswer.Dispatch.DRAWS, verdict)
        }
    }
}
