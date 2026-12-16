package fr.emse.canari

import android.content.Context
import fr.emse.canari.FcmLog as Log
import fr.emse.canari.push.WakeReport
import java.util.UUID

/**
 * THE DURABLE HOME OF [WakeReport]'s counts: a SharedPreferences file under one lock, written
 * synchronously (`commit`) so a process killed after a wake still owes its count. Counts only; never
 * an id. Every method is called from FCM, fetch or pass threads, never the main thread's critical path.
 *
 * A request CLAIMS what is owed ([claim]) into an in-flight slot, so two concurrent fetches never
 * send the same count; [finish] drops the slot on a 200 and restores it otherwise. A slot a dead
 * process left in flight is folded back at the next claim.
 */
object WakeReportStore {
    private const val TAG = "CanariWakeReport"
    private const val PREFS = "canari_wake_report"
    private const val KEY = "counts"
    private const val KEY_SLOTS = "slots"
    private val LOCK = Any()

    /** The requests of THIS process still in flight: a slot outside it is an orphan. */
    private val LIVE = HashSet<String>()

    /** What one request carries: its [requestId] and the [header] value of its counts. */
    class Claimed(val requestId: String, val header: String)

    private fun load(context: Context): WakeReport.Ledger {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return WakeReport.Ledger(
            WakeReport.decode(prefs.getString(KEY, null)),
            WakeReport.decodeSlots(prefs.getString(KEY_SLOTS, null)),
        )
    }

    private fun save(context: Context, ledger: WakeReport.Ledger): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putString(KEY, WakeReport.encode(ledger.owed))
            .putString(KEY_SLOTS, WakeReport.encodeSlots(ledger.slots))
            .commit()

    /** A count the bound cut is said, per token: it is a wake the report no longer carries. */
    private fun warnDropped(where: String, dropped: Map<String, Int>) {
        for ((kind, count) in dropped) {
            Log.w(TAG, "$where: the bound cut $count of the $kind count - those wakes are not reported")
        }
    }

    /** Counts one [event] for the next report. A store that cannot be written is said, never fatal. */
    fun bump(context: Context, event: WakeReport.Event) {
        synchronized(LOCK) {
            val ledger = load(context)
            val ok = save(context, ledger.copy(owed = WakeReport.bump(ledger.owed, event)))
            val kind = event.token
            if (!ok) Log.e(TAG, "bump: the count of $kind could not be written - one wake is missing from the next report")
        }
    }

    /**
     * Claims everything owed for ONE request; null when nothing is owed. Orphan slots of a dead
     * process are folded in first. If the claim cannot be written the counts stay owed (null).
     */
    fun claim(context: Context): Claimed? = synchronized(LOCK) {
        val id = UUID.randomUUID().toString()
        val taken = WakeReport.claim(load(context), id, LIVE)
        warnDropped("claim", taken.dropped)
        if (taken.counts.isEmpty()) return@synchronized null
        if (!save(context, taken.ledger)) {
            Log.e(TAG, "claim: the in-flight slot could not be written - the counts stay owed, this request carries none")
            return@synchronized null
        }
        LIVE.add(id)
        val header = WakeReport.encode(taken.counts) ?: return@synchronized null
        Log.d(TAG, "claim: ${taken.counts.size} kinds ride one request")
        Claimed(id, header)
    }

    /** The request [requestId] ended: its counts are reported when [answered] (a 200), owed again otherwise. */
    fun finish(context: Context, requestId: String, answered: Boolean) {
        synchronized(LOCK) {
            LIVE.remove(requestId)
            val ledger = load(context)
            val next = if (answered) {
                WakeReport.drop(ledger, requestId)
            } else {
                val restored = WakeReport.restore(ledger, requestId)
                warnDropped("finish", restored.dropped)
                restored.ledger
            }
            if (!save(context, next)) {
                Log.e(TAG, "finish: the report could not be written - an orphan slot is folded back at the next claim")
            } else {
                Log.d(TAG, "finish: the counts were ${if (answered) "reported" else "restored"}")
            }
        }
    }
}
