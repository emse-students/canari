package fr.emse.canari.push

import java.security.SecureRandom

/**
 * THE ONE LOCK OF THE HELD-FRAME STORE (2026-12-03). Every read-modify-write of the store, the enqueue
 * that follows a hold, the takeover, AND every post or withdrawal of the "could not be loaded" line
 * ([WakeLineShade]) take it - so a replay that decides to withdraw the line and a failure that posts a
 * new one cannot interleave. Here, in the pure package, so the JVM suite races the real lock.
 */
object HeldStore {
    val LOCK = Any()
}

/**
 * THE "COULD NOT BE LOADED" LINE, POSTED AND WITHDRAWN UNDER [HeldStore.LOCK] (2026-12-03).
 *
 * Every failed wake posts under ONE notification id, so which wake a line stands for is read from an
 * identity the line CARRIES - a random 64-bit id in its extras, never its `when` (two failures in the
 * same millisecond had the same one) - and the decision to withdraw it is taken and applied in one
 * step under the lock every post takes too. Without that, a failure never held could post its line
 * between the replay reading the shade and cancelling it, and the cancel would take down a line that
 * is still true.
 *
 * @param shade the notification shade, as three calls - Android's half lives in the service
 */
class WakeLineShade(private val shade: Shade) {

    /** What this needs of the shade. */
    interface Shade {
        /** Posts the line carrying [lineId], replacing the one shown. */
        fun post(lineId: Long)

        /** The identity carried by the line shown now, null when none is shown. */
        fun shownLineId(): Long?

        /** Removes the line. */
        fun cancel()
    }

    private val ids = SecureRandom()

    /** Posts a line no wake is held for (a failure the network did not cause), under the lock. */
    fun post(): Long = synchronized(HeldStore.LOCK) { ids.nextLong().also { shade.post(it) } }

    /**
     * Posts a line (when [drawn]) and runs [hold] with its identity - null for a silent wake - in ONE
     * step under the lock: the line and the wake it stands for appear together.
     */
    fun <T> postAndHold(drawn: Boolean, hold: (Long?) -> T): T = synchronized(HeldStore.LOCK) {
        val lineId = if (drawn) ids.nextLong().also { shade.post(it) } else null
        hold(lineId)
    }

    /**
     * Withdraws the line when [HeldFrames.withdrawsWakeLine] says so, reading [held] (the store before
     * [settled] leaves it) and the shade in the same locked step that cancels. True when withdrawn.
     */
    fun withdrawIf(replay: HeldFrames.Replay, held: () -> List<HeldFrame>, settled: HeldFrame): Boolean =
        synchronized(HeldStore.LOCK) {
            val withdraws = HeldFrames.withdrawsWakeLine(replay, held(), settled, shade.shownLineId())
            if (withdraws) shade.cancel()
            withdraws
        }
}
