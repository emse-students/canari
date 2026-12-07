package fr.emse.canari

import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.NetworkWake
import fr.emse.canari.mail.recheckCancelledLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The network's return as state (`NetworkWake`) and the recheck's log wording, with no Android. */
class NetworkWakeTest {
    @Test
    fun `an arrival before the pause begins is still seen by the pause`() {
        // The 2026-12-06 reading: validated 3 ms after the failure, before the pause waited.
        val w = NetworkWake()
        w.attemptStarting()
        assertTrue(w.onState("wifi", true))
        assertTrue(w.takePending())
        assertFalse("consumed once", w.takePending())
    }

    @Test
    fun `a repeated capabilities call on the same network is no edge, so a backoff with a network stays`() {
        val w = NetworkWake()
        assertTrue(w.onState("wifi", true))
        w.takePending()
        assertFalse(w.onState("wifi", true))
        assertFalse(w.takePending())
    }

    @Test
    fun `a handover to another validated network without onLost is an arrival`() {
        val w = NetworkWake()
        w.onState("wifi", true)
        w.takePending()
        assertTrue(w.onState("cell", true))
        assertTrue(w.takePending())
    }

    @Test
    fun `a late onLost of the old network does not clear the new one, and no false edge follows`() {
        val w = NetworkWake()
        w.onState("wifi", true)
        w.onState("cell", true)
        w.takePending()
        w.onLost("wifi")
        assertFalse(w.onState("cell", true))
        assertFalse(w.takePending())
        w.onLost("cell")
        assertTrue("the same network back is an arrival", w.onState("cell", true))
    }

    @Test
    fun `the same network going from unvalidated to validated is an arrival`() {
        val w = NetworkWake()
        assertFalse(w.onState("wifi", false))
        assertTrue(w.onState("wifi", true))
        assertFalse(w.onState("wifi", false))
        assertTrue(w.onState("wifi", true))
    }

    @Test
    fun `an unvalidated default network clears the tracked one even with no onLost of the old`() {
        val w = NetworkWake()
        w.onState("wifi", true)
        w.takePending()
        assertFalse(w.onState("cell", false))
        assertTrue("wifi validated again is an arrival", w.onState("wifi", true))
        assertTrue(w.takePending())
    }

    @Test
    fun `a seeded state makes the first callback on that network no arrival, and reset forgets it`() {
        val w = NetworkWake()
        w.seed("wifi", true)
        assertFalse(w.onState("wifi", true))
        w.reset()
        assertTrue(w.onState("wifi", true))
    }

    @Test
    fun `an arrival before the attempt that is about to run is served by it`() {
        val w = NetworkWake()
        w.onState("wifi", true)
        w.attemptStarting()
        assertFalse(w.takePending())
    }

    @Test
    fun `the recheck line names the group summary and the flood notice, with what is still unread`() {
        val kept = recheckCancelledLine(6, listOf(11713L), MailGroupSummary.KEEP)
        assertTrue(kept, kept.contains("cancelled 1 (11713)"))
        assertTrue(kept, kept.contains("group summary kept, flood notice kept if one stands (5 of 6 still unread)"))
        val gone = recheckCancelledLine(1, listOf(11716L), MailGroupSummary.CANCEL)
        assertTrue(gone, gone.contains("group summary cancelled"))
        assertTrue(gone, gone.contains("flood notice cancelled"))
    }
}
