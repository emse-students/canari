package fr.emse.canari

import fr.emse.canari.push.DrawnWakes
import fr.emse.canari.push.DrawnWakes.Claim
import fr.emse.canari.push.DrawnWakes.Entry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * THE SAME WAKE IS DRAWN ONCE, AND A CRASH NEVER DROPS IT (reviews of #4398). A push path never
 * persists `mls.bin`, so a held replay, a live copy and a redelivered live copy each decrypt the same
 * frame; the ledger, read and written under one lock as the service does, lets exactly one draw - and
 * records the DRAW, so a process killed between its claim and its post leaves a claim the next run
 * re-takes, never a refusal.
 */
class DrawnWakesTest {

    /** The ledger as the service keeps it: one durable list, read and written under one lock, per process run. */
    private class Disk {
        private val lock = Any()
        var ledger: List<Entry> = emptyList()

        fun claim(id: String, run: String): Claim = synchronized(lock) {
            val (claim, next) = DrawnWakes.claim(ledger, id, run)
            if (claim.draws) ledger = next
            claim
        }

        fun drawn(id: String) = synchronized(lock) { ledger = DrawnWakes.drawn(ledger, id) }

        fun release(id: String, run: String) = synchronized(lock) { ledger = DrawnWakes.release(ledger, id, run) }
    }

    @Test
    fun `a live copy after the held replay drew draws nothing`() {
        val disk = Disk()
        assertEquals(Claim.TAKEN, disk.claim("q1", "run1"))
        disk.drawn("q1")
        assertEquals(Claim.DRAWN, disk.claim("q1", "run1"))
    }

    @Test
    fun `a replay while the live copy draws keeps its wake, and is refused for good once it drew`() {
        val disk = Disk()
        assertEquals("the live copy claims", Claim.TAKEN, disk.claim("q1", "run1"))
        assertEquals("drawing now: kept, no line touched", Claim.DRAWING, disk.claim("q1", "run1"))
        disk.drawn("q1")
        assertEquals("posted: the line is false", Claim.DRAWN, disk.claim("q1", "run1"))
    }

    /**
     * MUST-FIX of round 4: the process dies between the claim and the post. The next process run
     * RE-TAKES the claim and draws - the old ledger refused it, the replay returned GONE and withdrew
     * the only line saying the message was not loaded.
     */
    @Test
    fun `a crash between the claim and the draw leaves a claim the next run re-takes`() {
        val disk = Disk()
        assertEquals(Claim.TAKEN, disk.claim("q1", "run1"))
        // run1 is killed mid-decrypt: nothing is released, nothing recorded.
        assertEquals(Claim.RETAKEN, disk.claim("q1", "run2"))
        assertTrue(Claim.RETAKEN.draws)
        disk.drawn("q1")
        assertEquals(Claim.DRAWN, disk.claim("q1", "run3"))
    }

    /** Two live copies of one wake and a replay, racing on real threads: exactly one draw. */
    @Test
    fun `copies racing on threads draw once`() {
        repeat(50) { round ->
            val disk = Disk()
            val pool = Executors.newFixedThreadPool(3)
            val start = CountDownLatch(1)
            val draws = AtomicInteger()
            repeat(3) {
                pool.execute {
                    start.await()
                    if (disk.claim("q$round", "run1").draws) {
                        draws.incrementAndGet()
                        disk.drawn("q$round")
                    }
                }
            }
            start.countDown()
            pool.shutdown()
            assertTrue(pool.awaitTermination(5, TimeUnit.SECONDS))
            assertEquals(1, draws.get())
        }
    }

    @Test
    fun `a claim whose draw did not happen is released, a recorded draw never is`() {
        val disk = Disk()
        assertEquals(Claim.TAKEN, disk.claim("q1", "run1"))
        disk.release("q1", "run1")
        assertEquals(Claim.TAKEN, disk.claim("q1", "run1"))
        disk.drawn("q1")
        disk.release("q1", "run1")
        assertEquals(Claim.DRAWN, disk.claim("q1", "run1"))
    }

    @Test
    fun `the ledger keeps the most recent ids, and an empty id is never refused`() {
        var ledger = emptyList<Entry>()
        (1..DrawnWakes.CAP + 10).forEach { ledger = DrawnWakes.drawn(ledger, "q$it") }
        assertEquals(DrawnWakes.CAP, ledger.size)
        assertEquals("q11", ledger.first().id)
        assertEquals(Claim.TAKEN, DrawnWakes.claim(ledger, "q1", "run1").first)
        assertEquals(Claim.DRAWN, DrawnWakes.claim(ledger, "q11", "run1").first)
        assertEquals(Claim.TAKEN to ledger, DrawnWakes.claim(ledger, "", "run1"))
    }
}
