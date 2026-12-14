package fr.emse.canari

import fr.emse.canari.push.OutboxNudge
import fr.emse.canari.push.OutboxNudge.Decision
import fr.emse.canari.push.OutboxRetry
import fr.emse.canari.push.OutboxRetry.Prospect
import fr.emse.canari.push.QueuedSendAnswer
import fr.emse.canari.push.QueuedSendAnswer.BodyRead
import fr.emse.canari.push.QueuedSendAnswer.KeptCause
import fr.emse.canari.push.QueuedSendAnswer.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * WHEN THE "ENVOI EN ATTENTE" TICKS PLAY (the `canari_sync` house sound, owner 2026-12-13), driven
 * from what a drain meets to the decision to post - the chain no bench phone could provoke: with
 * the network denied no drain runs (the worker waits on its CONNECTIVITY constraint, pinned in
 * `houseSoundProvoking.test.ts`), and with it back everything sends, so the tick is heard only
 * when a drain RUNS and the server refuses the frame for good.
 */
class PendingSyncTickTest {

    /** What one drain leaves for one entry whose POST met [code] (null: the transport failed). */
    private fun left(code: Int?): List<Prospect> {
        val outcome = if (code == null) Outcome.Kept(KeptCause.TRANSPORT_FAILED)
        else QueuedSendAnswer.classify(code) { BodyRead.Json(1L) }
        return listOf((outcome as Outcome.Kept).cause.prospect)
    }

    /** The decision the service takes after that drain, the mirror still holding one entry. */
    private fun afterDrain(code: Int?): Decision =
        OutboxNudge.decide(queued = 1, asked = OutboxRetry.tells(left(code)))

    @Test
    fun `a frame the server refuses for good while online posts the tick`() {
        for (code in listOf(400, 403, 404, 409, 410, 413, 422)) {
            assertEquals("HTTP $code", Decision.POST, afterDrain(code))
        }
    }

    @Test
    fun `a transport failure or a server that answers later posts no tick`() {
        for (code in listOf<Int?>(null, 408, 425, 429, 500, 502, 503, 504)) {
            assertEquals("HTTP $code", Decision.KEEP, afterDrain(code))
        }
    }

    @Test
    fun `a refused device credential asks the user through the worker, not through the drain`() {
        // A 401 blocks the whole device: the drain asks nothing, the worker gives up and asks.
        assertEquals(Decision.KEEP, afterDrain(401))
        assertEquals(OutboxRetry.Decision.GIVE_UP, OutboxRetry.decide(left(401)))
    }

    @Test
    fun `the tick is withdrawn once the queue empties, so a restored network leaves no tick`() {
        assertEquals(Decision.WITHDRAW, OutboxNudge.decide(queued = 0, asked = OutboxRetry.tells(emptyList())))
        assertFalse(OutboxRetry.tells(emptyList()))
        assertTrue(OutboxRetry.tells(left(403)))
    }
}
