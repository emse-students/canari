package fr.emse.canari

import fr.emse.canari.push.WakeReport
import fr.emse.canari.push.WakeReport.Event
import org.junit.Assert.assertEquals
import fr.emse.canari.push.HeldFrames
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The counts a device reports about its visible wakes: bumped, encoded, and settled only once answered. */
class WakeReportTest {

    @Test
    fun `nothing counted sends no header`() {
        assertNull(WakeReport.encode(emptyMap()))
    }

    @Test
    fun `counts are encoded sorted and decoded back`() {
        var counts = emptyMap<String, Int>()
        counts = WakeReport.bump(counts, Event.RECEIVED)
        counts = WakeReport.bump(counts, Event.RECEIVED)
        counts = WakeReport.bump(counts, Event.HELD)
        assertEquals("held=1,received=2", WakeReport.encode(counts))
        assertEquals(counts, WakeReport.decode(WakeReport.encode(counts)))
    }

    @Test
    fun `an answered request removes exactly what it carried and keeps what was counted meanwhile`() {
        val sent = mapOf("received" to 2, "held" to 1)
        val current = mapOf("received" to 3, "held" to 1, "recovered" to 1)
        assertEquals(mapOf("received" to 1, "recovered" to 1), WakeReport.settle(current, sent))
    }

    @Test
    fun `an unreadable or unknown stored value is dropped, not trusted`() {
        assertEquals(mapOf("received" to 2), WakeReport.decode("received=2,bogus=5,held=x,=3,held"))
        assertEquals(emptyMap<String, Int>(), WakeReport.decode(null))
    }

    @Test
    fun `a counter is bounded`() {
        val full = mapOf("received" to 100_000)
        assertEquals(100_000, WakeReport.bump(full, Event.RECEIVED)["received"])
    }

    @Test
    fun `only a replay the server answered recovers a wake`() {
        assertTrue(WakeReport.recovers(HeldFrames.Replay.UPGRADED))
        assertTrue(WakeReport.recovers(HeldFrames.Replay.DRAINED))
        assertFalse(WakeReport.recovers(HeldFrames.Replay.STILL_UNREACHABLE))
        assertFalse(WakeReport.recovers(HeldFrames.Replay.GONE))
        assertFalse(WakeReport.recovers(HeldFrames.Replay.FAILED))
    }

    /** The contract both sides read: `libs/contracts/wake-device-report.json`, asserted by the server spec too. */
    @Test
    fun `the header and tokens are the contract's`() {
        val dir = generateSequence(java.io.File("").absoluteFile) { it.parentFile }
            .first { java.io.File(it, "libs/contracts/wake-device-report.json").exists() }
        val text = java.io.File(dir, "libs/contracts/wake-device-report.json").readText()
        val header = Regex("\"header\"\\s*:\\s*\"([^\"]+)\"").find(text)!!.groupValues[1]
        val tokens = Regex("\"([a-z]+)\"").findAll(text.substringAfter("\"tokens\"")).map { it.groupValues[1] }.toSet()
        assertEquals(header, WakeReport.HEADER)
        assertEquals(tokens, Event.values().map { it.token }.toSet())
    }
}
