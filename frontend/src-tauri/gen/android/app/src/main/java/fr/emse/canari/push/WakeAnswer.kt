package fr.emse.canari.push

/**
 * WHAT A CONTENT-FREE WAKE-UP PUSH TURNED INTO, as a pure function (owner, 2026-11-02;
 * docs/wiki/backlog.d/push-payloads-carry-nothing-for-google-and-apple.md).
 *
 * With `push_mode = wake` the server sends this device only `type: wake`, `queuedMessageId` and
 * `silent`; the service fetches `GET /api/mls/push/wake` and runs the answer through the path a full
 * push takes. This object decides, from what the fetch returned, which of three things happened:
 *
 * - [Outcome.Frame]: the data map the full push would have carried - dispatched as one;
 * - [Outcome.Gone]: the row was drained or acknowledged since the push left - an ANSWER, nothing to
 *   draw;
 * - [Outcome.Failed]: anything else, with the stage that failed. The caller logs it at ERROR and, on
 *   a visible frame, posts a notification that says the message could not be loaded - never the
 *   generic text, which would read as a message with nothing in it. A fetch the server never
 *   ANSWERED ([Outcome.Failed.unanswered]) is also HELD and replayed once a network is back.
 *
 * Compiled by the JVM test project too, so nothing here may import Android (see [PushRecoveryLadder]).
 */
object WakeAnswer {

    /** The `type` a wake push carries, and that no fetched frame may carry back. */
    const val WAKE_TYPE = "wake"

    /** What one wake fetch became. */
    sealed class Outcome {
        /** The full push's data map, ready for the dispatcher. */
        data class Frame(val fields: Map<String, String>) : Outcome()

        /** The queued row is not there any more: nothing new to draw. */
        object Gone : Outcome()

        /**
         * The fetch did not produce a frame; [stage] says where, as a code token for the log.
         * [unanswered] is decided where the failure is KNOWN: the server gave NO answer about the
         * row - never reached ([classify]'s transport branch), a budget that ran out at any phase
         * ([deadline]), a fetch that never started ([notStarted]), a server error that says nothing
         * of the row (5xx, 408, 429). Nothing about the row is known to be wrong, so the wake is HELD
         * for a replay ([HeldFrames.wake]) and a replay KEEPS it (2026-12-03, review of #4398: a
         * fetch that waited in the pool past its budget used to read as a verdict and drop the wake).
         * Only an answer about the row - a frame, `gone`, a 4xx, a body that names no frame - ends a hold.
         */
        data class Failed(val stage: String, val unanswered: Boolean = false) : Outcome()
    }

    /** The phase of a fetch that covers the DNS lookup and the TCP and TLS handshakes. */
    const val PHASE_CONNECTING = "connecting"

    /**
     * A fetch its budget stopped in [phase]: whatever the phase, the server gave no answer about the
     * row, so it is [Outcome.Failed.unanswered]. Connecting means it was never reached at all.
     */
    fun deadline(phase: String): Outcome.Failed = Outcome.Failed("deadline-$phase", unanswered = true)

    /**
     * A fetch that never ran or never returned: its ticket's deadline came first (`deadline`), its
     * budget was spent waiting for a thread (`deadline-queued`), it could not be scheduled, or it
     * threw. Unanswered - nothing was learnt about the row.
     */
    fun notStarted(stage: String): Outcome.Failed = Outcome.Failed(stage, unanswered = true)

    /** An HTTP status that answers nothing about the row: the server failing, or asking to come back later. */
    private fun answersNothing(httpStatus: Int): Boolean = httpStatus >= 500 || httpStatus == 408 || httpStatus == 429

    /**
     * Classifies a fetch.
     *
     * @param httpStatus The response status, or null when no response arrived (a transport error).
     * @param status The body's `status` field, null when absent or unreadable.
     * @param fields The body's `fields` object as strings, null when absent.
     */
    fun classify(httpStatus: Int?, status: String?, fields: Map<String, String>?): Outcome {
        if (httpStatus == null) return Outcome.Failed("transport", unanswered = true)
        if (httpStatus != 200) return Outcome.Failed("http-$httpStatus", unanswered = answersNothing(httpStatus))
        return when (status) {
            "gone" -> Outcome.Gone
            "frame" -> when {
                fields == null -> Outcome.Failed("frame-without-fields")
                fields["type"].isNullOrEmpty() -> Outcome.Failed("frame-without-type")
                // A frame that is itself a wake would loop the dispatcher back into a fetch.
                fields["type"] == WAKE_TYPE -> Outcome.Failed("frame-is-a-wake")
                else -> Outcome.Frame(fields)
            }
            else -> Outcome.Failed("unknown-status")
        }
    }
}
