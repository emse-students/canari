package fr.emse.canari

import fr.emse.canari.share.SharedOutGate
import fr.emse.canari.share.SharedOutGate.Decision
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The first resume empties what an earlier process shared out, unless a share is being taken in -
 * whichever door it came by. Each test plays one lifecycle in the order Android runs it.
 */
class SharedOutGateTest {
    @Test
    fun aPlainLaunchEmptiesTheLastShareOutOnce() {
        val gate = SharedOutGate()
        assertEquals(Decision.EMPTY, gate.atResume())
        assertEquals(Decision.DONE, gate.atResume())
    }

    @Test
    fun aFreshTaskStartedByTheShareKeepsIt() {
        // onCreate(savedInstanceState == null, ACTION_SEND) -> capture -> onResume.
        val gate = SharedOutGate()
        gate.captureBegan()
        assertEquals(Decision.KEEP, gate.atResume())
    }

    @Test
    fun aTaskRecreatedFromRecentsWhoseShareArrivesByOnNewIntentKeepsIt() {
        // The OS killed Canari while the receiving app held the URI; the task stayed in recents.
        // onCreate(savedInstanceState != null, the OLD intent): no capture there. The share comes
        // through onNewIntent, which Android delivers before onResume.
        val gate = SharedOutGate()
        gate.captureBegan() // onNewIntent -> IncomingShare.capture
        assertEquals(Decision.KEEP, gate.atResume())
    }

    @Test
    fun aShareArrivingAfterTheFirstResumeNeverTriggersASweep() {
        val gate = SharedOutGate()
        assertEquals(Decision.EMPTY, gate.atResume())
        gate.captureBegan()
        assertEquals(Decision.DONE, gate.atResume())
    }
}
