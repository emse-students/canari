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
    fun `only the records not in the stored set are new, oldest first`() {
        val list = listOf(exit(30, 300), exit(20, 200), exit(10, 100))
        assertEquals(listOf("200", "300"), ProcessExitLine.unreported(list, setOf("100")).map { it.key })
        assertEquals(listOf("300"), ProcessExitLine.unreported(list, setOf("100", "200")).map { it.key })
        assertTrue(ProcessExitLine.unreported(list, setOf("100", "200", "300")).isEmpty())
        assertEquals(3, ProcessExitLine.unreported(list, emptySet()).size)
    }

    /**
     * THE DEFECT OF 2026-12-02: the marker held only the newest identity reported, and once that
     * record was no longer among those read every record read was reported again - the same
     * `excessive-resource-usage` death at several later starts. A record in the set never is.
     */
    @Test
    fun `a reported death is never reported again, whichever records are read beside it`() {
        val excessive = Exit(9, 400, 0, 5_000L, 40)
        var reported = emptySet<String>()
        val first = listOf(excessive)
        ProcessExitLine.plan(first, reported, utc).forEach { reported = ProcessExitLine.remember(first, reported, it.key) }

        // A later start reads a newer death of the main process; the excessive one is still listed.
        val second = listOf(exit(41, 6_000), excessive)
        val plan = ProcessExitLine.plan(second, reported, utc)
        assertEquals(listOf("6000"), plan.map { it.key })
        plan.forEach { reported = ProcessExitLine.remember(second, reported, it.key) }

        assertTrue(ProcessExitLine.plan(second, reported, utc).isEmpty())
        assertTrue(ProcessExitLine.plan(listOf(excessive), reported, utc).isEmpty())
    }

    @Test
    fun `the stored set forgets what the system no longer lists`() {
        val list = listOf(exit(30, 300), exit(20, 200))
        assertEquals(setOf("200", "300"), ProcessExitLine.remember(list, setOf("100", "200"), "300"))
    }

    @Test
    fun `the 1_8_4 marker seeds the set with its record and every older one`() {
        val list = listOf(exit(30, 300), exit(20, 200), exit(10, 100))
        assertEquals(setOf("200", "100"), ProcessExitLine.seeded(list, null, "20:200"))
        assertTrue("an evicted marker seeds nothing", ProcessExitLine.seeded(list, null, "99:999").isEmpty())
        assertTrue(ProcessExitLine.seeded(list, null, null).isEmpty())
        assertEquals("a stored set wins", setOf("300"), ProcessExitLine.seeded(list, setOf("300"), "20:200"))
    }

    @Test
    fun `a clock corrected backwards does not silence a later death - equality, not ordering`() {
        // The stored death carried a LATER wall-clock time than the new one.
        val list = listOf(exit(31, 100), exit(30, 9_000))
        assertEquals(listOf("100"), ProcessExitLine.unreported(list, setOf("9000")).map { it.key })
    }

    @Test
    fun `the plan carries one report per new death with its level, line and key`() {
        val list = listOf(Exit(5, 400, 0, 2_000L, 7), Exit(10, 100, 0, 1_000L, 6))
        val plan = ProcessExitLine.plan(list, setOf("1000"), utc)
        assertEquals(1, plan.size)
        assertEquals('W', plan[0].level)
        assertEquals("2000", plan[0].key)
        assertTrue(plan[0].line.contains("reason=native-crash"))
        assertTrue(ProcessExitLine.plan(list, setOf("1000", "2000"), utc).isEmpty())
    }

    @Test
    fun `only a death in front, or a defect of its own, is a death in front`() {
        fun front(reason: Int, importance: Int) = ProcessExitLine.diedInFront(Exit(reason, importance, 0, 0L))
        // The 2026-12-19 population: every one of these was cached or service, none a crash.
        assertFalse(front(10, 400)) // user-requested, cached
        assertFalse(front(13, 400)) // other, cached
        assertFalse(front(3, 400)) // low-memory, cached
        assertFalse(front(1, 125)) // exit-self, foreground-service
        assertFalse(front(16, 125)) // package-updated, foreground-service
        assertFalse(front(1, 400)) // exit-self, cached
        assertTrue(front(3, 100)) // low-memory in front
        assertTrue(front(2, 200)) // signaled, visible
        assertTrue(front(4, 400)) // a crash is a defect whatever it was doing
        assertTrue(front(6, 400)) // an ANR too
    }

    @Test
    fun `the verdict the page reads names its two constants`() {
        assertEquals(
            "{\"inFront\":false,\"reason\":\"user-requested\",\"importance\":\"cached\"}",
            ProcessExitLine.verdictJson(Exit(10, 400, 0, 0L)),
        )
    }
}
