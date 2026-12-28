package fr.emse.canari.push

/**
 * THE DECRYPTED LINE OF A FRAME WHOSE NOTIFICATION THE SYSTEM REFUSED, KEPT IN MEMORY FOR A BOUNDED
 * NUMBER OF RETRIES (owner decision, 2026-12-28).
 *
 * A replay decrypts a held frame, then posts the notification. When the post throws the system
 * server's fault (a `TransactionTooLargeException`, a `DeadObjectException`), MLS has already
 * consumed the frame: asking it to decrypt the same frame again may be refused, and the message
 * dropped. So the retry reuses the line this object holds, and MLS is asked once, never twice.
 *
 * What bounds it, with no clock:
 * - at most [MAX_RETRIES] retries of one frame: the next failure gives up, and the caller settles
 *   the frame as failed (a deterministic fault, such as a too large payload, ends there);
 * - at most [CAPACITY] frames held at once: a frame that arrives when the table is full gives up
 *   at once rather than evict another (an evicted line would be decrypted again);
 * - MEMORY ONLY: nothing is written to disk and nothing is logged but a count. A process that dies
 *   loses the line, so the notification is lost and the message stays in its conversation.
 *
 * A given-up or released frame leaves no trace here. Nothing Android may be imported (see
 * [PushRecoveryLadder]); the payload type is the caller's.
 */
class DecryptedRetention<T : Any>(
    private val maxRetries: Int = MAX_RETRIES,
    private val capacity: Int = CAPACITY,
) {
    /** What a failed post comes to. */
    enum class Verdict {
        /** The line is kept: the frame is replayed again, from [take], without a decrypt. */
        RETRY,

        /** Nothing is kept any more: the caller rethrows, and the frame settles as failed. */
        GIVE_UP,
    }

    private class Held<T>(val line: T, var failures: Int)

    private val held = LinkedHashMap<String, Held<T>>()

    /** The line kept for [key] - decrypt nothing when it is there - or null. */
    @Synchronized
    fun take(key: String): T? = held[key]?.line

    /**
     * Records that posting [line] for [key] failed with a system-server fault.
     * @return [Verdict.RETRY] while the frame has retries left and the table room, else [Verdict.GIVE_UP]
     * (and the line is dropped).
     */
    @Synchronized
    fun failed(key: String, line: T): Verdict {
        if (key.isEmpty()) return Verdict.GIVE_UP
        val entry = held[key]
        if (entry == null && held.size >= capacity) return Verdict.GIVE_UP
        val failures = (entry?.failures ?: 0) + 1
        if (failures > maxRetries) {
            held.remove(key)
            return Verdict.GIVE_UP
        }
        held[key] = Held(entry?.line ?: line, failures)
        return Verdict.RETRY
    }

    /** Forgets [key]: the frame is posted, settled, or no longer owed. */
    @Synchronized
    fun release(key: String) {
        held.remove(key)
    }

    /** How many lines are held now (a log count, never a content). */
    @Synchronized
    fun size(): Int = held.size

    companion object {
        /** Retries of one frame's post after the first failure: 3, then it settles as failed. */
        const val MAX_RETRIES = 3

        /** Frames held at once. A burst of larger size is a system that is not answering at all. */
        const val CAPACITY = 16
    }
}
