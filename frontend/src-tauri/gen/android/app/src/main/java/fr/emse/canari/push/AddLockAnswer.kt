package fr.emse.canari.push

/**
 * WHAT THE ADD-LOCK REQUEST ANSWERED, CLASSIFIED WHERE IT IS MADE (the background Welcome answer).
 *
 * `acquireAddLock` used to return `null` for everything: the lock held by the foreground, an HTTP
 * refusal, and a phone that could not resolve the server's name. The caller logged all three as
 * `Redis lock not acquired` and retried each three times, so a DNS failure was reported as a lock
 * contention and cost three pointless attempts on a link that cannot answer. A lock held is an
 * ANSWER the next attempt may change; an unreachable server is no answer at all. Some of those
 * failures are transient (a timeout, a reset), but one attempt is kept on purpose: a background
 * answer that finds no lock leaves the Welcome to the foreground path, which takes over, so
 * retrying on a clock here would only spend load on a link that just failed.
 *
 * Compiled by the JVM test project too, so nothing here may import Android - see [PushRecoveryLadder].
 */
sealed interface AddLockAnswer {
    /** The server granted the lock; [token] names this acquisition (null from a server that predates it). */
    data class Acquired(val token: String?) : AddLockAnswer

    /** The server answered 201 and said the lock is held by another holder. The only case worth another attempt. */
    data object Held : AddLockAnswer

    /** The server answered with another HTTP status: an answer about the request, repeating it repeats it. */
    data class Answered(val httpCode: Int) : AddLockAnswer

    /** The server could not be reached (DNS, connect, TLS, timeout). Nothing is known about the lock. */
    data class Unreachable(val cause: String) : AddLockAnswer

    /** The server was reached and its body could not be read. */
    data class Unreadable(val cause: String) : AddLockAnswer

    /** Whether another attempt can change this answer: only a held lock is a state that passes. */
    val retryable: Boolean get() = this is Held

    companion object {
        /** The answer of a request that completed: [acquired]/[token] are read from a 201 body only. */
        fun ofResponse(httpCode: Int, acquired: Boolean, token: String?): AddLockAnswer = when {
            httpCode != 201 -> Answered(httpCode)
            acquired -> Acquired(token?.takeIf { it.isNotEmpty() && it != "null" })
            else -> Held
        }

        /** The classification of a throw, made ONCE, here, through [ServerFetch.ofThrowable]. */
        fun ofThrowable(e: Throwable): AddLockAnswer = when (val f = ServerFetch.ofThrowable(e)) {
            is ServerFetch.Unreachable -> Unreachable(f.cause)
            is ServerFetch.Unreadable -> Unreadable(f.cause)
            else -> Unreadable(e.javaClass.simpleName)
        }
    }
}
