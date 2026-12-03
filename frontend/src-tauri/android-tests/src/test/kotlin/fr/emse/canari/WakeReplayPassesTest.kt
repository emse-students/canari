package fr.emse.canari

import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.HeldFrames.Replay
import fr.emse.canari.push.WakeAnswer
import fr.emse.canari.push.WakeReplayPasses
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * THE HELD WAKES' PASSES, RUN (review of #4398): real threads, real futures. A burst of held wakes on
 * a pool smaller than the burst used to end most of them in `deadline-queued`, which settled them
 * out of the store unfetched; a pass now tries a probe, then batches no wider than its batch size,
 * and stops at the first fetch that got no answer.
 */
class WakeReplayPassesTest {

    private val passThread = Executors.newSingleThreadExecutor()
    private val fetchPool = Executors.newFixedThreadPool(4)

    private fun wakes(n: Int): List<HeldFrame> = (1..n).map {
        HeldFrames.wake(mapOf("type" to "wake", "queuedMessageId" to "q$it", "groupId" to "g"), it.toLong(), "u1")
    }

    private fun passes(batch: Int = 2) = WakeReplayPasses(batch) { passThread.execute(it) }

    /** A fetch on the pool, its answer classified as the service classifies it. */
    private fun fetch(answer: () -> WakeAnswer.Outcome): CompletableFuture<Replay> =
        CompletableFuture.supplyAsync({
            when (val step = HeldFrames.afterWakeFetch(answer(), foreground = false)) {
                is HeldFrames.WakeStep.Done -> step.replay
                is HeldFrames.WakeStep.Decrypt -> Replay.UPGRADED
            }
        }, fetchPool)

    @Test
    fun `a pool backlog keeps every wake it never fetched`() {
        val store = Collections.synchronizedList(wakes(200).toMutableList())
        val fetched = AtomicInteger()
        val inFlight = AtomicInteger()
        val widest = AtomicInteger()
        // The first three reach the server; then the network goes: every fetch gets no answer.
        val report = passes().trigger({ store.toList() }, { held ->
            widest.accumulateAndGet(inFlight.incrementAndGet()) { a, b -> maxOf(a, b) }
            fetch {
                if (fetched.incrementAndGet() <= 3) WakeAnswer.Outcome.Gone else WakeAnswer.deadline("queued")
            }.whenComplete { replay, _ ->
                inFlight.decrementAndGet()
                if (!HeldFrames.keeps(replay)) store.remove(held)
            }
        }).get(10, TimeUnit.SECONDS)

        assertEquals(Replay.STILL_UNREACHABLE, report.stoppedAt)
        assertTrue("never more in flight than a batch", widest.get() <= 2)
        assertEquals("the pass stopped at the first unanswered batch", 5, fetched.get())
        assertEquals(listOf(Replay.DRAINED, Replay.DRAINED, Replay.DRAINED), report.replays.take(3))
        assertEquals("only the answered ones left the store", 200 - 3, store.size)
        assertEquals(200 - 5, report.untried)
    }

    @Test
    fun `a trigger while a pass runs joins it, and the pass is said once`() {
        val release = CompletableFuture<Replay>()
        val arrivals = AtomicInteger()
        val ends = AtomicInteger()
        val p = passes()
        val first = p.trigger({ wakes(1) }, { arrivals.incrementAndGet(); release }, { ends.incrementAndGet() })
        val second = p.trigger({ wakes(1) }, { arrivals.incrementAndGet(); release }, { ends.incrementAndGet() })
        assertSame(first, second)
        release.complete(Replay.UPGRADED)
        assertEquals(listOf(Replay.UPGRADED), first.get(5, TimeUnit.SECONDS).replays)
        assertEquals("the same wake is never fetched side by side", 1, arrivals.get())
        assertEquals(1, ends.get())
        // Ended: the next trigger starts a new pass.
        val third = p.trigger({ wakes(1) }, { CompletableFuture.completedFuture(Replay.DRAINED) })
        assertEquals(listOf(Replay.DRAINED), third.get(5, TimeUnit.SECONDS).replays)
    }

    @Test
    fun `the probe takes its place on the trigger's thread, before the trigger's own push`() {
        val order = Collections.synchronizedList(mutableListOf<String>())
        val caller = Thread.currentThread()
        val pass = passes().trigger({ wakes(3) }, { held ->
            order += held.frameKey + if (Thread.currentThread() === caller) "@caller" else "@pass"
            CompletableFuture.completedFuture(Replay.UPGRADED)
        })
        order += "live-push"
        pass.get(5, TimeUnit.SECONDS)
        assertEquals("q1@caller", order.first())
        assertTrue(order.indexOf("live-push") > 0)
        assertTrue(order.containsAll(listOf("q2@pass", "q3@pass")))
    }

    @Test
    fun `a verdict on one wake goes on, the app in front stops the pass`() {
        val report = passes().trigger({ wakes(5) }, { held ->
            CompletableFuture.completedFuture(if (held.frameKey == "q3") Replay.FOREGROUND else Replay.NOT_READABLE)
        }).get(5, TimeUnit.SECONDS)
        // Batches: [q1] [q2 q3] [q4 q5] - stopped in the second, the third never fetched.
        assertEquals(Replay.FOREGROUND, report.stoppedAt)
        assertEquals(2, report.untried)
        assertEquals(2, report.count(Replay.NOT_READABLE))
    }

    @Test
    fun `no wake held is a pass that ends at once`() {
        val report = passes().trigger({ emptyList() }, { error("never") }).get(5, TimeUnit.SECONDS)
        assertTrue(report.replays.isEmpty())
        assertEquals(null, report.stoppedAt)
    }
}
