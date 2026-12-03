package fr.emse.canari.push

import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicReference

/**
 * THE HELD WAKES ARE REPLAYED IN PASSES, ONE PASS AT A TIME, A FEW WAKES AT A TIME (2026-12-03, review
 * of #4398).
 *
 * A pass used to re-arrive EVERY held wake at once: up to [HeldFrames.WAKE_CAP] tickets and fetches on
 * a pool of four threads, so on a lossy network (a connect of about 5 s) most fetches spent their
 * budget waiting for a thread - and every push re-fetched every held wake. Now:
 *
 * - ONE PASS AT A TIME, per process. A trigger arriving while a pass runs (the job, a push, the
 *   network coming back) joins it: the same wakes are never fetched side by side.
 * - A PROBE FIRST. The first wake re-arrives ALONE, on the trigger's own thread - so its ticket is
 *   taken before the push that triggered the pass takes its own, and the oldest held wake (a Welcome,
 *   say) keeps its place in front of it. The rest follow in batches of at most [batchSize] - never
 *   more than the fetch pool runs at once, so no fetch waits in the pool past its budget.
 * - STOPPED AT THE FIRST FACT ABOUT THE DEVICE ([HeldFrames.stopsRun]): a server still unanswering, a
 *   held lock, the app in front. One unanswered probe says the next wake meets the same network, so
 *   the wakes after it are not fetched at all - they stay held, untried, for the next event.
 *
 * What ends each wake is the store ([HeldFrames]), never this; this only bounds how many are tried.
 * No timer: a pass ends when its last wake's verdict arrived (every wake's ticket is settled within its
 * deadline, so every verdict does), and a new one starts only on an event.
 *
 * Compiled by the JVM test project too, so nothing here may import Android ([PushRecoveryLadder]).
 *
 * @param batchSize the most wakes in flight at once after the probe - the fetch pool's size
 * @param onPassThread runs a pass's waiting half; a single thread, so it may block
 */
class WakeReplayPasses(
    private val batchSize: Int,
    private val onPassThread: (Runnable) -> Unit,
) {
    /** What one pass came to: each wake tried, in order, and how many it left untried. */
    data class Report(val replays: List<HeldFrames.Replay>, val untried: Int) {
        /** The fact about the device that stopped the pass, null when every held wake was tried. */
        val stoppedAt: HeldFrames.Replay? get() = replays.lastOrNull()?.takeIf { HeldFrames.stopsRun(it) }

        /** How many came to [replay]. */
        fun count(replay: HeldFrames.Replay): Int = replays.count { it == replay }
    }

    private val running = AtomicReference<CompletableFuture<Report>?>(null)

    /**
     * Starts a pass over [heldWakes] - or answers the one running. [arrive] takes ONE wake's place now
     * (its ticket, its fetch) and completes with its verdict; it never blocks. [onEnd] hears the report
     * of the pass THIS call started, once - not of one it joined - so a pass is said exactly once.
     */
    fun trigger(
        heldWakes: () -> List<HeldFrame>,
        arrive: (HeldFrame) -> CompletableFuture<HeldFrames.Replay>,
        onEnd: (Report) -> Unit = {},
    ): CompletableFuture<Report> {
        val mine = CompletableFuture<Report>()
        if (!running.compareAndSet(null, mine)) {
            // compareAndSet failed: a pass runs. Its future, or - if it ended in between - a fresh try.
            return running.get() ?: trigger(heldWakes, arrive, onEnd)
        }
        val wakes = try {
            heldWakes()
        } catch (e: Throwable) {
            end(mine, null, e)
            return mine
        }
        if (wakes.isEmpty()) {
            end(mine, Report(emptyList(), 0), null, onEnd)
            return mine
        }
        val batches = listOf(wakes.take(1)) + wakes.drop(1).chunked(batchSize)
        // THE PROBE TAKES ITS PLACE HERE, on the trigger's thread, before the trigger's own push.
        val probe = try {
            batches.first().map(arrive)
        } catch (e: Throwable) {
            end(mine, null, e)
            return mine
        }
        onPassThread(Runnable {
            val replays = mutableListOf<HeldFrames.Replay>()
            var untried = 0
            try {
                var pending = probe
                var next = 1
                while (true) {
                    val results = pending.map { it.get() }
                    replays += results
                    if (results.any { HeldFrames.stopsRun(it) }) {
                        untried = batches.drop(next).sumOf { it.size }
                        break
                    }
                    if (next >= batches.size) break
                    pending = batches[next].map(arrive)
                    next++
                }
                end(mine, Report(replays, untried), null, onEnd)
            } catch (e: Throwable) {
                end(mine, null, e)
            }
        })
        return mine
    }

    /** Ends the pass: the slot is freed BEFORE the waiters hear, so one of them may start the next. */
    private fun end(pass: CompletableFuture<Report>, report: Report?, error: Throwable?, onEnd: (Report) -> Unit = {}) {
        running.compareAndSet(pass, null)
        if (report == null) {
            pass.completeExceptionally(error ?: IllegalStateException("no report"))
            return
        }
        try {
            onEnd(report)
        } finally {
            pass.complete(report)
        }
    }
}

/**
 * THE QUEUED IDS WHOSE MESSAGE THIS DEVICE ALREADY DREW, AS DURABLE STATE (2026-12-03, review of
 * #4398). A push path never persists `mls.bin`, so the same frame decrypts again - a held wake's
 * replay after its live copy drew it, a live copy after the replay drew it, two live copies of one
 * wake: each would draw the message twice. Whoever is about to draw CLAIMS the id first; the second
 * claim is refused, and the second copy draws nothing. A claim whose draw did not happen (the network,
 * the lock, the app in front) is released, so the wake's next replay can claim it.
 *
 * Bounded to the [CAP] most recent ids: a queued id is pushed only while its row is queued, and a
 * redelivery or a replay comes within the held store's own bound ([HeldFrames.WAKE_CAP]).
 */
object DrawnWakes {

    /** The most recent claims kept. */
    const val CAP = 500

    /** [drawn] with [queuedMessageId] claimed, or null when it already was - the caller then draws nothing. */
    fun claim(drawn: List<String>, queuedMessageId: String): List<String>? {
        if (queuedMessageId.isEmpty()) return drawn
        if (queuedMessageId in drawn) return null
        return (drawn + queuedMessageId).takeLast(CAP)
    }

    /** [drawn] without [queuedMessageId]: its draw did not happen. */
    fun release(drawn: List<String>, queuedMessageId: String): List<String> = drawn - queuedMessageId
}
