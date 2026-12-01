package fr.emse.canari.mail

import org.json.JSONArray
import org.json.JSONObject

/**
 * THE MAIL NOTICES THE NATIVE WATCH SHOWS, AND WHEN EACH ONE GOES (owner question, 2026-12-01,
 * docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01).
 *
 * A new-mail notice was never taken down: a mail read in the school webmail, on another phone or in
 * Canari's own web client left its notice in the shade for good. The native watch now keeps the ids
 * of the notices it shows in a durable list beside the cursor (`mail_watch/shown_<id>.json`), and
 * at the start of every run and at every wake-up that reports a change it asks the server, in ONE
 * search, which of exactly those mails are still UNREAD and still IN THE INBOX. A listed mail that
 * is not is read, deleted or moved: its notice is cancelled and it leaves the list. The list empty,
 * the bundle's group summary is cancelled too.
 *
 * A notice the reader dismissed or tapped leaves the list by the system's own event for it (the
 * notice's delete intent, the tap's intent), never by reading the shade: `notify` is asynchronous,
 * so a read of `getActiveNotifications()` can run between a post and its landing and drop a notice
 * that is about to show (the wiki section says why that option was refused).
 *
 * Pure, so `MailShownTest` holds every rule on a JVM; `MailShownNotices.kt` is the Android side.
 */

/** The version of the list file: another version is read as an empty list. */
private const val SHOWN_VERSION = 1

/**
 * The most notices the list follows. A new one beyond it pushes the OLDEST out, and that one's
 * notice is cancelled with it, so the list is always every notice the watch may still be showing -
 * never a notice left with nobody to take it down. Android itself keeps at most 50 notifications
 * per app; the delta's page size is the same number.
 */
const val MAIL_SHOWN_CAP = NATIVE_DELTA_PAGE_SIZE

/** The list of [raw], or an empty one when absent, unreadable or of another version (logged by the caller). */
fun mailShownOf(raw: String?): List<Long> {
    if (raw == null) return emptyList()
    val o = try { JSONObject(raw) } catch (_: Exception) { return emptyList() }
    if (o.opt("v") != SHOWN_VERSION) return emptyList()
    val ids = o.optJSONArray("ids") ?: return emptyList()
    return (0 until ids.length()).mapNotNull { i ->
        when (val v = ids.opt(i)) {
            is Int -> v.toLong()
            is Long -> v
            else -> null
        }?.takeIf { it > 0 }
    }.distinct()
}

/** The list file's text. */
fun mailShownText(ids: List<Long>): String =
    JSONObject().put("v", SHOWN_VERSION).put("ids", JSONArray(ids)).toString()

/** The list once [posted] are added (each once, in order), and the oldest pushed out beyond [cap]. */
data class MailShownAdded(val shown: List<Long>, val pushedOut: List<Long>)

fun mailShownAdded(shown: List<Long>, posted: List<Long>, cap: Int = MAIL_SHOWN_CAP): MailShownAdded {
    val all = (shown.filter { it !in posted } + posted).distinct()
    val over = (all.size - cap).coerceAtLeast(0)
    return MailShownAdded(all.drop(over), all.take(over))
}

/**
 * The one request that rechecks [ids]: those of them still in the inbox (`inid:"2"`, the delta's
 * own query) - each with its flags, so the caller reads which are unread. A read, deleted or moved
 * mail is not in the answer, or not unread in it. The limit is the list's size, so one page holds
 * every answer.
 */
fun mailShownCheckRequest(ids: List<Long>): JSONObject {
    require(ids.isNotEmpty()) { "nothing to check" }
    return JSONObject().put(
        "SearchRequest",
        JSONObject()
            .put("_jsns", "urn:zimbraMail")
            .put("query", "inid:\"2\" item:{${ids.joinToString(",")}}")
            .put("types", "message")
            .put("offset", 0)
            .put("limit", ids.size),
    )
}

/** What one recheck decided: the notices to cancel, and the ones kept. */
data class MailShownCheck(val cancel: List<Long>, val keep: List<Long>)

/**
 * Which of [shown] are still unread in the inbox, from [answer] (the page [mailShownCheckRequest]
 * asked for). `null` when the answer cannot prove it: a page that says more is held on the server
 * left mails unread that it did not list, and none of them may be taken down on that word.
 */
fun mailShownCheckOf(shown: List<Long>, answer: NativeInboxPage): MailShownCheck? {
    if (answer.more) return null
    val unread = answer.items.filter { it.unread }.mapNotNull { nativeItemNumber(it.id) }.toSet()
    val (keep, cancel) = shown.partition { it in unread }
    return MailShownCheck(cancel, keep)
}

/** The list once [gone] have left it. */
fun mailShownRemoved(shown: List<Long>, gone: Collection<Long>): List<Long> = shown.filter { it !in gone }

/** What the group summary of the bundle does once a list changed. */
enum class MailGroupSummary {
    /** The list is empty: no notice is left to bundle, the summary goes. */
    CANCEL,

    /**
     * Notices are left: the summary is NOT touched. Its content never changes (a title, no count, no
     * `when`), so there is nothing to refresh, and no re-post is the surest way to keep #4319's rule
     * that it never re-sorts or alerts.
     */
    KEEP,
}

fun mailGroupSummaryAfter(remaining: List<Long>): MailGroupSummary =
    if (remaining.isEmpty()) MailGroupSummary.CANCEL else MailGroupSummary.KEEP

/** The extra a notice's tap and delete intents carry: the Canari account whose list it is in. */
const val MAIL_SHOWN_EXTRA_USER = "fr.emse.canari.mail.SHOWN_USER"

/** The extra naming the notice's item id; [MAIL_SHOWN_ALL] for the group summary (the whole bundle). */
const val MAIL_SHOWN_EXTRA_ITEM = "fr.emse.canari.mail.SHOWN_ITEM"

/** The item id that stands for the whole bundle: the group summary was dismissed or tapped. */
const val MAIL_SHOWN_ALL = 0L

/** The broadcast a notice's delete intent sends (`MailNoticeDismissReceiver`). */
const val MAIL_SHOWN_ACTION_DISMISSED = "fr.emse.canari.mail.NOTICE_DISMISSED"

/**
 * What leaves the list when the reader dismissed or tapped the notice [item]: that one, or every
 * one for [MAIL_SHOWN_ALL] (dismissing or tapping a group summary takes its children with it).
 * Empty for an id that is neither (refused, logged by the caller).
 */
fun mailShownGoneBy(shown: List<Long>, item: Long): List<Long> = when {
    item == MAIL_SHOWN_ALL -> shown
    item > 0 -> shown.filter { it == item }
    else -> emptyList()
}
