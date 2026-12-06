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
        assertTrue(w.onValidated(true))
        assertTrue(w.takePending())
        assertFalse("consumed once", w.takePending())
    }

    @Test
    fun `only the validated edge counts, so a backoff for a failure with a network stays`() {
        val w = NetworkWake()
        assertTrue(w.onValidated(true))
        w.takePending()
        assertFalse(w.onValidated(true))
        assertFalse(w.takePending())
        assertFalse(w.onValidated(false))
        assertTrue(w.onValidated(true))
    }

    @Test
    fun `an arrival before the attempt that is about to run is served by it`() {
        val w = NetworkWake()
        w.onValidated(true)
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
