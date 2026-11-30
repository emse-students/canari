package fr.emse.canari

import fr.emse.canari.push.ProcessExitLine
import fr.emse.canari.push.ProcessExitLine.Exit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

/** The line the next start writes about how the last process ended (`ProcessExitLine`). */
class ProcessExitLineTest {

    private val utc = ZoneId.of("UTC")

    @Test
    fun `a line names the reason, the importance, the status and the instant`() {
        val line = ProcessExitLine.format(Exit(reason = 3, importance = 100, status = 0, atMs = 0L), utc)
        assertEquals(
            "[PROCESS_EXIT] the previous process ended at 1970-01-01 00:00:00: reason=low-memory importance=foreground status=0",
            line,
        )
    }

    @Test
    fun `every documented reason has a name and an unknown code keeps its number`() {
        val names = (0..16).map { ProcessExitLine.reasonName(it) }
        assertEquals(names.size, names.toSet().size)
        assertTrue(names.none { it.startsWith("reason-") })
        assertEquals("reason-99", ProcessExitLine.reasonName(99))
    }

    @Test
    fun `importance buckets follow the system thresholds`() {
        assertEquals("foreground", ProcessExitLine.importanceName(100))
        assertEquals("foreground-service", ProcessExitLine.importanceName(125))
        assertEquals("visible", ProcessExitLine.importanceName(200))
        assertEquals("perceptible", ProcessExitLine.importanceName(230))
        assertEquals("service", ProcessExitLine.importanceName(300))
        assertEquals("cached", ProcessExitLine.importanceName(400))
        assertEquals("gone", ProcessExitLine.importanceName(1000))
    }

    @Test
    fun `a crash or an ANR is a warning whatever the process was doing`() {
        for (reason in listOf(4, 5, 6, 7, 9)) {
            assertEquals('W', ProcessExitLine.level(Exit(reason, importance = 400, status = 0, atMs = 1L)))
        }
    }

    @Test
    fun `a kill by the system accuses only a process the user could see`() {
        for (reason in listOf(2, 3, 12)) {
            assertEquals('W', ProcessExitLine.level(Exit(reason, importance = 100, status = 9, atMs = 1L)))
            assertEquals('W', ProcessExitLine.level(Exit(reason, importance = 230, status = 9, atMs = 1L)))
            assertEquals('I', ProcessExitLine.level(Exit(reason, importance = 400, status = 9, atMs = 1L)))
        }
    }

    @Test
    fun `a stop someone asked for accuses nothing`() {
        for (reason in listOf(0, 1, 8, 10, 11, 13, 14, 15, 16)) {
            assertEquals('I', ProcessExitLine.level(Exit(reason, importance = 100, status = 0, atMs = 1L)))
        }
    }

    @Test
    fun `a death is reported once - only one newer than the last reported`() {
        val exit = Exit(3, 400, 0, atMs = 5_000L)
        assertTrue(ProcessExitLine.isNew(exit, lastReportedMs = 0L))
        assertTrue(ProcessExitLine.isNew(exit, lastReportedMs = 4_999L))
        assertFalse(ProcessExitLine.isNew(exit, lastReportedMs = 5_000L))
        assertFalse(ProcessExitLine.isNew(exit, lastReportedMs = 9_000L))
    }
}
