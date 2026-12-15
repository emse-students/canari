package fr.emse.canari

import android.content.Context
import fr.emse.canari.FcmLog as Log
import fr.emse.canari.push.WakeReport

/**
 * THE DURABLE HOME OF [WakeReport]'s counts: a SharedPreferences file under one lock, written
 * synchronously (`commit`) so a process killed after a wake still owes its count. Counts only; never
 * an id. Every method is called from FCM, fetch or pass threads, never the main thread's critical path.
 */
object WakeReportStore {
    private const val TAG = "CanariWakeReport"
    private const val PREFS = "canari_wake_report"
    private const val KEY = "counts"
    private val LOCK = Any()

    /** Counts one [event] for the next report. A store that cannot be written is said, never fatal. */
    fun bump(context: Context, event: WakeReport.Event) {
        synchronized(LOCK) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val next = WakeReport.bump(WakeReport.decode(prefs.getString(KEY, null)), event)
            val ok = prefs.edit().putString(KEY, WakeReport.encode(next)).commit()
            val kind = event.token
            if (!ok) Log.e(TAG, "bump: the count of $kind could not be written - one wake is missing from the next report")
        }
    }

    /** What is owed now, to be carried by one request ([WakeReport.HEADER]); empty when nothing. */
    fun owed(context: Context): Map<String, Int> = synchronized(LOCK) {
        WakeReport.decode(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null))
    }

    /** The server answered a request that carried [sent]: exactly that is no longer owed. */
    fun settle(context: Context, sent: Map<String, Int>) {
        synchronized(LOCK) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val left = WakeReport.settle(WakeReport.decode(prefs.getString(KEY, null)), sent)
            val ok = prefs.edit().putString(KEY, WakeReport.encode(left)).commit()
            if (!ok) Log.e(TAG, "settle: the report could not be cleared - its counts will be sent again")
            else Log.d(TAG, "settle: reported ${sent.size} kinds, ${left.size} kinds left")
        }
    }
}
