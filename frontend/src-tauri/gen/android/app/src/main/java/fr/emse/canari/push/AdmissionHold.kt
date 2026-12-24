package fr.emse.canari.push

/**
 * WHEN A BACKGROUND ADMISSION THAT COULD NOT RUN IS KEPT, AND WHEN IT IS REPLAYED (2026-12-19).
 *
 * `processWelcomeRequestBackground` answers a `welcome_request_pending` envelope. Two of its refusals
 * say NOTHING about the request, only about this phone right now, and used to END the wake: the
 * request was "left to the foreground" and, on a phone with no foreground to open, was lost to the
 * background (Mi 9T, 2026-12-19: 6 of 42 groups admitted in the best run).
 *
 * - [Why.WARM_PROCESS]: a foreground manager lives in this process (the app was opened earlier and is
 *   backgrounded). Only a COLD process stages an Add - a stage under a live manager is persisted over
 *   at the manager's resume (owner, 2026-12-19: that rule stays). The request waits for a process
 *   that is not warm.
 * - [Why.UNREACHABLE]: the add lock or the key package could not be fetched, the server was never
 *   reached (DNS, connect, timeout). Nothing is known about the group; the same request on a working
 *   network answers.
 *
 * Both are HELD as an envelope wake ([HeldFrames.wake]) and replayed by an EVENT, never a clock and
 * never a job that would run again at once: a push arriving, the network recovering, the app leaving
 * the front, the next process. A warm hold is stamped with the process run that refused it
 * ([COLD_ONLY_RUN_KEY]) and is not even fetched again by that run: a pass in the same warm process
 * would only refuse it again, 42 fetches per push for nothing.
 *
 * The request is held under ONE key per (group, requester) ([ADMISSION_KEY]): the newcomer re-asks
 * every minute while its app is open, each ask a new envelope, and the newest replaces the older.
 *
 * Nothing Android may be imported here (see [PushRecoveryLadder]).
 */
object AdmissionHold {

    /** Why a request is kept rather than settled. */
    enum class Why {
        /** A foreground manager lives in this process (or the app opened since the pre-lock read). */
        WARM_PROCESS,

        /** The server was never reached (add lock, key package). */
        UNREACHABLE,

        /** The MLS state lock was not acquired: a fact about this phone, not the request. */
        STATE_BUSY,

        /** The run THREW: counted per copy ([FAILURES_KEY]) and bounded by [MAX_FAILURES]. */
        FAILED,
    }

    /** What one admission run came to: settled (nothing is owed any more), or kept for a replay. */
    sealed interface End {
        /** The request is answered, refused for good, or left to a member: the held copy, if any, is settled. */
        data object Done : End

        /** The request is kept: [userId] is the account whose state this run loaded. */
        data class Hold(val why: Why, val userId: String) : End
    }

    /** The key a held admission carries naming its (group, requester): one held copy per pair. */
    const val ADMISSION_KEY = "_admission"

    /** The key of a warm hold: the process run that refused it, which must not replay it. */
    const val COLD_ONLY_RUN_KEY = "_coldOnlyRun"

    /** The key of a held copy's arrival order: durable and monotone, so "newer ask" is a comparison, never a clock. */
    const val ASK_ORDER_KEY = "_askOrder"

    /** The key of a held copy's count of runs that THREW IN A ROW: a run that ends without throwing holds it with 0. */
    const val FAILURES_KEY = "_failures"

    /**
     * How many throws a copy is replayed after. A run that throws every time would otherwise re-run on
     * every push until the next open; past this the copy stays held (the app's open admits it) and is
     * not replayed, said once at ERROR where the bound is reached. A count in durable state, never a clock.
     */
    const val MAX_FAILURES = 3

    /**
     * The tokens (pre-lock read AND prepare) that say the state is the app's right now: a live
     * manager in the process, or the app in front. The same request answered later by a process that is
     * not warm is the whole of what they ask.
     */
    private val APP_OWNS_STATE_TOKENS = setOf("warm-process", "foreground-active")

    /** After the pre-lock read refused with [token]: only a state the app owns is kept. */
    fun afterPreLockRefusal(token: String, userId: String): End =
        if (token in APP_OWNS_STATE_TOKENS) End.Hold(Why.WARM_PROCESS, userId) else End.Done

    /**
     * After the PREPARE refused with [token], past the pre-lock read: the app may have opened in
     * between (the same race, a few milliseconds later), so the same two tokens keep the request.
     */
    fun afterPrepareRefusal(token: String, userId: String): End = afterPreLockRefusal(token, userId)

    /** After the state lock was not acquired: kept, nothing is known about the request. */
    fun afterStateLockBusy(userId: String): End = End.Hold(Why.STATE_BUSY, userId)

    /**
     * After the add-lock step: only a server that was NEVER REACHED keeps the request. A lock held by
     * another holder and an HTTP answer are answers about the request - repeating it repeats them.
     */
    fun afterLockStep(step: BackgroundWelcomeAnswer.LockStep, userId: String): End = when (step) {
        is BackgroundWelcomeAnswer.LockStep.Held -> End.Done
        is BackgroundWelcomeAnswer.LockStep.NotHeld ->
            if (step.answer is AddLockAnswer.Unreachable) End.Hold(Why.UNREACHABLE, userId) else End.Done
    }

    /** After the key-package fetch did not give a package: only an unreachable server keeps the request. */
    fun afterKeyPackageFetch(fetch: ServerFetch, userId: String): End =
        if (fetch is ServerFetch.Unreachable) End.Hold(Why.UNREACHABLE, userId) else End.Done

    /**
     * What the commit fetch that precedes the prepare gave: the group's commits since this phone's
     * epoch ([Commits], handed to the prepare, which applies them within the past-epoch window), none
     * ([None]: the phone is current, or the log gave nothing usable - the prepare is then what it was,
     * and the gate stays the judge of a stale base), or a server that could not be reached ([Unreachable]:
     * the request is kept, as at the key-package fetch).
     */
    sealed interface CatchUpStep {
        data object None : CatchUpStep
        data class Commits(val json: String) : CatchUpStep
        data class Unreachable(val end: End) : CatchUpStep
    }

    /** Reads the commit fetch's answer; the JSON is the `["b64",...]` array of [ServerFetch.Got]. */
    fun afterCatchUpFetch(fetch: ServerFetch, userId: String): CatchUpStep = when (fetch) {
        is ServerFetch.Got -> if (fetch.body == "[]" || fetch.body.isBlank()) CatchUpStep.None else CatchUpStep.Commits(fetch.body)
        is ServerFetch.Unreachable -> CatchUpStep.Unreachable(End.Hold(Why.UNREACHABLE, userId))
        is ServerFetch.Answered, is ServerFetch.Unreadable -> CatchUpStep.None
    }

    /** The identity of one admission request: its group and the device asking. */
    fun admissionKey(groupId: String, requesterUserId: String, requesterDeviceId: String): String =
        "$groupId|$requesterUserId:$requesterDeviceId"

    /**
     * The data map of the wake a kept request is held as: the envelope it arrived in, fetched again at
     * the replay. Silent (an admission draws nothing). [run] stamps a warm hold, null for another.
     */
    fun heldFields(
        envelopeId: String,
        admissionKey: String,
        why: Why,
        run: String,
        askOrder: Long,
        failures: Int = 0,
    ): Map<String, String> {
        val base = mapOf(
            "type" to WakeAnswer.WAKE_TYPE,
            "envelopeId" to envelopeId,
            "silent" to "true",
            ADMISSION_KEY to admissionKey,
            ASK_ORDER_KEY to askOrder.toString(),
            FAILURES_KEY to failures.toString(),
        )
        return if (why == Why.WARM_PROCESS) base + (COLD_ONLY_RUN_KEY to run) else base
    }

    /** When the ask a copy stands for arrived (0 for a copy that names none). */
    fun askOrder(frame: HeldFrame): Long = frame.fields[ASK_ORDER_KEY]?.toLongOrNull() ?: 0L

    /** How many runs of this copy threw. */
    fun failures(frame: HeldFrame): Int = frame.fields[FAILURES_KEY]?.toIntOrNull() ?: 0

    /** Whether this copy threw [MAX_FAILURES] times: no longer replayed, left to the app's open. */
    fun exhausted(frame: HeldFrame): Boolean = failures(frame) >= MAX_FAILURES

    /**
     * The fields of a copy that is held AGAIN under the same envelope: the new ones, with the ask's order
     * kept at its newest (an older ask's order never replaces a newer one). The failure count is the
     * incoming one, never merged: it counts throws in a row ([FAILURES_KEY]).
     */
    fun mergedFields(existing: Map<String, String>, incoming: Map<String, String>): Map<String, String> {
        if (!incoming.containsKey(ADMISSION_KEY)) return incoming
        val order = maxOf(existing[ASK_ORDER_KEY]?.toLongOrNull() ?: 0L, incoming[ASK_ORDER_KEY]?.toLongOrNull() ?: 0L)
        // The failure count is the INCOMING one: a throw holds with previous + 1, any other hold with 0, so
        // it counts throws IN A ROW and a run that ended without throwing resets it.
        return incoming + (ASK_ORDER_KEY to order.toString())
    }

    /**
     * The admissions the lane holds RIGHT NOW in this process run, by envelope id: claimed where the
     * request is handed to the lane, released in the lane's `finally`. THE HERD GUARD: every push starts
     * a pass that finds the held copies still held, and without a claim each pass would queue another run
     * of each (n pushes by k copies of decrypts, lock calls and fetches - the shape Android killed the
     * process for, `runSerializedWithWakeLock`). Like a draw's claim ([DrawnWakes]) it is per process
     * run: a run that dies takes its claims with it, and the next one re-takes the copy.
     */
    class InFlight {
        private val lock = Any()
        private val claimed = HashSet<String>()
        private val skipped = HashSet<String>()

        /** True when this caller took the claim; false when a run already holds it. */
        fun claim(key: String): Boolean = synchronized(lock) { claimed.add(key) }

        /** Whether a run holds [key] now. */
        fun isClaimed(key: String): Boolean = synchronized(lock) { key in claimed }

        /**
         * ONE ATOMIC STEP, under one lock: is [key] claimed, and - when [note] - remember that a pass
         * skipped it. True means skip it. A release landing between a separate check and a separate note
         * would lose the event and leave a stale note; here it lands before (the copy is then replayed by
         * this very pass: false) or after (the note is seen by that release: true).
         */
        fun skipIfClaimed(key: String, note: Boolean): Boolean = synchronized(lock) {
            if (key !in claimed) return false
            if (note) skipped.add(key)
            true
        }

        /**
         * Ends the claim ([claim] returned true). True when a pass skipped the copy meanwhile AND noted
         * it: the event that started that pass (a network recovery, a push) was used up on a copy this run
         * still held, so the caller starts one more pass now that the claim is free ([EXTRA_PASS_SOURCE]).
         */
        fun release(key: String): Boolean = synchronized(lock) {
            claimed.remove(key)
            skipped.remove(key)
        }
    }

    /**
     * The source of the extra pass a [InFlight.release] starts. **THE PROOF THAT EXTRA PASSES TERMINATE:
     * a pass of this source never notes a skip** ([skipAtArrival] with `noteSkips = false`), so it never
     * owes another pass. An extra pass is owed only by a skip NOTED by an event pass (a push, the network,
     * the job, a hand-back), and each event pass notes a copy at most once until its release pays it, so
     * extra passes <= event passes. Without the rule two copies whose runs both end in a hold would feed
     * each other: R_A's release pass skips B and notes it, R_B's release pass skips A (now R_A2) and notes
     * it, for ever with no event behind it.
     */
    const val EXTRA_PASS_SOURCE = "in-flight"

    /**
     * What a pass does with a held copy BEFORE fetching it, or null to fetch ([noteSkips] false for an [EXTRA_PASS_SOURCE] pass): an exhausted copy is not
     * replayed; a copy a run holds on the lane is not queued a second time; a warm hold is not
     * refetched by the run that refused it.
     */
    fun skipAtArrival(frame: HeldFrame, currentRun: String, inFlight: InFlight, noteSkips: Boolean = true): HeldFrames.Replay? = when {
        !isAdmission(frame) -> null
        exhausted(frame) -> HeldFrames.Replay.EXHAUSTED
        inFlight.skipIfClaimed(frame.frameKey, noteSkips) -> HeldFrames.Replay.IN_FLIGHT
        waitsForColdProcess(frame, currentRun) -> HeldFrames.Replay.COLD_ONLY
        else -> null
    }

    /** Whether [frame] is a kept admission: replayed by an event, with no replay job of its own. */
    fun isAdmission(frame: HeldFrame): Boolean = frame.fields.containsKey(ADMISSION_KEY)

    /** Whether [frame] was refused by THIS process run for being warm: a pass of the same run skips it. */
    fun waitsForColdProcess(frame: HeldFrame, currentRun: String): Boolean =
        frame.fields[COLD_ONLY_RUN_KEY] == currentRun

    /** Whether a fetched envelope map names an admission whose end settles or holds its wake itself. */
    fun endsOnLane(type: String?): Boolean = WakeAnswer.ROUTES[type]?.holdable == true
}
