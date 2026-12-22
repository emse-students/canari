package fr.emse.canari.push

/**
 * A visible push whose decrypt was stopped by something that says nothing about the frame - a server
 * it could not reach, an MLS state lock held elsewhere - held until it can be replayed.
 *
 * @param groupId the conversation it belongs to - one replay job per conversation
 * @param frameKey the frame's identity: its `queuedMessageId`. A redelivered push is the same frame
 * @param placeholderStamps the MessagingStyle instants of the generic lines posted for it - the
 *   identity `showMessageNotification` handed back for each, which the replay's real line
 *   SUPERSEDES ([SupersededLines]). More than one only when the same frame was pushed twice.
 * @param fields the push's data map, replayed as it arrived: nothing is re-derived
 * @param seq the hold sequence ([HeldFrameWorker.hold]): a durable counter bumped at every hold, so
 *   "held before this moment" is a comparison and never a clock. 0 for a frame held before it existed.
 */
data class HeldFrame(
    val groupId: String,
    val frameKey: String,
    val placeholderStamps: Set<Long>,
    val fields: Map<String, String>,
    val seq: Long = 0,
)

/**
 * WHAT IS OWED TO A PUSH THE NETWORK REFUSED, AS PURE ARITHMETIC (2026-11-25).
 *
 * A push whose decrypt ended [ServerFetch.Unreachable] (the proto or the commits could not be
 * fetched), or found the MLS state lock held, posts the generic line - the user is owed the fact of a
 * message - and its frame is HELD in durable state, with the instant of that line. One WorkManager
 * job per conversation, constrained to `NetworkType.CONNECTED`, replays the held frames through the
 * same decrypt and REPLACES each generic line with the real text. A network coming back is an EVENT,
 * and the job waits on it rather than on a clock.
 *
 * Termination and idempotence come from durable state, never from a count or a timer:
 * - a generic line no longer in the shade (read, swiped, read on another device) has nothing to
 *   upgrade, so the frame is dropped at debug without any MLS work and nothing is re-posted;
 * - a frame the app's drain already read is refused for good by the advanced MLS state, so the
 *   replay drops it at debug and posts nothing. That holds whether or not the app could drain:
 *   opening the app offline leaves the frame held, and the move to the background hands it back.
 *
 * Nothing Android may be imported here (see [PushRecoveryLadder]); the store and the job live in
 * `HeldFrameWorker.kt`.
 */
object HeldFrames {

    /** The tag every replay job carries, so the app's move to the front cancels them all at once. */
    const val WORK_TAG = "canari_held_frame"

    /**
     * The ONE unique work name of a conversation's replay.
     *
     * Enqueued with `ExistingWorkPolicy.REPLACE`, and not `KEEP`: a frame is written to the store
     * BEFORE the enqueue, and a `KEEP` arriving while a run is past its last read of the store would
     * be dropped (the run is still RUNNING) and that run's success would leave the new frame unheld by
     * any job. `REPLACE` always leaves exactly one job that has not yet read the store. The two runs
     * never replay side by side, with no lock: every step of a run - picking the next held frame,
     * replaying it, settling it - is ONE task on the MLS push lane, a single thread, so a cancelled
     * run's last step finishes before its successor's first one reads the store.
     */
    fun uniqueWorkName(groupId: String): String = "${WORK_TAG}_$groupId"

    /**
     * Whether a push may hold its frame now. Not while the app is in front: its engine owns the MLS
     * state and its drain reads the frame. Asked under the store's lock, with the takeover taken
     * under the same lock, so a hold and a move to the front cannot interleave.
     */
    fun admits(foreground: Boolean): Boolean = !foreground

    /** What a push's hold does with its frame now ([admission]). */
    enum class Admission {
        /** The app is in front and its drain reads this queued MLS row: nothing is held. */
        REFUSED,

        /** Held, and its replay job enqueued: the app is in the background. */
        HELD_AND_ENQUEUED,

        /**
         * Held, NO job enqueued: an envelope wake whose fetch failed while the app is in front. An
         * envelope is not a queued MLS row, so the in-front drain never reads it and refusing it lost
         * the push (2026-12-19, Mi 9T, airplane mode). The replay waits for the app to leave the front
         * ([HeldFrameWorker.handBack]) or for the session's proof ([sessionProven]); no job runs in front.
         */
        HELD_FOR_HANDBACK,

        /**
         * Held, NO job enqueued: a kept admission ([AdmissionHold]) - a warm process or a server never
         * reached. A job would replay it at once and meet the same fact, so it is replayed by an EVENT
         * (a push, the network recovering, the app leaving the front, the next process).
         */
        HELD_FOR_EVENT,
    }

    /**
     * The hold's decision, asked under the store's lock. Only a QUEUED MLS frame is refused in front;
     * an envelope wake ([isEnvelopeWake]) is held, without a job, so a network failure in front is
     * never a loss.
     */
    fun admission(foreground: Boolean, frame: HeldFrame): Admission = when {
        isWake(frame) && AdmissionHold.isAdmission(frame) -> Admission.HELD_FOR_EVENT
        !foreground -> Admission.HELD_AND_ENQUEUED
        isWake(frame) && isEnvelopeWake(frame) -> Admission.HELD_FOR_HANDBACK
        else -> Admission.REFUSED
    }

    /**
     * Holds [frame] in [held], idempotently: the same frame pushed twice is one entry whose generic
     * lines are both remembered, so the replay replaces both.
     */
    fun hold(held: List<HeldFrame>, frame: HeldFrame): List<HeldFrame> {
        // ONE KEPT ADMISSION PER (group, requester): a newcomer re-asks every minute, each ask a new
        // envelope, and the older copies would only fill the store ([AdmissionHold.ADMISSION_KEY]).
        val admission = frame.fields[AdmissionHold.ADMISSION_KEY]
        if (admission != null && isWake(frame)) {
            val others = held.filter {
                isWake(it) && it.fields[AdmissionHold.ADMISSION_KEY] == admission && it.frameKey != frame.frameKey
            }
            // THE NEWER ASK WINS, by the order it arrived in ([AdmissionHold.ASK_ORDER_KEY]) and not by
            // the order its run ended in: an older run ending last must not replace the newer copy (an
            // older envelope may have expired, and its replay would settle the request as gone).
            if (others.any { AdmissionHold.askOrder(it) > AdmissionHold.askOrder(frame) }) {
                return held.filterNot { it.groupId == frame.groupId && it.frameKey == frame.frameKey }
            }
            if (others.isNotEmpty()) return hold(held.filterNot { it in others }, frame)
        }
        val existing = held.firstOrNull { it.groupId == frame.groupId && it.frameKey == frame.frameKey }
            ?: return held + frame
        val merged = existing.copy(
            placeholderStamps = existing.placeholderStamps + frame.placeholderStamps,
            fields = AdmissionHold.mergedFields(existing.fields, frame.fields),
            // The newest arrival of the same envelope is the one a proof must not have seen.
            seq = maxOf(existing.seq, frame.seq),
        )
        return held.map { if (it === existing) merged else it }
    }

    /** The store without [frame]. */
    fun settle(held: List<HeldFrame>, frame: HeldFrame): List<HeldFrame> =
        held.filterNot { it.groupId == frame.groupId && it.frameKey == frame.frameKey }

    /** The next frame of [groupId] a run has not replayed yet ([done] holds the keys it did). */
    fun next(held: List<HeldFrame>, groupId: String, done: Set<String>): HeldFrame? =
        held.firstOrNull { it.groupId == groupId && it.frameKey !in done }

    /**
     * THE KEY A WAKE-UP PUSH IS HELD UNDER (2026-12-03). A content-free wake whose fetch never
     * the server never answered ([WakeAnswer.Outcome.Failed.unanswered]) is held like a frame - its data map
     * as it arrived, which the replay fetches again - but a wake names no conversation, so every held
     * wake shares this ONE key and so ONE job: the same store, lock, takeover and hand-back as the
     * frames. Not a group id: those are 32-character hex strings, never this word.
     */
    const val WAKE_QUEUE = "wake"

    /** The key a held wake carries naming the account it was pushed for ([belongsTo]). */
    const val HELD_FOR_KEY = "_heldForUser"

    /**
     * The key a LIVE wake's fetched frame carries into the dispatcher: its queued id, so the place
     * that POSTS the message records the draw ([DrawnWakes]) - the frame may be re-queued behind its
     * Welcome or held for the network on its way there.
     */
    const val LIVE_WAKE_KEY = "_liveWake"

    /** The only `type` a wake's fetch can answer for a queued MLS row (the server's `buildPushDataFields`). */
    const val WAKE_FRAME_TYPE = "message"

    /**
     * How many wakes the store holds at most. The server's queue bounds them already (a row answered
     * `gone` ends its wake); the cap is what stands if that ever fails, and its overflow ACCUSES.
     */
    const val WAKE_CAP = 200

    /**
     * A wake-up push to hold: [fields] is its data map as it arrived (`type: wake`,
     * `queuedMessageId`, `silent`, `notifLevel`), [lineId] the identity of the "could not be loaded"
     * line it posted - null for a silent wake, which drew nothing - and [userId] the account it was
     * pushed for, so a replay after an account switch answers nothing for the new one.
     */
    fun wake(fields: Map<String, String>, lineId: Long?, userId: String?): HeldFrame = HeldFrame(
        groupId = WAKE_QUEUE,
        frameKey = WakeAnswer.refOf(fields)?.id.orEmpty(),
        placeholderStamps = lineId?.let { setOf(it) } ?: emptySet(),
        fields = if (userId.isNullOrEmpty()) fields else fields + (HELD_FOR_KEY to userId),
    )

    /** Whether [frame] is a held wake-up push (replayed by a fetch) rather than a held frame (a decrypt). */
    fun isWake(frame: HeldFrame): Boolean = frame.groupId == WAKE_QUEUE

    /**
     * Whether a held wake belongs to [userId], the account signed in now (null: none is). A wake that
     * names no account belongs to none: nothing says the account signed in now is the one it was
     * pushed for, and it is dropped (said by the caller) rather than replayed for whoever is there.
     */
    fun belongsTo(frame: HeldFrame, userId: String?): Boolean {
        val heldFor = frame.fields[HELD_FOR_KEY]
        return userId != null && heldFor != null && heldFor == userId
    }

    /** The held wakes in the order they were held - the order their replays take their place in. */
    fun wakesHeld(held: List<HeldFrame>): List<HeldFrame> = held.filter { isWake(it) }

    /**
     * [held] with its wakes bounded to [cap], the OLDEST dropped first, and the dropped ones - which
     * the caller says at ERROR. Frames of conversations are never dropped here.
     */
    fun boundWakes(held: List<HeldFrame>, cap: Int = WAKE_CAP): Pair<List<HeldFrame>, List<HeldFrame>> {
        val wakes = wakesHeld(held)
        if (wakes.size <= cap) return held to emptyList()
        val dropped = wakes.take(wakes.size - cap).toSet()
        return held.filterNot { it in dropped } to dropped.toList()
    }

    /** What a held wake's replay does next, once its fetch answered. */
    sealed class WakeStep {
        /** The replay is over: nothing more to run. */
        data class Done(val replay: Replay) : WakeStep()

        /** The frame is decrypted on the MLS lane, in the replay's mode - it never posts a generic line. */
        data class Decrypt(val fields: Map<String, String>) : WakeStep()

        /**
         * A held ENVELOPE wake's push ([WakeAnswer.Source.ENVELOPE]): dispatched as the full push it
         * stands for, in its replay turn - no MLS decrypt of its own, the dispatcher routes it.
         */
        data class Dispatch(val fields: Map<String, String>) : WakeStep()
    }

    /**
     * The key a fetched ENVELOPE's data map carries into the router for a push that DRAWS and is
     * ledgered ([WakeAnswer.ledgered]): its envelope id, so the branch that posts it claims the id
     * before drawing and records it when the draw ENDED - never when it was only queued.
     */
    const val ENVELOPE_KEY = "_envelopeId"

    /**
     * The held envelope wakes a PROVEN foreground session clears: every one that would DRAW a banner
     * (`silent` is not `true`) and was held at or before [beforeSeq] (the hold sequence the page's
     * `begin()` recorded: a wake held after it is content the registration could not have swept), because the session's registration swept the server's envelopes and
     * the open app shows their content. NEVER a silent one - the welcome-request admission is silent,
     * and only a member's device can admit the newcomer. Not called by a plain resume: see [sessionProven].
     */
    fun clearedBySyncedSession(held: List<HeldFrame>, beforeSeq: Long): List<HeldFrame> =
        wakesHeld(held).filter {
            isEnvelopeWake(it) && it.seq <= beforeSeq &&
                // An EXHAUSTED admission ([AdmissionHold.exhausted]) is the one silent wake a proven session
                // clears: it is no longer replayed by anyone, so nothing else would ever remove it, and the
                // app's own open is the owner the background left it to.
                (it.fields["silent"] != "true" || (AdmissionHold.isAdmission(it) && AdmissionHold.exhausted(it)))
        }

    /**
     * The held wakes a pass can still replay: every one but an exhausted admission, which waits for the
     * app's proven session ([clearedBySyncedSession]) and must start no pass and keep no job alive.
     */
    fun replayableWakesHeld(held: List<HeldFrame>): List<HeldFrame> =
        wakesHeld(held).filterNot { AdmissionHold.isAdmission(it) && AdmissionHold.exhausted(it) }

    /**
     * Whether a held envelope wake that would DRAW a banner is still held: the "could not be loaded"
     * line stands behind exactly those. A held silent admission draws nothing and must not keep the
     * line up ([HeldFrameWorker.takenOverByApp]).
     */
    fun visibleEnvelopeWakesHeld(held: List<HeldFrame>): Boolean =
        wakesHeld(held).any { isEnvelopeWake(it) && it.fields["silent"] != "true" }

    /**
     * THE PROOF that a foreground session has taken over what a held envelope wake stands for, from
     * facts and no clock: the page began a registration in session [begun] (it asked
     * `canariWakes.begin()` before sending), the server ANSWERED it (the page calls only then, and a
     * registration needs the unlocked session, so a page stopped at the PIN gate never proves), the
     * activity is still that session ([begun] equals [current], a counter bumped at every resume), in
     * front, and the phone unlocked now. An offline resume, a registration that failed and a
     * registration of an earlier session all fail it, and the held wake then stays held for its replay.
     */
    fun sessionProven(begun: Long, current: Long, foreground: Boolean, deviceUnlocked: Boolean): Boolean =
        begun == current && foreground && deviceUnlocked

    /** Whether a held wake names an envelope (`envelopeId`) rather than a queued MLS row. */
    fun isEnvelopeWake(frame: HeldFrame): Boolean = WakeAnswer.refOf(frame.fields)?.source == WakeAnswer.Source.ENVELOPE

    /**
     * The step after a held wake's fetch, decided where every fact is known: what the server
     * answered, whether the app is in front NOW (it may have come in front while the fetch ran - its
     * engine then owns the state and the wake stays held), and whether the account is still the one
     * the wake was pushed for. A frame is decrypted only when it is the MLS row a wake stands for
     * ([WAKE_FRAME_TYPE]): a cleartext type replayed late - a call ring - must not run at all.
     */
    fun afterWakeFetch(outcome: WakeAnswer.Outcome, foreground: Boolean, envelope: Boolean = false): WakeStep = when {
        outcome is WakeAnswer.Outcome.Failed -> WakeStep.Done(
            when (outcome.cause) {
                WakeAnswer.Cause.SILENCE -> Replay.STILL_UNREACHABLE
                WakeAnswer.Cause.WINDOW -> Replay.UNTRIED
                WakeAnswer.Cause.FAULT -> Replay.FAILED
                WakeAnswer.Cause.VERDICT -> Replay.NOT_READABLE
            }
        )
        outcome is WakeAnswer.Outcome.Gone -> WakeStep.Done(Replay.DRAINED)
        foreground -> WakeStep.Done(Replay.FOREGROUND)
        // An envelope's frame was already checked against the envelope types by the classification.
        envelope -> WakeStep.Dispatch((outcome as WakeAnswer.Outcome.Frame).fields)
        (outcome as WakeAnswer.Outcome.Frame).fields["type"] != WAKE_FRAME_TYPE -> WakeStep.Done(Replay.NOT_READABLE)
        else -> WakeStep.Decrypt(outcome.fields)
    }

    /**
     * What a decrypted held wake's frame came to when it showed a message: [Replay.UPGRADED] when the
     * wake had drawn a "could not be loaded" line ([drawn]), [Replay.REPLAYED] for a silent one.
     */
    fun ofWakeShown(drawn: Boolean): Replay = if (drawn) Replay.UPGRADED else Replay.REPLAYED

    /**
     * Whether the replay of [settled] withdraws the "could not be loaded" line. Every failed wake
     * posts under ONE notification id, so the line is withdrawn only when (1) the replay made it
     * false - the message was drawn, the page drained it, or it was read or answered for nobody
     * ([Replay.GONE]); (2) the line the shade shows now
     * ([shownLine], its identity, null when none) is one a HELD wake drew - not one a failure that was
     * never held (an HTTP refusal) posted since, which stays true; and (3) no OTHER held wake drew a
     * line, since the line still stands for that one. Decided under the store's lock ([HeldStore]),
     * which every post of the line takes too ([WakeLineShade]), so the two cannot interleave.
     */
    fun withdrawsWakeLine(replay: Replay, held: List<HeldFrame>, settled: HeldFrame, shownLine: Long?): Boolean {
        if (replay != Replay.UPGRADED && replay != Replay.DRAINED && replay != Replay.GONE && replay != Replay.HANDLED) return false
        if (shownLine == null) return false
        val wakes = wakesHeld(held)
        if (wakes.none { shownLine in it.placeholderStamps } && shownLine !in settled.placeholderStamps) return false
        return wakes.none { it.frameKey != settled.frameKey && it.placeholderStamps.isNotEmpty() }
    }

    /**
     * How the wake job's run ends. A held lock is a fact that passes: retried. A server still
     * unreachable on the validated network the job waited for is NOT retried on a clock: the next
     * EVENT replays the wake - a push arriving (FCM reached the device), the app leaving the front,
     * the next process start - and the server's row ends it. So a Data Saver that withholds the
     * network for days costs nothing but the store's entries, bounded by [WAKE_CAP].
     */
    fun wakeRunEnd(replays: Collection<Replay>): RunEnd =
        if (replays.any { it == Replay.STATE_BUSY }) RunEnd.RETRY else RunEnd.DONE

    /**
     * The level ONE held wake's replay is said at. A PASS says its counts in one line ([passLevel]);
     * a wake has its own line above debug only when it accuses something of its own - a row that
     * should have opened and did not (WARN), a replay that threw (ERROR).
     */
    fun wakeLevel(replay: Replay): Level = when (replay) {
        Replay.NOT_READABLE -> Level.WARN
        Replay.FAILED -> Level.ERROR
        else -> Level.DEBUG
    }

    /**
     * The level of a pass's one line. Stopped by a server that does not answer on the network the
     * system offered: WARN, the network's state on the line - it accuses the resolver or the OS. A
     * pass that reached the user (upgraded, replayed, drained): INFO. Anything else: DEBUG.
     */
    fun passLevel(replays: List<Replay>, stoppedAt: Replay?): Level = when {
        stoppedAt == Replay.STILL_UNREACHABLE -> Level.WARN
        replays.any { it == Replay.UPGRADED || it == Replay.REPLAYED || it == Replay.DRAINED || it == Replay.HANDLED } -> Level.INFO
        else -> Level.DEBUG
    }

    /** The conversations with a frame still held - each owed a replay job when the app leaves the front. */
    fun groupsHeld(held: List<HeldFrame>): Set<String> = held.mapTo(LinkedHashSet()) { it.groupId }

    /** What one replay of one held frame came to. */
    enum class Replay {
        /**
         * The real line replaced the generic one(s). For a held wake: its frame was fetched, decrypted
         * and drawn, and the "could not be loaded" line it drew is withdrawn.
         */
        UPGRADED,
        /**
         * A held envelope wake's push was dispatched and handled with NOTHING drawn (a salon read, an
         * admission, a silent push): done, and its "could not be loaded" line, if any, is false.
         */
        HANDLED,
        /** A held SILENT wake: its frame was fetched and run as the silent push it is - nothing was drawn. */
        REPLAYED,
        /**
         * A held wake whose row the server answered `gone`: the page drained and acknowledged it since
         * the push. Done, nothing drawn - the replay is a no-op on the message.
         */
        DRAINED,
        /** No generic line of this frame is in the shade any more: nothing to upgrade, nothing posted. */
        GONE,
        /** The app is in front: the frame stays held, and the app's move to the background hands it back. */
        FOREGROUND,
        /** The server still could not be reached: the frame stays held, the job retries. */
        STILL_UNREACHABLE,
        /**
         * A held wake NOT fetched in this pass: the pass stopped before it, or the window of its ticket
         * closed first ([WakeAnswer.Cause.WINDOW]). Kept, said only as a count; it stops the pass,
         * since every later ticket of the pass was taken at the same instant and its window closes too.
         */
        UNTRIED,
        /**
         * A held wake whose draw another copy in THIS process has claimed and not finished
         * ([DrawnWakes.Claim.DRAWING]): kept, its line untouched - the copy that draws it settles it,
         * and a copy that dies leaves a claim the next process re-takes.
         */
        DRAWING,
        /**
         * A held ADMISSION whose lane work now owns its end ([AdmissionHold.endsOnLane]): the dispatch
         * handed it to the lane and the lane settles it (done) or keeps it (kept). Kept here, never
         * settled by the dispatch, so a lane that dies leaves the request held for the next run.
         */
        ON_LANE,
        /**
         * A held admission a run of THIS process already holds on the lane ([AdmissionHold.InFlight]):
         * not queued a second time. Kept; says nothing of the wakes after it.
         */
        IN_FLIGHT,
        /** A held admission whose runs threw [AdmissionHold.MAX_FAILURES] times: kept, no longer replayed. */
        EXHAUSTED,
        /**
         * A held admission a WARM process refused ([AdmissionHold.Why.WARM_PROCESS]) and this same
         * process run meets again: not fetched, kept for a process that is not warm. Says nothing of the
         * wakes after it.
         */
        COLD_ONLY,
        /**
         * The MLS state lock was held, or the SYSTEM SERVER failed a post ([afterThrow]) - a fact about
         * the device, not the frame: kept, the job retries.
         */
        STATE_BUSY,
        /**
         * The frame decrypted to no message at all (a commit, key material - [UnshownReason.CONTROL_FRAME]):
         * its generic line is replaced by NOTHING - removed - and the frame is done.
         */
        EMPTY,
        /**
         * The frame decrypted to a message this path cannot draw ([UnshownReason], every reason but a
         * control frame): the generic line STAYS, as on the live push, and the frame is done.
         */
        UNSHOWN,
        /** Refused for good: the app's drain (or another engine) already read it. Done, nothing posted. */
        CONSUMED,
        /** Refused: a frame that should have opened and did not. Dropped, and said. */
        NOT_READABLE,
        /**
         * The replay THREW. Settled, and said once at error: a frame that throws every time would
         * otherwise hold back its conversation's other frames for ever, and accuse on every pause.
         * Its generic line stays; the app's drain reads the message.
         */
        FAILED,
    }

    /** What a replay comes to when the frame decrypted and shows no message, for [reason]. */
    fun ofUnshown(reason: UnshownReason): Replay =
        if (reason.dropsGenericLine) Replay.EMPTY else Replay.UNSHOWN

    /**
     * Asked BEFORE any MLS work: whether the replay can stop here. Null means "decrypt it".
     *
     * @param foreground `MainActivity.isInForeground` now
     * @param shownStamps the instants of the lines the conversation's notification holds now
     */
    fun before(frame: HeldFrame, foreground: Boolean, shownStamps: Set<Long>): Replay? = when {
        foreground -> Replay.FOREGROUND
        stillShown(frame, shownStamps).isEmpty() -> Replay.GONE
        else -> null
    }

    /** The generic lines of [frame] the shade still holds - the ones the real line must replace. */
    fun stillShown(frame: HeldFrame, shownStamps: Set<Long>): Set<Long> =
        frame.placeholderStamps.filterTo(LinkedHashSet()) { it in shownStamps }

    /**
     * WHAT A REPLAY THAT THREW COMES TO. A throw is a verdict on the frame (FAILED: settled, said at
     * error) EXCEPT when the system server failed the post - `NotificationManager.notify` rethrows the
     * binder's `RemoteException` as a RuntimeException, a `DeadSystemException` when the system died:
     * that says nothing of this frame, so it is kept for the job's retry and the frame is not lost.
     * [systemServerFailed] is read at the catch (`SystemServerFailures`), where Android is in reach.
     */
    fun afterThrow(systemServerFailed: Boolean): Replay =
        if (systemServerFailed) Replay.STATE_BUSY else Replay.FAILED

    /** Whether the frame stays in the store after [replay]: only for what says nothing about the frame. */
    fun keeps(replay: Replay): Boolean =
        replay == Replay.STILL_UNREACHABLE || replay == Replay.STATE_BUSY || replay == Replay.FOREGROUND ||
            replay == Replay.UNTRIED || replay == Replay.DRAWING || replay == Replay.ON_LANE || replay == Replay.COLD_ONLY ||
            replay == Replay.IN_FLIGHT || replay == Replay.EXHAUSTED

    /**
     * Whether a run stops at [replay] rather than go on to its conversation's next frame. Every kept
     * replay but [Replay.DRAWING] is a fact about the device - the network, the lock, the app in
     * front, a window that closed - that the next frame meets too: one more unreachable fetch costs a
     * full network timeout and tells nothing new. A wake another copy is drawing says nothing of the next.
     */
    fun stopsRun(replay: Replay): Boolean =
        keeps(replay) && replay != Replay.DRAWING && replay != Replay.ON_LANE && replay != Replay.COLD_ONLY &&
            replay != Replay.IN_FLIGHT && replay != Replay.EXHAUSTED

    /** How a job's run ends. */
    enum class RunEnd { DONE, RETRY }

    /**
     * A run retries only while the network or the lock still stands in the way. A frame kept for the
     * app in front is not retried: the move to the background enqueues a fresh job for it.
     */
    fun runEnd(replays: Collection<Replay>): RunEnd =
        if (replays.any { it == Replay.STILL_UNREACHABLE || it == Replay.STATE_BUSY }) RunEnd.RETRY else RunEnd.DONE

    /** The level a replay is logged at. */
    enum class Level { DEBUG, INFO, WARN, ERROR }

    /**
     * Nothing owed is DEBUG - the line is gone, the app has it, a frame with nothing to show - because
     * each is the mechanism working. Only a frame that should have opened and did not accuses. What a
     * held wake came to (upgraded, replayed, drained) is INFO: each is a message a dead network had
     * kept from the user, and the export must show it reached them.
     */
    fun level(replay: Replay): Level = when (replay) {
        Replay.GONE, Replay.FOREGROUND, Replay.EMPTY, Replay.UNSHOWN, Replay.CONSUMED, Replay.UNTRIED, Replay.DRAWING, Replay.ON_LANE, Replay.COLD_ONLY, Replay.IN_FLIGHT, Replay.EXHAUSTED -> Level.DEBUG
        Replay.UPGRADED, Replay.REPLAYED, Replay.DRAINED, Replay.HANDLED, Replay.STILL_UNREACHABLE, Replay.STATE_BUSY -> Level.INFO
        Replay.NOT_READABLE -> Level.WARN
        Replay.FAILED -> Level.ERROR
    }
}
