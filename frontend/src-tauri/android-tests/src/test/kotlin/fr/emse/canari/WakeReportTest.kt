package fr.emse.canari

import fr.emse.canari.push.WakeReport
import fr.emse.canari.push.WakeReport.Event
import org.junit.Assert.assertEquals
import fr.emse.canari.push.HeldFrames
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The counts a device reports about its visible wakes: bumped, encoded, claimed per request, and dropped only once answered. */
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

    private val counts = mapOf("received" to 2, "held" to 1)
    private val owedLedger = WakeReport.Ledger(owed = counts)

    @Test
    fun `two claims in a row, the second is empty - a count rides one request`() {
        val first = WakeReport.claim(owedLedger, "a", setOf("a"))
        assertEquals(counts, first.counts)
        val second = WakeReport.claim(first.ledger, "b", setOf("a", "b"))
        assertEquals(emptyMap<String, Int>(), second.counts)
        assertEquals(setOf("a"), second.ledger.slots.keys)
    }

    @Test
    fun `an answered request drops its slot and a count made meanwhile stays owed`() {
        val first = WakeReport.claim(owedLedger, "a", setOf("a"))
        val meanwhile = first.ledger.copy(owed = WakeReport.bump(first.ledger.owed, Event.RECEIVED))
        val done = WakeReport.drop(meanwhile, "a")
        assertEquals(emptyMap<String, Map<String, Int>>(), done.slots)
        assertEquals(mapOf("received" to 1), done.owed)
    }

    @Test
    fun `a failed request restores its counts to owed`() {
        val first = WakeReport.claim(owedLedger, "a", setOf("a"))
        val meanwhile = first.ledger.copy(owed = WakeReport.bump(first.ledger.owed, Event.RECEIVED))
        val back = WakeReport.restore(meanwhile, "a").ledger
        assertEquals(mapOf("received" to 3, "held" to 1), back.owed)
        assertEquals(emptyMap<String, Map<String, Int>>(), back.slots)
    }

    @Test
    fun `an orphan slot of a dead process is folded back at the next claim, once`() {
        val stored = WakeReport.Ledger(owed = mapOf("received" to 1), slots = mapOf("dead" to counts))
        val next = WakeReport.claim(stored, "b", setOf("b"))
        assertEquals(mapOf("received" to 3, "held" to 1), next.counts)
        assertEquals(setOf("b"), next.ledger.slots.keys)
        val again = WakeReport.claim(next.ledger, "c", setOf("b", "c"))
        assertEquals(emptyMap<String, Int>(), again.counts)
    }

    @Test
    fun `a count past the bound is returned as dropped, never cut silently`() {
        val merged = WakeReport.merge(mapOf("received" to 990), mapOf("received" to 25, "held" to 3))
        assertEquals(mapOf("received" to 1_000, "held" to 3), merged.counts)
        assertEquals(mapOf("received" to 15), merged.dropped)
        val stored = WakeReport.Ledger(owed = mapOf("received" to 999), slots = mapOf("dead" to mapOf("received" to 5)))
        assertEquals(mapOf("received" to 4), WakeReport.claim(stored, "b", setOf("b")).dropped)
        val slotted = WakeReport.Ledger(owed = mapOf("held" to 1_000), slots = mapOf("a" to mapOf("held" to 2)))
        assertEquals(mapOf("held" to 2), WakeReport.restore(slotted, "a").dropped)
    }

    @Test
    fun `a live slot is not an orphan and the slots survive being stored`() {
        val stored = WakeReport.Ledger(slots = mapOf("a" to counts))
        assertEquals(emptyMap<String, Int>(), WakeReport.claim(stored, "b", setOf("a", "b")).counts)
        assertEquals(stored.slots, WakeReport.decodeSlots(WakeReport.encodeSlots(stored.slots)))
    }

    @Test
    fun `an unreadable or unknown stored value is dropped, not trusted`() {
        assertEquals(mapOf("received" to 2), WakeReport.decode("received=2,bogus=5,held=x,=3,held"))
        assertEquals(emptyMap<String, Int>(), WakeReport.decode(null))
    }

    @Test
    fun `a counter is bounded`() {
        val full = mapOf("received" to 1_000)
        assertEquals(1_000, WakeReport.bump(full, Event.RECEIVED)["received"])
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
