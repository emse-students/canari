package fr.emse.canari

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_NOTIFICATION_TAG
import fr.emse.canari.mail.MAIL_SHOWN_ACTION_DISMISSED
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_ITEM
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_USER
import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.MailNotice
import fr.emse.canari.mail.mailGroupSummaryAfter
import fr.emse.canari.mail.mailShownAdded
import fr.emse.canari.mail.mailShownGoneBy
import fr.emse.canari.mail.mailShownOf
import fr.emse.canari.mail.mailShownRemoved
import fr.emse.canari.mail.mailShownText
import fr.emse.canari.mail.nativeVaultFileName
import java.io.File

/**
 * THE DURABLE LIST OF THE MAIL NOTICES THE NATIVE WATCH SHOWS, ANDROID'S SIDE (2026-12-01,
 * docs/wiki/mail-client-transport.md#a-notice-goes-when-its-mail-is-read-2026-12-01). The rules are
 * pure in `mail/MailShown.kt`; this object is the file (`mail_watch/shown_<id>.json`, beside the
 * cursor, written atomically) and the notifications.
 *
 * EVERY CHANGE TO THE LIST AND TO THE SHADE IT DESCRIBES RUNS UNDER ONE LOCK: the run posting
 * ([post]), the run's recheck cancelling ([clear]), a notice dismissed ([MailNoticeDismissReceiver])
 * and a notice tapped ([onTapped]). So a dismissal that empties the list and cancels the group
 * summary can never interleave with a post that adds a notice and re-posts that summary: the
 * NotificationManager receives the two in the order the lock gave them.
 */
object MailShownNotices {
    private const val TAG = "MailShownNotices"

    private val lock = Any()

    /** [userId]'s list file, or `null` for an id outside the allowlist (the sealed copy's rule). */
    private fun file(context: Context, userId: String): File? {
        if (nativeVaultFileName(userId) == null) return null
        return File(MailWatchVault.cursorFile(context, userId).parentFile, "shown_$userId.json")
    }

    private fun read(f: File): List<Long> {
        val raw = try {
            f.takeIf { it.exists() }?.readText()
        } catch (e: Exception) {
            Log.e(TAG, "ERROR: the shown list was not read: ${e.javaClass.simpleName}")
            null
        }
        val ids = mailShownOf(raw)
        if (raw != null && ids.isEmpty() && raw.isNotBlank()) Log.d(TAG, "the shown list is empty or of another version")
        return ids
    }

    /** Atomic, as the cursor: a sibling file renamed over it. */
    private fun write(f: File, ids: List<Long>): Boolean = try {
        f.parentFile?.mkdirs()
        val tmp = File(f.parentFile, "${f.name}.tmp")
        tmp.writeText(mailShownText(ids))
        tmp.renameTo(f).also { if (!it) Log.e(TAG, "ERROR: the shown list was not renamed into place") }
    } catch (e: Exception) {
        Log.e(TAG, "ERROR: the shown list was not written: ${e.javaClass.simpleName}")
        false
    }

    /** The ids [userId]'s watch shows. */
    fun shown(context: Context, userId: String): List<Long> {
        val f = file(context, userId) ?: return emptyList()
        return synchronized(lock) { read(f) }
    }

    /**
     * Posts [notices] for [userId]: their ids are written to the list FIRST (a process killed before
     * the post leaves an id whose cancel is a no-op, never an untracked notice), the oldest pushed out
     * beyond the cap has its notice cancelled, then each notice is posted with the tap and delete
     * intents that take it off the list. A list that cannot be written posts nothing untracked: the
     * notices are posted all the same (the reader is told of the mail) and the failure is said.
     */
    fun post(context: Context, userId: String, notices: List<MailNotice>) {
        if (notices.isEmpty()) return
        val f = file(context, userId)
        synchronized(lock) {
            if (f != null) {
                val added = mailShownAdded(read(f), notices.map { it.itemId.toLong() })
                if (write(f, added.shown)) {
                    if (added.pushedOut.isNotEmpty()) {
                        cancelNotices(context, added.pushedOut)
                        Log.i(TAG, "${added.pushedOut.size} oldest notice(s) cancelled: the list is at its cap") // log-safe: a count
                    }
                } else {
                    Log.e(TAG, "ERROR: ${notices.size} notice(s) posted UNTRACKED - they will not be taken down when read")
                }
            } else {
                Log.e(TAG, "ERROR: an account id outside the allowlist - ${notices.size} notice(s) posted untracked")
            }
            for (notice in notices) MailWatchBridge.post(context, notice, userId)
        }
    }

    /**
     * Cancels the notices of [gone], takes them off [userId]'s list and, the list then empty, cancels
     * the group summary. Cancelled first, removed second: a process killed between the two leaves an
     * id whose next cancel is a no-op.
     */
    fun clear(context: Context, userId: String, gone: List<Long>): MailGroupSummary {
        val f = file(context, userId) ?: return MailGroupSummary.KEEP
        synchronized(lock) {
            cancelNotices(context, gone)
            val remaining = mailShownRemoved(read(f), gone.toSet())
            if (!write(f, remaining)) Log.e(TAG, "ERROR: the shown list was not shortened - the next recheck cancels again")
            val summary = mailGroupSummaryAfter(remaining)
            if (summary == MailGroupSummary.CANCEL) {
                NotificationManagerCompat.from(context).cancel(MAIL_GROUP_SUMMARY_TAG, 0)
            }
            return summary
        }
    }

    /**
     * The reader dismissed or tapped the notice [item] of [userId] (the whole bundle for the group
     * summary): it leaves the list, and an empty list takes the summary down. The notice itself is
     * already gone - the system removed it.
     */
    fun goneByReader(context: Context, userId: String, item: Long, how: String) {
        val f = file(context, userId)
        if (f == null) {
            Log.e(TAG, "ERROR: a $how notice names an account outside the allowlist - ignored")
            return
        }
        synchronized(lock) {
            val shown = read(f)
            val gone = mailShownGoneBy(shown, item)
            if (gone.isEmpty()) {
                Log.d(TAG, "a $how notice was not on the list - nothing to do")
                return
            }
            val remaining = mailShownRemoved(shown, gone.toSet())
            if (!write(f, remaining)) Log.e(TAG, "ERROR: the shown list was not shortened after a $how notice")
            val summary = mailGroupSummaryAfter(remaining)
            if (summary == MailGroupSummary.CANCEL) {
                NotificationManagerCompat.from(context).cancel(MAIL_GROUP_SUMMARY_TAG, 0)
            }
            Log.i(TAG, "${gone.size} notice(s) $how by the reader left the list, ${remaining.size} left - summary ${summary.name.lowercase()}") // log-safe: counts, a fixed word, an enum name
        }
    }

    /** A tap's intent ([MainActivity]): a mail notice or the group summary takes itself off the list. */
    fun onTapped(context: Context, intent: Intent?) {
        val userId = intent?.getStringExtra(MAIL_SHOWN_EXTRA_USER) ?: return
        val item = intent.getLongExtra(MAIL_SHOWN_EXTRA_ITEM, -1L)
        goneByReader(context, userId, item, "tapped")
    }

    /**
     * The list goes with the cursor (the switch off, D8, the account's wipe): every notice it names is
     * cancelled, with the summary, since no watch will ever take them down after this.
     */
    fun erase(context: Context, userId: String) {
        val f = file(context, userId) ?: return
        synchronized(lock) {
            val shown = read(f)
            if (shown.isNotEmpty()) {
                cancelNotices(context, shown)
                NotificationManagerCompat.from(context).cancel(MAIL_GROUP_SUMMARY_TAG, 0)
            }
            for (x in listOf(File(f.parentFile, "${f.name}.tmp"), f)) {
                if (x.exists() && !x.delete()) Log.e(TAG, "ERROR: a shown list file was NOT erased")
            }
            Log.i(TAG, "the shown list is erased, ${shown.size} notice(s) cancelled") // log-safe: a count
        }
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
        MailShownNotices.goneByReader(context.applicationContext, userId, intent.getLongExtra(MAIL_SHOWN_EXTRA_ITEM, -1L), "dismissed")
    }
}
