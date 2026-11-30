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
            "[PROCESS_EXIT] the previous process ended at 1970-01-01 00:00:00 +00:00: reason=low-memory importance=foreground status=0",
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
    fun `top-sleeping and cant-save-state have names, and a low-memory kill while top-sleeping accuses`() {
        assertEquals("top-sleeping", ProcessExitLine.importanceName(325))
        assertEquals("cant-save-state", ProcessExitLine.importanceName(350))
        assertEquals('W', ProcessExitLine.level(Exit(3, importance = 325, status = 9, atMs = 1L)))
        assertEquals('I', ProcessExitLine.level(Exit(3, importance = 350, status = 9, atMs = 1L)))
    }

    private fun exit(pid: Int, at: Long) = Exit(3, 400, 9, at, pid)

    @Test
    fun `only the records in front of the stored identity are new, oldest first`() {
        val list = listOf(exit(30, 300), exit(20, 200), exit(10, 100))
        assertEquals(listOf("20:200", "30:300"), ProcessExitLine.unreported(list, "10:100").map { it.key })
        assertEquals(listOf("30:300"), ProcessExitLine.unreported(list, "20:200").map { it.key })
        assertTrue(ProcessExitLine.unreported(list, "30:300").isEmpty())
    }

    @Test
    fun `a stored identity absent from the list reports every record read`() {
        val list = listOf(exit(30, 300), exit(20, 200))
        assertEquals(2, ProcessExitLine.unreported(list, "99:999").size)
        assertEquals(2, ProcessExitLine.unreported(list, null).size)
    }

    @Test
    fun `a clock corrected backwards does not silence a later death - equality, not ordering`() {
        // The stored death carried a LATER wall-clock time than the new one.
        val list = listOf(exit(31, 100), exit(30, 9_000))
        assertEquals(listOf("31:100"), ProcessExitLine.unreported(list, "30:9000").map { it.key })
    }

    @Test
    fun `the plan carries one report per new death with its level, line and key`() {
        val list = listOf(Exit(5, 400, 0, 2_000L, 7), Exit(10, 100, 0, 1_000L, 6))
        val plan = ProcessExitLine.plan(list, "6:1000", utc)
        assertEquals(1, plan.size)
        assertEquals('W', plan[0].level)
        assertEquals("7:2000", plan[0].key)
        assertTrue(plan[0].line.contains("reason=native-crash"))
        assertTrue(ProcessExitLine.plan(list, "7:2000", utc).isEmpty())
    }
}
