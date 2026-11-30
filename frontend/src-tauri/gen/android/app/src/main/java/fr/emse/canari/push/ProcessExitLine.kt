package fr.emse.canari.push

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * THE LINE THE NEXT START WRITES TO SAY HOW THE LAST PROCESS ENDED (2026-11-30, 1.8.4).
 *
 * `[APPLOG] the previous session ended while on screen (killed or crashed)` cannot say which, and a
 * death in FRONT is not an Android background reclaim. Android 11+ keeps the reason of each of an
 * app's last deaths (`ActivityManager.getHistoricalProcessExitReasons`); `CanariApplication` reads
 * the newest one at the next start and hands it here, so the exported log names the cause: an OOM,
 * a native crash, an ANR, a user stop, a low-memory kill.
 *
 * WHAT IT CARRIES: the reason, the importance the process had when it died, the status, and the
 * instant. No description string (the system fills it with free text) and nothing of the app's
 * content - only names of system constants.
 *
 * WHICH LEVEL. A line a member's export shows as a WARNING must be one that accuses something. A
 * crash, an ANR, an initialisation failure or an excessive-resource kill is a defect whatever the
 * process was doing. A kill by the system (low memory, a signal, a dead dependency) is a defect only
 * when the process was one the user could see or hear; a CACHED or background process being
 * reclaimed is the system working as designed and is an INFO. A stop the user, the app or an update
 * asked for accuses nothing.
 *
 * Compiled by the JVM test project too, so nothing here may import Android (see [PushRecoveryLadder]):
 * the constants are `ApplicationExitInfo`'s and `RunningAppProcessInfo`'s, copied by value.
 */
object ProcessExitLine {

    /** What the system recorded of one process death; the fields the line carries. */
    data class Exit(val reason: Int, val importance: Int, val status: Int, val atMs: Long)

    // ApplicationExitInfo.REASON_* (API 30; FREEZER 31; PACKAGE_STATE_CHANGE and PACKAGE_UPDATED 34).
    private const val EXIT_SELF = 1
    private const val SIGNALED = 2
    private const val LOW_MEMORY = 3
    private const val CRASH = 4
    private const val CRASH_NATIVE = 5
    private const val ANR = 6
    private const val INITIALIZATION_FAILURE = 7
    private const val PERMISSION_CHANGE = 8
    private const val EXCESSIVE_RESOURCE_USAGE = 9
    private const val USER_REQUESTED = 10
    private const val USER_STOPPED = 11
    private const val DEPENDENCY_DIED = 12
    private const val OTHER = 13
    private const val FREEZER = 14
    private const val PACKAGE_STATE_CHANGE = 15
    private const val PACKAGE_UPDATED = 16

    /** RunningAppProcessInfo.IMPORTANCE_PERCEPTIBLE: at or below it the user could see or hear the app. */
    private const val IMPORTANCE_PERCEPTIBLE = 230

    private val STAMP: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")

    /** The system's name for a reason code; an unknown code (a newer Android) keeps its number. */
    fun reasonName(reason: Int): String = when (reason) {
        0 -> "unknown"
        EXIT_SELF -> "exit-self"
        SIGNALED -> "signaled"
        LOW_MEMORY -> "low-memory"
        CRASH -> "crash"
        CRASH_NATIVE -> "native-crash"
        ANR -> "anr"
        INITIALIZATION_FAILURE -> "initialization-failure"
        PERMISSION_CHANGE -> "permission-change"
        EXCESSIVE_RESOURCE_USAGE -> "excessive-resource-usage"
        USER_REQUESTED -> "user-requested"
        USER_STOPPED -> "user-stopped"
        DEPENDENCY_DIED -> "dependency-died"
        OTHER -> "other"
        FREEZER -> "freezer"
        PACKAGE_STATE_CHANGE -> "package-state-change"
        PACKAGE_UPDATED -> "package-updated"
        else -> "reason-$reason"
    }

    /** The importance bucket the process was in when it died (`RunningAppProcessInfo.IMPORTANCE_*`). */
    fun importanceName(importance: Int): String = when {
        importance <= 100 -> "foreground"
        importance <= 125 -> "foreground-service"
        importance <= 200 -> "visible"
        importance <= 230 -> "perceptible"
        importance <= 300 -> "service"
        importance <= 400 -> "cached"
        else -> "gone"
    }

    /** `W` for a death that is a defect, `I` for one that accuses nothing (see the class doc). */
    fun level(exit: Exit): Char = when (exit.reason) {
        CRASH, CRASH_NATIVE, ANR, INITIALIZATION_FAILURE, EXCESSIVE_RESOURCE_USAGE -> 'W'
        LOW_MEMORY, SIGNALED, DEPENDENCY_DIED -> if (exit.importance <= IMPORTANCE_PERCEPTIBLE) 'W' else 'I'
        else -> 'I'
    }

    /**
     * True when this death was not reported yet. Idempotence comes from durable state: the instant
     * of the last death reported, kept by the caller - never from a clock or from a count of starts.
     */
    fun isNew(exit: Exit, lastReportedMs: Long): Boolean = exit.atMs > lastReportedMs

    /** The line: one sentence, ASCII, the instant in the device's zone. */
    fun format(exit: Exit, zone: ZoneId): String {
        val at = STAMP.format(Instant.ofEpochMilli(exit.atMs).atZone(zone))
        return "[PROCESS_EXIT] the previous process ended at $at: reason=${reasonName(exit.reason)} " +
            "importance=${importanceName(exit.importance)} status=${exit.status}"
    }
}
