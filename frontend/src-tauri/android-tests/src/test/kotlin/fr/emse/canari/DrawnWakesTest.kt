package fr.emse.canari

import fr.emse.canari.push.DrawnWakes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * THE SAME WAKE IS DRAWN ONCE, WHICHEVER COPY DECRYPTS FIRST (review of #4398). A push path never
 * persists `mls.bin`, so a held replay, a live copy and a redelivered live copy each decrypt the same
 * frame; the ledger, consulted under one lock as the service does, lets exactly one of them draw.
 */
class DrawnWakesTest {

    /** The ledger as the service keeps it: one list, read and written under one lock. */
    private class Ledger {
        private val lock = Any()
        private var drawn: List<String> = emptyList()

        fun claim(id: String): Boolean = synchronized(lock) {
            val claimed = DrawnWakes.claim(drawn, id) ?: return@synchronized false
            drawn = claimed
            true
        }

        fun release(id: String) = synchronized(lock) { drawn = DrawnWakes.release(drawn, id) }
    }

    @Test
    fun `a live copy after the held replay drew draws nothing`() {
        val ledger = Ledger()
        assertTrue("the replay claims", ledger.claim("q1"))
        assertFalse("the live copy's claim is refused", ledger.claim("q1"))
    }

    @Test
    fun `a replay after the live copy drew draws nothing`() {
        val ledger = Ledger()
        assertTrue("the live copy claims", ledger.claim("q1"))
        assertFalse("the replay's claim is refused", ledger.claim("q1"))
    }

    /** Two live copies of one wake and a replay, racing on real threads: exactly one draw. */
    @Test
    fun `copies racing on threads draw once`() {
        repeat(50) { round ->
            val ledger = Ledger()
            val pool = Executors.newFixedThreadPool(3)
            val start = CountDownLatch(1)
            val draws = AtomicInteger()
            repeat(3) {
                pool.execute {
                    start.await()
                    if (ledger.claim("q$round")) draws.incrementAndGet()
                }
            }
            start.countDown()
            pool.shutdown()
            assertTrue(pool.awaitTermination(5, TimeUnit.SECONDS))
            assertEquals(1, draws.get())
        }
    }

    @Test
    fun `a claim whose draw did not happen is released for the next replay`() {
        val ledger = Ledger()
        assertTrue(ledger.claim("q1"))
        ledger.release("q1")
        assertTrue(ledger.claim("q1"))
    }

    @Test
    fun `the ledger keeps the most recent claims, and an empty id is never refused`() {
        var drawn = emptyList<String>()
        (1..DrawnWakes.CAP + 10).forEach { drawn = DrawnWakes.claim(drawn, "q$it")!! }
        assertEquals(DrawnWakes.CAP, drawn.size)
        assertEquals("q11", drawn.first())
        assertNotNull(DrawnWakes.claim(drawn, "q1"))
        assertNull(DrawnWakes.claim(drawn, "q11"))
        assertEquals(drawn, DrawnWakes.claim(drawn, ""))
    }
}
