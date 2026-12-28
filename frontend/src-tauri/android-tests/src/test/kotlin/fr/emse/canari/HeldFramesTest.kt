package fr.emse.canari

import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.HeldFrames.Replay
import fr.emse.canari.push.UnshownReason
import fr.emse.canari.push.WakeAnswer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The arithmetic of the frames held for the network or the lock ([HeldFrames]): one replay job per
 * conversation, a frame held once however often it is pushed, a frame kept for whatever says nothing
 * about it, and a replay that ends on durable state with nothing re-posted.
 */
class HeldFramesTest {

    private fun frame(group: String = "g1", key: String = "q1", stamps: Set<Long> = setOf(100L)) =
        HeldFrame(group, key, stamps, mapOf("groupId" to group, "queuedMessageId" to key))

    @Test
    fun `one unique replay job per conversation`() {
        assertEquals(HeldFrames.uniqueWorkName("g1"), HeldFrames.uniqueWorkName("g1"))
        assertNotEquals(HeldFrames.uniqueWorkName("g1"), HeldFrames.uniqueWorkName("g2"))
        assertTrue(
            "every job name is under the tag the app's takeover cancels",
            HeldFrames.uniqueWorkName("g1").startsWith(HeldFrames.WORK_TAG),
        )
    }

    /** A push and the move to the front cannot interleave: the hold asks, under the store's lock. */
    @Test
    fun `no frame is held while the app is in front`() {
        assertFalse(HeldFrames.admits(foreground = true))
        assertTrue(HeldFrames.admits(foreground = false))
    }

    private val envelopeWakeHeld = HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to "e1", "silent" to "false"), null, "u1")

    /** Step 6 of the WP-W4 reading: an envelope wake whose fetch failed in front was lost. */
    @Test
    fun `an envelope wake that failed in front is held without a job`() {
        assertEquals(HeldFrames.Admission.HELD_FOR_HANDBACK, HeldFrames.admission(foreground = true, frame = envelopeWakeHeld))
        assertEquals(HeldFrames.Admission.HELD_AND_ENQUEUED, HeldFrames.admission(foreground = false, frame = envelopeWakeHeld))
    }

    @Test
    fun `a queued MLS frame and a queued-row wake are still refused in front`() {
        assertEquals(HeldFrames.Admission.REFUSED, HeldFrames.admission(foreground = true, frame = frame()))
        val rowWake = HeldFrames.wake(mapOf("type" to "wake", "queuedMessageId" to "q1"), null, "u1")
        assertEquals(HeldFrames.Admission.REFUSED, HeldFrames.admission(foreground = true, frame = rowWake))
        assertEquals(HeldFrames.Admission.HELD_AND_ENQUEUED, HeldFrames.admission(foreground = false, frame = frame()))
    }

    @Test
    fun `an envelope wake held in front twice is one entry, so the replay draws at most once`() {
        val once = HeldFrames.hold(emptyList(), envelopeWakeHeld.copy(seq = 1))
        val twice = HeldFrames.hold(once, envelopeWakeHeld.copy(seq = 2))
        assertEquals(1, twice.size)
        assertEquals(1, HeldFrames.wakesHeld(twice).size)
    }

    @Test
    fun `holding the same frame twice keeps one entry and both of its generic lines`() {
        val once = HeldFrames.hold(emptyList(), frame(stamps = setOf(100L)))
        val twice = HeldFrames.hold(once, frame(stamps = setOf(200L)))

        assertEquals(1, twice.size)
        assertEquals(setOf(100L, 200L), twice.single().placeholderStamps)
    }

    @Test
    fun `different frames are held side by side`() {
        val held = HeldFrames.hold(HeldFrames.hold(emptyList(), frame(key = "q1")), frame(key = "q2"))

        assertEquals(listOf("q1", "q2"), held.map { it.frameKey })
        val otherGroup = HeldFrames.hold(held, frame(group = "g2", key = "q1"))
        assertEquals("the same queued id in another conversation is another frame", 3, otherGroup.size)
    }

    /** A run walks its conversation's frames once each, and settling removes exactly one. */
    @Test
    fun `a run picks each frame of its conversation once, and settling removes only that frame`() {
        val held = listOf(frame(key = "q1"), frame(group = "g2", key = "q1"), frame(key = "q2"))

        assertEquals("q1", HeldFrames.next(held, "g1", emptySet())?.frameKey)
        assertEquals("q2", HeldFrames.next(held, "g1", setOf("q1"))?.frameKey)
        assertNull(HeldFrames.next(held, "g1", setOf("q1", "q2")))

        val settled = HeldFrames.settle(held, frame(key = "q1"))
        assertEquals(listOf("g2" to "q1", "g1" to "q2"), settled.map { it.groupId to it.frameKey })
    }

    /** The move to the background hands every held conversation back to its replay. */
    @Test
    fun `every conversation with a held frame is handed back once`() {
        val held = listOf(frame(key = "q1"), frame(key = "q2"), frame(group = "g2", key = "q3"))

        assertEquals(setOf("g1", "g2"), HeldFrames.groupsHeld(held))
    }

    /**
     * THE LINE WAS READ OR SWIPED: nothing to upgrade, so the replay stops before any MLS work and
     * posts nothing - and says so at debug, because that is the mechanism working.
     */
    @Test
    fun `a frame whose generic line left the shade is gone, at debug, before any decrypt`() {
        val replay = HeldFrames.before(frame(stamps = setOf(100L)), foreground = false, shownStamps = setOf(999L))

        assertEquals(Replay.GONE, replay)
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.level(Replay.GONE))
        assertFalse("a gone frame is not kept", HeldFrames.keeps(Replay.GONE))
    }

    /** A first live post the system refused drew no generic line: a retained line is not "gone". */
    @Test
    fun `a frame with no generic line is not gone while its decrypted line is retained`() {
        val held = frame(stamps = emptySet())
        assertEquals(Replay.GONE, HeldFrames.before(held, foreground = false, shownStamps = setOf(999L)))
        assertNull(HeldFrames.before(held, foreground = false, shownStamps = setOf(999L), retained = true))
        assertEquals(Replay.FOREGROUND, HeldFrames.before(held, foreground = true, shownStamps = emptySet(), retained = true))
    }

    /** A swiped generic line must not come back: `retained` only excuses a frame that never had one. */
    @Test
    fun `a frame whose generic line was swiped stays gone even when its line is retained`() {
        val held = frame(stamps = setOf(100L))
        assertEquals(Replay.GONE, HeldFrames.before(held, foreground = false, shownStamps = emptySet(), retained = true))
    }

    /**
     * THE APP IN FRONT KEEPS THE FRAME, AND DOES NOT RETRY IT. An app opened offline drains nothing,
     * so the frame is still owed; its move to the background hands the job back.
     */
    @Test
    fun `the app in front keeps the frame without retrying the run, at debug`() {
        val replay = HeldFrames.before(frame(), foreground = true, shownStamps = setOf(100L))

        assertEquals(Replay.FOREGROUND, replay)
        assertTrue(HeldFrames.keeps(Replay.FOREGROUND))
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.runEnd(listOf(Replay.FOREGROUND)))
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.level(Replay.FOREGROUND))
    }

    @Test
    fun `a frame whose line is still shown is decrypted, and replaces only the lines still shown`() {
        val held = frame(stamps = setOf(100L, 200L))

        assertNull(HeldFrames.before(held, foreground = false, shownStamps = setOf(200L, 300L)))
        assertEquals(setOf(200L), HeldFrames.stillShown(held, setOf(200L, 300L)))
    }

    /**
     * A LOCK TIMEOUT IS NOT A VERDICT ON THE FRAME. It was read as a refusal, which dropped the frame
     * and accused it at WARN; it keeps the frame and retries now, like a network still refusing.
     */
    @Test
    fun `a held lock and a network still refusing keep the frame and retry the run, without accusing`() {
        listOf(Replay.STILL_UNREACHABLE, Replay.STATE_BUSY).forEach {
            assertTrue(it.name, HeldFrames.keeps(it))
            assertEquals(it.name, HeldFrames.RunEnd.RETRY, HeldFrames.runEnd(listOf(Replay.UPGRADED, it)))
            assertNotEquals(it.name, HeldFrames.Level.WARN, HeldFrames.level(it))
        }
    }

    @Test
    fun `every verdict on the frame settles it`() {
        val verdicts = listOf(
            Replay.UPGRADED, Replay.REPLAYED, Replay.DRAINED, Replay.GONE, Replay.EMPTY, Replay.UNSHOWN,
            Replay.CONSUMED, Replay.NOT_READABLE, Replay.FAILED,
        )
        verdicts.forEach { assertFalse(it.name, HeldFrames.keeps(it)) }
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.runEnd(verdicts))
        assertEquals("a run with nothing held is done", HeldFrames.RunEnd.DONE, HeldFrames.runEnd(emptyList()))
    }

    /**
     * A frame that decrypted to nothing a line can show, and one the app's drain already read, are the
     * mechanism working: debug. Only a frame that should have opened and did not accuses.
     */
    @Test
    fun `only a frame that should have opened and did not accuses`() {
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.level(Replay.EMPTY))
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.level(Replay.CONSUMED))
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.level(Replay.UNSHOWN))
        assertEquals(HeldFrames.Level.WARN, HeldFrames.level(Replay.NOT_READABLE))
        assertEquals(
            listOf(Replay.NOT_READABLE),
            Replay.values().filter { HeldFrames.level(it) == HeldFrames.Level.WARN },
        )
    }

    /**
     * ONLY A CONTROL FRAME HOLDS NO MESSAGE. An unknown kind, a sender MLS did not verify and a seed
     * request are real messages whose generic line the live push keeps; the replay removed it.
     */
    @Test
    fun `only a control frame removes its generic line`() {
        assertEquals(Replay.EMPTY, HeldFrames.ofUnshown(UnshownReason.CONTROL_FRAME))
        assertEquals(
            listOf(UnshownReason.CONTROL_FRAME),
            UnshownReason.values().filter { HeldFrames.ofUnshown(it) == Replay.EMPTY },
        )
        UnshownReason.values().filterNot { it.dropsGenericLine }.forEach {
            assertEquals(it.name, Replay.UNSHOWN, HeldFrames.ofUnshown(it))
        }
    }

    /**
     * A THROW SETTLES ITS FRAME, SAID ONCE AT ERROR: kept, a frame that throws every time held back its
     * conversation's other frames for ever and accused again on every pause.
     */
    @Test
    fun `a replay that threw is settled, at error, and does not retry the run`() {
        assertFalse(HeldFrames.keeps(Replay.FAILED))
        assertFalse(HeldFrames.stopsRun(Replay.FAILED))
        assertEquals(HeldFrames.Level.ERROR, HeldFrames.level(Replay.FAILED))
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.runEnd(listOf(Replay.FAILED)))
    }

    // --- A wake-up push whose fetch never reached the server (2026-12-03) -------------------------

    private fun wakeFields(queued: String = "q1", silent: Boolean = false) =
        mapOf("type" to WakeAnswer.WAKE_TYPE, "queuedMessageId" to queued, "silent" to silent.toString())

    private val messageFrame = WakeAnswer.Outcome.Frame(mapOf("type" to HeldFrames.WAKE_FRAME_TYPE, "groupId" to "g1"))

    /**
     * A WAKE IS HELD AS IT ARRIVED, UNDER ONE KEY THAT IS NO CONVERSATION: one job for every held
     * wake, under the tag the takeover cancels and handed back like any conversation.
     */
    @Test
    fun `a held wake keeps its data map, its queued id, its line and its account, under one job`() {
        val wake = HeldFrames.wake(wakeFields(), lineId = 500L, userId = "u1")

        assertTrue(HeldFrames.isWake(wake))
        assertFalse(HeldFrames.isWake(frame()))
        assertEquals("q1", wake.frameKey)
        assertEquals(setOf(500L), wake.placeholderStamps)
        assertEquals(wakeFields() + (HeldFrames.HELD_FOR_KEY to "u1"), wake.fields)
        assertTrue(HeldFrames.uniqueWorkName(wake.groupId).startsWith(HeldFrames.WORK_TAG))
        assertEquals(setOf(HeldFrames.WAKE_QUEUE, "g1"), HeldFrames.groupsHeld(listOf(wake, frame())))
        assertEquals(listOf(wake), HeldFrames.wakesHeld(listOf(frame(), wake)))
    }

    @Test
    fun `a silent wake drew no line and holds no identity`() {
        assertTrue(HeldFrames.wake(wakeFields(silent = true), lineId = null, userId = "u1").placeholderStamps.isEmpty())
    }

    /** The same wake redelivered is one entry; the replay fetches it once. */
    @Test
    fun `the same wake pushed twice is held once with both lines`() {
        val held = HeldFrames.hold(
            HeldFrames.hold(emptyList(), HeldFrames.wake(wakeFields(), 500L, "u1")),
            HeldFrames.wake(wakeFields(), 600L, "u1"),
        )
        assertEquals(1, held.size)
        assertEquals(setOf(500L, 600L), held.single().placeholderStamps)
    }

    /** NIT of the review: after an account switch, `gone` would have been said as a message reaching the new one. */
    @Test
    fun `a held wake belongs only to the account it was pushed for`() {
        val wake = HeldFrames.wake(wakeFields(), 1L, "u1")
        assertTrue(HeldFrames.belongsTo(wake, "u1"))
        assertFalse(HeldFrames.belongsTo(wake, "u2"))
        assertFalse("signed out: no account", HeldFrames.belongsTo(wake, null))
        assertFalse("held before the account was known: it names none, and is dropped", HeldFrames.belongsTo(HeldFrames.wake(wakeFields(), 1L, null), "u2"))
    }

    /**
     * WHAT THE REPLAY'S FETCH ANSWERED DECIDES ITS NEXT STEP: the MLS row is decrypted in the replay's
     * mode, `gone` is the page's drain, a server still unreachable keeps it, any other failure - and any
     * frame that is not the MLS row a wake stands for (a call ring replayed late) - is a verdict.
     */
    @Test
    fun `a wake replay's fetch decides its next step`() {
        assertEquals(HeldFrames.WakeStep.Decrypt(messageFrame.fields), HeldFrames.afterWakeFetch(messageFrame, foreground = false))
        assertEquals(HeldFrames.WakeStep.Done(Replay.DRAINED), HeldFrames.afterWakeFetch(WakeAnswer.Outcome.Gone, foreground = false))
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.STILL_UNREACHABLE),
            HeldFrames.afterWakeFetch(WakeAnswer.classify(null, null, null), foreground = false),
        )
        // The network's silence: blamed on it. A window that closed (a pool backlog, a ticket's
        // deadline): untried, kept, blamed on nothing. A fault: dropped, accused.
        assertEquals(HeldFrames.WakeStep.Done(Replay.STILL_UNREACHABLE), HeldFrames.afterWakeFetch(WakeAnswer.classify(503, null, null), foreground = false))
        listOf(WakeAnswer.deadline("queued"), WakeAnswer.deadline("awaiting-response"), WakeAnswer.window("deadline")).forEach {
            assertEquals(HeldFrames.WakeStep.Done(Replay.UNTRIED), HeldFrames.afterWakeFetch(it, foreground = false))
        }
        listOf("no-push-context", "unreadable-body", "uncaught").forEach {
            assertEquals(HeldFrames.WakeStep.Done(Replay.FAILED), HeldFrames.afterWakeFetch(WakeAnswer.fault(it), foreground = false))
        }
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.NOT_READABLE),
            HeldFrames.afterWakeFetch(WakeAnswer.classify(403, null, null), foreground = false),
        )
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.NOT_READABLE),
            HeldFrames.afterWakeFetch(WakeAnswer.Outcome.Frame(mapOf("type" to "call_ring")), foreground = false),
        )
        assertEquals(Replay.UPGRADED, HeldFrames.ofWakeShown(drawn = true))
        assertEquals(Replay.REPLAYED, HeldFrames.ofWakeShown(drawn = false))
    }

    /**
     * THE TAKEOVER AGAINST A REPLAY IN FLIGHT. The app comes in front while the wake's fetch runs:
     * when the fetch answers, the foreground is asked THEN, the frame is not decrypted beside the
     * app's engine, the wake is KEPT in the store, and the run ends without a retry - the app's move
     * to the background hands it back. Played as the store sees it.
     */
    @Test
    fun `the app taking over while a replay's fetch runs keeps the wake for the hand-back`() {
        val wake = HeldFrames.wake(wakeFields(), 1L, "u1")
        var store = listOf(wake)
        // The fetch was started in the background...
        val foregroundWhenStarted = false
        assertFalse(foregroundWhenStarted)
        // ...the app comes in front, then the fetch answers with the frame.
        val step = HeldFrames.afterWakeFetch(messageFrame, foreground = true)
        assertEquals(HeldFrames.WakeStep.Done(Replay.FOREGROUND), step)
        val replay = (step as HeldFrames.WakeStep.Done).replay
        if (!HeldFrames.keeps(replay)) store = HeldFrames.settle(store, wake)
        assertEquals("kept for the hand-back", listOf(wake), store)
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.wakeRunEnd(listOf(replay)))
        assertFalse(
            "the not-loaded line stays while the wake is kept",
            HeldFrames.withdrawsWakeLine(replay, store, wake, shownLine = 1L),
        )
    }

    /**
     * ONE LINE PER PASS, NOT PER WAKE (review of #4398): under Data Saver every push re-arrived every
     * held wake, each said at WARN. A wake's own line accuses only what is its own; the pass says the
     * counts - WARN when a server stayed silent, INFO when messages reached the user.
     */
    @Test
    fun `a wake's line accuses only its own failure, the pass's line says the network`() {
        listOf(Replay.UPGRADED, Replay.REPLAYED, Replay.DRAINED, Replay.STILL_UNREACHABLE, Replay.CONSUMED, Replay.GONE).forEach {
            assertEquals(it.name, HeldFrames.Level.DEBUG, HeldFrames.wakeLevel(it))
        }
        assertEquals(HeldFrames.Level.WARN, HeldFrames.wakeLevel(Replay.NOT_READABLE))
        assertEquals(HeldFrames.Level.ERROR, HeldFrames.wakeLevel(Replay.FAILED))

        assertEquals(HeldFrames.Level.WARN, HeldFrames.passLevel(listOf(Replay.UPGRADED, Replay.STILL_UNREACHABLE), Replay.STILL_UNREACHABLE))
        assertEquals(HeldFrames.Level.INFO, HeldFrames.passLevel(listOf(Replay.UPGRADED, Replay.CONSUMED), null))
        assertEquals(HeldFrames.Level.INFO, HeldFrames.passLevel(listOf(Replay.DRAINED, Replay.FOREGROUND), Replay.FOREGROUND))
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.passLevel(listOf(Replay.FOREGROUND), Replay.FOREGROUND))
        assertEquals(HeldFrames.Level.DEBUG, HeldFrames.passLevel(emptyList(), null))
    }

    /**
     * NO CLOCK DRIVES A WAKE: a server unreachable on the validated network the job waited for does
     * not retry on backoff - the next push, the app leaving the front or the next start replays it.
     * Only a held lock, a fact that passes, retries.
     */
    @Test
    fun `a wake run retries only for a held lock`() {
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.wakeRunEnd(listOf(Replay.STILL_UNREACHABLE)))
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.wakeRunEnd(listOf(Replay.FOREGROUND, Replay.UPGRADED)))
        assertEquals(HeldFrames.RunEnd.RETRY, HeldFrames.wakeRunEnd(listOf(Replay.STILL_UNREACHABLE, Replay.STATE_BUSY)))
        assertEquals(HeldFrames.RunEnd.DONE, HeldFrames.wakeRunEnd(emptyList()))
    }

    @Test
    fun `the wakes are bounded, the oldest dropped, the frames never`() {
        val wakes = (1..5).map { HeldFrames.wake(wakeFields("q$it"), it.toLong(), "u1") }
        val held = listOf(frame()) + wakes
        val (kept, dropped) = HeldFrames.boundWakes(held, cap = 3)
        assertEquals(listOf("q1", "q2"), dropped.map { it.frameKey })
        assertEquals(listOf("q1", "q3", "q4", "q5"), kept.map { it.frameKey })
        assertTrue(kept.any { !HeldFrames.isWake(it) })
        assertTrue(HeldFrames.boundWakes(held, cap = 5).second.isEmpty())
    }

    @Test
    fun `the not-loaded line is withdrawn once the replay made it false and no other held wake drew it`() {
        val a = HeldFrames.wake(wakeFields("qa"), 500L, "u1")
        val b = HeldFrames.wake(wakeFields("qb"), 600L, "u1")

        assertTrue(HeldFrames.withdrawsWakeLine(Replay.UPGRADED, listOf(a), a, shownLine = 500L))
        assertTrue(HeldFrames.withdrawsWakeLine(Replay.DRAINED, listOf(a), a, shownLine = 500L))
        assertTrue("gone: read elsewhere, or drawn by its live copy", HeldFrames.withdrawsWakeLine(Replay.GONE, listOf(a), a, shownLine = 500L))
        assertFalse("another held wake still stands behind the line", HeldFrames.withdrawsWakeLine(Replay.UPGRADED, listOf(a, b), a, shownLine = 600L))
        assertTrue(
            "a silent held wake drew no line and holds nothing back",
            HeldFrames.withdrawsWakeLine(Replay.UPGRADED, listOf(a, HeldFrames.wake(wakeFields("qs", true), null, "u1")), a, shownLine = 500L),
        )
        assertTrue("held frames of conversations are not wakes", HeldFrames.withdrawsWakeLine(Replay.UPGRADED, listOf(a, frame()), a, shownLine = 500L))
    }

    @Test
    fun `the not-loaded line stays when it is still true, or drawn by a failure never held`() {
        val a = HeldFrames.wake(wakeFields("qa"), 500L, "u1")

        listOf(
            Replay.STILL_UNREACHABLE, Replay.NOT_READABLE, Replay.FOREGROUND, Replay.REPLAYED, Replay.CONSUMED,
            Replay.UNTRIED, Replay.DRAWING, Replay.FAILED,
        ).forEach {
            assertFalse(it.name, HeldFrames.withdrawsWakeLine(it, listOf(a), a, shownLine = 500L))
        }
        assertFalse("no line in the shade", HeldFrames.withdrawsWakeLine(Replay.UPGRADED, listOf(a), a, shownLine = null))
        assertFalse(
            "a newer line posted by a failure that was never held is still true",
            HeldFrames.withdrawsWakeLine(Replay.UPGRADED, listOf(a), a, shownLine = 900L),
        )
    }

    /**
     * THE NEXT FRAME MEETS THE SAME NETWORK, LOCK OR APP: a run stops at the first kept replay rather
     * than spend a full network timeout per remaining frame. A verdict on one frame goes on.
     */
    @Test
    fun `a run stops at the first replay that says nothing about the frame`() {
        listOf(Replay.STILL_UNREACHABLE, Replay.STATE_BUSY, Replay.FOREGROUND, Replay.UNTRIED).forEach {
            assertTrue(it.name, HeldFrames.stopsRun(it))
        }
        // Another copy drawing one wake says nothing of the next: kept, and the pass goes on.
        assertTrue(HeldFrames.keeps(Replay.DRAWING))
        assertFalse(HeldFrames.stopsRun(Replay.DRAWING))
        Replay.values().filterNot { HeldFrames.keeps(it) }.forEach {
            assertFalse(it.name, HeldFrames.stopsRun(it))
        }
    }

    // ---- WP-W4: a held ENVELOPE wake ----

    private val envelopeWake = mapOf("type" to "wake", "envelopeId" to "e1", "silent" to "true")
    private val envelopeFrame = WakeAnswer.Outcome.Frame(mapOf("type" to "welcome_request_pending", "groupId" to "g1"))

    @Test
    fun `a held envelope wake is keyed by its envelope id and replayed as an envelope`() {
        val held = HeldFrames.wake(envelopeWake, lineId = null, userId = "u1")
        assertEquals("e1", held.frameKey)
        assertTrue(HeldFrames.isWake(held))
        assertTrue(HeldFrames.isEnvelopeWake(held))
        assertFalse(HeldFrames.isEnvelopeWake(HeldFrames.wake(wakeFields(), 1L, "u1")))
        // The same envelope pushed twice is one entry, as a queued row is.
        assertEquals(1, HeldFrames.hold(HeldFrames.hold(emptyList(), held), held).size)
    }

    @Test
    fun `an envelope's replay dispatches its push, and the other outcomes end as a queued wake's do`() {
        assertEquals(
            HeldFrames.WakeStep.Dispatch(envelopeFrame.fields),
            HeldFrames.afterWakeFetch(envelopeFrame, foreground = false, envelope = true),
        )
        // The same answer for a queued row is a verdict: a welcome request is not an MLS frame.
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.NOT_READABLE),
            HeldFrames.afterWakeFetch(envelopeFrame, foreground = false),
        )
        // In front it stays held for the hand-back, as a frame does.
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.FOREGROUND),
            HeldFrames.afterWakeFetch(envelopeFrame, foreground = true, envelope = true),
        )
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.DRAINED),
            HeldFrames.afterWakeFetch(WakeAnswer.Outcome.Gone, foreground = false, envelope = true),
        )
        assertEquals(
            HeldFrames.WakeStep.Done(Replay.STILL_UNREACHABLE),
            HeldFrames.afterWakeFetch(WakeAnswer.classify(null, null, null, WakeAnswer.Source.ENVELOPE), foreground = false, envelope = true),
        )
    }

    // ---- #4963 review: an envelope's replay says what happened; the ledger dedupes by envelope id ----

    @Test
    fun `a handled envelope withdraws its line like a drawn one, and a kept one does not`() {
        val wake = HeldFrames.wake(envelopeWake + ("silent" to "false"), lineId = 7L, userId = "u1")
        listOf(Replay.UPGRADED, Replay.HANDLED, Replay.GONE, Replay.DRAINED).forEach {
            assertTrue("$it withdraws", HeldFrames.withdrawsWakeLine(it, listOf(wake), wake, shownLine = 7L))
        }
        listOf(Replay.FOREGROUND, Replay.DRAWING, Replay.STILL_UNREACHABLE).forEach {
            assertFalse("$it keeps the line", HeldFrames.withdrawsWakeLine(it, listOf(wake), wake, shownLine = 7L))
        }
        assertFalse(HeldFrames.keeps(Replay.HANDLED))
    }

    /**
     * THE DOUBLE DRAW: copy A fails and is held, B (the redelivery) succeeds, then A's replay would
     * dispatch it again. The ledger is keyed by envelope id: a claim refuses while it stands, a
     * recorded dispatch refuses for good, and a claim a dead run left is re-taken - so a death between
     * the claim and the record still redelivers.
     */
    @Test
    fun `an envelope is dispatched once by its id, and a death before the record redelivers it`() {
        val (first, afterClaim) = fr.emse.canari.push.DrawnWakes.claim(emptyList(), "e1", "run1")
        assertTrue(first.draws)
        // A second copy in the same process while the first dispatches.
        assertEquals(fr.emse.canari.push.DrawnWakes.Claim.DRAWING, fr.emse.canari.push.DrawnWakes.claim(afterClaim, "e1", "run1").first)
        // The process died after the claim, before the record: the redelivery in the next run draws.
        assertEquals(fr.emse.canari.push.DrawnWakes.Claim.RETAKEN, fr.emse.canari.push.DrawnWakes.claim(afterClaim, "e1", "run2").first)
        // Recorded once the dispatch was accepted: every later copy, live or replayed, is refused.
        val recorded = fr.emse.canari.push.DrawnWakes.drawn(afterClaim, "e1")
        assertEquals(fr.emse.canari.push.DrawnWakes.Claim.DRAWN, fr.emse.canari.push.DrawnWakes.claim(recorded, "e1", "run3").first)
        // A dispatch that threw gives its claim back, so nothing is refused for ever.
        assertTrue(fr.emse.canari.push.DrawnWakes.claim(fr.emse.canari.push.DrawnWakes.release(afterClaim, "e1", "run1"), "e1", "run1").first.draws)
    }

    // ---- #4963 delta review: two books, and the app's takeover ----

    /**
     * ENVELOPE IDS HAVE THEIR OWN BOOK AND CAP: a burst of envelopes bounded at its own cap never
     * evicts a message id, and the message book keeps its own.
     */
    @Test
    fun `the envelope book and the message book are separate files with their own caps`() {
        val books = fr.emse.canari.push.DrawnWakes.Book.values().associateBy { it.name }
        assertEquals(500, books.getValue("MESSAGES").cap)
        assertEquals(200, books.getValue("ENVELOPES").cap)
        assertNotEquals(books.getValue("MESSAGES").file, books.getValue("ENVELOPES").file)
        // A message book at its cap, and a burst of 300 envelopes recorded in the other book.
        var messages = emptyList<fr.emse.canari.push.DrawnWakes.Entry>()
        repeat(500) { messages = fr.emse.canari.push.DrawnWakes.drawn(messages, "m$it", fr.emse.canari.push.DrawnWakes.CAP) }
        var envelopes = emptyList<fr.emse.canari.push.DrawnWakes.Entry>()
        repeat(300) {
            val (_, claimed) = fr.emse.canari.push.DrawnWakes.claim(envelopes, "e$it", "run", fr.emse.canari.push.DrawnWakes.ENVELOPE_CAP)
            envelopes = fr.emse.canari.push.DrawnWakes.drawn(claimed, "e$it", fr.emse.canari.push.DrawnWakes.ENVELOPE_CAP)
        }
        assertEquals(200, envelopes.size)
        assertEquals("the oldest envelope id left, the newest stayed", listOf("e100", "e299"), listOf(envelopes.first().id, envelopes.last().id))
        assertEquals("no message id was evicted by the burst", 500, messages.size)
        assertEquals("m0", messages.first().id)
    }

    @Test
    fun `a proven session clears the held envelopes that would draw a banner, never the admission`() {
        val visible = HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to "e1", "silent" to "false"), 5L, "u1").copy(seq = 3)
        val admission = HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to "e2", "silent" to "true"), null, "u1").copy(seq = 2)
        val queued = HeldFrames.wake(wakeFields(), 6L, "u1").copy(seq = 1)
        val frame = frame()
        val cleared = HeldFrames.clearedBySyncedSession(listOf(visible, admission, queued, frame), beforeSeq = 10)
        assertEquals(listOf(visible), cleared)
        assertTrue("the admission stays held", admission !in cleared)
    }

    /** A wake held AFTER the session's begin() is content its registration could not have swept. */
    @Test
    fun `a proof settles only the wakes held before begin, by the hold sequence`() {
        fun visible(id: String, seq: Long) =
            HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to id, "silent" to "false"), null, "u1").copy(seq = seq)
        val before = visible("e1", 4)
        val atBegin = visible("e2", 5)
        val after = visible("e3", 6)
        val legacy = visible("e4", 0)
        assertEquals(listOf(before, atBegin, legacy), HeldFrames.clearedBySyncedSession(listOf(before, atBegin, after, legacy), beforeSeq = 5))
        // A redelivery of the same envelope after begin() takes the newer sequence: not settled by that proof.
        val redelivered = HeldFrames.hold(listOf(before), visible("e1", 7))
        assertEquals(7L, redelivered.single().seq)
        assertTrue(HeldFrames.clearedBySyncedSession(redelivered, beforeSeq = 5).isEmpty())
    }

    @Test
    fun `the line stays only while a VISIBLE envelope wake is held, a silent admission does not keep it`() {
        val visible = HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to "e1", "silent" to "false"), 5L, "u1")
        val admission = HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to "e2", "silent" to "true"), null, "u1")
        val queued = HeldFrames.wake(wakeFields(), 6L, "u1")
        assertTrue(HeldFrames.visibleEnvelopeWakesHeld(listOf(visible)))
        assertFalse("a held admission draws nothing", HeldFrames.visibleEnvelopeWakesHeld(listOf(admission)))
        assertFalse(HeldFrames.visibleEnvelopeWakesHeld(listOf(queued, frame())))
        assertFalse(HeldFrames.visibleEnvelopeWakesHeld(emptyList()))
    }

    /**
     * THE PROOF, fact by fact: the session the page began in is the one now (a registration of an
     * earlier resume proves nothing), the app is in front, the phone unlocked. A resume alone, an
     * offline resume and a PIN gate never reach it (the page calls only once the server answered).
     */
    @Test
    fun `a session is proven only by the same session, in front, on an unlocked phone`() {
        assertTrue(HeldFrames.sessionProven(begun = 4, current = 4, foreground = true, deviceUnlocked = true))
        assertFalse("a registration begun in an earlier resume", HeldFrames.sessionProven(3, 4, true, true))
        assertFalse("the app left the front", HeldFrames.sessionProven(4, 4, false, true))
        assertFalse("the phone is locked", HeldFrames.sessionProven(4, 4, true, false))
    }
}
