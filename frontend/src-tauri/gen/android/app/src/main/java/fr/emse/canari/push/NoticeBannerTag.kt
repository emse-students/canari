package fr.emse.canari.push

/**
 * THE TAG A SOCIAL OR FORM BANNER IS FILED UNDER: `notice:` and the deep link its tap opens.
 *
 * A notice is seen when its page is (owner, 2026-11-30), and the page takes the banner down by
 * listing the shade (the notification plugin's `active()`, which returns each banner's tag) and
 * resolving each link with the app's own router - so a new kind with a deep link is covered with no
 * native change. The prefix keeps every OTHER banner (a message, a reaction, a call, a mail) out of
 * that list; the frontend's `NOTICE_BANNER_TAG_PREFIX` (`noticeShade.ts`) is the same string.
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
}
