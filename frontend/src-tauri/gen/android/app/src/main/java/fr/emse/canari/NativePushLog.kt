package fr.emse.canari

import android.util.Log
import fr.emse.canari.push.NativePushAnswer
import fr.emse.canari.push.NativePushLogLine
import java.time.ZoneId

/**
 * Writes the push service's WARN and ERROR lines, and its deliberately recorded INFO lines, where the in-app log can take them (2026-11-04).
 *
 * The file and its bound are Rust's (`commands/native_push_log.rs`), reached through
 * [nativeAppendPushLog] so that one in-process lock orders every append against the page's take
 * (`take_native_push_log`, `nativePushLog.ts`). The line's shape is [NativePushLogLine]'s.
 *
 * NEVER THROWS, AND NEVER LOGS THROUGH [FcmLog]: a failure here is said to logcat directly, once per
 * cause, so a broken writer cannot recurse through the logger it serves.
 */
object NativePushLog {

    private const val TAG = "NativePushLog"

    /**
     * The failures already said, one logcat line per DISTINCT cause (a dead writer costs one line,
     * not one per line, and a second cause after the first is still heard). Bounded: past
     * [MAX_CAUSES_SAID] distinct causes the rest are dropped, since a cause that carries a varying
     * message must not grow this without end.
     */
    private val causesSaid: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    private const val MAX_CAUSES_SAID = 16

    /**
     * Appends one line under `dataDir`; answers a [NativePushAnswer] token, `ok` when written. [info] stores it in the recorded-INFO
     * stream, whose own budget can never evict a WARN or ERROR line. See `lib.rs`.
     */
    private external fun nativeAppendPushLog(dataDir: String, line: String, info: Boolean): String?

    /** Records one service line when its level is one the in-app log carries ([NativePushLogLine.records]). */
    fun record(level: Char, tag: String, message: String, error: Throwable?) {
        if (!NativePushLogLine.records(level)) return
        append(level, tag, message, error)
    }

    /**
     * Records one INFO line, past the level gate, ON PURPOSE: a decision the in-app log must carry
     * though nothing is wrong (`PushShowOutcome`, 2026-11-20). Only [FcmLog.iRecorded] calls it, so
     * an ordinary `Log.i` still stays in logcat, and no WARN is spent on a line that accuses nothing.
     */
    fun recordInfo(tag: String, message: String) = append('I', tag, message, null)

    /**
     * Records one line at `level` (`W`, `E` or a deliberate `I`) and says whether it REACHED the file:
     * a caller that keeps durable state about a line (`reportPreviousProcessExit`) writes it only after.
     */
    fun recordLine(level: Char, tag: String, message: String): Boolean = append(level, tag, message, null)

    private fun append(level: Char, tag: String, message: String, error: Throwable?): Boolean {
        val context = CanariApplication.appContext()
        if (context == null) {
            sayOnce("no application context yet")
            return false
        }
        return try {
            val line = NativePushLogLine.format(System.currentTimeMillis(), level, tag, message, error, ZoneId.systemDefault())
            val answer = NativePushAnswer.parse(
                NativePushAnswer.PUSH_LOG,
                nativeAppendPushLog(MlsContextLoader.tauriDataDir(context).absolutePath, line, level == 'I'),
            )
            val written = answer == NativePushAnswer.Outcome.Ok
            if (!written) sayOnce("the native writer refused a line: ${NativePushAnswer.describe(answer)}") // log-safe: NativePushAnswer.describe names a closed contract cause or an answer token, no content or path
            written
        } catch (e: Throwable) {
            // UnsatisfiedLinkError included: a library without the symbol must not take the push with it.
            sayOnce("${e.javaClass.simpleName}: ${e.message}") // log-safe: the JNI append (a missing symbol) or the line format; neither quotes the line
            false
        }
    }

    private fun sayOnce(why: String) {
        if (causesSaid.size >= MAX_CAUSES_SAID || !causesSaid.add(why)) return
        Log.e(TAG, "the push service's lines are NOT reaching the in-app log: $why")
    }
}

/**
 * `android.util.Log` for the push service, which ALSO hands each WARN and ERROR line to
 * [NativePushLog] - imported as `Log` by `CanariFirebaseMessagingService`, so every one of its call
 * sites reaches the in-app log without being rewritten. Same signatures and return values.
 */
object FcmLog {
    const val DEBUG = Log.DEBUG
    const val INFO = Log.INFO
    const val WARN = Log.WARN
    const val ERROR = Log.ERROR

    fun d(tag: String, msg: String): Int = Log.d(tag, msg)
    fun i(tag: String, msg: String): Int = Log.i(tag, msg)

    /**
     * An INFO line the in-app log ALSO records ([NativePushLog.recordInfo]) - the deliberate path for
     * an outcome a member's export must show although it is not a warning. Use it for one line per
     * decision, never in a loop: the file is bounded at 64 KiB and shared with every WARN.
     */
    fun iRecorded(tag: String, msg: String): Int {
        NativePushLog.recordInfo(tag, msg)
        return Log.i(tag, msg)
    }

    fun w(tag: String, msg: String, tr: Throwable? = null): Int {
        NativePushLog.record('W', tag, msg, tr)
        return if (tr != null) Log.w(tag, msg, tr) else Log.w(tag, msg)
    }

    fun e(tag: String, msg: String, tr: Throwable? = null): Int {
        NativePushLog.record('E', tag, msg, tr)
        return if (tr != null) Log.e(tag, msg, tr) else Log.e(tag, msg)
    }

    fun println(priority: Int, tag: String, msg: String): Int {
        when {
            priority >= Log.ERROR -> NativePushLog.record('E', tag, msg, null)
            priority >= Log.WARN -> NativePushLog.record('W', tag, msg, null)
        }
        return Log.println(priority, tag, msg)
    }
}
