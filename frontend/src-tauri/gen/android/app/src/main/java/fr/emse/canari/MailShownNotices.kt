package fr.emse.canari

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import fr.emse.canari.mail.MAIL_CHANNEL_ID
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_NOTIFICATION_TAG
import fr.emse.canari.mail.MAIL_SHOWN_ACTION_DISMISSED
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_ITEM
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_TOKEN
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_USER
import fr.emse.canari.mail.MAIL_SHOWN_FLOOD
import fr.emse.canari.mail.MAIL_SUMMARY_TAG
import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.MailNotice
import fr.emse.canari.mail.MailShownState
import fr.emse.canari.mail.MailSummary
import fr.emse.canari.mail.mailGroupSummaryAfter
import fr.emse.canari.mail.mailShownAdded
import fr.emse.canari.mail.mailShownChecked
import fr.emse.canari.mail.mailShownCleared
import fr.emse.canari.mail.mailShownDroppedByBlock
import fr.emse.canari.mail.mailShownFlooded
import fr.emse.canari.mail.mailShownGoneBy
import fr.emse.canari.mail.mailShownRead
import fr.emse.canari.mail.mailShownRemoved
import fr.emse.canari.mail.mailShownText
import fr.emse.canari.mail.mailShownTokenAccepted
import fr.emse.canari.mail.nativeVaultFileName
import java.io.File
import java.security.SecureRandom

/**
 * THE DURABLE LIST OF THE MAIL NOTICES THE NATIVE WATCH SHOWS, ANDROID'S SIDE (2026-12-01,
 * docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01). The rules are
 * pure in `mail/MailShown.kt`; this object is the file (`mail_watch/shown_<id>.json`, beside the
 * cursor, written atomically) and the notifications.
 *
 * EVERY CHANGE TO THE LIST AND TO THE SHADE IT DESCRIBES RUNS UNDER ONE LOCK: the run posting
 * ([post]), the run's recheck cancelling ([clear]), a notice dismissed ([MailNoticeDismissReceiver]),
 * a notice tapped ([onTapped]) and the Canari sign-out ([signedOut]). So a dismissal that empties the
 * list and cancels the group summary can never interleave with a post that adds a notice and
 * re-posts that summary: the NotificationManager receives the two in the order the lock gave them.
 *
 * THE LIST HOLDS ONLY NOTICES THAT MAY STILL BE SHOWN, by facts, never by reading the shade: an id is
 * written only when its notice is handed to `notify` (notifications on); a list of an earlier boot
 * is read as empty (a reboot removed every notice, [MailShownState.OTHER_BOOT]); the sign-out that
 * cancels the mail notices drops every list in the same step. Otherwise a stale id kept the group
 * summary up with no child under it (the review of #4338, M1).
 */
object MailShownNotices {
    private const val TAG = "MailShownNotices"

    private val lock = Any()

    /** The token a notice's intents carry, what a tap or dismissal must show to change the list. */
    data class Shown(val userId: String, val token: String)

    private class Loaded(val token: String, val ids: List<Long>, val flood: List<Long>)

    /** [userId]'s list file, or `null` for an id outside the allowlist (the sealed copy's rule). */
    private fun file(context: Context, userId: String): File? {
        if (nativeVaultFileName(userId) == null) return null
        return File(MailWatchVault.dir(context), "shown_$userId.json")
    }

    /** The boot count, read once per process (it cannot change while the process lives). */
    @Volatile private var bootRead = false
    private var boot: Int? = null

    /** `Settings.Global.BOOT_COUNT`: which boot a list was written in. `null` (said once, at ERROR) when unreadable. */
    private fun currentBoot(context: Context): Int? {
        if (bootRead) return boot
        boot = try {
            Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT)
        } catch (e: Exception) {
            Log.e(TAG, "ERROR: the boot count is unreadable (${e.javaClass.simpleName}) - a list of an earlier boot is read as current")
            null
        }
        bootRead = true
        return boot
    }

    private fun newToken(): String {
        val bytes = ByteArray(16).also { SecureRandom().nextBytes(it) }
        return bytes.joinToString("") { "%02x".format(it) }
    }

    /** The list, as it is in this boot. A new token when there is none to keep. */
    private fun load(context: Context, f: File): Loaded {
        val raw = try {
            f.takeIf { it.exists() }?.readText()
        } catch (e: Exception) {
            Log.e(TAG, "ERROR: the shown list was not read: ${e.javaClass.simpleName}")
            null
        }
        val read = mailShownRead(raw, currentBoot(context))
        when (read.state) {
            MailShownState.UNREADABLE -> Log.e(TAG, "ERROR: the shown list is unreadable or of another version - read as empty")
            MailShownState.OTHER_BOOT -> Log.i(TAG, "the shown list is of an earlier boot - its notices went with the reboot")
            MailShownState.ABSENT, MailShownState.CURRENT -> Unit
        }
        return Loaded(read.token ?: newToken(), read.ids, read.flood)
    }

    /** Atomic, as the cursor: a sibling file renamed over it. */
    private fun write(context: Context, f: File, token: String, ids: List<Long>, flood: List<Long>): Boolean = try {
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, "${f.name}.tmp")
        tmp.writeText(mailShownText(currentBoot(context), token, ids, flood))
        tmp.renameTo(f).also { if (!it) Log.e(TAG, "ERROR: the shown list was not renamed into place") }
    } catch (e: Exception) {
        Log.e(TAG, "ERROR: the shown list was not written: ${e.javaClass.simpleName}")
        false
    }

    /** Every id [userId]'s list follows - the single notices' and the flood's: what the recheck asks about. */
    fun shown(context: Context, userId: String): List<Long> {
        val f = file(context, userId) ?: return emptyList()
        return synchronized(lock) { load(context, f).let { mailShownChecked(it.ids, it.flood) } }
    }

    /**
     * Posts [notices] for [userId]. Notifications off for the app: nothing is posted and nothing
     * listed. Otherwise their ids are written to the list FIRST (a process killed before the post
     * leaves an id whose cancel is a no-op), the oldest pushed out beyond the cap has its notice
     * cancelled, then each notice is posted with the tap and delete intents that take it off the
     * list; one the platform refused leaves the list again. A list that cannot be written: the
     * notices are posted UNTRACKED and outside the group (the reader is told of the mail, and no
     * summary cancel can take them down), and the failure is said.
     */
    fun post(context: Context, userId: String, notices: List<MailNotice>) {
        if (notices.isEmpty()) return
        val f = file(context, userId)
        synchronized(lock) {
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                Log.i(TAG, "${notices.size} notice(s) not posted nor listed: notifications are off for the app") // log-safe: a count
                return
            }
            // A blocked mail channel: `notify` succeeds and shows nothing, so nothing may be listed.
            val channel = context.getSystemService(NotificationManager::class.java)?.getNotificationChannel(MAIL_CHANNEL_ID)
            if (channel?.importance == NotificationManager.IMPORTANCE_NONE) {
                Log.i(TAG, "${notices.size} notice(s) not posted nor listed: the mail channel is blocked") // log-safe: a count
                return
            }
            val loaded = f?.let { load(context, it) }
            val added = loaded?.let { mailShownAdded(it.ids, notices.map { n -> n.itemId.toLong() }) }
            if (f == null || loaded == null || added == null || !write(context, f, loaded.token, added.shown, loaded.flood)) {
                Log.e(TAG, "ERROR: ${notices.size} notice(s) posted UNTRACKED and ungrouped - they will not be taken down when read")
                for (notice in notices) MailWatchBridge.post(context, notice)
                return
            }
            if (added.pushedOut.isNotEmpty()) {
                cancelNotices(context, added.pushedOut)
                Log.i(TAG, "${added.pushedOut.size} oldest notice(s) cancelled: the list is at its cap") // log-safe: a count
            }
            val shown = Shown(userId, loaded.token)
            val refused = notices.filterNot { MailWatchBridge.post(context, it, shown) }.map { it.itemId.toLong() }
            if (refused.isNotEmpty() && !write(context, f, loaded.token, mailShownRemoved(added.shown, refused.toSet()), loaded.flood)) {
                Log.e(TAG, "ERROR: ${refused.size} refused notice(s) stay listed - the next recheck drops them")
            }
        }
    }

    /**
     * Posts the ONE flood notice standing for [ids] (more than five new mails at once) for [userId].
     * Its mails are written to the list FIRST, as one group replacing the last flood's (the notice
     * replaces the last one), so the recheck cancels it once none of them is still unread; then it is
     * posted with the tap and delete intents that take the group off the list. Notifications off or the
     * mail channel blocked: nothing posted, nothing listed. A list that cannot be written: the notice is
     * posted UNTRACKED, and the failure is said.
     */
    fun postFlood(context: Context, userId: String, ids: List<Long>, summary: MailSummary) {
        val f = file(context, userId)
        synchronized(lock) {
            if (ids.isEmpty()) {
                // No mail of it has an id of this mailbox: nothing to follow, so it is posted untracked.
                Log.e(TAG, "ERROR: a flood notice names no item id of this mailbox - posted untracked")
                postUntrackedFloodLocked(context, summary)
                return
            }
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                Log.i(TAG, "the flood notice of ${ids.size} not posted nor listed: notifications are off for the app") // log-safe: a count
                return
            }
            val channel = context.getSystemService(NotificationManager::class.java)?.getNotificationChannel(MAIL_CHANNEL_ID)
            if (channel?.importance == NotificationManager.IMPORTANCE_NONE) {
                Log.i(TAG, "the flood notice of ${ids.size} not posted nor listed: the mail channel is blocked") // log-safe: a count
                return
            }
            val loaded = f?.let { load(context, it) }
            val flood = mailShownFlooded(ids)
            if (f == null || loaded == null || !write(context, f, loaded.token, loaded.ids, flood)) {
                Log.e(TAG, "ERROR: the flood notice of ${ids.size} posted UNTRACKED - it will not be taken down when read")
                postUntrackedFloodLocked(context, summary)
                return
            }
            if (!MailWatchBridge.postSummary(context, summary, Shown(userId, loaded.token)) &&
                !write(context, f, loaded.token, loaded.ids, loaded.flood)
            ) {
                Log.e(TAG, "ERROR: a refused flood notice's mails stay listed - the next recheck drops them")
            }
        }
    }

    /**
     * Posts a flood notice NO list follows (the page's `summary` op, or a native one that could not be
     * listed). It REPLACES the one notice under [MAIL_SUMMARY_TAG]/0, so every list's flood group is
     * dropped in the same locked step: a stale group would otherwise cancel this newer notice once its
     * own mails were read (review of #4462).
     */
    fun postUntrackedFlood(context: Context, summary: MailSummary) {
        synchronized(lock) { postUntrackedFloodLocked(context, summary) }
    }

    private fun postUntrackedFloodLocked(context: Context, summary: MailSummary) {
        val lists = MailWatchVault.dir(context).listFiles().orEmpty().filter { it.name.startsWith("shown_") && it.name.endsWith(".json") }
        for (f in lists) {
            val loaded = load(context, f)
            if (loaded.flood.isEmpty()) continue
            if (!write(context, f, loaded.token, loaded.ids, emptyList())) Log.e(TAG, "ERROR: a flood group was not dropped before an untracked flood notice")
            else Log.i(TAG, "a flood group of ${loaded.flood.size} dropped: an untracked flood notice replaces its notice") // log-safe: a count
        }
        MailWatchBridge.postSummary(context, summary)
    }

    /**
     * Cancels the notices of [gone], takes them off [userId]'s list and, the list then empty, cancels
     * the group summary. Cancelled first, removed second: a process killed between the two leaves an
     * id whose next cancel is a no-op.
     */
    fun clear(context: Context, userId: String, gone: List<Long>): MailGroupSummary {
        val f = file(context, userId) ?: return MailGroupSummary.KEEP
        synchronized(lock) {
            val loaded = load(context, f)
            val cleared = mailShownCleared(loaded.ids, loaded.flood, gone.toSet())
            cancelNotices(context, gone)
            if (cleared.floodGone) {
                cancelFlood(context)
                Log.i(TAG, "the flood notice cancelled: none of its mails is unread in the inbox (it stood for ${loaded.flood.size} still listed, the last ones read)") // log-safe: a count
            }
            if (!write(context, f, loaded.token, cleared.ids, cleared.flood)) Log.e(TAG, "ERROR: the shown list was not shortened - the next recheck cancels again")
            val summary = mailGroupSummaryAfter(cleared.ids)
            if (summary == MailGroupSummary.CANCEL) cancelSummary(context)
            return summary
        }
    }

    /**
     * The reader dismissed or tapped the notice [item] of [userId] (the whole bundle for the group
     * summary): it leaves the list, and an empty list takes the summary down. The notice itself is
     * already gone - the system removed it. An intent without the list's [token] changes nothing.
     */
    fun goneByReader(context: Context, userId: String, item: Long, token: String?, how: String) {
        val f = file(context, userId)
        if (f == null) {
            Log.e(TAG, "ERROR: a $how notice names an account outside the allowlist - ignored")
            return
        }
        synchronized(lock) {
            if (!f.exists()) {
                Log.d(TAG, "a $how notice for an account with no list - nothing to do")
                return
            }
            val loaded = load(context, f)
            if (!mailShownTokenAccepted(loaded.token, token)) {
                Log.e(TAG, "ERROR: a $how notice intent without the list's token - refused")
                return
            }
            if (item == MAIL_SHOWN_FLOOD) {
                // The flood notice is not in the bundle: its group alone leaves, the summary is untouched.
                if (loaded.flood.isEmpty()) {
                    Log.d(TAG, "a $how flood notice with no flood listed - nothing to do")
                    return
                }
                if (!write(context, f, loaded.token, loaded.ids, emptyList())) Log.e(TAG, "ERROR: the flood group was not dropped after a $how flood notice")
                Log.i(TAG, "the flood notice $how by the reader: its ${loaded.flood.size} mail(s) left the list") // log-safe: a fixed word and a count
                return
            }
            val gone = mailShownGoneBy(loaded.ids, item)
            if (gone.isEmpty()) {
                Log.d(TAG, "a $how notice was not on the list - nothing to do")
                return
            }
            val remaining = mailShownRemoved(loaded.ids, gone.toSet())
            if (!write(context, f, loaded.token, remaining, loaded.flood)) Log.e(TAG, "ERROR: the shown list was not shortened after a $how notice")
            val summary = mailGroupSummaryAfter(remaining)
            if (summary == MailGroupSummary.CANCEL) cancelSummary(context)
            Log.i(TAG, "${gone.size} notice(s) $how by the reader left the list, ${remaining.size} left - summary ${summary.name.lowercase()}") // log-safe: counts, a fixed word, an enum name
        }
    }

    /** A tap's intent ([MainActivity]): a mail notice or the group summary takes itself off the list. */
    fun onTapped(context: Context, intent: Intent?) {
        val userId = intent?.getStringExtra(MAIL_SHOWN_EXTRA_USER) ?: return
        goneByReader(context, userId, intent.getLongExtra(MAIL_SHOWN_EXTRA_ITEM, -1L), intent.getStringExtra(MAIL_SHOWN_EXTRA_TOKEN), "tapped")
    }

    /**
     * The list goes with the cursor (the switch off, D8): every notice it names is cancelled, with
     * the summary, since no watch will ever take them down after this.
     */
    fun erase(context: Context, userId: String) {
        val f = file(context, userId) ?: return
        synchronized(lock) {
            val loaded = load(context, f)
            val shown = loaded.ids
            if (shown.isNotEmpty()) {
                cancelNotices(context, shown)
                cancelSummary(context)
            }
            if (loaded.flood.isNotEmpty()) cancelFlood(context)
            deleteFiles(listOf(f))
            Log.i(TAG, "the shown list is erased, ${shown.size} notice(s) cancelled, flood ${loaded.flood.isNotEmpty()}") // log-safe: a count and a boolean
        }
    }

    /**
     * The Canari sign-out: [cancelMailNotices] takes every mail notice down, and EVERY list goes in
     * the same locked step - so no list keeps the id of a notice that sign-out removed, and no post
     * lands between the two. The listed notices are cancelled BY ID first: the shade lags a `notify`,
     * so the shade sweep alone could miss one posted a moment before.
     */
    fun signedOut(context: Context, cancelMailNotices: () -> Unit) = dropAll(context, "signed out", cancelMailNotices)

    /**
     * The reader blocked the app's notifications or the mail channel ([MailNoticeBlockReceiver]):
     * Android removed the notices, so every list goes, in the same locked step as any post.
     */
    fun blocked(context: Context, what: String) = dropAll(context, "$what blocked") {}

    /** Every list dropped under the lock, its notices cancelled by id first, then [cancelMore]. */
    private fun dropAll(context: Context, why: String, cancelMore: () -> Unit) {
        synchronized(lock) {
            val lists = MailWatchVault.dir(context).listFiles().orEmpty().filter { it.name.startsWith("shown_") }
            for (f in lists.filter { it.name.endsWith(".json") }) cancelNotices(context, load(context, f).ids)
            cancelSummary(context)
            cancelFlood(context)
            cancelMore()
            deleteFiles(lists)
            Log.i(TAG, "$why: ${lists.size} shown list file(s) dropped with the mail notices") // log-safe: a fixed reason and a count
        }
    }

    private fun deleteFiles(files: List<File>) {
        for (f in files) {
            for (x in listOf(File(f.parentFile, "${f.name.removeSuffix(".tmp")}.tmp"), f)) {
                if (x.exists() && !x.delete()) Log.e(TAG, "ERROR: a shown list file was NOT erased")
            }
        }
    }

    private fun cancelSummary(context: Context) {
        NotificationManagerCompat.from(context).cancel(MAIL_GROUP_SUMMARY_TAG, 0)
    }

    /** The ONE flood notice ([MailWatchBridge.postSummary]: tag [MAIL_SUMMARY_TAG], id 0). */
    private fun cancelFlood(context: Context) {
        NotificationManagerCompat.from(context).cancel(MAIL_SUMMARY_TAG, 0)
    }

    private fun cancelNotices(context: Context, ids: List<Long>) {
        val manager = NotificationManagerCompat.from(context)
        for (id in ids) manager.cancel(MAIL_NOTIFICATION_TAG, id.toInt())
    }
}

/** A mail notice, or the bundle's summary, dismissed by the reader: its delete intent (exported=false). */
class MailNoticeDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != MAIL_SHOWN_ACTION_DISMISSED) {
            Log.e("MailShownNotices", "ERROR: dismiss receiver reached by another action - ignored")
            return
        }
        val userId = intent.getStringExtra(MAIL_SHOWN_EXTRA_USER)
        if (userId == null) {
            Log.e("MailShownNotices", "ERROR: a dismissed notice names no account - ignored")
            return
        }
        MailShownNotices.goneByReader(
            context.applicationContext,
            userId,
            intent.getLongExtra(MAIL_SHOWN_EXTRA_ITEM, -1L),
            intent.getStringExtra(MAIL_SHOWN_EXTRA_TOKEN),
            "dismissed",
        )
    }
}

/**
 * The reader blocked (or unblocked) the app's notifications or one of its channels: explicit
 * broadcasts the system sends to this package only. A block of the app or of the mail channel removed
 * the mail notices, so the shown lists go ([mailShownDroppedByBlock]); anything else changes nothing.
 */
class MailNoticeBlockReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val blocked = intent.getBooleanExtra(NotificationManager.EXTRA_BLOCKED_STATE, false)
        val channelId = intent.getStringExtra(NotificationManager.EXTRA_NOTIFICATION_CHANNEL_ID)
        if (!mailShownDroppedByBlock(intent.action, blocked, channelId)) {
            Log.d("MailShownNotices", "a block-state change that does not touch the mail notices (blocked=$blocked)") // log-safe: a boolean the system sent
            return
        }
        val what = if (intent.action == NotificationManager.ACTION_APP_BLOCK_STATE_CHANGED) "the app's notifications" else "the mail channel"
        MailShownNotices.blocked(context.applicationContext, what)
    }
}
