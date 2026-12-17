package fr.emse.canari

import android.content.Context
import android.util.Log
import fr.emse.canari.push.ConversationRef
import fr.emse.canari.push.InFlightReplies
import fr.emse.canari.push.throwableSite
import org.json.JSONObject
import java.util.UUID

/**
 * THE DURABLE RECORD OF THE NATIVE QUICK REPLIES WHOSE DECISION IS STILL TO COME
 * ([InFlightReplies]): written before the reply is queued, cleared after the handler's decision. A
 * record left in it at the start of a process is a handler that died mid-reply
 * ([sweepAtStart] ends its banner's spinner). Distinct from [HandedQuickReplyStore], which records the
 * replies handed to the PAGE and is settled by it.
 */
internal object InFlightReplyStore {
    private const val TAG = "InFlightReplies"
    private const val PREFS = "canari_in_flight_quick_replies"

    /** This process's identity, written into every record its handlers make: a sweep never takes them. */
    val PROCESS_ID: String = UUID.randomUUID().toString()

    /** Records [entry]; false when the write failed (said) - the handler then still decides, as before. */
    fun record(context: Context, entry: InFlightReplies.Entry): Boolean {
        val json = JSONObject()
            .put("groupId", entry.groupId)
            .put("accountId", entry.accountId)
            .put("ownerProcess", entry.ownerProcess)
            .put("text", entry.text)
            .put("repliedAt", entry.repliedAt)
            .put("notifiedAt", entry.notifiedAt)
            .put("notifiedServerAt", entry.notifiedServerAt)
            .toString()
        val written = prefs(context).edit().putString(entry.replyId, json).commit()
        if (!written) Log.e(TAG, "record: reply id=${entry.replyId.take(8)} NOT recorded - a process killed before its decision would leave its banner spinning")
        return written
    }

    /** Clears the record of [replyId]: the handler decided. */
    fun clear(context: Context, replyId: String) {
        if (!prefs(context).edit().remove(replyId).commit()) {
            Log.e(TAG, "clear: reply id=${replyId.take(8)} NOT cleared - the next start decides its banner again")
        }
    }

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
        val all = prefs(context).all.mapNotNull { (id, value) -> (value as? String)?.let { parse(id, it) } }
        val plan = InFlightReplies.plan(all, PROCESS_ID, MlsContextLoader.readSignedIn(context))
        if (plan.decide.isEmpty() && plan.drop.isEmpty() && all.isNotEmpty() && all.any { it.ownerProcess != PROCESS_ID }) {
            Log.w(TAG, "sweepAtStart: the signed-in account could not be read - the records are kept for the next start")
        }
        for (entry in plan.drop) {
            Log.w(TAG, "sweepAtStart: reply id=${entry.replyId.take(8)} belongs to an account no longer signed in - dropped, never re-posted")
            clear(context, entry.replyId)
        }
        if (plan.decide.isEmpty()) {
            Log.d(TAG, "sweepAtStart: no quick reply was left by a dead handler")
            return
        }
        val delivered = CanariFirebaseMessagingService.readDeliveredReplies(context)
        if (delivered == null) Log.w(TAG, "sweepAtStart: the delivered log could not be read - every banner is re-posted as pending")
        Log.i(TAG, "sweepAtStart: ${plan.decide.size} quick reply(ies) whose handler died before its decision") // log-safe: a count
        for (entry in plan.decide) {
            try {
                when (val decision = InFlightReplies.decide(entry, delivered)) {
                    is InFlightReplies.Decision.Answered -> {
                        Log.i(TAG, "sweepAtStart: reply id=${entry.replyId.take(8)} was delivered - its banner is answered group=${ConversationRef.of(entry.groupId)}")
                        CanariFirebaseMessagingService.answerReplyNotification(
                            context, entry.groupId, entry.replyId, entry.text, entry.repliedAt,
                            decision.receivedAt, entry.notifiedAt, entry.notifiedServerAt,
                        )
                    }
                    InFlightReplies.Decision.RepostPending -> {
                        Log.w(TAG, "sweepAtStart: reply id=${entry.replyId.take(8)} not seen delivered - its banner is re-posted as pending group=${ConversationRef.of(entry.groupId)}")
                        CanariFirebaseMessagingService.repostReplyPending(
                            context, entry.groupId, entry.replyId, entry.text, entry.notifiedAt, entry.notifiedServerAt,
                        )?.let { late ->
                            CanariFirebaseMessagingService.answerReplyNotification(
                                context, entry.groupId, entry.replyId, entry.text, entry.repliedAt,
                                late, entry.notifiedAt, entry.notifiedServerAt,
                            )
                        }
                    }
                }
                clear(context, entry.replyId)
            } catch (e: Exception) {
                Log.e(TAG, "sweepAtStart: reply id=${entry.replyId.take(8)} not decided, kept for the next start: ${throwableSite(e)}")
            }
        }
    }

    private fun parse(replyId: String, json: String): InFlightReplies.Entry? = try {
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
        Log.e(TAG, "parse: the record of reply id=${replyId.take(8)} is unreadable - skipped: ${e.javaClass.simpleName}")
        null
    }

    private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}
