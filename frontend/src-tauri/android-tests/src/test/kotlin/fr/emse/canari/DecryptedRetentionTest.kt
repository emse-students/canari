package fr.emse.canari

import fr.emse.canari.push.DecryptedRetention
import fr.emse.canari.push.DecryptedRetention.Verdict
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A post the system refused keeps the decrypted line for three retries, then gives up. */
class DecryptedRetentionTest {

    @Test
    fun `a failure keeps the line and the next take returns it without a decrypt`() {
        val r = DecryptedRetention<String>()
        assertNull(r.take("q1"))
        assertEquals(Verdict.RETRY, r.failed("q1", "line"))
        assertEquals("line", r.take("q1"))
    }

    @Test
    fun `a throw N times ends settled after three retries`() {
        val r = DecryptedRetention<String>()
        assertEquals(Verdict.RETRY, r.failed("q1", "line")) // 1st failure, retry 1
        assertEquals(Verdict.RETRY, r.failed("q1", "line")) // retry 2
        assertEquals(Verdict.RETRY, r.failed("q1", "line")) // retry 3
        assertEquals(Verdict.GIVE_UP, r.failed("q1", "line"))
        assertNull(r.take("q1"))
        assertEquals(0, r.size())
    }

    @Test
    fun `the retained line is the first one, never replaced`() {
        val r = DecryptedRetention<String>()
        r.failed("q1", "first")
        r.failed("q1", "second")
        assertEquals("first", r.take("q1"))
    }

    @Test
    fun `release forgets the line`() {
        val r = DecryptedRetention<String>()
        r.failed("q1", "line")
        r.release("q1")
        assertNull(r.take("q1"))
    }

    @Test
    fun `a full table gives a newcomer up rather than evict a held line`() {
        val r = DecryptedRetention<String>(capacity = 2)
        assertEquals(Verdict.RETRY, r.failed("a", "A"))
        assertEquals(Verdict.RETRY, r.failed("b", "B"))
        assertEquals(Verdict.GIVE_UP, r.failed("c", "C"))
        assertEquals("A", r.take("a"))
        assertEquals("B", r.take("b"))
        assertEquals(2, r.size())
    }

    @Test
    fun `a frame with no key is never kept`() {
        val r = DecryptedRetention<String>()
        assertEquals(Verdict.GIVE_UP, r.failed("", "line"))
        assertEquals(0, r.size())
    }
}
