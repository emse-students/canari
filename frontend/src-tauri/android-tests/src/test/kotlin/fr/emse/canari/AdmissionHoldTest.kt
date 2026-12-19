package fr.emse.canari

import fr.emse.canari.push.AddLockAnswer
import fr.emse.canari.push.AdmissionHold
import fr.emse.canari.push.AdmissionHold.End
import fr.emse.canari.push.AdmissionHold.Why
import fr.emse.canari.push.BackgroundWelcomeAnswer.LockStep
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

    private fun held(why: Why, envelope: String = "e1", group: String = "g1", run: String = "run-A") =
        HeldFrames.wake(
            AdmissionHold.heldFields(envelope, AdmissionHold.admissionKey(group, "u2", "d2"), why, run),
            lineId = null,
            userId = "u1",
        )

    // ---- what keeps a request, and what ends it ----

    @Test
    fun `only the warm-process refusal keeps the request, every other pre-lock token ends it`() {
        assertEquals(End.Hold(Why.WARM_PROCESS, "u1"), AdmissionHold.afterPreLockRefusal("warm-process", "u1"))
        listOf("newcomer", "newcomer-known", "foreground-active", "stale-epoch-known", "anything-new").forEach {
            assertEquals(it, End.Done, AdmissionHold.afterPreLockRefusal(it, "u1"))
        }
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
}
