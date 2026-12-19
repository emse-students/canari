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
 * ([claim] moves them into an in-flight slot, so a concurrent request carries none; [drop] on a 200,
 * [restore] otherwise, and an orphan slot of a dead process is folded back at the next claim). A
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
    private const val MAX_COUNT = 1_000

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

    /**
     * THE COUNTS AT REST: what is [owed] to the next request, and the in-flight [slots], one per
     * request that carries counts and has not been answered yet (request id -> counts).
     */
    data class Ledger(
        val owed: Map<String, Int> = emptyMap(),
        val slots: Map<String, Map<String, Int>> = emptyMap(),
    )

    /** The result of a [merge]: the bounded [counts] and what the bound cut ([dropped], token -> count). */
    data class Merged(val counts: Map<String, Int>, val dropped: Map<String, Int>)

    /** What a [claim] took for one request: the new ledger, its counts, and what the bound cut folding orphans. */
    data class Claim(val ledger: Ledger, val counts: Map<String, Int>, val dropped: Map<String, Int> = emptyMap())

    /** What a [restore] did: the new ledger and what the bound cut. */
    data class Restored(val ledger: Ledger, val dropped: Map<String, Int> = emptyMap())

    /**
     * The token-wise sum of [a] and [b], each token bounded by [MAX_COUNT]. A count past the bound is
     * not lost silently: it is returned in [Merged.dropped] for the caller to log.
     */
    fun merge(a: Map<String, Int>, b: Map<String, Int>): Merged {
        val out = LinkedHashMap<String, Int>(a)
        val dropped = LinkedHashMap<String, Int>()
        for ((token, n) in b) {
            val sum = (out[token] ?: 0) + n
            out[token] = minOf(sum, MAX_COUNT)
            if (sum > MAX_COUNT) dropped[token] = (dropped[token] ?: 0) + (sum - MAX_COUNT)
        }
        return Merged(out, dropped)
    }

    /**
     * CLAIMS everything owed for request [requestId]: the counts move into its slot, so a concurrent
     * claim sees nothing and no count rides two requests. A slot whose request is not in [live] is an
     * ORPHAN (its process died in flight): it is folded back first, never lost, never sent twice.
     * Nothing owed means no slot and empty counts.
     */
    fun claim(ledger: Ledger, requestId: String, live: Set<String>): Claim {
        val kept = ledger.slots.filterKeys { it in live }
        var total = ledger.owed
        val dropped = LinkedHashMap<String, Int>()
        for (orphan in ledger.slots.filterKeys { it !in live }.values) {
            val merged = merge(total, orphan)
            total = merged.counts
            merged.dropped.forEach { (t, n) -> dropped[t] = (dropped[t] ?: 0) + n }
        }
        val counts = total.filterValues { it > 0 }
        if (counts.isEmpty()) return Claim(Ledger(emptyMap(), kept), emptyMap(), dropped)
        return Claim(Ledger(emptyMap(), kept + (requestId to counts)), counts, dropped)
    }

    /** The server answered [requestId]'s request: its slot is gone, its counts reported. */
    fun drop(ledger: Ledger, requestId: String): Ledger = ledger.copy(slots = ledger.slots - requestId)

    /** [requestId]'s request got no answer: its counts are owed again. */
    fun restore(ledger: Ledger, requestId: String): Restored {
        val slot = ledger.slots[requestId] ?: return Restored(ledger)
        val merged = merge(ledger.owed, slot)
        return Restored(Ledger(merged.counts, ledger.slots - requestId), merged.dropped)
    }

    /** The slots as stored: `id@token=n,...;id@...`. Request ids hold neither `@` nor `;`. */
    fun encodeSlots(slots: Map<String, Map<String, Int>>): String? =
        slots.entries.mapNotNull { (id, counts) -> encode(counts)?.let { "$id@$it" } }
            .joinToString(";").takeIf { it.isNotEmpty() }

    /** The slots of a stored [encodeSlots] value; an unreadable entry is dropped. */
    fun decodeSlots(value: String?): Map<String, Map<String, Int>> {
        if (value.isNullOrEmpty()) return emptyMap()
        val out = LinkedHashMap<String, Map<String, Int>>()
        for (entry in value.split(';')) {
            val parts = entry.split('@', limit = 2).takeIf { it.size == 2 } ?: continue
            val counts = decode(parts[1])
            if (parts[0].isNotEmpty() && counts.isNotEmpty()) out[parts[0]] = counts
        }
        return out
    }

    /**
     * Whether a held wake's replay ended with an ANSWER of the server about its row (a frame it then
     * decrypted, or `gone`): the fetch the first attempt lost was recovered. A verdict reached without
     * a fetch ([HeldFrames.Replay.GONE]: no line left or another account; [HeldFrames.Replay.FAILED],
     * [HeldFrames.Replay.NOT_READABLE]) recovers nothing.
     */
    fun recovers(replay: HeldFrames.Replay): Boolean = when (replay) {
        HeldFrames.Replay.UPGRADED, HeldFrames.Replay.REPLAYED, HeldFrames.Replay.DRAINED, HeldFrames.Replay.HANDLED,
        HeldFrames.Replay.EMPTY, HeldFrames.Replay.UNSHOWN, HeldFrames.Replay.CONSUMED -> true
        else -> false
    }
}
