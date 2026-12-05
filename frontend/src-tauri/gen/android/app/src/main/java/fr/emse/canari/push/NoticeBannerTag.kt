package fr.emse.canari.push

/**
 * THE TAG A SOCIAL OR FORM BANNER IS FILED UNDER: `notice:` and the deep link its tap opens.
 *
 * A notice is seen when its page is (owner, 2026-11-30), and the page takes the banner down by
 * listing the shade (`list_delivered_notices`, answered by [standingLinks] over each banner's tag)
 * and resolving each link with the app's own router - so a new kind with a deep link is covered with
 * no native change. The prefix keeps every OTHER banner (a message, a reaction, a call, a mail) out
 * of that list.
 *
 * THE TAG IS ALL THAT IS READ. The notification plugin's `active()` was the listing until 2026-12-05:
 * it read EVERY extra of every posted notification with `Bundle.getString`, and Android 16 puts a
 * Boolean extra (`android.reduced.images`) on each, so every call logged a ClassCastException stack
 * per notification. Nothing here opens a notification's extras.
 *
 * Compiled by the JVM test project too, so nothing here may import Android (see [PushRecoveryLadder]).
 */
object NoticeBannerTag {
    /** The prefix of every notice banner's tag. */
    const val PREFIX = "notice:"

    /**
     * The tag of the banner whose tap opens [deepLink], WITHOUT its query: a post's comments each name
     * their own (`post/<id>?comment=<c>`), and a tag that changed with it would stop a post's one live
     * notification from being replaced in place (stable id + tag are the notification's identity). The
     * page compares routes, never queries, so nothing is lost.
     */
    fun of(deepLink: String): String = PREFIX + deepLink.substringBefore('?')

    /** The link a banner's [tag] names, or null for a banner that is not a notice's. */
    fun deepLinkOf(tag: String?): String? = tag?.takeIf { it.startsWith(PREFIX) }?.substring(PREFIX.length)

    /**
     * One notice link as the shade listed it: the link, and the LATEST post time (`postTime`, ms) of
     * the banners filed under it at that moment. The removal is bounded by that instant, so the row the
     * page marked seen and the banner it takes down are the same notice: a banner posted (or updated in
     * place) AFTER the listing announces a notice the page has not seen, and stays.
     */
    data class Listed(val deepLink: String, val postedAt: Long)

    /**
     * The separators of the wire form between Kotlin and Rust (`commands/notifications.rs`): one line
     * per link, `<postedAt>\t<deepLink>`. A deep link is a URL, which holds no raw tab or line feed, so
     * one string carries the list through a flat JNI call.
     */
    const val LINE_SEPARATOR = '\n'
    const val FIELD_SEPARATOR = '\t'

    /**
     * The notice links among the shade's banners ([banners]: each one's tag and post time), ONE per
     * link in first-seen order (several banners can share a tag: a fresh id per push) with the latest
     * post time among them - so Android and iOS answer the page the same list. Other tags are ignored.
     */
    fun standing(banners: Iterable<Pair<String?, Long>>): List<Listed> {
        val latest = LinkedHashMap<String, Long>()
        for ((tag, postedAt) in banners) {
            val link = deepLinkOf(tag) ?: continue
            latest[link] = maxOf(latest[link] ?: Long.MIN_VALUE, postedAt)
        }
        return latest.map { (link, postedAt) -> Listed(link, postedAt) }
    }

    /** [listed] as one string, the wire form [decode] reads. */
    fun encode(listed: Iterable<Listed>): String =
        listed.joinToString(LINE_SEPARATOR.toString()) { "${it.postedAt}$FIELD_SEPARATOR${it.deepLink}" }

    /**
     * The links and their bounds [joined] carries, the latest bound kept for a repeated link. An empty
     * string carries none; a line that does not parse is dropped and counted in [Decoded.malformedCount], for
     * the caller to accuse.
     */
    fun decode(joined: String): Decoded {
        val bounds = LinkedHashMap<String, Long>()
        var malformedCount = 0
        for (line in joined.split(LINE_SEPARATOR)) {
            if (line.isEmpty()) continue
            val at = line.substringBefore(FIELD_SEPARATOR, "").toLongOrNull()
            val link = line.substringAfter(FIELD_SEPARATOR, "")
            if (at == null || link.isEmpty()) {
                malformedCount++
                continue
            }
            bounds[link] = maxOf(bounds[link] ?: Long.MIN_VALUE, at)
        }
        return Decoded(bounds, malformedCount)
    }

    /** What [decode] read: each link's bound, and how many lines did not parse. */
    data class Decoded(val bounds: Map<String, Long>, val malformedCount: Int)

    /**
     * The banners of [standing] the page asked to take down: the notices whose link is in [bounds] and
     * that were posted no later than that link's bound. Every banner of that link listed then goes (a
     * fresh id per push leaves several under one tag); one posted after the listing stays, and no banner
     * that is not a notice's can match, whatever the page sent.
     */
    fun <T> toWithdraw(
        standing: Iterable<T>,
        tagOf: (T) -> String?,
        postedAtOf: (T) -> Long,
        bounds: Map<String, Long>,
    ): List<T> = standing.filter { banner ->
        val bound = deepLinkOf(tagOf(banner))?.let { bounds[it] }
        bound != null && postedAtOf(banner) <= bound
    }
}
