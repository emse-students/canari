package fr.emse.canari.push

/**
 * THE DECISION AFTER A NOTIFICATION POST, ONE COPY FOR THE LIVE PUSH AND THE REPLAY (owner, 2026-12-28).
 *
 * A message is decrypted, then its notification is posted. When the post throws the system server's
 * fault (a `TransactionTooLargeException`, a `DeadObjectException`), MLS has already consumed the
 * frame, so the decrypted line is kept IN MEMORY ONLY ([DecryptedRetention], never on disk) and the
 * post is retried by the replay job for at most [DecryptedRetention.MAX_RETRIES] retries. This object
 * is only the arithmetic of that decision; the caller owns what [Outcome.Retry] and [Outcome.GiveUp]
 * mean for it (the live push holds the frame's CLEARTEXT fields for the replay, the replay returns
 * STATE_BUSY or rethrows). No timer is added: the existing replay job is the retry.
 *
 * Nothing here has a parameter that could persist the line: [post] takes it, [note] never does, and
 * the only side effect owed to the caller is the verdict. A process that dies loses the line, so the
 * notification is lost and the message stays in its conversation. Nothing Android may be imported
 * (see [PushRecoveryLadder]).
 */
object PostRetry {
    /** Log levels the decision speaks at; the caller maps them onto its logger. */
    enum class Level { DEBUG, WARN, ERROR }

    /** What a post comes to. */
    sealed class Outcome {
        /** The post returned [stamp] (0 when nothing was posted, e.g. the app is in front). Line forgotten. */
        data class Posted(val stamp: Long) : Outcome()

        /** The system refused and the line is kept: the caller arranges the next attempt, from memory. */
        object Retry : Outcome()

        /** The retries are spent (or the table is full): the caller rethrows [error]. Line dropped. */
        data class GiveUp(val error: RuntimeException) : Outcome()
    }

    /**
     * Posts [line] through [post] and settles the retention for [key].
     *
     * @param isFault classifies a throw by TYPE, never by message ([isSystemServerFault] in the service)
     * @param note one log line; the caller adds the throw's site, never the content
     * @throws RuntimeException any throw that is not a system-server fault, after the line is forgotten
     */
    fun <T : Any> attempt(
        key: String,
        line: T,
        retention: DecryptedRetention<T>,
        isFault: (Throwable) -> Boolean,
        post: (T) -> Long,
        note: (Level, String) -> Unit,
    ): Outcome {
        note(Level.DEBUG, "attempt: posting (kept=${retention.size()})")
        val stamp = try {
            post(line)
        } catch (e: RuntimeException) {
            if (!isFault(e)) {
                retention.release(key)
                note(Level.ERROR, "attempt: the post threw a defect of ours, not the system's -> line forgotten, rethrown")
                throw e
            }
            return when (retention.failed(key, line)) {
                DecryptedRetention.Verdict.RETRY -> {
                    note(Level.WARN, "attempt: the system refused the post -> line kept in memory, retried (kept=${retention.size()})")
                    Outcome.Retry
                }
                DecryptedRetention.Verdict.GIVE_UP -> {
                    note(Level.ERROR, "attempt: the system refused the post for good -> settled as failed, the message stays in its conversation (kept=${retention.size()})")
                    Outcome.GiveUp(e)
                }
            }
        }
        retention.release(key)
        return Outcome.Posted(stamp)
    }
}
