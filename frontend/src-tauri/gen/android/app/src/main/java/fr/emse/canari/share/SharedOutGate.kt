package fr.emse.canari.share

/**
 * Decides, once per process, whether the first `onResume` empties what an earlier process SHARED
 * OUT (`share_out/` and its token, [ShareRules.emptySharedOut]). Kept apart from `IncomingShare` so
 * the JVM suite (`android-tests`) plays the activity's lifecycle against it.
 *
 * A share that may be Canari's own file coming back arrives by `onCreate` (a fresh task) or by
 * `onNewIntent` (a task recreated from recents runs `onCreate` with its OLD intent first), and
 * Android delivers `onNewIntent` before `onResume`. So at the first resume [captureBegan] has been
 * called for every share this process is taking in, and emptying then can never revoke the token
 * of the share being taken back.
 */
class SharedOutGate {
    /** What the first resume does, and every later one. */
    enum class Decision {
        /** Nothing is being taken in: empty what an earlier process shared out. */
        EMPTY,

        /** A capture began in this process: leave it to the intake, which deletes what it takes. */
        KEEP,

        /** Already decided in this process. */
        DONE,
    }

    @Volatile private var captured = false
    private var decided = false

    /** Called on the UI thread when a capture begins, from `onCreate` or `onNewIntent`. */
    fun captureBegan() {
        captured = true
    }

    /** Called from every `onResume`: decides on the first, answers [Decision.DONE] after. */
    @Synchronized
    fun atResume(): Decision {
        if (decided) return Decision.DONE
        decided = true
        return if (captured) Decision.KEEP else Decision.EMPTY
    }
}
