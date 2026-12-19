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
    enum class Why { WARM_PROCESS, UNREACHABLE }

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

    /** The refusal token of the pre-lock read that names a warm process (`mobile/background.rs`). */
    const val WARM_PROCESS_TOKEN = "warm-process"

    /** After the pre-lock read refused with [token]: only a warm process is kept. */
    fun afterPreLockRefusal(token: String, userId: String): End =
        if (token == WARM_PROCESS_TOKEN) End.Hold(Why.WARM_PROCESS, userId) else End.Done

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

    /** The identity of one admission request: its group and the device asking. */
    fun admissionKey(groupId: String, requesterUserId: String, requesterDeviceId: String): String =
        "$groupId|$requesterUserId:$requesterDeviceId"

    /**
     * The data map of the wake a kept request is held as: the envelope it arrived in, fetched again at
     * the replay. Silent (an admission draws nothing). [run] stamps a warm hold, null for another.
     */
    fun heldFields(envelopeId: String, admissionKey: String, why: Why, run: String): Map<String, String> {
        val base = mapOf(
            "type" to WakeAnswer.WAKE_TYPE,
            "envelopeId" to envelopeId,
            "silent" to "true",
            ADMISSION_KEY to admissionKey,
        )
        return if (why == Why.WARM_PROCESS) base + (COLD_ONLY_RUN_KEY to run) else base
    }

    /** Whether [frame] is a kept admission: replayed by an event, with no replay job of its own. */
    fun isAdmission(frame: HeldFrame): Boolean = frame.fields.containsKey(ADMISSION_KEY)

    /** Whether [frame] was refused by THIS process run for being warm: a pass of the same run skips it. */
    fun waitsForColdProcess(frame: HeldFrame, currentRun: String): Boolean =
        frame.fields[COLD_ONLY_RUN_KEY] == currentRun

    /** Whether a fetched envelope map names an admission whose end settles or holds its wake itself. */
    fun endsOnLane(type: String?): Boolean = WakeAnswer.ROUTES[type]?.holdable == true
}
