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
 *   generic text, which would read as a message with nothing in it. A fetch that learnt nothing
 *   about the row ([Outcome.Failed.held]) is also HELD and replayed once a network is back.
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
         * The fetch did not produce a frame; [stage] says where, as a code token for the log, and
         * [cause] what KIND of failure it is - decided where the failure is known, at the throw,
         * never read back from [stage] ([Cause]).
         */
        data class Failed(val stage: String, val cause: Cause = Cause.VERDICT) : Outcome() {
            /**
             * Whether the wake is HELD for a replay ([HeldFrames.wake]): nothing about the row was
             * learnt - the network was silent, or the window closed first. A fault and a verdict
             * are not something a network coming back changes.
             */
            val held: Boolean get() = cause == Cause.SILENCE || cause == Cause.WINDOW
        }
    }

    /**
     * WHAT KIND OF FAILURE (2026-12-03, reviews of #4398). Only an answer about the row - a frame,
     * `gone`, a 4xx, a body that names no frame - ends a hold; and only the network's silence may
     * stop a pass and be blamed on the network.
     */
    enum class Cause {
        /**
         * The NETWORK said nothing about the row: no response at all ([classify]'s transport
         * branch), or a server answer that says nothing of it (5xx, 408, 429). Held; a replay that
         * meets it stops its pass, blamed on the network ([HeldFrames.Replay.STILL_UNREACHABLE]).
         */
        SILENCE,

        /**
         * OUR OWN WINDOW closed before an answer: the ticket's deadline, a budget spent waiting for a
         * thread or in any phase of the call ([deadline]). Held; a replay leaves the wake UNTRIED -
         * a pool backlog or a fetch started late is not a fact about the network.
         */
        WINDOW,

        /**
         * A DEVICE FAULT OR A DEFECT ([fault]): no push context, no PushSecret, a fetch that threw or
         * could not be scheduled, a 200 whose body is not JSON. Accused at ERROR; NOT held - a network
         * coming back changes none of it, and the row stays queued for the app's next open.
         */
        FAULT,

        /** An answer about the row: a 4xx, a body that names no frame. */
        VERDICT,
    }

    /** The phase of a fetch that covers the DNS lookup and the TCP and TLS handshakes. */
    const val PHASE_CONNECTING = "connecting"

    /** A fetch its budget stopped in [phase] (`queued`: it never got a thread): [Cause.WINDOW]. */
    fun deadline(phase: String): Outcome.Failed = Outcome.Failed("deadline-$phase", Cause.WINDOW)

    /** A ticket settled before its fetch answered - its deadline, or a pass leaving it untried: [Cause.WINDOW]. */
    fun window(stage: String): Outcome.Failed = Outcome.Failed(stage, Cause.WINDOW)

    /** A device fault or a defect, classified where it was thrown: [Cause.FAULT]. */
    fun fault(stage: String): Outcome.Failed = Outcome.Failed(stage, Cause.FAULT)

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
        if (httpStatus == null) return Outcome.Failed("transport", Cause.SILENCE)
        if (httpStatus != 200) {
            return Outcome.Failed("http-$httpStatus", if (answersNothing(httpStatus)) Cause.SILENCE else Cause.VERDICT)
        }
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
