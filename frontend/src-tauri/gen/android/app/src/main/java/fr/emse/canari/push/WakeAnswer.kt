package fr.emse.canari.push

/**
 * WHAT A CONTENT-FREE WAKE-UP PUSH TURNED INTO, as a pure function (owner, 2026-11-02;
 * docs/wiki/backlog.d/push-payloads-content-free-push.md).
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

    /**
     * WHAT A WAKE NAMES, and so which request answers it (content-free push WP-W4, `wakeVersion` 2).
     * A wake carries exactly one opaque id: a queued MLS row ([Source.QUEUED], `queuedMessageId`,
     * answered `frame`) or an envelope the server stored for a `sendPushToUser` push or a
     * welcome-request wake ([Source.ENVELOPE], `envelopeId`, answered `push`). The two never mix: a
     * fetch names one id parameter and the server refuses both at once.
     *
     * @param status the body `status` that carries the data map for this kind of id
     */
    enum class Source(val status: String, val idParam: String, val logKey: String) {
        QUEUED("frame", "messageId", "queued"),
        ENVELOPE("push", "envelopeId", "envelope"),
    }

    /** One wake's identity: what it names ([source]) and the opaque [id]. */
    data class Ref(val source: Source, val id: String) {
        /** `queued=<id>` or `envelope=<id>`: the one spelling every wake log line uses. */
        val tag: String get() = "${source.logKey}=$id"
    }

    /**
     * The wake's identity from its data map, or null when it names none or both (a server defect the
     * caller accuses). An empty value is absent.
     */
    fun refOf(data: Map<String, String>): Ref? {
        val queued = data["queuedMessageId"].orEmpty()
        val envelope = data["envelopeId"].orEmpty()
        return when {
            queued.isNotEmpty() && envelope.isEmpty() -> Ref(Source.QUEUED, queued)
            envelope.isNotEmpty() && queued.isEmpty() -> Ref(Source.ENVELOPE, envelope)
            else -> null
        }
    }

    /**
     * The `type`s an envelope may carry back: every kind `sendPushToUser` sends, plus the welcome
     * request. Each is routed by `CanariFirebaseMessagingService.routePush`; a type outside the list
     * would fall through that chain into the MLS decrypt ladder, so it is refused here instead.
     * `pushWakeCompiled.test.ts` asserts every entry has a branch in `routePush`.
     */
    val ENVELOPE_TYPES: Set<String> get() = ROUTES.keys

    /**
     * What one envelope type does once dispatched: [ledgered] (a push that DRAWS and whose second
     * copy would be a second banner, see [ledgered]) and [silent] (handled with nothing drawn).
     */
    data class Route(val ledgered: Boolean, val silent: Boolean, val holdable: Boolean = false)

    /**
     * THE ONE TABLE of envelope types: [ENVELOPE_TYPES], [ledgered] and [dispatchVerdict] all read
     * it, so they cannot disagree. [Route.holdable]: the lane work of this type may end KEPT ([AdmissionHold]),
     * so its envelope id travels with it and ITS end settles or holds the wake, never the dispatch. `routePush`'s branches are the one side that cannot read it (a
     * chain of `msgType ==` tests); `pushWakeCompiled.test.ts` asserts that chain names exactly these keys.
     */
    val ROUTES: Map<String, Route> = mapOf(
        "social" to Route(ledgered = true, silent = false),
        "form_reminder" to Route(ledgered = true, silent = false),
        "channel" to Route(ledgered = true, silent = false),
        "channel_read" to Route(ledgered = false, silent = true),
        "welcome_request_pending" to Route(ledgered = false, silent = true, holdable = true),
    )

    /**
     * Whether an envelope fetched for the account that owned the wake at [arrival] may still be
     * dispatched for the account signed in [now]. A wake names no account, so a switch in between
     * would admit a requester against the other account's state or draw its post on that phone;
     * an account that could not be read at arrival binds the wake to nobody.
     */
    fun sameAccount(arrival: String?, now: String?): Boolean = arrival != null && arrival == now

    /** What a failed visible wake draws: nothing, the loud "could not be loaded" line, or it on the silent channel. */
    enum class FailureLine { NONE, LOUD, QUIET }

    /**
     * THE "COULD NOT BE LOADED" LINE OF A FAILED FETCH, decided from what is true when it FAILED.
     * A silent wake draws none. An ENVELOPE fetched with the app in front draws none either: the
     * full push was dropped silently by the foreground guard ([ForegroundGuard]) and the open app has
     * the content over its WebSocket, so a banner over it would be noise. An envelope carries no
     * `notifLevel` (a wake names no kind, so the server cannot say whether the conversation is muted
     * or mentions-only), so its line is drawn on the SILENT channel: a muted conversation never rings.
     * A queued row keeps its level: `mentions` is silent, anything else loud.
     */
    fun failureLine(envelope: Boolean, silent: Boolean, foreground: Boolean, mentionsOnly: Boolean): FailureLine = when {
        silent -> FailureLine.NONE
        envelope && foreground -> FailureLine.NONE
        envelope -> FailureLine.QUIET
        mentionsOnly -> FailureLine.QUIET
        else -> FailureLine.LOUD
    }

    /**
     * Whether an envelope of [type] is LEDGERED by id: only a push that DRAWS a notification (a post,
     * a form reminder, a salon message), whose second copy would be a second banner. NOT the welcome
     * request: the admission is idempotent (see `processWelcomeRequestBackground`: a staged Add,
     * one Redis add-lock and a server that accepts one commit per epoch make a second run end as a
     * refusal or a no-op, and the full push, which had no ledger, already ran it once per delivery),
     * so a redelivery or a replay must always run it again - a death between queue and run must never
     * turn into a newcomer nobody admits. Nor a salon read, a pure cancellation.
     */
    fun ledgered(type: String?): Boolean = ROUTES[type]?.ledgered == true

    /**
     * Whether the router is handed the envelope's id with the map of [type]: a type that claims its
     * draw by id ([ledgered]) and a [Route.holdable] one, whose own end settles or holds the wake.
     */
    fun carriesEnvelopeId(type: String?): Boolean = ledgered(type) || ROUTES[type]?.holdable == true

    /** What dispatching a fetched envelope's map will do, asked before it is dispatched. */
    enum class Dispatch {
        /** No account owns this install's pushes: the router drops it. */
        DROPPED_SIGNED_OUT,

        /** The app is in front and this type does not act there ([ForegroundGuard]): the router drops it; kept held for the hand-back. */
        HELD_FOR_FRONT,

        /** Handled with nothing drawn: a salon read, an admission, any silent push. */
        SILENT,

        /** Drawn as a notification. */
        DRAWS,
    }

    /** [Dispatch] for a fetched map, mirroring the router's guards with the same [ForegroundGuard]. */
    fun dispatchVerdict(signedOut: Boolean, foreground: Boolean, fields: Map<String, String>): Dispatch {
        val type = fields["type"]
        val isReaction = type == "social" && fields["reaction"] == "true"
        return when {
            signedOut -> Dispatch.DROPPED_SIGNED_OUT
            foreground && !ForegroundGuard.actsInForeground(type, isReaction) -> Dispatch.HELD_FOR_FRONT
            ROUTES[type]?.silent == true || fields["silent"] == "true" -> Dispatch.SILENT
            else -> Dispatch.DRAWS
        }
    }

    /**
     * The query of `GET /api/mls/push/wake` for [ref]. A queued row also carries the `silent` bit the
     * wake carried (the server decides the answer's shape from it); an envelope's silence is stored
     * with it, so the envelope request names the id alone.
     */
    fun query(ref: Ref, userId: String, deviceId: String, silent: Boolean): String {
        fun enc(v: String) = java.net.URLEncoder.encode(v, "UTF-8")
        val base = "${ref.source.idParam}=${enc(ref.id)}&userId=${enc(userId)}&deviceId=${enc(deviceId)}"
        return if (ref.source == Source.QUEUED) "$base&silent=$silent" else base
    }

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
     * @param source What the wake named: decides which `status` carries the data map and, for an
     *   envelope, which `type`s may come back ([ENVELOPE_TYPES]).
     */
    fun classify(httpStatus: Int?, status: String?, fields: Map<String, String>?, source: Source = Source.QUEUED): Outcome {
        if (httpStatus == null) return Outcome.Failed("transport", Cause.SILENCE)
        if (httpStatus != 200) {
            return Outcome.Failed("http-$httpStatus", if (answersNothing(httpStatus)) Cause.SILENCE else Cause.VERDICT)
        }
        return when (status) {
            "gone" -> Outcome.Gone
            source.status -> when {
                fields == null -> Outcome.Failed("${source.status}-without-fields")
                fields["type"].isNullOrEmpty() -> Outcome.Failed("${source.status}-without-type")
                // A frame that is itself a wake would loop the dispatcher back into a fetch.
                fields["type"] == WAKE_TYPE -> Outcome.Failed("${source.status}-is-a-wake")
                source == Source.ENVELOPE && fields["type"] !in ENVELOPE_TYPES -> Outcome.Failed("push-unknown-type")
                else -> Outcome.Frame(fields)
            }
            else -> Outcome.Failed("unknown-status")
        }
    }
}
