package fr.emse.canari.push

import org.json.JSONObject

/**
 * THE STORE AND THE SWEEP OF THE IN-FLIGHT QUICK REPLIES, with nothing from Android: the part of
 * `InFlightReplyStore` a JVM test can drive end to end ([InFlightReplies] is the decision, this is
 * the sequence around it). The device's store is a `SharedPreferences` file behind [Records]; a test
 * backs it with a map. A process that dies between the handler's `record` and its `clear` is then a
 * test that simply never calls `clear`, and the next process is a `sweep` with another process id -
 * a deterministic seam where the bench cannot kill a running handler (no clock, no timer).
 *
 * Pure Kotlin: `android-tests` compiles it as it is.
 */
object InFlightSweep {
    /** The durable key/value file the records live in (one JSON string per reply id). */
    interface Records {
        fun all(): Map<String, String>

        /** False when the write failed. */
        fun put(replyId: String, json: String): Boolean

        /** False when the removal failed. */
        fun remove(replyId: String): Boolean
    }

    /** What the sweep draws: the two outcomes of [InFlightReplies.Decision]. */
    interface Banner {
        fun answered(entry: InFlightReplies.Entry, receivedAt: Long)

        /** Re-posts the banner as pending; the receive time when a drain delivered it meanwhile, else null. */
        fun repostPending(entry: InFlightReplies.Entry): Long?
    }

    /** Where the decisions are said (`android.util.Log` on the device). */
    interface Logger {
        fun d(msg: String)
        fun i(msg: String)
        fun w(msg: String)
        fun e(msg: String)
    }

    fun encode(entry: InFlightReplies.Entry): String = JSONObject()
        .put("groupId", entry.groupId)
        .put("accountId", entry.accountId)
        .put("ownerProcess", entry.ownerProcess)
        .put("text", entry.text)
        .put("repliedAt", entry.repliedAt)
        .put("notifiedAt", entry.notifiedAt)
        .put("notifiedServerAt", entry.notifiedServerAt)
        .toString()

    /** The record of [replyId], or null (said) when it is unreadable. */
    fun decode(replyId: String, json: String, log: Logger): InFlightReplies.Entry? = try {
        val o = JSONObject(json)
        InFlightReplies.Entry(
            replyId = replyId,
            groupId = o.getString("groupId"),
            text = o.optString("text"),
            repliedAt = o.optLong("repliedAt"),
            notifiedAt = o.optLong("notifiedAt"),
            notifiedServerAt = o.optLong("notifiedServerAt"),
            accountId = o.optString("accountId"),
            ownerProcess = o.optString("ownerProcess"),
        )
    } catch (e: Exception) {
        log.e("parse: the record of reply id=${replyId.take(8)} is unreadable - skipped: ${e.javaClass.simpleName}")
        null
    }

    /** Records [entry]; false when the write failed (said) - the handler then still decides, as before. */
    fun record(records: Records, entry: InFlightReplies.Entry, log: Logger): Boolean {
        val written = records.put(entry.replyId, encode(entry))
        if (!written) log.e("record: reply id=${entry.replyId.take(8)} NOT recorded - a process killed before its decision would leave its banner spinning")
        return written
    }

    /** Clears the record of [replyId]: the handler decided. */
    fun clear(records: Records, replyId: String, log: Logger) {
        if (!records.remove(replyId)) {
            log.e("clear: reply id=${replyId.take(8)} NOT cleared - the next start decides its banner again")
        }
    }

    /**
     * THE HANDLER'S OWN SEQUENCE: records [entry] BEFORE [body] (which queues and decides the reply),
     * and clears it AFTER, however [body] ends - a return or a throw. Only a process death skips the
     * clear, which is what the next [sweep] repairs. `CanariNotificationActionReceiver` runs its whole
     * send-and-decide inside this, so the order is tested here, on the code it ships.
     */
    inline fun <T> around(records: Records, entry: InFlightReplies.Entry, log: Logger, body: () -> T): T {
        record(records, entry, log)
        try {
            return body()
        } finally {
            clear(records, entry.replyId, log)
        }
    }

    /**
     * The start-of-process sweep: decides the records of a DEAD handler ([thisProcess] is never
     * touched), drops the records of another account unread and never re-posts them, keeps every
     * record when the account could not be read. [readDelivered] is read only when something is to
     * be decided. Best effort per record: one that throws is logged and kept for the next start.
     */
    fun sweep(
        records: Records,
        thisProcess: String,
        signedIn: InFlightReplies.SignedIn,
        readDelivered: () -> Map<String, Long>?,
        banner: Banner,
        log: Logger,
    ) {
        val all = records.all().mapNotNull { (id, value) -> decode(id, value, log) }
        log.d("sweep: ${all.size} record(s), signed in: ${signedIn.javaClass.simpleName}")
        val plan = InFlightReplies.plan(all, thisProcess, signedIn)
        if (plan.decide.isEmpty() && plan.drop.isEmpty() && all.isNotEmpty() && all.any { it.ownerProcess != thisProcess }) {
            log.w("sweepAtStart: the signed-in account could not be read - the records are kept for the next start")
        }
        for (entry in plan.drop) {
            log.w("sweepAtStart: reply id=${entry.replyId.take(8)} belongs to an account no longer signed in - dropped, never re-posted group=${ConversationRef.of(entry.groupId)}")
            clear(records, entry.replyId, log)
        }
        if (plan.decide.isEmpty()) {
            log.d("sweepAtStart: no quick reply was left by a dead handler")
            return
        }
        val delivered = readDelivered()
        if (delivered == null) log.w("sweepAtStart: the delivered log could not be read - every banner is re-posted as pending")
        log.i("sweepAtStart: ${plan.decide.size} quick reply(ies) whose handler died before its decision")
        for (entry in plan.decide) {
            try {
                when (val decision = InFlightReplies.decide(entry, delivered)) {
                    is InFlightReplies.Decision.Answered -> {
                        log.i("sweepAtStart: reply id=${entry.replyId.take(8)} was delivered - its banner is answered group=${ConversationRef.of(entry.groupId)}")
                        banner.answered(entry, decision.receivedAt)
                    }
                    InFlightReplies.Decision.RepostPending -> {
                        log.w("sweepAtStart: reply id=${entry.replyId.take(8)} not seen delivered - its banner is re-posted as pending group=${ConversationRef.of(entry.groupId)}")
                        banner.repostPending(entry)?.let { late -> banner.answered(entry, late) }
                    }
                }
                clear(records, entry.replyId, log)
            } catch (e: Exception) {
                log.e("sweepAtStart: reply id=${entry.replyId.take(8)} not decided, kept for the next start group=${ConversationRef.of(entry.groupId)}: ${throwableSite(e)}")
            }
        }
    }
}
