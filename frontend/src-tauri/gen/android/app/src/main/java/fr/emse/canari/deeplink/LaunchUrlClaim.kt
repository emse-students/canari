package fr.emse.canari.deeplink

/**
 * Which deep-link URL this PROCESS has already acted on, so a recreated activity does not act on it
 * twice. No Android import: it is compiled by the JVM suite too (`android-tests`).
 *
 * WHY THE PROCESS AND NOT THE WEBVIEW. The deep-link plugin keeps answering `getCurrent()` with the
 * last link it was handed for the life of the PROCESS. A text-size or display-size change recreates
 * the activity (`fontScale` and `density` are not in `configChanges`), builds a new WebView with an
 * empty `sessionStorage`, and that page - asking `getCurrent()` as every start does - read the
 * morning's one-time sign-in callback again and drew "the sign-in failed" over a signed-in app (Mi 9T,
 * 2026-12-07). A claim kept here outlives every WebView and dies with the process, which is the plugin
 * answer's own lifetime.
 *
 * Only the last URL is held, like the page's own claim: a different link is a new event, and the same
 * one twice is a replay. The URL carries a one-time code, so it is compared and never logged.
 */
class LaunchUrlClaim {
    private val lock = Any()
    private var last: String? = null

    /**
     * True when [url] has NOT been acted on (it differs from the last committed one), WITHOUT consuming
     * it. The page-bridge answer uses this and [commit]s only once the page has the answer, so an
     * answer that is dropped on the way (no live WebView, a reload) never costs the link.
     */
    fun unseen(url: String): Boolean = synchronized(lock) { last != url }

    /** Records that the page HOLDING the answer acts on [url]: from now on it is a repeat. */
    fun commit(url: String) = synchronized(lock) { last = url }

    /** True the first time [url] is seen since a different one (or none), false for a repeat. */
    fun claim(url: String): Boolean = synchronized(lock) {
        if (last == url) return false
        last = url
        true
    }
}
