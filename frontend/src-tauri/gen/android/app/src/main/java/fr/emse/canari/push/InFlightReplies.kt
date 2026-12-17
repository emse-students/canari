package fr.emse.canari.push

/**
 * WHAT A FRESH PROCESS DOES WITH A NATIVE QUICK REPLY WHOSE HANDLER DIED BEFORE ITS DECISION.
 *
 * Android consumes the `RemoteInput` the moment the action fires and draws an indeterminate spinner
 * on the banner, which only a re-post (pending) or a cancel (delivered) ends. A live handler always
 * ends in one or the other; a process killed between the enqueue and that decision ends neither, and
 * the banner keeps its spinner with its Reply and Mark-read actions gone. A fresh process cannot
 * learn from memory which banner is mid-reply, so the handler RECORDS each reply before it enqueues
 * it and clears the record after its decision ([InFlightReplyStore]); a record found at the start of
 * a process belongs to a dead handler and is decided here, from durable state, never from a clock.
 *
 * The decision: the reply is listed in the delivered log (`outbox_sent.ndjson`) - the banner is
 * answered; anything else - still queued, adopted by the app's outbox, or a log that cannot be
 * read - the banner is re-posted as pending, which ends the spinner and is true of every one of those.
 *
 * Pure Kotlin, no Android import, so `android-tests` compiles it as it is.
 */
object InFlightReplies {
    /** One reply a handler recorded before its enqueue: what the banner is redrawn from. */
    data class Entry(
        val replyId: String,
        val groupId: String,
        val text: String,
        val repliedAt: Long,
        val notifiedAt: Long,
        val notifiedServerAt: Long,
        /** The account that typed it: a record never outlives it (its text must not reach the next). */
        val accountId: String,
        /** The identity of the PROCESS whose handler wrote it ([InFlightReplyStore.PROCESS_ID]). */
        val ownerProcess: String,
    )

    /** Who is signed in, as far as `push_context.json` could be read. */
    sealed interface SignedIn {
        data class Account(val id: String) : SignedIn
        object Nobody : SignedIn
        object Unknown : SignedIn
    }

    /** What a start-of-process sweep does with the records it found. */
    data class Plan(val decide: List<Entry>, val drop: List<Entry>)

    /**
     * Splits [records] for the sweep of process [thisProcess] whose signed-in account is
     * [signedInAccount] (null: nobody). A record written by THIS process belongs to a LIVE handler
     * (the process a reply starts runs its handler and its sweep side by side) and is never touched:
     * impossible by construction, not by timing. A record of another process is a dead handler's:
     * decided when it is the signed-in account's, dropped (its text never re-posted) when it is not.
     */
    fun plan(records: List<Entry>, thisProcess: String, signedIn: SignedIn): Plan {
        // An account that could not be READ proves nothing: every record is kept for the next start,
        // never dropped on a guess (the banner repair would be lost).
        if (signedIn is SignedIn.Unknown) return Plan(emptyList(), emptyList())
        val signedInAccount = (signedIn as? SignedIn.Account)?.id
        val dead = records.filter { it.ownerProcess != thisProcess }
        return Plan(
            decide = dead.filter { it.accountId == signedInAccount },
            drop = dead.filter { it.accountId != signedInAccount },
        )
    }

    /** What the next process draws for a record. */
    sealed interface Decision {
        /** Delivered while the handler was gone: the banner is answered, [receivedAt] 0 when unknown. */
        data class Answered(val receivedAt: Long) : Decision

        /** Not seen delivered: the banner is re-posted as pending. */
        object RepostPending : Decision
    }

    /**
     * Decides [entry] from the delivered log: [delivered] maps a delivered reply id to the server's
     * receive time (0 when unknown), or is null when the log could not be read.
     */
    fun decide(entry: Entry, delivered: Map<String, Long>?): Decision {
        val receivedAt = delivered?.get(entry.replyId) ?: return Decision.RepostPending
        return Decision.Answered(receivedAt)
    }

    /**
     * Parses the delivered log: one line per reply, `id` or `id<TAB>receivedAt`
     * (`appendOutboxSent`'s two shapes). A blank line is skipped; an unreadable receive time is 0.
     */
    fun parseDelivered(text: String): Map<String, Long> =
        text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.associate { line ->
            val parts = line.split('\t')
            parts[0].trim() to (parts.getOrNull(1)?.trim()?.toLongOrNull() ?: 0L)
        }
}
