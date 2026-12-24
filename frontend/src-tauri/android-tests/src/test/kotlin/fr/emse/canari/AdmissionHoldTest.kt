package fr.emse.canari

import fr.emse.canari.push.AddLockAnswer
import fr.emse.canari.push.AdmissionHold
import fr.emse.canari.push.AdmissionHold.End
import fr.emse.canari.push.AdmissionHold.Why
import fr.emse.canari.push.BackgroundWelcomeAnswer.LockStep
import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.HeldFrames.Replay
import fr.emse.canari.push.ServerFetch
import fr.emse.canari.push.WakeAnswer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A background admission that could not run for a fact about THIS phone is kept, and replayed by an
 * event ([AdmissionHold]); every answer about the request ends it. Decided 2026-12-19: the warm
 * process still refuses (only a cold process stages an Add), but no longer loses the request.
 */
class AdmissionHoldTest {

    private fun held(
        why: Why,
        envelope: String = "e1",
        group: String = "g1",
        run: String = "run-A",
        order: Long = 1,
        failures: Int = 0,
    ) = HeldFrames.wake(
        AdmissionHold.heldFields(envelope, AdmissionHold.admissionKey(group, "u2", "d2"), why, run, order, failures),
        lineId = null,
        userId = "u1",
    )

    // ---- what keeps a request, and what ends it ----

    @Test
    fun `only a state the app owns keeps the request, every other pre-lock token ends it`() {
        listOf("warm-process", "foreground-active").forEach {
            assertEquals(it, End.Hold(Why.WARM_PROCESS, "u1"), AdmissionHold.afterPreLockRefusal(it, "u1"))
        }
        listOf("newcomer", "newcomer-known", "stale-epoch-known", "anything-new").forEach {
            assertEquals(it, End.Done, AdmissionHold.afterPreLockRefusal(it, "u1"))
        }
    }

    /** The app can open between the pre-lock read and the prepare: the same race, said again, is kept too. */
    @Test
    fun `a prepare refused as warm or in front keeps the request, the busy state lock keeps it, the rest ends it`() {
        listOf("warm-process", "foreground-active").forEach {
            assertEquals(it, End.Hold(Why.WARM_PROCESS, "u1"), AdmissionHold.afterPrepareRefusal(it, "u1"))
        }
        listOf("stale-epoch-known", "already-member", "newcomer", "commit-pending", "state-absent", "identity-mismatch").forEach {
            assertEquals(it, End.Done, AdmissionHold.afterPrepareRefusal(it, "u1"))
        }
        assertEquals(End.Hold(Why.STATE_BUSY, "u1"), AdmissionHold.afterStateLockBusy("u1"))
    }

    @Test
    fun `an unreachable add lock keeps the request, a held lock or an HTTP answer ends it`() {
        assertEquals(
            End.Hold(Why.UNREACHABLE, "u1"),
            AdmissionHold.afterLockStep(LockStep.NotHeld(AddLockAnswer.Unreachable("UnknownHostException")), "u1"),
        )
        listOf(
            AddLockAnswer.Held,
            AddLockAnswer.Answered(500),
            AddLockAnswer.Answered(403),
            AddLockAnswer.Unreadable("JSONException"),
        ).forEach {
            assertEquals(it.toString(), End.Done, AdmissionHold.afterLockStep(LockStep.NotHeld(it), "u1"))
        }
        assertEquals(End.Done, AdmissionHold.afterLockStep(LockStep.Held("tok"), "u1"))
    }

    @Test
    fun `an unreachable key package fetch keeps the request, an answer without a package ends it`() {
        assertEquals(End.Hold(Why.UNREACHABLE, "u1"), AdmissionHold.afterKeyPackageFetch(ServerFetch.Unreachable("SocketTimeoutException"), "u1"))
        listOf(ServerFetch.Answered(404), ServerFetch.Answered(200), ServerFetch.Unreadable("JSONException")).forEach {
            assertEquals(it.toString(), End.Done, AdmissionHold.afterKeyPackageFetch(it, "u1"))
        }
    }

    /** The throw is classified once, at the throw: a transport failure is the only thing that holds. */
    @Test
    fun `a transport exception is a hold and a malformed body is not`() {
        assertEquals(
            End.Hold(Why.UNREACHABLE, "u1"),
            AdmissionHold.afterKeyPackageFetch(ServerFetch.ofThrowable(java.net.UnknownHostException("x")), "u1"),
        )
        assertEquals(End.Done, AdmissionHold.afterKeyPackageFetch(ServerFetch.ofThrowable(IllegalStateException("x")), "u1"))
    }

    // ---- what a kept request is, in the store ----

    @Test
    fun `a kept admission is an envelope wake held for an event with no job, in front or not`() {
        val wake = held(Why.UNREACHABLE)
        assertTrue(HeldFrames.isEnvelopeWake(wake))
        assertEquals("silent: nothing is drawn", "true", wake.fields["silent"])
        assertTrue(AdmissionHold.isAdmission(wake))
        listOf(true, false).forEach {
            assertEquals(HeldFrames.Admission.HELD_FOR_EVENT, HeldFrames.admission(foreground = it, frame = wake))
        }
        // An ordinary envelope wake keeps its own rule (a job in the background, none in front).
        val plain = HeldFrames.wake(mapOf("type" to "wake", "envelopeId" to "e9", "silent" to "true"), null, "u1")
        assertEquals(HeldFrames.Admission.HELD_AND_ENQUEUED, HeldFrames.admission(foreground = false, frame = plain))
    }

    @Test
    fun `the newest ask of one newcomer in one group replaces the older, other pairs are untouched`() {
        var store = HeldFrames.hold(emptyList(), held(Why.WARM_PROCESS, envelope = "e1"))
        store = HeldFrames.hold(store, held(Why.WARM_PROCESS, envelope = "e2"))
        store = HeldFrames.hold(store, held(Why.WARM_PROCESS, envelope = "e2"))
        assertEquals(listOf("e2"), store.map { it.frameKey })
        store = HeldFrames.hold(store, held(Why.WARM_PROCESS, envelope = "e3", group = "g2"))
        assertEquals(listOf("e2", "e3"), store.map { it.frameKey })
    }

    @Test
    fun `a warm hold is skipped by the run that refused it and replayed by every other run`() {
        val warm = held(Why.WARM_PROCESS, run = "run-A")
        assertTrue(AdmissionHold.waitsForColdProcess(warm, "run-A"))
        assertFalse("a new process is not warm", AdmissionHold.waitsForColdProcess(warm, "run-B"))
        assertFalse("an unreachable hold waits for no process", AdmissionHold.waitsForColdProcess(held(Why.UNREACHABLE), "run-A"))
    }

    // ---- who ends the wake ----

    @Test
    fun `the welcome request carries its envelope id and its dispatch settles nothing`() {
        assertTrue(WakeAnswer.carriesEnvelopeId("welcome_request_pending"))
        assertTrue(AdmissionHold.endsOnLane("welcome_request_pending"))
        // A draw is ledgered by id; a salon read is neither carried nor held.
        assertTrue(WakeAnswer.carriesEnvelopeId("social"))
        assertFalse(AdmissionHold.endsOnLane("social"))
        assertFalse(WakeAnswer.carriesEnvelopeId("channel_read"))
        assertFalse(WakeAnswer.ledgered("welcome_request_pending"))
    }

    @Test
    fun `a replay handed to the lane and a warm one kept are kept and never stop the pass`() {
        listOf(Replay.ON_LANE, Replay.COLD_ONLY).forEach {
            assertTrue(it.name, HeldFrames.keeps(it))
            assertFalse(it.name, HeldFrames.stopsRun(it))
            assertEquals(it.name, HeldFrames.Level.DEBUG, HeldFrames.level(it))
            assertEquals(it.name, HeldFrames.RunEnd.DONE, HeldFrames.runEnd(listOf(it)))
        }
    }

    // ---- the herd guard: one run per held copy, however many passes ----

    /** A pass, as the service runs it for one held copy: skipped, or queued (the claim taken at the hand-off). */
    private fun pass(copy: HeldFrame, run: String, inFlight: AdmissionHold.InFlight, queued: MutableList<String>) {
        if (AdmissionHold.skipAtArrival(copy, run, inFlight) != null) return
        if (inFlight.claim(copy.frameKey)) queued.add(copy.frameKey)
    }

    /**
     * EVERY PUSH STARTS A PASS and finds the same copies still held. 42 copies and a burst of 5 pushes
     * queued 210 runs before the claim ([AdmissionHold.InFlight]); now each copy is queued ONCE until its
     * run ends, and again afterwards.
     */
    @Test
    fun `two passes on the same held copy queue one run, and the copy is queued again once its run ended`() {
        val inFlight = AdmissionHold.InFlight()
        val queued = mutableListOf<String>()
        val copies = (1..42).map { held(Why.UNREACHABLE, envelope = "e$it", group = "g$it") }
        repeat(5) { copies.forEach { pass(it, "run-A", inFlight, queued) } }
        assertEquals("one run per copy, however many passes", 42, queued.size)
        assertEquals(42, queued.toSet().size)
        // The lane's `finally` releases the claim: the next pass queues the copy again.
        inFlight.release("e1")
        pass(copies[0], "run-A", inFlight, queued)
        assertEquals(43, queued.size)
        // And the replay verdict a skipped pass reports keeps the copy without stopping the pass.
        assertEquals(Replay.IN_FLIGHT, AdmissionHold.skipAtArrival(copies[1], "run-A", inFlight))
    }

    @Test
    fun `a claim is taken by one caller only`() {
        val inFlight = AdmissionHold.InFlight()
        assertTrue(inFlight.claim("e1"))
        assertFalse(inFlight.claim("e1"))
        assertTrue(inFlight.isClaimed("e1"))
        inFlight.release("e1")
        assertFalse(inFlight.isClaimed("e1"))
        assertTrue(inFlight.claim("e1"))
    }

    // ---- the newer ask wins, in the order it ARRIVED ----

    /** An older run that ends Hold last must not replace the newer copy (its envelope may have expired). */
    @Test
    fun `an older ask held last does not replace the newer copy`() {
        var store = HeldFrames.hold(emptyList(), held(Why.UNREACHABLE, envelope = "new", order = 9))
        store = HeldFrames.hold(store, held(Why.UNREACHABLE, envelope = "old", order = 3))
        assertEquals(listOf("new"), store.map { it.frameKey })
        // The same older ask already held beside it is taken out, not kept as a second copy.
        val both = listOf(held(Why.UNREACHABLE, envelope = "old", order = 3), held(Why.UNREACHABLE, envelope = "new", order = 9))
        assertEquals(listOf("new"), HeldFrames.hold(both, held(Why.UNREACHABLE, envelope = "old", order = 3)).map { it.frameKey })
        // And a newer ask replaces an older one, as before.
        assertEquals(listOf("newer"), HeldFrames.hold(store, held(Why.UNREACHABLE, envelope = "newer", order = 12)).map { it.frameKey })
    }

    // ---- a run that throws every time is bounded by durable state ----

    /** The count is throws IN A ROW: a throw holds with previous + 1, any other hold resets it. */
    @Test
    fun `failures count throws in a row, a run that ended without throwing resets them`() {
        var store = HeldFrames.hold(emptyList(), held(Why.FAILED, failures = 2, order = 5))
        assertEquals(2, AdmissionHold.failures(store.single()))
        store = HeldFrames.hold(store, held(Why.FAILED, failures = 3, order = 5))
        assertEquals("a further throw adds", 3, AdmissionHold.failures(store.single()))
        store = HeldFrames.hold(store, held(Why.UNREACHABLE, failures = 0, order = 4))
        val copy = store.single()
        assertEquals("a run that held without throwing resets the count", 0, AdmissionHold.failures(copy))
        assertEquals("and never lowers the ask's order", 5L, AdmissionHold.askOrder(copy))
    }

    @Test
    fun `the bound stops a copy's replays`() {
        val third = held(Why.FAILED, failures = AdmissionHold.MAX_FAILURES)
        assertTrue(AdmissionHold.exhausted(third))
        assertFalse(AdmissionHold.exhausted(held(Why.FAILED, failures = AdmissionHold.MAX_FAILURES - 1)))
        assertEquals(Replay.EXHAUSTED, AdmissionHold.skipAtArrival(third, "run-A", AdmissionHold.InFlight()))
        listOf(Replay.IN_FLIGHT, Replay.EXHAUSTED).forEach {
            assertTrue(it.name, HeldFrames.keeps(it))
            assertFalse(it.name, HeldFrames.stopsRun(it))
        }
    }

    // ---- an exhausted copy ends by proof: the app's proven session ----

    /**
     * An exhausted copy is replayed by nobody, so nothing would ever meet `already-member` or `gone` for
     * it: it would keep a pass running at every push for ever. The app's open is the owner the background
     * left it to, and the proven session clears it.
     */
    @Test
    fun `a proven session clears an exhausted admission and keeps every other silent one`() {
        val exhausted = held(Why.FAILED, envelope = "x", failures = AdmissionHold.MAX_FAILURES).copy(seq = 4)
        val live = held(Why.UNREACHABLE, envelope = "y", group = "g2").copy(seq = 4)
        val late = held(Why.FAILED, envelope = "z", group = "g3", failures = AdmissionHold.MAX_FAILURES).copy(seq = 9)
        val store = listOf(exhausted, live, late)
        assertEquals(listOf("x"), HeldFrames.clearedBySyncedSession(store, beforeSeq = 5).map { it.frameKey })
        assertEquals("one held after the registration began is not the session's", listOf("x", "z"), HeldFrames.clearedBySyncedSession(store, beforeSeq = 9).map { it.frameKey })
        val after = store.filterNot { it in HeldFrames.clearedBySyncedSession(store, 5) }
        assertEquals(listOf("y", "z"), after.map { it.frameKey })
    }

    @Test
    fun `an exhausted admission starts no pass and keeps no job alive`() {
        val exhausted = held(Why.FAILED, failures = AdmissionHold.MAX_FAILURES)
        assertTrue(HeldFrames.replayableWakesHeld(listOf(exhausted)).isEmpty())
        assertEquals(1, HeldFrames.replayableWakesHeld(listOf(exhausted, held(Why.UNREACHABLE, envelope = "e2", group = "g2"))).size)
    }

    // ---- a pass that skipped a claimed copy is owed one more pass at the run's end ----

    @Test
    fun `releasing a claim says whether a pass skipped the copy meanwhile`() {
        val inFlight = AdmissionHold.InFlight()
        assertTrue(inFlight.claim("e1"))
        assertFalse("nobody skipped it", inFlight.release("e1"))
        assertTrue(inFlight.claim("e1"))
        assertTrue(inFlight.skipIfClaimed("e1", note = true))
        assertTrue("a pass skipped it: its event is owed", inFlight.release("e1"))
        assertTrue(inFlight.claim("e1"))
        assertFalse("the owed event is paid once", inFlight.release("e1"))
    }

    // ---- the extra passes terminate ----

    /**
     * THE PROOF, run. Copies A and B are claimed and both runs end in a non-throw hold. ONE event pass skips
     * and notes both. Each release owes an extra pass; the extra pass replays the copy it finds free (its
     * run claims it again and ends in a hold in its turn) and skips the other. Returns how many extra
     * passes ran before nothing was owed, or [GUARD] when they kept feeding each other.
     */
    private fun extraPassesAfterOneEvent(noteSkipsInExtraPasses: Boolean): Int {
        val inFlight = AdmissionHold.InFlight()
        val copies = mapOf("A" to held(Why.UNREACHABLE, envelope = "A", group = "gA"), "B" to held(Why.UNREACHABLE, envelope = "B", group = "gB"))
        copies.keys.forEach { assertTrue(inFlight.claim(it)) }
        copies.values.forEach { assertEquals(Replay.IN_FLIGHT, AdmissionHold.skipAtArrival(it, "r", inFlight, noteSkips = true)) }
        val toRelease = ArrayDeque(copies.keys.toList())
        var extra = 0
        while (toRelease.isNotEmpty()) {
            if (extra >= GUARD) return GUARD
            if (!inFlight.release(toRelease.removeFirst())) continue
            extra++
            copies.values.forEach { copy ->
                if (AdmissionHold.skipAtArrival(copy, "r", inFlight, noteSkips = noteSkipsInExtraPasses) == null) {
                    assertTrue(inFlight.claim(copy.frameKey))
                    toRelease.add(copy.frameKey)
                }
            }
        }
        return extra
    }

    @Test
    fun `extra passes started by a release never owe another, so two held runs cannot feed each other`() {
        val extra = extraPassesAfterOneEvent(noteSkipsInExtraPasses = false)
        assertTrue("it ended on its own: $extra extra pass(es), bounded by the 2 skips the one event pass noted", extra in 1..2)
    }

    /** The mutation the proof names: were extra passes to note their skips, the two runs would feed each other. */
    @Test
    fun `were extra passes to note their skips they would never stop`() {
        assertEquals(GUARD, extraPassesAfterOneEvent(noteSkipsInExtraPasses = true))
    }

    @Test
    fun `a skip is noted only when the pass says so, and only while the copy is claimed`() {
        val inFlight = AdmissionHold.InFlight()
        assertFalse("not claimed: replayed by this pass, nothing noted", inFlight.skipIfClaimed("e1", note = true))
        assertFalse(inFlight.release("e1"))
        assertTrue(inFlight.claim("e1"))
        assertTrue(inFlight.skipIfClaimed("e1", note = false))
        assertFalse("an extra pass notes nothing: no pass is owed", inFlight.release("e1"))
        assertTrue(inFlight.claim("e1"))
        assertTrue(inFlight.skipIfClaimed("e1", note = true))
        assertTrue(inFlight.release("e1"))
    }

    private companion object {
        const val GUARD = 100
    }

    // ---- the stale base: what the commit fetch before the prepare decides ----

    /** Commits go to the prepare; an empty list is a current phone; an unreachable server keeps the request. */
    @Test
    fun `the commit fetch hands commits to the prepare, nothing for a current phone, a hold for no network`() {
        assertEquals(
            AdmissionHold.CatchUpStep.Commits("[\"a\",\"b\"]"),
            AdmissionHold.afterCatchUpFetch(ServerFetch.Got("[\"a\",\"b\"]"), "u1"),
        )
        assertEquals(AdmissionHold.CatchUpStep.None, AdmissionHold.afterCatchUpFetch(ServerFetch.Got("[]"), "u1"))
        assertEquals(
            AdmissionHold.CatchUpStep.Unreachable(End.Hold(Why.UNREACHABLE, "u1")),
            AdmissionHold.afterCatchUpFetch(ServerFetch.Unreachable("UnknownHostException"), "u1"),
        )
    }

    /** An answer that gave no commits is no reason to keep or drop: the prepare is what it was and the gate judges. */
    @Test
    fun `a commit fetch answered with no usable list prepares as before`() {
        listOf(ServerFetch.Answered(403), ServerFetch.Answered(200), ServerFetch.Unreadable("JSONException")).forEach {
            assertEquals(it.toString(), AdmissionHold.CatchUpStep.None, AdmissionHold.afterCatchUpFetch(it, "u1"))
        }
    }
}
