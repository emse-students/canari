package fr.emse.canari

import fr.emse.canari.push.DecryptedRetention
import fr.emse.canari.push.PostRetry
import fr.emse.canari.push.PostRetry.Level
import fr.emse.canari.push.PostRetry.Outcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/** The first live post and the replay share one decision: success, throw then success, give up, loss. */
class PostRetryTest {
    private class Fault : RuntimeException("system")
    private class Defect : RuntimeException("ours")

    private val notes = ArrayList<Pair<Level, String>>()
    private val note: (Level, String) -> Unit = { l, m -> notes.add(l to m) }
    private val isFault: (Throwable) -> Boolean = { it is Fault }

    private fun run(r: DecryptedRetention<String>, post: (String) -> Long): Outcome =
        PostRetry.attempt("q1", "line", r, isFault, post, note)

    @Test
    fun `a post that works the first time is posted and keeps nothing`() {
        val r = DecryptedRetention<String>()
        assertEquals(Outcome.Posted(42L), run(r) { 42L })
        assertEquals(0, r.size())
    }

    @Test
    fun `a throw then a success from the retained line is posted and forgotten`() {
        val r = DecryptedRetention<String>()
        assertEquals(Outcome.Retry, run(r) { throw Fault() })
        assertEquals("line", r.take("q1"))
        // The replay reads the line back from memory and posts it again.
        assertEquals(Outcome.Posted(7L), PostRetry.attempt("q1", r.take("q1")!!, r, isFault, { 7L }, note))
        assertNull(r.take("q1"))
        assertEquals(0, r.size())
    }

    @Test
    fun `three retries then the fourth throw gives up, accused at error, line dropped`() {
        val r = DecryptedRetention<String>()
        repeat(3) { assertEquals(Outcome.Retry, run(r) { throw Fault() }) }
        val last = run(r) { throw Fault() }
        assertTrue(last is Outcome.GiveUp)
        assertNull(r.take("q1"))
        assertEquals(Level.ERROR, notes.last().first)
        assertEquals(3, notes.count { it.first == Level.WARN })
    }

    @Test
    fun `a throw that is not the system's is rethrown at once and nothing is kept`() {
        val r = DecryptedRetention<String>()
        try {
            run(r) { throw Defect() }
            fail("expected the defect to propagate")
        } catch (e: Defect) {
            assertEquals(0, r.size())
            assertEquals(Level.ERROR, notes.last().first)
        }
    }

    @Test
    fun `a process death loses the line - memory only, nothing persisted`() {
        val r = DecryptedRetention<String>()
        assertEquals(Outcome.Retry, run(r) { throw Fault() })
        // The process dies: the next one starts with a new table. attempt has no persistence
        // parameter, so the only place the line lived is this instance.
        val reborn = DecryptedRetention<String>()
        assertNull(reborn.take("q1"))
        assertEquals(0, reborn.size())
    }
}
