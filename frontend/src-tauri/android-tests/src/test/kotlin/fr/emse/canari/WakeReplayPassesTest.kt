package fr.emse.canari

import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.HeldFrames.Replay
import fr.emse.canari.push.WakeAnswer
import fr.emse.canari.push.WakeOrder
import fr.emse.canari.push.WakeReplayPasses
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * THE HELD WAKES' PASSES, RUN (reviews of #4398): real threads, real futures, and the real
 * [WakeOrder] the service takes its tickets from. Each [Arrival] below is the service's
 * `arriveHeldWake` with the network replaced by [answer]: a ticket at arrival, a fetch on a pool, the
 * answer classified by [HeldFrames.afterWakeFetch] and released in ticket order.
 */
class WakeReplayPassesTest {

    private val passThread = Executors.newSingleThreadExecutor()
    private val fetchPool = Executors.newFixedThreadPool(4)

    /** Deadlines recorded, fired only by the test: no wall clock. */
    private val deadlines = Collections.synchronizedList(mutableListOf<() -> Unit>())
    private val order = WakeOrder(deadlineMs = 20_000L) { _, task -> deadlines += task }

    private fun wakes(n: Int): List<HeldFrame> = (1..n).map {
        HeldFrames.wake(mapOf("type" to "wake", "queuedMessageId" to "q$it", "groupId" to "g"), it.toLong(), "u1")
    }

    private fun passes(batch: Int = 2) = WakeReplayPasses(batch) { passThread.execute(it) }

    /** The service's held arrival, over [answer]. [released] records each wake's release in ticket order. */
    private inner class Arrival(
        val wake: HeldFrame,
        private val answer: () -> WakeAnswer.Outcome,
        private val released: MutableList<String>,
        private val fetches: AtomicInteger,
    ) : WakeReplayPasses.Arrival {
        override val settled = CompletableFuture<Replay?>()
        override val verdict = CompletableFuture<Replay>()
        private val started = AtomicBoolean(false)
        private val ticket = order.arrive { onReleased(WakeAnswer.window("deadline")) }

        private fun onReleased(outcome: WakeAnswer.Outcome) {
            released += wake.frameKey
            val replay = when (val step = HeldFrames.afterWakeFetch(outcome, foreground = false)) {
                is HeldFrames.WakeStep.Done -> step.replay
                is HeldFrames.WakeStep.Decrypt, is HeldFrames.WakeStep.Dispatch -> null
            }
            if (replay != null) verdict.complete(replay) else verdict.complete(Replay.UPGRADED)
            settled.complete(replay)
        }

        override fun fetch() {
            if (!started.compareAndSet(false, true)) return
            fetchPool.execute {
                fetches.incrementAndGet()
                val outcome = answer()
                order.settle(ticket) { onReleased(outcome) }
            }
        }

        override fun leaveUntried() {
            order.settle(ticket) { onReleased(WakeAnswer.window("untried")) }
        }
    }

    private val frame = WakeAnswer.Outcome.Frame(mapOf("type" to HeldFrames.WAKE_FRAME_TYPE, "groupId" to "g"))

    /**
     * MUST-FIX of round 3: 200 held wakes on a small pool. A fetch that never started or never got an
     * answer is not a verdict: every wake it did not fetch stays held, and never more than a batch
     * is in flight.
     */
    @Test
    fun `a pool backlog keeps every wake it never fetched`() {
        val store = Collections.synchronizedList(wakes(200).toMutableList())
        val released = Collections.synchronizedList(mutableListOf<String>())
        val fetches = AtomicInteger()
        val inFlight = AtomicInteger()
        val widest = AtomicInteger()
        // The first three are answered; then the network goes silent.
        val report = passes().trigger({ store.toList() }, { wake ->
            Arrival(wake, {
                widest.accumulateAndGet(inFlight.incrementAndGet()) { a, b -> maxOf(a, b) }
                val answer = if (fetches.get() <= 3) WakeAnswer.Outcome.Gone else WakeAnswer.classify(null, null, null)
                inFlight.decrementAndGet()
                answer
            }, released, fetches).also { a -> a.verdict.thenAccept { if (!HeldFrames.keeps(it)) store.remove(wake) } }
        }).get(10, TimeUnit.SECONDS)

        assertEquals(Replay.STILL_UNREACHABLE, report.stoppedAt)
        assertTrue("never more in flight than a batch", widest.get() <= 2)
        assertEquals("the pass stopped at the first silent batch", 5, fetches.get())
        assertEquals(listOf(Replay.DRAINED, Replay.DRAINED, Replay.DRAINED), report.replays.take(3))
        assertEquals("only the answered ones left the store", 197, store.size)
        assertEquals(195, report.untried)
    }

    /**
     * SHOULD of round 4: EVERY held wake's ticket is taken before the push that triggered the pass
     * takes its own - a held Welcome in third place still runs before the salon push sealed on it -
     * and the wakes the pass leaves untried release at once, so the push does not wait on them.
     */
    @Test
    fun `every held wake takes its ticket before the triggering push, and the untried release it`() {
        val released = Collections.synchronizedList(mutableListOf<String>())
        val fetches = AtomicInteger()
        val pass = passes().trigger({ wakes(6) }, { wake ->
            // q1 and q2 answer a frame, q3 meets a silent network: q4..q6 are never fetched.
            Arrival(wake, { if (wake.frameKey == "q3") WakeAnswer.classify(null, null, null) else frame }, released, fetches)
        })
        // The triggering push takes its place AFTER trigger returned: behind all six.
        val pushRan = CompletableFuture<List<String>>()
        order.inOrder { pushRan.complete(released.toList()) }
        val report = pass.get(5, TimeUnit.SECONDS)
        val beforePush = pushRan.get(5, TimeUnit.SECONDS)

        assertEquals("every held wake released before the push", listOf("q1", "q2", "q3", "q4", "q5", "q6"), beforePush)
        assertEquals(3, fetches.get())
        assertEquals(3, report.untried)
        assertEquals(Replay.STILL_UNREACHABLE, report.stoppedAt)
        assertEquals("no deadline was needed to release anyone", 0L, order.waiting())
    }

    /** A window that closes (the tickets' deadline) leaves the rest untried: not blamed on the network. */
    @Test
    fun `a closed window leaves the wakes untried, not unreachable`() {
        val released = Collections.synchronizedList(mutableListOf<String>())
        val fetches = AtomicInteger()
        val gate = CompletableFuture<Unit>()
        val pass = passes().trigger({ wakes(4) }, { wake ->
            Arrival(wake, { gate.get(); frame }, released, fetches)
        })
        // The probe's fetch hangs; its deadline fires (the test fires every recorded deadline).
        while (fetches.get() == 0) Thread.onSpinWait()
        deadlines.toList().forEach { it() }
        val report = pass.get(5, TimeUnit.SECONDS)
        gate.complete(Unit)
        assertEquals(Replay.UNTRIED, report.stoppedAt)
        assertEquals(3, report.untried)
        assertEquals(listOf(Replay.UNTRIED), report.replays)
    }

    /**
     * SHOULD of round 4: the pass waits only on releases; a frame handed to the lane is NOT waited
     * for by the pass - its verdict is [WakeReplayPasses.Report.decided]'s, which blocks no thread.
     */
    @Test
    fun `a frame handed to the lane never holds the pass`() {
        val lane = CompletableFuture<Replay>()
        val arrival = object : WakeReplayPasses.Arrival {
            override val settled = CompletableFuture.completedFuture<Replay?>(null)
            override val verdict = lane
            override fun fetch() {}
            override fun leaveUntried() {}
        }
        val report = passes().trigger({ wakes(1) }, { arrival }).get(5, TimeUnit.SECONDS)
        assertEquals(1, report.handed.size)
        val decided = report.decided()
        assertTrue("the lane has not run yet", !decided.isDone)
        lane.complete(Replay.UPGRADED)
        assertEquals(listOf(Replay.UPGRADED), decided.get(5, TimeUnit.SECONDS))
    }

    @Test
    fun `a trigger while a pass runs joins it, and the pass is said once`() {
        val release = CompletableFuture<Replay?>()
        val arrivals = AtomicInteger()
        val ends = AtomicInteger()
        val p = passes()
        fun arrival() = object : WakeReplayPasses.Arrival {
            override val settled = release
            override val verdict = CompletableFuture<Replay>()
            override fun fetch() {}
            override fun leaveUntried() {}
        }
        val first = p.trigger({ wakes(1) }, { arrivals.incrementAndGet(); arrival() }, { ends.incrementAndGet() })
        val second = p.trigger({ wakes(1) }, { arrivals.incrementAndGet(); arrival() }, { ends.incrementAndGet() })
        assertSame(first, second)
        release.complete(Replay.DRAINED)
        assertEquals(listOf(Replay.DRAINED), first.get(5, TimeUnit.SECONDS).replays)
        assertEquals("the same wake is never fetched side by side", 1, arrivals.get())
        assertEquals(1, ends.get())
    }

    @Test
    fun `no wake held is a pass that ends at once`() {
        val report = passes().trigger({ emptyList() }, { error("never") }).get(5, TimeUnit.SECONDS)
        assertTrue(report.replays.isEmpty())
        assertEquals(null, report.stoppedAt)
    }
}
