package app.tauri.gallery

/**
 * WHICH PERMISSION IS HELD AS A ONE-TIME GRANT - pure, so a JVM test can pin it
 * (`OneTimeGrantTest`; no Android import allowed in this directory).
 *
 * A microphone or camera permission granted "only this time" is revoked by the system when the app
 * leaves the foreground, and the system ends the process with it; the save dialog is another
 * activity, so it counts as leaving (Mi 9T, 2026-11-30, `am_kill ... one-time permission revoked`).
 * The page asks BEFORE it opens that dialog. The fact is the grant's own `FLAG_PERMISSION_ONE_TIME`
 * bit, never a guess from timing.
 *
 * A flag that could not be read is its own answer ([UNREADABLE]): the page treats it as "no fact"
 * and logs it, so a platform that hides the flag shows up in the logs instead of passing as clean.
 */
object OneTimeGrant {
    /** `PackageManager.FLAG_PERMISSION_ONE_TIME`, restated because this file may not import Android. */
    const val FLAG_PERMISSION_ONE_TIME = 1 shl 16

    const val NOT_GRANTED = "not-granted"
    const val ONE_TIME = "one-time"
    const val WHILE_IN_USE_OR_ALWAYS = "persistent"
    const val UNREADABLE = "unreadable"

    /**
     * The verdict for one permission. [granted] is the OS's answer for the permission right now;
     * [flags] is the permission's flag word, or null when the platform refused to give it.
     */
    fun verdict(granted: Boolean, flags: Int?): String =
        when {
            !granted -> NOT_GRANTED
            flags == null -> UNREADABLE
            flags and FLAG_PERMISSION_ONE_TIME != 0 -> ONE_TIME
            else -> WHILE_IN_USE_OR_ALWAYS
        }

    /** The names (of [verdicts], name -> verdict) whose grant is a one-time one, in name order. */
    fun heldOneTime(verdicts: Map<String, String>): List<String> =
        verdicts.filterValues { it == ONE_TIME }.keys.sorted()

    /** The names whose flag could not be read, in name order. */
    fun unreadable(verdicts: Map<String, String>): List<String> =
        verdicts.filterValues { it == UNREADABLE }.keys.sorted()
}
