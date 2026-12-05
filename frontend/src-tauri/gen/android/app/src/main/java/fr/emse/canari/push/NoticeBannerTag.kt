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
     * The separator of the links' wire form between Kotlin and Rust (`commands/notifications.rs`),
     * the same one iOS's `CanariNoticeBanners` uses. A deep link is a URL, which holds no raw line
     * feed, so one string carries the list through a flat JNI call.
     */
    const val LINK_SEPARATOR = '\n'

    /** The links of the notice banners among the shade's [tags], in order; every other tag is ignored. */
    fun standingLinks(tags: Iterable<String?>): List<String> = tags.mapNotNull { deepLinkOf(it) }

    /** [links] as one string, the wire form [splitLinks] reads. */
    fun joinLinks(links: Iterable<String>): String = links.joinToString(LINK_SEPARATOR.toString())

    /** The set of links [joined] carries; an empty string carries none. */
    fun splitLinks(joined: String): Set<String> = joined.split(LINK_SEPARATOR).filter { it.isNotEmpty() }.toSet()

    /**
     * The banners of [standing] the page asked to take down: the notices whose link is in [links].
     * Every banner of that link goes (a fresh id per push leaves several under one tag), and no banner
     * that is not a notice's can match, whatever the page sent.
     */
    fun <T> toWithdraw(standing: Iterable<T>, tagOf: (T) -> String?, links: Set<String>): List<T> =
        standing.filter { banner -> deepLinkOf(tagOf(banner))?.let { it in links } ?: false }
}
