package fr.emse.canari

import android.content.Context
import android.util.Log
import fr.emse.canari.push.ConversationRef
import fr.emse.canari.push.InFlightReplies
import fr.emse.canari.push.InFlightSweep
import java.util.UUID

/**
 * THE DURABLE RECORD OF THE NATIVE QUICK REPLIES WHOSE DECISION IS STILL TO COME
 * ([InFlightReplies]): written before the reply is queued, cleared after the handler's decision. A
 * record left in it at the start of a process is a handler that died mid-reply
 * ([sweepAtStart] ends its banner's spinner). Distinct from [HandedQuickReplyStore], which records the
 * replies handed to the PAGE and is settled by it.
 *
 * The sequence itself (record, clear, sweep) is [InFlightSweep], pure and driven by a JVM test; this
 * object is its `SharedPreferences` and notification wiring.
 */
internal object InFlightReplyStore {
    private const val TAG = "InFlightReplies"
    private const val PREFS = "canari_in_flight_quick_replies"

    /** This process's identity, written into every record its handlers make: a sweep never takes them. */
    val PROCESS_ID: String = UUID.randomUUID().toString()

    /** Records [entry]; false when the write failed (said) - the handler then still decides, as before. */
    fun record(context: Context, entry: InFlightReplies.Entry): Boolean =
        InFlightSweep.record(records(context), entry, LOGGER)

    /** The handler's record-before, clear-after sequence around [body] ([InFlightSweep.around]). */
    internal inline fun <T> around(context: Context, entry: InFlightReplies.Entry, body: (recorded: Boolean) -> T): T =
        InFlightSweep.around(records(context), entry, LOGGER, body)

    /**
     * THE APP'S OUTBOX TOOK [replyId] OVER: the record goes and [clearLine] removes the pending line
     * its re-post left ([InFlightSweep.adopted]). Called by the page, through
     * `CanariFirebaseMessagingService.quickReplyTakenByApp`.
     */
    fun adopted(context: Context, replyId: String, clearLine: () -> Unit): Boolean =
        InFlightSweep.adopted(records(context), replyId, LOGGER, clearLine)

    /** The handler's pending re-post, then the check that the page did not take the reply meanwhile ([InFlightSweep.repostThenCheck]). */
    internal fun <T> repostThenCheck(context: Context, replyId: String, recorded: Boolean, repost: () -> T, clearLine: () -> Unit): T =
        InFlightSweep.repostThenCheck(records(context), replyId, recorded, LOGGER, repost, clearLine)

    /** Clears the record of [replyId]: the handler decided. */
    fun clear(context: Context, replyId: String) = InFlightSweep.clear(records(context), replyId, LOGGER)

    /** Removes every record: the account signed out or was deleted, and its reply text goes with it. */
    fun clearAll(context: Context) {
        if (!prefs(context).edit().clear().commit()) {
            Log.e(TAG, "clearAll: the in-flight records were NOT removed at sign-out - the next start drops them by account")
        } else {
            Log.d(TAG, "clearAll: in-flight quick reply records removed - the account signed out")
        }
    }

    /**
     * At the start of a process, takes the records of ANOTHER process (a dead handler's, see
     * [InFlightReplies.plan]) and decides each from the delivered log and draws it; the records of
     * another account are dropped unread. Records of THIS process are a live handler's and stay.
     * Off the main thread (the caller's), best effort per record - one that throws is logged and kept.
     */
    fun sweepAtStart(context: Context) {
        InFlightSweep.sweep(
            records(context), PROCESS_ID, MlsContextLoader.readSignedIn(context),
            readDelivered = { CanariFirebaseMessagingService.readDeliveredReplies(context) },
            banner = object : InFlightSweep.Banner {
                override fun answered(entry: InFlightReplies.Entry, receivedAt: Long) {
                    Log.d(TAG, "answered: group=${ConversationRef.of(entry.groupId)}")
                    CanariFirebaseMessagingService.answerReplyNotification(
                        context, entry.groupId, entry.replyId, entry.text, entry.repliedAt,
                        receivedAt, entry.notifiedAt, entry.notifiedServerAt,
                    )
                }

                override fun repostPending(entry: InFlightReplies.Entry): Long? {
                    Log.d(TAG, "repostPending: group=${ConversationRef.of(entry.groupId)}")
                    return CanariFirebaseMessagingService.repostReplyPending(
                        context, entry.groupId, entry.replyId, entry.text, entry.notifiedAt, entry.notifiedServerAt,
                    )
                }
            },
            log = LOGGER,
        )
    }

    internal val LOGGER = object : InFlightSweep.Logger {
        override fun d(msg: String) { Log.d(TAG, msg) } // log-safe: relays a line built by the pure InFlightSweep from a reply id prefix, a count, a ConversationRef and a throwable site, never the reply text
        override fun i(msg: String) { Log.i(TAG, msg) } // log-safe: relays a line built by the pure InFlightSweep from a reply id prefix, a count, a ConversationRef and a throwable site, never the reply text
        override fun w(msg: String) { Log.w(TAG, msg) } // log-safe: relays a line built by the pure InFlightSweep from a reply id prefix, a count, a ConversationRef and a throwable site, never the reply text
        override fun e(msg: String) { Log.e(TAG, msg) } // log-safe: relays a line built by the pure InFlightSweep from a reply id prefix, a count, a ConversationRef and a throwable site, never the reply text
    }

    internal fun records(context: Context) = object : InFlightSweep.Records {
        override fun all(): Map<String, String> =
            prefs(context).all.mapNotNull { (id, v) -> (v as? String)?.let { id to it } }.toMap()

        override fun put(replyId: String, json: String) = prefs(context).edit().putString(replyId, json).commit()

        override fun remove(replyId: String) = prefs(context).edit().remove(replyId).commit()
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
