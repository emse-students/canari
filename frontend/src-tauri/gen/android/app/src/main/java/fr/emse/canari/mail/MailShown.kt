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
 * THE FLOOD NOTICE (`canari_mail_summary`, more than five new mails at once) is followed as ONE group
 * beside the single notices (2026-12-05): its mails' ids are kept as `flood`, rechecked with the rest,
 * and the flood notice is cancelled once NONE of them is still unread in the inbox. A new flood
 * replaces the group, as its notice replaces the last one.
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

/** How a list file read. */
enum class MailShownState {
    /** No file: nothing is shown. */
    ABSENT,

    /** Not JSON, another version, or no token: read as empty, and said at ERROR by the caller. */
    UNREADABLE,

    /**
     * Written during an EARLIER BOOT: a reboot removes every notification of the app, so none of its
     * ids is shown any more - they are dropped, its token kept. Without this, ids of notices a reboot
     * removed kept the group summary up with no child under it (the review of #4338, M1).
     */
    OTHER_BOOT,

    /** Written during this boot: its ids are the notices that may be shown. */
    CURRENT,
}

/**
 * One list file read: its [state], the [token] its notices' intents carry (`null` when none can be
 * trusted), the [ids] of the single notices that may still be shown, and the [flood] - the mails the
 * one flood notice stands for, empty when none is followed.
 */
data class MailShownRead(
    val state: MailShownState,
    val token: String?,
    val ids: List<Long>,
    val flood: List<Long> = emptyList(),
)

/** The positive ids of [array], each once; anything else dropped. */
private fun positiveIds(array: JSONArray?): List<Long> {
    if (array == null) return emptyList()
    return (0 until array.length()).mapNotNull { i ->
        when (val v = array.opt(i)) {
            is Int -> v.toLong()
            is Long -> v
            else -> null
        }?.takeIf { it > 0 }
    }.distinct()
}

/**
 * The list of [raw] for the current boot [boot] (`Settings.Global.BOOT_COUNT`; `null` when the
 * platform cannot say, then every list reads as of this boot and the caller says so at ERROR).
 */
fun mailShownRead(raw: String?, boot: Int?): MailShownRead {
    if (raw == null) return MailShownRead(MailShownState.ABSENT, null, emptyList())
    val unreadable = MailShownRead(MailShownState.UNREADABLE, null, emptyList())
    val o = try { JSONObject(raw) } catch (_: Exception) { return unreadable }
    if (o.opt("v") != SHOWN_VERSION) return unreadable
    val token = o.optString("token", "").takeIf { it.isNotEmpty() } ?: return unreadable
    val ids = o.optJSONArray("ids") ?: return unreadable
    val stored = o.opt("boot") as? Int
    if (boot != null && stored != null && stored != boot) return MailShownRead(MailShownState.OTHER_BOOT, token, emptyList())
    // `flood` is optional: a list written before 2026-12-05 follows no flood.
    return MailShownRead(MailShownState.CURRENT, token, positiveIds(ids), positiveIds(o.optJSONArray("flood")))
}

/** The list file's text: the boot it is written in, the token, the single notices' ids, the flood's. */
fun mailShownText(boot: Int?, token: String, ids: List<Long>, flood: List<Long> = emptyList()): String {
    val o = JSONObject().put("v", SHOWN_VERSION).put("token", token).put("ids", JSONArray(ids))
    if (flood.isNotEmpty()) o.put("flood", JSONArray(flood))
    if (boot != null) o.put("boot", boot)
    return o.toString()
}

/**
 * The flood group once a new flood of [posted] (newest first) is posted: it REPLACES the last one, as
 * its notice does, and follows at most [cap] of its newest mails - its notice then goes once those
 * are read.
 */
fun mailShownFlooded(posted: List<Long>, cap: Int = MAIL_SHOWN_CAP): List<Long> =
    posted.filter { it > 0 }.distinct().take(cap)

/** Every listed id, the singles' and the flood's, each once: what one recheck asks about. */
fun mailShownChecked(ids: List<Long>, flood: List<Long>): List<Long> = (ids + flood).distinct()

/** The list once [gone] left it: the single notices left, the flood left, and whether the flood notice goes. */
data class MailShownCleared(val ids: List<Long>, val flood: List<Long>, val floodGone: Boolean)

/** The flood notice goes once NONE of the mails it stands for is left; the single notices of [gone] leave. */
fun mailShownCleared(ids: List<Long>, flood: List<Long>, gone: Collection<Long>): MailShownCleared {
    val floodLeft = flood.filter { it !in gone }
    return MailShownCleared(ids.filter { it !in gone }, floodLeft, flood.isNotEmpty() && floodLeft.isEmpty())
}

/**
 * Whether a tap's or a dismissal's intent may change the list: it carries the list's own [stored]
 * token. `MainActivity` is exported, so any app can send it extras; only the system and this app ever
 * see a PendingIntent's extras, so a matching token proves the intent is one this app built.
 */
fun mailShownTokenAccepted(stored: String?, sent: String?): Boolean =
    stored != null && sent != null && stored == sent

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

/** The extra carrying the list's token ([mailShownTokenAccepted]). */
const val MAIL_SHOWN_EXTRA_TOKEN = "fr.emse.canari.mail.SHOWN_TOKEN"

/** The extra naming the notice's item id; [MAIL_SHOWN_ALL] for the group summary (the whole bundle). */
const val MAIL_SHOWN_EXTRA_ITEM = "fr.emse.canari.mail.SHOWN_ITEM"

/** The item id that stands for the whole bundle: the group summary was dismissed or tapped. */
const val MAIL_SHOWN_ALL = 0L

/**
 * The item id that stands for the FLOOD notice: dismissed or tapped, the flood group leaves the list.
 * Not -1, which `getLongExtra`'s default reads as "no item named".
 */
const val MAIL_SHOWN_FLOOD = -2L

/** The broadcast a notice's delete intent sends (`MailNoticeDismissReceiver`). */
const val MAIL_SHOWN_ACTION_DISMISSED = "fr.emse.canari.mail.NOTICE_DISMISSED"

/**
 * What leaves the list of single notices when the reader dismissed or tapped the notice [item]: that
 * one, or every one for [MAIL_SHOWN_ALL] (dismissing or tapping a group summary takes its children
 * with it). Empty for [MAIL_SHOWN_FLOOD] (the flood is not in the bundle: its group alone leaves) and
 * for an id that is neither (refused, logged by the caller).
 */
fun mailShownGoneBy(shown: List<Long>, item: Long): List<Long> = when {
    item == MAIL_SHOWN_ALL -> shown
    item > 0 -> shown.filter { it == item }
    else -> emptyList()
}

/** `NotificationManager.ACTION_APP_BLOCK_STATE_CHANGED`, spelled here because this file may not import Android. */
const val MAIL_SHOWN_ACTION_APP_BLOCK = "android.app.action.APP_BLOCK_STATE_CHANGED"

/** `NotificationManager.ACTION_NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED`. */
const val MAIL_SHOWN_ACTION_CHANNEL_BLOCK = "android.app.action.NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED"

/**
 * Whether a block-state broadcast removed the mail notices, so every shown list must be dropped: the
 * reader BLOCKED the app's notifications, or the mail channel ([MAIL_CHANNEL_ID]). Android cancels
 * the notices of what it blocks and tells no one else; a list keeping their ids would keep the group
 * summary up with no child once the next real notice is read (the verification of #4338). An
 * unblock, or another channel, drops nothing.
 */
fun mailShownDroppedByBlock(action: String?, blocked: Boolean, channelId: String?): Boolean = blocked && when (action) {
    MAIL_SHOWN_ACTION_APP_BLOCK -> true
    MAIL_SHOWN_ACTION_CHANNEL_BLOCK -> channelId == MAIL_CHANNEL_ID
    else -> false
}
