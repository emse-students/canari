package fr.emse.canari.push

/**
 * WHAT A NATIVE PUSH ENTRY POINT ANSWERED, when it used to answer a bare boolean.
 *
 * The key-group join's settle and finish, the pending-DB sweep, the outbox mirror's write, append
 * and fold, and the push-log append each answered `true` or `false`, so the caller could only log
 * "failed" and the Rust line that said why is lost in a killed app. Each now answers ONE TOKEN,
 * classified where it is thrown (`mobile/native_answer.rs`): `ok`, `declined:<cause>` (a refusal
 * that is a fact and not a fault - the slot is no longer the account's - never logged as an error)
 * or `failed:<cause>`.
 *
 * THE CONTRACT IS CLOSED AND SHARED: `libs/contracts/native-push-answer.cases.json`, read by the
 * Rust and the Kotlin tests. Each entry point has its own cause sets ([ENTRIES]); a token outside
 * them - from a newer build, a null, a cause of another kind or entry - is [Outcome.Unreadable],
 * which the caller says at ERROR with the raw text and never guesses at.
 *
 * Compiled by the JVM test project too, so nothing here may import Android - see
 * [PushRecoveryLadder] for why that is the guard and not a style rule.
 */
object NativePushAnswer {

    /** The closed cause sets of one entry point. */
    data class Causes(val failed: Set<String>, val declined: Set<String> = emptySet())

    const val SETTLE = "nativeKeyGroupJoinSettle"
    const val FINISH = "nativeFinishKeyGroupJoin"
    const val SWEEP = "nativeProcessBackgroundTasks"
    const val MIRROR_WRITE = "nativeWriteOutboxMirror"
    const val JOURNAL_APPEND = "nativeAppendOutboxJournal"
    const val MIRROR_FOLD = "nativeFoldOutboxMirror"
    const val PUSH_LOG = "nativeAppendPushLog"

    private val IO_OR_JNI = Causes(failed = setOf("io", "jni"))

    /** EVERY entry point and every cause it can write: the closed sets of the contract. */
    val ENTRIES: Map<String, Causes> = mapOf(
        SETTLE to Causes(
            failed = setOf("ledger-unwritable", "ledger-unreadable", "lock-poisoned", "bad-settlement", "jni"),
            declined = setOf("slot-moved"),
        ),
        FINISH to Causes(
            failed = setOf("slot-moved", "staged-unreadable", "write-refused", "lock-poisoned", "jni"),
        ),
        SWEEP to Causes(failed = setOf("runtime", "database", "jni")),
        MIRROR_WRITE to IO_OR_JNI,
        JOURNAL_APPEND to IO_OR_JNI,
        MIRROR_FOLD to IO_OR_JNI,
        PUSH_LOG to IO_OR_JNI,
    )

    /** The classified answer. */
    sealed class Outcome {
        /** The entry point did what it was asked. */
        object Ok : Outcome()

        /** A refusal that is a fact, not a fault ([cause] is one of the entry's declined set). */
        data class Declined(val cause: String) : Outcome()

        /** It did not work; [cause] is one of the entry's failed set. */
        data class Failed(val cause: String) : Outcome()

        /** An answer outside the contract: said at error with [raw], never guessed at. */
        data class Unreadable(val raw: String?) : Outcome()
    }

    /** Reads the token [entry] answered. */
    fun parse(entry: String, token: String?): Outcome {
        val causes = ENTRIES[entry] ?: return Outcome.Unreadable(token)
        if (token == "ok") return Outcome.Ok
        val parts = token?.split(':').orEmpty()
        if (parts.size == 2) {
            if (parts[0] == "declined" && parts[1] in causes.declined) return Outcome.Declined(parts[1])
            if (parts[0] == "failed" && parts[1] in causes.failed) return Outcome.Failed(parts[1])
        }
        return Outcome.Unreadable(token)
    }

    /** Whether [token] is [Outcome.Ok]. */
    fun isOk(entry: String, token: String?): Boolean = parse(entry, token) == Outcome.Ok

    /**
     * What a caller's log line says about [outcome]: the cause of a failure or a decline, the raw
     * text of an unreadable answer, `ok` otherwise.
     */
    fun describe(outcome: Outcome): String = when (outcome) {
        Outcome.Ok -> "ok"
        is Outcome.Declined -> "declined (${outcome.cause})"
        is Outcome.Failed -> "failed (${outcome.cause})"
        is Outcome.Unreadable -> "unreadable answer '${outcome.raw}'"
    }
}
