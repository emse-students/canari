package fr.emse.canari.push

/**
 * WHICH MESSAGE A BANNER ANNOUNCED: the conversation, the sender, and the message's two instants -
 * the sender's (`sentAt`) and the server's acceptance of it (`serverAt`, the queued row's
 * `createdAt`).
 *
 * Two members of one conversation can write in the SAME millisecond - nothing synchronises their
 * clocks, so it is a coincidence and it does happen. An identity made of the instant alone made the
 * second one "already announced": silent, and its line in the shade taken for the first's. The
 * iOS ledger carries the sender since #3968 (`<conversation>:<sender>:<instant>`); this is the
 * Android half. See `ios-notification-ownership.md`.
 *
 * ONE PREDICATE FOR TWO STORES. The shade's own lines (`MessagingStyle` messages, the identity in
 * their extras) and the persisted set of announced keys both ask [same], so they cannot disagree.
 *
 * A SENDER THE TRIGGER DID NOT KNOW IS NOT A DIFFERENT SENDER. A blind salon push names nobody
 * while the socket frame of the same message may name them: "unknown" matches anyone, so the two
 * triggers still make ONE message, exactly as before this key carried a sender. The price is that
 * a blind line cannot be told from a same-millisecond line of another member, the case that was
 * always accepted.
 *
 * THE SERVER'S INSTANT IS THE IDENTITY OF A LINE THAT COULD NOT BE READ (2026-12-01). A push the
 * phone could not decrypt posts the generic "nouveau message" line with no `sentAt` - the sender's
 * instant is inside the ciphertext - so it used to leave NO key at all, and the app's drain, which
 * reads that very message the next morning, found nothing saying it had been announced and alerted
 * for it a second time. Both triggers know the server's instant without decrypting anything: the
 * push carries its row's `createdAt`, and the drain reads the SAME row (`queuedCreatedAt`). So the
 * sender's instant decides when both sides have it, and the server's when either side lacks it.
 *
 * THE SERVER'S INSTANT IS ONE MILLISECOND WIDE TOO. Two messages the server accepted in the same
 * millisecond, compared on it because one side lacks `sentAt`, are one message for this set - the
 * second's banner is then taken as announced. It needs a blind line (no sender, no `sentAt`) and two
 * rows of one conversation queued in one millisecond; the same trade [sameSender] already makes.
 *
 * Keys of the oldest format (`<conversation>:<instant>`, no sender) never match: they age out of the
 * bounded set. Keys of the 2026-11-25 format (`<conversation>:<sender>:<instant>`) still read, as
 * an identity with no server instant.
 *
 * Compiled by the JVM test project too, so nothing here may import Android - see
 * [PushRecoveryLadder] for why that is the guard.
 */
object AlertedMessage {

    /** The marker of the current key format, which cannot be mistaken for a conversation id. */
    private const val V2 = "2|"

    /**
     * One message as a trigger knows it. [sender] empty when the trigger had none; an instant 0
     * when the trigger did not know it. [queuedId] is the server's queue row id, the one fact a
     * content-free wake push carries ([noticedByWake]); empty when the trigger had none. It is NOT
     * part of [same]: the instants decide that, as before.
     */
    data class Identity(val sender: String, val sentAt: Long, val serverAt: Long, val queuedId: String = "") {
        /** Whether anything identifies this message at all - a reaction from an old reactor does not. */
        val known: Boolean get() = sentAt > 0L || serverAt > 0L
    }

    /** The persisted identity of one announced message in [notifKey]'s notification. */
    fun key(notifKey: String, senderId: String, sentAt: Long, serverAt: Long = 0L): String =
        "$V2$notifKey|${normalise(senderId)}|$sentAt|$serverAt"

    /** Both senders are known and differ, which is the only case that tells two messages apart. */
    fun sameSender(a: String, b: String): Boolean {
        val left = normalise(a)
        val right = normalise(b)
        return left.isEmpty() || right.isEmpty() || left == right
    }

    /**
     * Whether two identities of ONE conversation name the same message: the same sender (or one
     * unknown), and the sender's instant when BOTH know it - two lines of one sender a server
     * millisecond apart are still told apart by it - else the server's instant when both know it.
     * An identity that knows neither instant matches nothing: the ledger never guesses.
     */
    fun same(a: Identity, b: Identity): Boolean {
        if (!sameSender(a.sender, b.sender)) return false
        if (a.sentAt > 0L && b.sentAt > 0L) return a.sentAt == b.sentAt
        return a.serverAt > 0L && b.serverAt > 0L && a.serverAt == b.serverAt
    }

    /** Whether a [stored] key and a [probe] key name the same message of the same notification. */
    fun matches(stored: String, probe: String): Boolean {
        val s = split(stored) ?: return false
        val p = split(probe) ?: return false
        return s.first == p.first && same(s.second, p.second)
    }

    /**
     * The [probes] that no [stored] key names: the messages of ONE banner nobody has announced yet.
     * A catch-up banner stands for every message of its flush, so it alerts when ANY of them is in
     * this list - not only when its last one is (review of #4340, 2026-12-01; iOS asks the same of
     * its ledger, `page_claim_in`).
     */
    fun unannounced(stored: List<String>, probes: List<String>): List<String> =
        probes.filter { probe -> stored.none { matches(it, probe) } }

    /**
     * The messages a page banner stands for, as Rust's `notify_native_message` hands them over:
     * `<at>:<serverAt>:<sender>` joined by `;` (`encode_announced`). `at` is the instant the page
     * keys a message by - the sender's for an MLS message, the server's `createdAt` for a salon, the
     * one the push carries as `sentAt` too - so it is read as [Identity.sentAt]. `serverAt` is the
     * queued row's `createdAt` (0 when unknown): WITHOUT IT a message whose push could not be read -
     * recorded by that instant alone, with no sender and no `sentAt` - matched no probe, and a
     * catch-up of such messages alerted again (review of #4340, 2026-12-01). The page writes no
     * malformed item; one would be dropped, and the count the caller logs (`announced=`) would show
     * it short.
     */
    fun parseAnnounced(encoded: String): List<Identity> =
        encoded.split(';').mapNotNull { item ->
            val first = item.indexOf(':')
            if (first <= 0) return@mapNotNull null
            val second = item.indexOf(':', first + 1)
            if (second < 0) return@mapNotNull null
            val at = item.substring(0, first).toLongOrNull() ?: return@mapNotNull null
            val serverAt = item.substring(first + 1, second).toLongOrNull() ?: return@mapNotNull null
            // `<sender>:<queuedId>` (the native door always writes the last field, blank when unknown):
            // the queue row id is everything after the LAST colon, so a sender id holding a colon is
            // never cut. A row id with a colon or `;` is blanked where it is encoded (Rust).
            val rest = item.substring(second + 1)
            val last = rest.lastIndexOf(':')
            val sender = if (last < 0) rest else rest.substring(0, last)
            val queuedId = if (last < 0) "" else rest.substring(last + 1)
            Identity(sender, at, serverAt, queuedId).takeIf { it.known }
        }

    /**
     * WHAT A WAKE'S "COULD NOT BE LOADED" NOTICE STANDS FOR (2026-12-07, Mi 9T, 1.9.0-alpha.7).
     * A content-free wake push whose fetch the network refused draws a notice that ALERTS, and knows
     * nothing of the message but its queue row id - no conversation, no sender, no instant. The
     * app then drains that row and posts the real line, which rang a second time for one message.
     * The notice is recorded by the queue id ([rememberedWake]); the later post carries the same id
     * (the page hands its frame's queue id in [parseAnnounced]'s wire form), so it can tell which of
     * the messages it stands for were ALREADY announced by a notice.
     */
    class Covered(
        /** The banner's own (drawn) message was announced by a notice: its post alerts nothing. */
        val drawnNoticed: Boolean,
        /** The OTHER messages of the banner no notice announced: the ones that can still make it alert. */
        val others: List<Identity>,
        /** Every queue id of the banner a notice had announced, to be forgotten once it is posted. */
        val noticedIds: List<String>,
    )

    /**
     * Splits one banner's messages by whether a wake notice announced them. [banner] is every message
     * it stands for (the drawn one included); [storedWakes] the queue ids notices alerted for.
     * An identity with no queue id is never noticed: nothing here guesses.
     */
    fun coveredByNotice(storedWakes: Collection<String>, drawn: Identity, banner: List<Identity>): Covered {
        val noticed = storedWakes.mapTo(HashSet()) { normalise(it) }
        fun noticedBy(identity: Identity) = identity.queuedId.isNotBlank() && normalise(identity.queuedId) in noticed
        return Covered(
            drawnNoticed = banner.any { same(it, drawn) && noticedBy(it) } || (drawn.queuedId.isNotBlank() && noticedBy(drawn)),
            others = banner.filter { it.known && !same(it, drawn) && !noticedBy(it) },
            // The drawn message is spent too: a replay of a held wake carries no catch-up list, only its own row.
            noticedIds = (banner + drawn).filter { noticedBy(it) }.map { normalise(it.queuedId) }.distinct(),
        )
    }

    /** [stored] with [queuedId] added, bounded to the newest [cap] - the notice set's own bound. */
    fun rememberedWake(stored: List<String>, queuedId: String, cap: Int): List<String> {
        val id = normalise(queuedId)
        if (id.isEmpty()) return stored
        val kept = stored.filter { it.isNotEmpty() && it != id } + id
        return if (kept.size > cap) kept.takeLast(cap) else kept
    }

    /** [stored] without the rows in [spent] (compared normalised): the notice set after a post settled them. */
    fun forgottenWakes(stored: List<String>, spent: Collection<String>): List<String> {
        val gone = spent.mapTo(HashSet()) { normalise(it) }
        return stored.filter { it.isNotEmpty() && it !in gone }
    }

    /** The conversation and the identity a key carries; null for the oldest, two-part form. */
    private fun split(key: String): Pair<String, Identity>? {
        if (key.startsWith(V2)) {
            val parts = key.removePrefix(V2).split('|')
            if (parts.size != 4) return null
            val sentAt = parts[2].toLongOrNull() ?: return null
            val serverAt = parts[3].toLongOrNull() ?: return null
            return parts[0] to Identity(parts[1], sentAt, serverAt)
        }
        // `<conversation>:<sender>:<instant>`, parsed from the right (2026-11-25 to 2026-12-01).
        val last = key.lastIndexOf(':')
        if (last < 0) return null
        val mid = key.lastIndexOf(':', last - 1)
        if (mid < 0) return null
        val sentAt = key.substring(last + 1).toLongOrNull() ?: return null
        return key.substring(0, mid) to Identity(key.substring(mid + 1, last), sentAt, 0L)
    }

    /** The queue row id as the notice set and the held-wake settle compare it: trimmed, lower case. */
    fun queueKey(queuedId: String): String = normalise(queuedId)

    private fun normalise(senderId: String): String = senderId.trim().lowercase()
}
