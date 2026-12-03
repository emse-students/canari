package fr.emse.canari

import fr.emse.canari.push.NetworkDiagnostics
import fr.emse.canari.push.NetworkDiagnostics.State
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The fragment that tells a resolver failure from an OS withholding the network (`NetworkDiagnostics`). */
class NetworkDiagnosticsTest {

    @Test
    fun `the fragment names Data Saver's verdict and the active network's capabilities`() {
        assertEquals(
            "net(restrictBackground=ENABLED active=true internet=true validated=false)",
            NetworkDiagnostics.line(State(3, activeNetwork = true, internet = true, validated = false)),
        )
        assertEquals(
            "net(restrictBackground=disabled active=false internet=? validated=?)",
            NetworkDiagnostics.line(State(1, activeNetwork = false, internet = null, validated = null)),
        )
    }

    @Test
    fun `every documented status has a name and an unknown one keeps its number`() {
        assertEquals("disabled", NetworkDiagnostics.restrictBackgroundName(1))
        assertEquals("allowed", NetworkDiagnostics.restrictBackgroundName(2))
        assertEquals("ENABLED", NetworkDiagnostics.restrictBackgroundName(3))
        assertEquals("status-7", NetworkDiagnostics.restrictBackgroundName(7))
    }

    @Test
    fun `a state that could not be read says so`() {
        assertEquals("net(restrictBackground=? active=? internet=? validated=?)", NetworkDiagnostics.line(State.UNREAD))
    }

    @Test
    fun `only Data Saver's enabled verdict restricts the app`() {
        assertTrue(NetworkDiagnostics.restricted(3))
        listOf(1, 2, 7, null).forEach { assertFalse("$it", NetworkDiagnostics.restricted(it)) }
    }

    /** The real event a held wake waits for: a validated network the last pass did not already have. */
    @Test
    fun `a recovery is a validated network not already seen validated`() {
        assertTrue("first validated network", NetworkDiagnostics.recovery(null, 10L, validated = true))
        assertTrue("a new network", NetworkDiagnostics.recovery(10L, 11L, validated = true))
        assertFalse("the same network again (a signal change)", NetworkDiagnostics.recovery(10L, 10L, validated = true))
        assertFalse("not validated", NetworkDiagnostics.recovery(null, 10L, validated = false))
    }
}
