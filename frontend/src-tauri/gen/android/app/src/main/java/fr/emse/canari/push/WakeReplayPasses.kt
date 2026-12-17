package fr.emse.canari.push

import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicReference

/**
 * THE HELD WAKES ARE REPLAYED IN PASSES, ONE PASS AT A TIME, A FEW FETCHES AT A TIME (2026-12-03,
 * reviews of #4398).
 *
 * - ONE PASS AT A TIME, per process. A trigger arriving while a pass runs (the job, a push, the
 *   network coming back) joins it: the same wakes are never fetched side by side.
 * - EVERY TICKET FIRST, IN HOLD ORDER, ON THE TRIGGER'S THREAD ([Arrival] is taken for each held
 *   wake before [trigger] returns) - so a push that triggered the pass takes its own ticket after ALL
 *   of them, and a held Welcome in any place still joins before the salon push sealed on it.
 * - THE FETCHES IN BOUNDED BATCHES: the first wake alone (a probe), then [batchSize] at a time - never
 *   more than the fetch pool runs at once, so no fetch waits in the pool past its budget.
 * - STOPPED AT THE FIRST FACT ABOUT THE DEVICE ([HeldFrames.stopsRun]): the network silent, the app
 *   in front, the window closed. The wakes after it are left UNTRIED ([Arrival.leaveUntried]): their
 *   tickets are settled at once, kept, so no push behind them waits for a fetch that will not come.
 *
 * WHY THE PASS NEVER WAITS FOR EVER - the proof, not a timeout. The pass thread waits only on
 * [Arrival.settled], which completes when the wake's TICKET is settled and released, and every
 * ticket is: [WakeOrder.arrive] schedules its deadline at arrival, or settles it at once when the
 * deadline cannot be scheduled, so it is released at most `deadlineMs` (awake time) after the latest
 * arrival ahead of it - all of which are the same pass's tickets, taken together. The action the
 * release runs completes [Arrival.settled] in a `finally`. What may take long - the frame's decrypt on
 * the MLS lane - is NOT waited for here: it is HANDED OFF ([Report.handed]) and whoever needs its
 * verdict (the job, the pass's line) waits for it without holding this thread or the pass's slot.
 *
 * What ends each wake is the store ([HeldFrames]), never this; this only bounds how many are tried.
 *
 * Compiled by the JVM test project too, so nothing here may import Android ([PushRecoveryLadder]).
 *
 * @param batchSize the most fetches in flight at once after the probe
 * @param onPassThread runs a pass's waiting half; a single thread, so it may block
 */
class WakeReplayPasses(
    private val batchSize: Int,
    private val onPassThread: (Runnable) -> Unit,
) {
    /** One held wake's place in a pass: its ticket, taken when the pass starts. */
    interface Arrival {
        /**
         * Completed when the wake's ticket is released: its verdict, or null when its frame was handed
         * to the lane - then [verdict] completes once the lane ran it. Always completes (see the class).
         */
        val settled: CompletableFuture<HeldFrames.Replay?>

        /** The wake's final verdict, after the lane when its frame went there. */
        val verdict: CompletableFuture<HeldFrames.Replay>

        /** Starts the fetch; never blocks. Called at most once, and never after [leaveUntried]. */
        fun fetch()

        /** Settles the ticket now without a fetch: the wake stays held ([HeldFrames.Replay.UNTRIED]). */
        fun leaveUntried()
    }

    /**
     * What one pass came to: each wake's verdict at its ticket's release, in order - null for one
     * handed to the lane, whose verdict is in [handed] - and how many it left untried.
     */
    class Report(val settled: List<HeldFrames.Replay?>, val untried: Int, val handed: List<CompletableFuture<HeldFrames.Replay>>) {
        /** The fact about the device that stopped the pass, null when every held wake was tried. */
        val stoppedAt: HeldFrames.Replay? get() = settled.lastOrNull()?.takeIf { HeldFrames.stopsRun(it) }

        /** The verdicts known at the release (the lane's excluded). */
        val replays: List<HeldFrames.Replay> get() = settled.filterNotNull()

        /**
         * Every verdict, the lane's included, once the lane ran them - without blocking a thread. A
         * handed verdict that failed reads as [HeldFrames.Replay.FAILED].
         */
        fun decided(): CompletableFuture<List<HeldFrames.Replay>> =
            CompletableFuture.allOf(*handed.toTypedArray()).handle { _, _ ->
                replays + handed.map { runCatching { it.join() }.getOrDefault(HeldFrames.Replay.FAILED) }
            }
    }

    private val running = AtomicReference<CompletableFuture<Report>?>(null)

    /**
     * Starts a pass over [heldWakes] - or answers the one running. [arrive] takes ONE wake's ticket
     * now and never blocks. [onEnd] hears the report of the pass THIS call started, once - not of one
     * it joined - so a pass is said exactly once.
     */
    fun trigger(
        heldWakes: () -> List<HeldFrame>,
        arrive: (HeldFrame) -> Arrival,
        onEnd: (Report) -> Unit = {},
    ): CompletableFuture<Report> {
        val mine = CompletableFuture<Report>()
        if (!running.compareAndSet(null, mine)) {
            // compareAndSet failed: a pass runs. Its future, or - if it ended in between - a fresh try.
            return running.get() ?: trigger(heldWakes, arrive, onEnd)
        }
        val arrivals = mutableListOf<Arrival>()
        try {
            // EVERY TICKET NOW, in hold order, before the caller's own push takes one.
            for (wake in heldWakes()) arrivals += arrive(wake)
        } catch (e: Throwable) {
            arrivals.forEach { leave(it) }
            end(mine, null, e)
            return mine
        }
        if (arrivals.isEmpty()) {
            end(mine, Report(emptyList(), 0, emptyList()), null, onEnd)
            return mine
        }
        try {
            onPassThread(Runnable { run(mine, arrivals, onEnd) })
        } catch (e: Throwable) {
            arrivals.forEach { leave(it) }
            end(mine, null, e)
        }
        return mine
    }

    /** The waiting half: the batches, stopped at the first fact about the device. */
    private fun run(pass: CompletableFuture<Report>, arrivals: List<Arrival>, onEnd: (Report) -> Unit) {
        val settled = mutableListOf<HeldFrames.Replay?>()
        var next = 0
        try {
            val batches = listOf(arrivals.take(1)) + arrivals.drop(1).chunked(batchSize)
            for (batch in batches) {
                batch.forEach { it.fetch() }
                next += batch.size
                // Bounded: a ticket is always released (the class's proof).
                val results = batch.map { it.settled.get() }
                settled += results
                if (results.any { it != null && HeldFrames.stopsRun(it) }) break
            }
            arrivals.drop(next).forEach { leave(it) }
            end(pass, Report(settled, arrivals.size - next, arrivals.take(next).filterIndexed { i, _ -> settled[i] == null }.map { it.verdict }), null, onEnd)
        } catch (e: Throwable) {
            arrivals.drop(next).forEach { leave(it) }
            end(pass, null, e)
        }
    }

    private fun leave(arrival: Arrival) {
        try {
            arrival.leaveUntried()
        } catch (_: Throwable) {
            // Its deadline still settles it: no ticket is left without a way to settle.
        }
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
 * THE DRAWS OF HELD WAKES, AS DURABLE STATE - THE DRAW, NOT THE INTENT (2026-12-03, reviews of #4398).
 * A push path never persists `mls.bin`, so the same frame decrypts again - a held wake's replay after
 * its live copy drew it, a live copy after the replay drew it, two live copies of one wake: each would
 * draw the message twice.
 *
 * Each queued id - or envelope id (WP-W4: the same ledger, uuids never collide) - moves through two states. A copy about to draw CLAIMS it - `drawing` by THIS process
 * run ([claim]) - and records `drawn` once the message is posted ([drawn]). Only a recorded draw
 * refuses for good ([Claim.DRAWN]). A claim of this run refuses while it stands ([Claim.DRAWING]: the
 * other copy is drawing now, the refused one keeps its wake and touches no line). A claim of ANOTHER
 * run is one a dead process left between claim and draw: it is RE-TAKEN ([Claim.RETAKEN]), so a crash
 * mid-decrypt never turns into a refusal that withdraws a line nothing proved false. A claim whose
 * draw did not happen is released ([release]). A crash after the post and before [drawn] costs a
 * second post of the same message, never a lost one.
 *
 * Bounded to the [CAP] most recent ids: a queued id is pushed only while its row is queued, and a
 * redelivery or a replay comes within the held store's own bound ([HeldFrames.WAKE_CAP]).
 */
object DrawnWakes {

    /** The most recent MESSAGE ids kept. */
    const val CAP = 500

    /** The most recent ENVELOPE ids kept (their own book, so a burst of envelopes never evicts a message id). */
    const val ENVELOPE_CAP = 200

    /**
     * ONE BOOK PER KIND OF ID: its file and its cap. Queued message ids and envelope ids are kept in
     * separate files, each bounded on its own, so neither can push the other's entries out.
     */
    enum class Book(val file: String, val cap: Int) {
        MESSAGES("wake_draws.json", CAP),
        ENVELOPES("envelope_draws.json", ENVELOPE_CAP),
    }

    /** The state of an id whose message was posted. */
    const val DRAWN = "drawn"

    private const val DRAWING = "drawing:"

    /** One id's state: [DRAWN], or `drawing:<run>`. */
    data class Entry(val id: String, val state: String)

    /** What a claim came to. */
    enum class Claim {
        /** Claimed: draw it, then record [drawn] (or [release]). */
        TAKEN,

        /** A claim a dead process left was taken over: draw it. */
        RETAKEN,

        /** Its message was posted already: draw nothing - and the line saying it was not loaded is false. */
        DRAWN,

        /** Another copy in THIS process is drawing it now: draw nothing, keep the wake, touch no line. */
        DRAWING;

        /** Whether the caller draws. */
        val draws: Boolean get() = this == TAKEN || this == RETAKEN
    }

    /** [ledger] with [id] claimed by [run], and what the claim came to. An empty id is never refused. */
    fun claim(ledger: List<Entry>, id: String, run: String, cap: Int = CAP): Pair<Claim, List<Entry>> {
        if (id.isEmpty()) return Claim.TAKEN to ledger
        val existing = ledger.firstOrNull { it.id == id }
        val claim = when {
            existing == null -> Claim.TAKEN
            existing.state == DRAWN -> return Claim.DRAWN to ledger
            existing.state == DRAWING + run -> return Claim.DRAWING to ledger
            else -> Claim.RETAKEN
        }
        return claim to ((ledger.filterNot { it.id == id }) + Entry(id, DRAWING + run)).takeLast(cap)
    }

    /** [ledger] with [id]'s message recorded as posted. */
    fun drawn(ledger: List<Entry>, id: String, cap: Int = CAP): List<Entry> {
        if (id.isEmpty()) return ledger
        return (ledger.filterNot { it.id == id } + Entry(id, DRAWN)).takeLast(cap)
    }

    /** What a LIVE wake's claim becomes once its frame leaves the place that would post it. */
    enum class LiveEnd {
        /** Posted: the draw is recorded, its held copy settled. */
        RECORD,

        /** Re-queued behind its Welcome: the claim travels with the frame, to that run's end. */
        TRAVELS,

        /**
         * Stopped before a post - a guard, a throw, a message yielded to the app in front or read
         * meanwhile: the claim is given back, so a held copy is not kept as [Claim.DRAWING] for the
         * rest of the process.
         */
        RELEASE,
    }

    /**
     * The end of a live wake's claim ([LiveEnd]), decided in a `finally`: [posted] when the message
     * was actually posted, [requeued] when the frame went behind its Welcome. A frame that threw
     * reaches it with both false.
     */
    fun afterLiveFrame(posted: Boolean, requeued: Boolean): LiveEnd = when {
        requeued -> LiveEnd.TRAVELS
        posted -> LiveEnd.RECORD
        else -> LiveEnd.RELEASE
    }

    /** [ledger] without [run]'s claim of [id]: its draw did not happen. A recorded draw stays. */
    fun release(ledger: List<Entry>, id: String, run: String): List<Entry> =
        ledger.filterNot { it.id == id && it.state == DRAWING + run }
}
