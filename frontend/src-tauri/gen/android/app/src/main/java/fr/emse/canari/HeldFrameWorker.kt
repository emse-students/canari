package fr.emse.canari

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkRequest
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import fr.emse.canari.FcmLog as Log
import fr.emse.canari.push.AlertedMessage
import fr.emse.canari.push.ConversationRef
import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.PostRetry
import fr.emse.canari.push.HeldStore
import fr.emse.canari.push.DrawnWakes
import fr.emse.canari.push.WakeReplayPasses
import java.util.concurrent.CompletableFuture
import fr.emse.canari.push.throwableSite
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume

/**
 * REPLAYS THE PUSHES THE NETWORK OR THE LOCK STOPPED, ONCE A NETWORK IS BACK (2026-11-25).
 *
 * A visible push whose decrypt could not reach the server ([fr.emse.canari.push.ServerFetch]) or
 * found the MLS state lock held posts the generic "Nouveau message" line and HOLDS its frame here,
 * with the instant of that line. This job - one per conversation, waiting on
 * `NetworkType.CONNECTED`, an event and not a clock - replays each held frame through the push path
 * itself ([CanariFirebaseMessagingService.replayHeldFrameOnLane]: the same decrypt, ladder, foreground
 * yield and presentation) and the real line REPLACES the generic one. It is what step 6 of the
 * background ladder used to promise of `MlsBackgroundWorker`, which only ever swept the pending DB.
 *
 * A COROUTINE WORKER THAT BLOCKS NO THREAD. Every step - pick the next held frame, replay it, settle
 * it - is ONE task on the MLS push lane, and the job suspends until the lane ran it. WorkManager's
 * shared pool (a handful of threads, shared with the outbox retry) is never parked behind MLS work,
 * however many conversations come back with the network; a cancel frees the job at once. And because
 * the lane is one thread, two runs of a conversation (a `REPLACE`d one and its successor) never
 * replay side by side - no lock is needed.
 *
 * WHAT ENDS A HELD FRAME IS DURABLE STATE, NEVER A COUNT OR A TIMER ([HeldFrames]):
 * - a generic line that left the shade (read here, read elsewhere, swiped) has nothing to upgrade:
 *   the frame is dropped before any MLS work, at debug, and nothing is re-posted;
 * - a frame the app's drain read is refused for good by the advanced state: dropped at debug;
 * - the app in front keeps every frame (its engine owns the state) and cancels the jobs; its move to
 *   the background enqueues them again ([handBack]). An app opened offline drains nothing, so its
 *   frames are still owed - which is why the takeover never empties the store;
 * - a network that is up and still refuses, or a lock still held, keeps the frame and the run
 *   retries on WorkManager's backoff until one of the above ends it.
 *
 * A WAKE-UP PUSH WHOSE FETCH NEVER REACHED THE SERVER IS HELD HERE TOO (2026-12-03), under
 * [HeldFrames.WAKE_QUEUE]: its data map as it arrived, and the instant of the "could not be loaded"
 * line it drew. Its run ([replayWakes]) re-arrives every held wake through the wake path itself
 * ([CanariFirebaseMessagingService.rearriveHeldWakes]): the fetch off the lane, the frame decrypted
 * on the lane in its turn, in the replay's mode that posts nothing for a frame already read. The
 * server's `gone` - the page drained and acknowledged it - ends it, as the refused-for-good state ends
 * a frame; a server still unreachable is left to the next EVENT (a push, the app leaving the front, a
 * process start), never to a backoff clock ([HeldFrames.wakeRunEnd]).
 *
 * The store is a file in `noBackupFilesDir`: the frames are ciphertext plus the push's cleartext
 * fields, and a restore onto another device could open none of them.
 */
class HeldFrameWorker(context: Context, workerParams: WorkerParameters) :
    CoroutineWorker(context, workerParams) {

    companion object {
        const val TAG = "CanariHeldFrame"

        /** The conversation a job replays, in its input data. */
        private const val KEY_GROUP = "groupId"

        private const val STORE_FILE = "held_push_frames.json"

        /**
         * Holds [frame] and enqueues its conversation's replay. Written BEFORE the enqueue, under one
         * lock, so the job that runs always finds it - and refused while the app is in front, asked
         * under that same lock, so a push and the move to the front cannot interleave ([takenOverByApp]).
         *
         * @return whether the frame IS held: false when refused or the store could not be written (a
         *   caller keeping a decrypted line for the replay must then drop it, [PostRetry.holdOrRelease])
         */
        fun hold(context: Context, frame: HeldFrame): Boolean {
            return synchronized(HeldStore.LOCK) {
                val admission = HeldFrames.admission(MainActivity.isInForeground, frame)
                if (admission == HeldFrames.Admission.REFUSED) {
                    Log.d(TAG, "hold: the app is in front, its drain reads the frame -> not held group=${ConversationRef.of(frame.groupId)}")
                    return@synchronized false
                }
                if (admission == HeldFrames.Admission.HELD_FOR_EVENT) {
                    Log.d(TAG, "hold: a kept admission -> held, replayed by the next event (a push, the network, the app leaving the front, a new process); no job")
                }
                if (admission == HeldFrames.Admission.HELD_FOR_HANDBACK) {
                    Log.d(TAG, "hold: an envelope wake failed while the app is in front -> held, replayed when the app leaves the front group=${ConversationRef.of(frame.groupId)}")
                }
                val (held, dropped) = HeldFrames.boundWakes(HeldFrames.hold(readStore(context), frame.copy(seq = nextHoldSeq(context))))
                if (dropped.isNotEmpty()) {
                    // THE SERVER'S QUEUE BOUNDS THE WAKES; reaching the cap means it did not - accused.
                    Log.e(TAG, "hold: ${dropped.size} oldest held wake(s) dropped at the cap of ${HeldFrames.WAKE_CAP} - the app's next open drains their rows")
                }
                if (!writeStore(context, held)) {
                    Log.e(TAG, "hold: the store could not be written -> the generic line stays until the app opens group=${ConversationRef.of(frame.groupId)}")
                    return@synchronized false
                }
                if (admission == HeldFrames.Admission.HELD_AND_ENQUEUED) enqueue(context, frame.groupId)
                Log.iRecorded(TAG, "hold: frame held for a replay group=${ConversationRef.of(frame.groupId)} held=${held.count { it.groupId == frame.groupId }}")
                true
            }
        }

        /**
         * The held wakes' job that waits for an UNMETERED network - Data Saver's way back
         * ([replayWakes]). Its own unique name, KEPT if already waiting; under the tag, so the app's
         * takeover cancels it like the others.
         */
        private val UNMETERED_WORK = "${HeldFrames.uniqueWorkName(HeldFrames.WAKE_QUEUE)}_unmetered"

        private fun enqueueUnmetered(context: Context) {
            val request = OneTimeWorkRequestBuilder<HeldFrameWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).build())
                .setInputData(workDataOf(KEY_GROUP to HeldFrames.WAKE_QUEUE))
                .addTag(HeldFrames.WORK_TAG)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(UNMETERED_WORK, ExistingWorkPolicy.KEEP, request)
            Log.d(TAG, "enqueueUnmetered: Data Saver withholds the metered network -> the held wakes wait for an unmetered one")
        }

        /** The conversation's ONE replay job ([HeldFrames.uniqueWorkName], why REPLACE is there). */
        private fun enqueue(context: Context, groupId: String) {
            val request = OneTimeWorkRequestBuilder<HeldFrameWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, WorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
                .setInputData(workDataOf(KEY_GROUP to groupId))
                .addTag(HeldFrames.WORK_TAG)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(HeldFrames.uniqueWorkName(groupId), ExistingWorkPolicy.REPLACE, request)
        }

        /**
         * The app came to the front: its engine owns the MLS state, so no replay may run beside it -
         * every job is cancelled. THE FRAMES STAY HELD, ENVELOPE WAKES TOO: a resume proves nothing
         * (the app may have opened offline, or stopped at the PIN gate), and a drain that never ran
         * read nothing. A frame its drain did read is refused for good when the replay meets it, and
         * dropped then. The "could not be loaded" line is withdrawn here only while NO envelope wake is
         * held (what a queued row stands for is drained by the app at once); with one held it waits for
         * [sessionProven]. Called by [MainActivity.onResume], off the main thread, AFTER
         * `isInForeground = true`, under the hold's lock.
         */
        fun takenOverByApp(context: Context) {
            synchronized(HeldStore.LOCK) {
                WorkManager.getInstance(context).cancelAllWorkByTag(HeldFrames.WORK_TAG)
                val held = readStore(context)
                if (HeldFrames.visibleEnvelopeWakesHeld(held)) {
                    Log.d(TAG, "takenOverByApp: a visible envelope wake is held -> its line stays until this session is proven, replays cancelled while the app is in front")
                } else {
                    CanariFirebaseMessagingService.retireWakeLine(context)
                    if (held.isNotEmpty()) Log.d(TAG, "takenOverByApp: ${held.size} held frame(s) kept, replays cancelled while the app is in front")
                }
            }
        }

        /**
         * THIS FOREGROUND SESSION IS PROVEN ([HeldFrames.sessionProven], decided by the caller): its
         * registration was answered, which swept the server's envelopes, and the app shows what they
         * stood for. The held envelope wakes that would draw a banner are settled; the silent admission
         * never is. The "could not be loaded" line is withdrawn unless an envelope wake is still held.
         * Called by [MainActivity.WakeSessionBridge], off the main thread.
         */
        fun sessionProven(context: Context, beforeSeq: Long) {
            val settled = synchronized(HeldStore.LOCK) {
                val held = readStore(context)
                val clearing = HeldFrames.clearedBySyncedSession(held, beforeSeq)
                clearing.forEach { settle(context, it) }
                Log.d(TAG, "sessionProven: ${clearing.size} held envelope wake(s) that would draw a banner cleared, the app shows their content; ${held.size - clearing.size} kept")
                if (!HeldFrames.visibleEnvelopeWakesHeld(readStore(context))) CanariFirebaseMessagingService.retireWakeLine(context)
                clearing.size
            }
            if (settled > 0) cancelUnmeteredWhenIdle(context)
        }

        /**
         * The app left the front: every conversation with a frame still held gets its job back, as
         * [OutboxRetryWorker.enqueueIfMirrorHolds] hands the outbox back. Called by [MainActivity.onPause],
         * off the main thread - so the app may be back in front by the time it runs (a pause that is
         * only a dialog, a quick switch back): asked under the store's lock, as [hold] asks it, and
         * nothing is enqueued then.
         */
        fun handBack(context: Context) {
            synchronized(HeldStore.LOCK) {
                if (!HeldFrames.admits(MainActivity.isInForeground)) {
                    Log.d(TAG, "handBack: the app is in front again -> nothing handed back")
                    return
                }
                val groups = HeldFrames.groupsHeld(readStore(context))
                groups.forEach { enqueue(context, it) }
                if (groups.isNotEmpty()) Log.d(TAG, "handBack: ${groups.size} conversation(s) with held frames handed back to their replay")
            }
        }

        /**
         * A new process: every conversation with a frame or a wake still held gets its job back. The
         * jobs a takeover cancelled are re-enqueued by the app's move to the background ([handBack]) -
         * but an app that DIED in front never moved there, and its frames would wait for an open that
         * may not come. Called once per process from the storage-backed start-up; a start that is the
         * app opening is cancelled again by its own [takenOverByApp].
         */
        fun resumeAtStart(context: Context) {
            try {
                synchronized(HeldStore.LOCK) {
                    if (!HeldFrames.admits(MainActivity.isInForeground)) return
                    val groups = HeldFrames.groupsHeld(readStore(context))
                    groups.forEach { enqueue(context, it) }
                    if (groups.isNotEmpty()) Log.d(TAG, "resumeAtStart: ${groups.size} conversation(s) with held frames handed to their replay")
                }
            } catch (e: Exception) {
                // Never fatal to the start-up: the next push or the app's move to the background hands them back.
                Log.e(TAG, "resumeAtStart: the replays could not be enqueued: ${throwableSite(e)}")
            }
        }

        /**
         * This process run's identity in the draw ledger ([DrawnWakes]): a claim of another run is one
         * a dead process left between claim and draw, and is re-taken. One per class load, which is
         * one per process.
         */
        private val PROCESS_RUN: String = java.util.UUID.randomUUID().toString()

        /** [PROCESS_RUN], for a hold that names the run that refused it ([AdmissionHold.COLD_ONLY_RUN_KEY]). */
        internal fun processRun(): String = PROCESS_RUN

        /**
         * Claims the draw of [queuedMessageId] for this process run ([DrawnWakes.claim]). Under the
         * store's lock; a ledger that cannot be read answers [DrawnWakes.Claim.TAKEN] and says so - a
         * duplicate line is the lesser loss than a message not drawn.
         */
        internal fun claimDraw(context: Context, queuedMessageId: String, book: DrawnWakes.Book = DrawnWakes.Book.MESSAGES): DrawnWakes.Claim = synchronized(HeldStore.LOCK) {
            val ledger = readDrawn(context, book) ?: return@synchronized DrawnWakes.Claim.TAKEN
            val (claim, next) = DrawnWakes.claim(ledger, queuedMessageId, PROCESS_RUN, book.cap)
            if (claim.draws) writeDrawn(context, book, next)
            claim
        }

        /** Records that [queuedMessageId]'s message was posted ([DrawnWakes.drawn]): from now on every copy is refused. */
        internal fun markDrawn(context: Context, queuedMessageId: String, book: DrawnWakes.Book = DrawnWakes.Book.MESSAGES) {
            synchronized(HeldStore.LOCK) {
                val ledger = readDrawn(context, book) ?: return
                writeDrawn(context, book, DrawnWakes.drawn(ledger, queuedMessageId, book.cap))
            }
        }

        /** Releases this run's claim whose draw did not happen ([DrawnWakes.release]). */
        internal fun releaseDraw(context: Context, queuedMessageId: String, book: DrawnWakes.Book = DrawnWakes.Book.MESSAGES) {
            synchronized(HeldStore.LOCK) {
                val ledger = readDrawn(context, book) ?: return
                writeDrawn(context, book, DrawnWakes.release(ledger, queuedMessageId, PROCESS_RUN))
            }
        }

        private fun readDrawn(context: Context, book: DrawnWakes.Book): List<DrawnWakes.Entry>? {
            val file = File(context.noBackupFilesDir, book.file)
            if (!file.exists()) return emptyList()
            return try {
                val array = JSONArray(file.readText())
                (0 until array.length()).map { i ->
                    val o = array.getJSONObject(i)
                    DrawnWakes.Entry(o.getString("id"), o.getString("state"))
                }
            } catch (e: Exception) {
                Log.e(TAG, "readDrawn: unreadable -> this draw is not checked against the earlier ones: ${throwableSite(e)}")
                null
            }
        }

        private fun writeDrawn(context: Context, book: DrawnWakes.Book, ledger: List<DrawnWakes.Entry>) {
            try {
                val array = JSONArray()
                ledger.forEach { array.put(JSONObject().put("id", it.id).put("state", it.state)) }
                val tmp = File(context.noBackupFilesDir, "${book.file}.tmp")
                tmp.writeText(array.toString())
                if (!tmp.renameTo(File(context.noBackupFilesDir, book.file))) Log.e(TAG, "writeDrawn: the rename was refused")
            } catch (e: Exception) {
                Log.e(TAG, "writeDrawn: failed: ${throwableSite(e)}")
            }
        }

        /** Every frame and wake held now, read under the store's lock. */
        internal fun heldNow(context: Context): List<HeldFrame> = synchronized(HeldStore.LOCK) { readStore(context) }

        /** Whether any wake is held - asked on every push before it takes its place, so cheap when none is. */
        internal fun holdsWakes(context: Context): Boolean =
            storeFile(context).exists() && HeldFrames.replayableWakesHeld(heldNow(context)).isNotEmpty()

        /**
         * Removes a held wake once its replay settled it - the wake path's [settle], called where the
         * replay ends ([CanariFirebaseMessagingService]) rather than by a lane step of this job.
         */
        internal fun settleWake(context: Context, frame: HeldFrame) = settle(context, frame)

        /**
         * The app's page read these queue rows ([queuedIds]; blanks ignored): a wake held for one of them
         * is settled at once, by the identity both sides know, instead of waiting for a replay to be told
         * `gone` by the server (2026-12-07, Mi 9T: a held wake outlived the message the app had shown).
         * Its "could not be loaded" line is not touched: the app's takeover retired it.
         */
        internal fun settleWakesRead(context: Context, queuedIds: List<String>) {
            val ids = queuedIds.filter { it.isNotBlank() }.mapTo(HashSet()) { AlertedMessage.queueKey(it) }
            if (ids.isEmpty()) return
            var settled = 0
            synchronized(HeldStore.LOCK) {
                for (held in HeldFrames.wakesHeld(heldNow(context)).filter { AlertedMessage.queueKey(it.frameKey) in ids }) {
                    settle(context, held)
                    settled++
                }
            }
            Log.d(TAG, "settleWakesRead: ${ids.size} row(s) read by the app, $settled held wake(s) settled")
            if (settled > 0) cancelUnmeteredWhenIdle(context)
        }

        /**
         * Cancels the job waiting for an unmetered network once no wake is held. Called under no lock
         * (the store's is taken only to read): WorkManager is never called from under the store's lock
         * or the wake order's monitor.
         */
        internal fun cancelUnmeteredWhenIdle(context: Context) {
            if (HeldFrames.replayableWakesHeld(heldNow(context)).isNotEmpty()) return
            WorkManager.getInstance(context).cancelUniqueWork(UNMETERED_WORK)
            Log.d(TAG, "cancelUnmeteredWhenIdle: no wake held -> the unmetered job is cancelled")
        }

        private const val SEQ_PREFS = "held_frames_seq"

        /**
         * The hold sequence: a durable counter bumped under the store's lock at every hold, so a
         * proof can ask which wakes were held BEFORE a moment ([holdSeq]) by comparison, never by a clock.
         */
        private fun nextHoldSeq(context: Context): Long {
            val prefs = context.getSharedPreferences(SEQ_PREFS, Context.MODE_PRIVATE)
            val next = prefs.getLong("n", 0L) + 1
            if (!prefs.edit().putLong("n", next).commit()) Log.e(TAG, "nextHoldSeq: the counter could not be written")
            return next
        }

        /**
         * The order of an admission ask at the moment it ARRIVES ([AdmissionHold.ASK_ORDER_KEY]): the hold
         * counter, durable and monotone, bumped under the store's lock.
         */
        internal fun nextAskOrder(context: Context): Long = synchronized(HeldStore.LOCK) { nextHoldSeq(context) }

        /** The hold sequence now: every wake held so far has a `seq` at or below it. Under the store's lock. */
        fun holdSeq(context: Context): Long = synchronized(HeldStore.LOCK) {
            context.getSharedPreferences(SEQ_PREFS, Context.MODE_PRIVATE).getLong("n", 0L)
        }

        private fun storeFile(context: Context) = File(context.noBackupFilesDir, STORE_FILE)

        /** The store, or empty when there is none. An unreadable one is said, and read as empty. */
        private fun readStore(context: Context): List<HeldFrame> {
            val file = storeFile(context)
            if (!file.exists()) return emptyList()
            return try {
                val array = JSONArray(file.readText())
                (0 until array.length()).map { i ->
                    val o = array.getJSONObject(i)
                    val stamps = o.getJSONArray("stamps")
                    val fields = o.getJSONObject("fields")
                    HeldFrame(
                        groupId = o.getString("groupId"),
                        frameKey = o.getString("frameKey"),
                        placeholderStamps = (0 until stamps.length()).mapTo(LinkedHashSet()) { stamps.getLong(it) },
                        fields = fields.keys().asSequence().associateWith { fields.getString(it) },
                        seq = o.optLong("seq", 0L),
                    )
                }
            } catch (e: Exception) {
                Log.e(TAG, "readStore: unreadable -> read as empty, the app's drain reads the frames: ${throwableSite(e)}")
                emptyList()
            }
        }

        /** Writes the store whole (deleted when empty). False, and said, when it could not be written. */
        private fun writeStore(context: Context, held: List<HeldFrame>): Boolean {
            val file = storeFile(context)
            val written = try {
                if (held.isEmpty()) {
                    file.delete() || !file.exists()
                } else {
                    val array = JSONArray()
                    held.forEach { frame ->
                        array.put(JSONObject().apply {
                            put("groupId", frame.groupId)
                            put("frameKey", frame.frameKey)
                            put("stamps", JSONArray(frame.placeholderStamps.toList()))
                            put("fields", JSONObject(frame.fields))
                            put("seq", frame.seq)
                        })
                    }
                    val tmp = File(file.parentFile, "$STORE_FILE.tmp")
                    tmp.writeText(array.toString())
                    tmp.renameTo(file)
                }
            } catch (e: Exception) {
                Log.e(TAG, "writeStore: failed: ${throwableSite(e)}")
                return false
            }
            if (!written) Log.e(TAG, "writeStore: the ${if (held.isEmpty()) "delete" else "rename"} was refused - the store on disk is the previous one")
            return written
        }

        /**
         * Removes one frame from the store once its replay settled it. A store that cannot be written
         * keeps the frame, which a later run replays again: its line is gone by then, so that run ends
         * it at GONE, before any MLS work - said here at a level that accuses.
         */
        private fun settle(context: Context, frame: HeldFrame) {
            synchronized(HeldStore.LOCK) {
                if (!writeStore(context, HeldFrames.settle(readStore(context), frame))) {
                    Log.e(TAG, "settle: the frame could not be removed from the store group=${ConversationRef.of(frame.groupId)}")
                }
            }
        }

        /** The next frame of [groupId] this run has not replayed. */
        private fun nextHeld(context: Context, groupId: String, done: Set<String>): HeldFrame? =
            synchronized(HeldStore.LOCK) { HeldFrames.next(readStore(context), groupId, done) }
    }

    /**
     * One step of a run, as the lane answered it: the frame it replayed and what that came to (with
     * the throw's site when it threw), or none left.
     */
    private class Step(val frame: HeldFrame?, val replay: HeldFrames.Replay?, val failure: String? = null)

    override suspend fun doWork(): Result {
        val groupId = inputData.getString(KEY_GROUP)
        if (groupId.isNullOrEmpty()) {
            Log.e(TAG, "doWork: no conversation in the request -> nothing to replay")
            return Result.failure()
        }
        val service = CanariFirebaseMessagingService().attachedTo(applicationContext)
        if (groupId == HeldFrames.WAKE_QUEUE) return replayWakes(service)
        val done = LinkedHashSet<String>()
        val replays = mutableListOf<HeldFrames.Replay>()
        while (true) {
            val step = onLane(service) {
                // PICKED ON THE LANE: a cancelled run's last step settles its frame before this reads.
                val frame = nextHeld(applicationContext, groupId, done) ?: return@onLane Step(null, null)
                // A THROW IS A VERDICT ON THIS FRAME, NOT ON THE RUN: it is settled like any other
                // ([HeldFrames.Replay.FAILED]), so a frame that throws every time cannot hold back its
                // conversation's other frames, nor accuse again on every pause.
                var failure: String? = null
                val replay = try {
                    service.replayHeldFrameOnLane(frame)
                } catch (e: Throwable) {
                    failure = throwableSite(e)
                    HeldFrames.Replay.FAILED
                }
                if (!HeldFrames.keeps(replay)) settle(applicationContext, frame)
                Step(frame, replay, failure)
            }
            val frame = step.frame
            val replay = step.replay
            if (frame == null || replay == null) break
            done += frame.frameKey
            replays += replay
            val cause = step.failure?.let { " threw at $it" } ?: "" // log-safe: a throwable's class and frame site, no input
            val line = "doWork: replay ${replay.name} group=${ConversationRef.of(groupId)} lines=${frame.placeholderStamps.size}$cause" // log-safe: an enum constant's name, a count and a throw site
            when (HeldFrames.level(replay)) {
                HeldFrames.Level.DEBUG -> Log.d(TAG, line)
                HeldFrames.Level.INFO -> Log.iRecorded(TAG, line)
                HeldFrames.Level.WARN -> Log.w(TAG, line)
                HeldFrames.Level.ERROR -> Log.e(TAG, line)
            }
            // THE NEXT FRAME WOULD MEET THE SAME NETWORK, LOCK OR APP: the run stops here.
            if (HeldFrames.stopsRun(replay)) break
        }
        if (replays.isEmpty()) {
            // THE ORDINARY END OF A REPLACED JOB, AND OF ONE AN EARLIER RUN SETTLED: nothing is owed.
            Log.d(TAG, "doWork: nothing held group=${ConversationRef.of(groupId)}")
        }
        return when (HeldFrames.runEnd(replays)) {
            HeldFrames.RunEnd.DONE -> Result.success()
            HeldFrames.RunEnd.RETRY -> Result.retry()
        }
    }

    /**
     * THE HELD WAKES' RUN. Each is re-arrived through the wake path itself
     * ([CanariFirebaseMessagingService.rearriveHeldWakes]): its fetch OFF the lane, its frame handed to
     * the lane in its place among the pushes, each replay said once where it ends. The job only waits
     * for the ones it started, or found already running, to end.
     */
    private suspend fun replayWakes(service: CanariFirebaseMessagingService): Result {
        val report = awaitPass(service.rearriveHeldWakes("job")) ?: return Result.success()
        // The decrypts the pass handed to the lane: waited for HERE, cancellably, never by the pass.
        val replays = awaitPass(report.decided()) ?: report.replays
        // DATA SAVER WITHHOLDS THE METERED NETWORK FROM A BACKGROUND APP: the CONNECTED job ran
        // because the system offered a network, and the server stayed silent behind it. The event
        // that changes that is an UNMETERED network, which Data Saver does not restrict - waited for
        // by its own job, which survives this process (a network callback would not).
        if (report.stoppedAt == HeldFrames.Replay.STILL_UNREACHABLE && service.backgroundRestricted()) {
            enqueueUnmetered(applicationContext)
        }
        return when (HeldFrames.wakeRunEnd(replays)) {
            HeldFrames.RunEnd.DONE -> Result.success()
            HeldFrames.RunEnd.RETRY -> Result.retry()
        }
    }

    /** Suspends until the pass ended; a cancel frees the job at once and leaves the pass to end on its own. */
    private suspend fun <T : Any> awaitPass(pass: CompletableFuture<T>): T? =
        suspendCancellableCoroutine { cont ->
            pass.whenComplete { report, error ->
                if (report == null) {
                    if (error != null) Log.e(TAG, "awaitPass: the wake pass ended without a report: ${throwableSite(error)}")
                    else Log.e(TAG, "awaitPass: the wake pass ended without a report")
                }
                if (cont.isActive) cont.resume(report)
            }
        }

    /**
     * Runs [block] as one task of the MLS push lane and suspends until it ran. A cancel resumes the job
     * at once; the lane task it leaves behind finishes its one frame, and nothing waits for it.
     */
    private suspend fun onLane(service: CanariFirebaseMessagingService, block: () -> Step): Step =
        suspendCancellableCoroutine { cont ->
            service.onPushLane("held_frame_replay") {
                // AN ORPHANED TASK PICKS NOTHING: the job was cancelled (the app came in front) while
                // this task waited in the lane, and a frame picked now would be replayed for nobody.
                if (!cont.isActive) {
                    Log.d(TAG, "onLane: the job was cancelled while queued -> nothing picked")
                    return@onPushLane
                }
                val step = try {
                    block()
                } catch (e: Throwable) {
                    Log.e(TAG, "onLane: reading or settling the store threw: ${throwableSite(e)}")
                    Step(null, null)
                }
                if (cont.isActive) cont.resume(step)
            }
        }
}
