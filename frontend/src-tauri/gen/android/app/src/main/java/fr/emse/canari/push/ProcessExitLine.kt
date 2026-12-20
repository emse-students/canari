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
    data class Exit(val reason: Int, val importance: Int, val status: Int, val atMs: Long, val pid: Int = 0) {
        /**
         * The identity of this record: the instant the system stamped it with, compared for EQUALITY
         * only (2026-12-03). The system never changes a record's timestamp, so the same death read at
         * two starts has the same key.
         */
        val key: String get() = atMs.toString()

        /** The identity the 1.8.4 marker stored (`pid:instant`), read once to seed [seeded]. */
        val legacyKey: String get() = "$pid:$atMs"
    }

    /** One line to write: its level, its text, and the record it reports. */
    data class Report(val level: Char, val line: String, val key: String)

    // ApplicationExitInfo.REASON_* (API 30; checked against android.jar 36: the codes are stable).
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

    /** IMPORTANCE_TOP_SLEEPING: the app was the top one with the screen off - still the user's. */
    private const val IMPORTANCE_TOP_SLEEPING = 325

    /** IMPORTANCE_CANT_SAVE_STATE: a heavy-weight process the system must not kill. */
    private const val IMPORTANCE_CANT_SAVE_STATE = 350

    private val STAMP: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss xxx")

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
        importance == IMPORTANCE_TOP_SLEEPING -> "top-sleeping"
        importance == IMPORTANCE_CANT_SAVE_STATE -> "cant-save-state"
        importance <= 400 -> "cached"
        else -> "gone"
    }

    /** `W` for a death that is a defect, `I` for one that accuses nothing (see the class doc). */
    fun level(exit: Exit): Char = when (exit.reason) {
        CRASH, CRASH_NATIVE, ANR, INITIALIZATION_FAILURE, EXCESSIVE_RESOURCE_USAGE -> 'W'
        LOW_MEMORY, SIGNALED, DEPENDENCY_DIED ->
            if (exit.importance <= IMPORTANCE_PERCEPTIBLE || exit.importance == IMPORTANCE_TOP_SLEEPING) 'W' else 'I'
        else -> 'I'
    }

    /**
     * The deaths not reported yet, OLDEST first. `records` is the system's list, newest first;
     * `reported` is the durable SET of the identities already reported. The test is EQUALITY of an
     * identity, never an ordering of wall-clock times: a clock corrected backwards cannot silence
     * later deaths.
     *
     * A SET, NOT THE NEWEST ONE (2026-12-03). The 1.8.4 marker kept only the newest identity
     * reported, and reported everything in front of it - so once that record was no longer among
     * those read (the caller reads a few records across every process of the package, then keeps the
     * main one's), EVERY record read was new again: an owner's export of 2026-12-02 carried the same
     * `excessive-resource-usage` death at several later starts. A record already in the set is
     * never reported again, wherever it sits in the list.
     */
    fun unreported(records: List<Exit>, reported: Set<String>): List<Exit> =
        records.filter { it.key !in reported }.asReversed()

    /**
     * The set to store once [key] was reported: [key] added, and every identity no longer among
     * [records] forgotten - the system's list only ever loses its OLDEST records, so one that left
     * it cannot be read again, and the set stays as small as what the system keeps.
     */
    fun remember(records: List<Exit>, reported: Set<String>, key: String): Set<String> {
        val read = records.mapTo(HashSet()) { it.key }
        return reported.filterTo(LinkedHashSet()) { it in read } + key
    }

    /**
     * The set to start from. A stored set is it. With none, the 1.8.4 marker ([legacyMarker], the
     * newest identity it reported, as `pid:instant`) says that record and every OLDER one in the list
     * were reported - so the update does not report them all again. With neither, nothing was.
     */
    fun seeded(records: List<Exit>, stored: Set<String>?, legacyMarker: String?): Set<String> {
        if (stored != null) return stored
        val at = records.indexOfFirst { it.legacyKey == legacyMarker }
        if (legacyMarker == null || at < 0) return emptySet()
        return records.drop(at).mapTo(LinkedHashSet()) { it.key }
    }

    /** What to write for a list of records: one [Report] per unreported death, oldest first. */
    fun plan(records: List<Exit>, reported: Set<String>, zone: ZoneId): List<Report> =
        unreported(records, reported).map { Report(level(it), format(it, zone), it.key) }

    /**
     * Whether the process died IN FRONT of the user: a defect of its own (crash, native crash, ANR,
     * initialisation failure, excessive resource usage) whatever it was doing, or any death at the
     * importance of a foreground or visible process. A cached, service, foreground-service or
     * top-sleeping process was NOT on screen when it died, whatever the page's last on-screen marker
     * says: the page is frozen the moment the app leaves, before it can mark the leave (production
     * 2026-12-19: 78 "ended while on screen" lines, every one of them a cached or service death -
     * user-requested, other, low-memory, a self-exit of the activity's destruction - and none a crash).
     * Read by the page through `canariProcessExit`; the verdict is made HERE, once.
     */
    fun diedInFront(exit: Exit): Boolean = when (exit.reason) {
        CRASH, CRASH_NATIVE, ANR, INITIALIZATION_FAILURE, EXCESSIVE_RESOURCE_USAGE -> true
        else -> importanceName(exit.importance).let { it == "foreground" || it == "visible" }
    }

    /** The JSON the page reads: the verdict and the two names that justify it (system constants only). */
    fun verdictJson(exit: Exit): String =
        "{\"inFront\":${diedInFront(exit)},\"reason\":\"${reasonName(exit.reason)}\",\"importance\":\"${importanceName(exit.importance)}\"}"

    /** The line: one sentence, ASCII, the instant in the device's zone. */
    fun format(exit: Exit, zone: ZoneId): String {
        val at = STAMP.format(Instant.ofEpochMilli(exit.atMs).atZone(zone))
        return "[PROCESS_EXIT] the previous process ended at $at: reason=${reasonName(exit.reason)} " +
            "importance=${importanceName(exit.importance)} status=${exit.status}"
    }
}
