package fr.emse.canari.push

/**
 * WHAT THE DEVICE TELLS THE SERVER ABOUT THE VISIBLE WAKES IT RECEIVED (2026-12-15; G6 of
 * docs/wiki/backlog.d/push-payloads-content-free-push.md, docs/wiki/services/chat-delivery.md).
 *
 * `woken` minus `wake_fetch` on the server cannot tell WHY a wake was not fetched: never delivered,
 * received but the app was in front, or received and its one request lost. The device knows, and
 * reports COUNTS ONLY - no id, no conversation, no time finer than the day the server receives them -
 * in the [HEADER] of its next wake fetch: `received=3,held=1`. The server adds each count to
 * `push_delivery_daily` under the kind `wake_device`.
 *
 * DURABLE, NEVER A CLOCK: the counts live in a store until a fetch the server ANSWERED took them
 * ([settle] removes exactly what that request carried, so a wake counted meanwhile is kept). A
 * response lost after the server counted resends the same counts: an over-count, said on the wiki.
 *
 * Pure and compiled by the JVM test project too, so nothing here may import Android.
 */
object WakeReport {

    /** The request header of `GET /mls/push/wake` that carries [encode]'s value. Shared with the server. */
    const val HEADER = "X-Canari-Wake-Report"

    /** What became of one visible wake on this device. The tokens are the server's `outcome` column. */
    enum class Event(val token: String) {
        /** A wake push reached the handler. Every other event is what became of one of these. */
        RECEIVED("received"),

        /** The app was in front: nothing was fetched, the WebSocket delivers. */
        FOREGROUND("foreground"),

        /** The fetch got no answer from the server (transport, 5xx, or the window closed): held for a replay. */
        HELD("held"),

        /** A held wake's replay was answered by the server and settled. */
        RECOVERED("recovered"),

        /** The fetch failed for a reason a network cannot change (a fault, a 4xx): not held. */
        FAILED("failed"),
    }

    /** The count of every token a store may hold: a counter is bounded, never grows without a report. */
    private const val MAX_COUNT = 100_000

    /** [counts] with one more [event]. */
    fun bump(counts: Map<String, Int>, event: Event): Map<String, Int> =
        counts + (event.token to minOf((counts[event.token] ?: 0) + 1, MAX_COUNT))

    /**
     * The header value for [counts]: `token=n` pairs, sorted by token, comma-separated; null when
     * there is nothing to report (no header is sent then).
     */
    fun encode(counts: Map<String, Int>): String? =
        counts.filterValues { it > 0 }.toSortedMap().entries
            .joinToString(",") { "${it.key}=${it.value}" }
            .takeIf { it.isNotEmpty() }

    /** The counts of a stored [encode] value; an unknown token or an unreadable pair is dropped. */
    fun decode(value: String?): Map<String, Int> {
        if (value.isNullOrEmpty()) return emptyMap()
        val known = Event.values().map { it.token }.toSet()
        val out = LinkedHashMap<String, Int>()
        for (pair in value.split(',')) {
            val (token, n) = pair.split('=', limit = 2).takeIf { it.size == 2 } ?: continue
            val count = n.toIntOrNull()?.takeIf { it > 0 } ?: continue
            if (token in known) out[token] = minOf(count, MAX_COUNT)
        }
        return out
    }

    /** What is left of [current] once a request that carried [sent] was answered. */
    fun settle(current: Map<String, Int>, sent: Map<String, Int>): Map<String, Int> =
        current.mapValues { (token, n) -> n - (sent[token] ?: 0) }.filterValues { it > 0 }

    /**
     * Whether a held wake's replay ended with an ANSWER of the server about its row (a frame it then
     * decrypted, or `gone`): the fetch the first attempt lost was recovered. A verdict reached without
     * a fetch ([HeldFrames.Replay.GONE]: no line left or another account; [HeldFrames.Replay.FAILED],
     * [HeldFrames.Replay.NOT_READABLE]) recovers nothing.
     */
    fun recovers(replay: HeldFrames.Replay): Boolean = when (replay) {
        HeldFrames.Replay.UPGRADED, HeldFrames.Replay.REPLAYED, HeldFrames.Replay.DRAINED,
        HeldFrames.Replay.EMPTY, HeldFrames.Replay.UNSHOWN, HeldFrames.Replay.CONSUMED -> true
        else -> false
    }
}
