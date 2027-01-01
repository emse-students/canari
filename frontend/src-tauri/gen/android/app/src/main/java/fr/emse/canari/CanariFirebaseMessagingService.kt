package fr.emse.canari

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.net.Uri
import android.os.PowerManager
import android.util.Base64
// THE SERVICE'S `Log` ALSO FEEDS THE IN-APP LOG: every WARN and ERROR line reaches the file the page
// takes (`NativePushLog`, 2026-11-04) - a member's exported log can say why a banner went up blind.
import fr.emse.canari.FcmLog as Log
import fr.emse.canari.mail.MAIL_NOTICE_TAGS
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.FileProvider
import androidx.core.content.pm.ShortcutInfoCompat
import app.tauri.gallery.AvatarAbsence
import app.tauri.gallery.ConversationShortcuts
import app.tauri.gallery.GroupPictures
import app.tauri.gallery.ShortcutIcons
import androidx.core.graphics.drawable.IconCompat
import androidx.work.BackoffPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkRequest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.atomic.AtomicBoolean
import fr.emse.canari.call.RingClosed
import fr.emse.canari.call.RingPhoto
import fr.emse.canari.push.AddLockAnswer
import fr.emse.canari.push.AdmissionCatchUp
import fr.emse.canari.push.AdmissionHold
import fr.emse.canari.push.AlertedMessage
import fr.emse.canari.push.DecryptedRetention
import fr.emse.canari.push.PostRetry
import fr.emse.canari.push.ConversationShortcutIcon
import fr.emse.canari.push.ReactionBanner
import fr.emse.canari.sound.SocialSoundKinds
import fr.emse.canari.push.AwaitedReplies
import fr.emse.canari.push.InFlightReplies
import fr.emse.canari.push.NameLesson
import fr.emse.canari.push.BackgroundJoinAnswer
import fr.emse.canari.push.NativePushAnswer
import fr.emse.canari.push.BackgroundWelcomeAnswer
import fr.emse.canari.push.BlindBannerReport
import fr.emse.canari.push.NoticeBannerTag
import fr.emse.canari.push.CallSoundHold
import fr.emse.canari.push.ChannelBannerAttribution
import fr.emse.canari.push.ChannelBannerAuthor
import fr.emse.canari.push.ChannelReadFrame
import fr.emse.canari.push.ConversationNicknames
import fr.emse.canari.push.SeenTrends
import fr.emse.canari.push.ConversationRef
import fr.emse.canari.push.ChannelReadMark
import fr.emse.canari.push.ServerFetch
import fr.emse.canari.push.HeldFrame
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.push.PlaceholderReplies
import fr.emse.canari.push.SupersededLines
import fr.emse.canari.push.UnshownReason
import fr.emse.canari.push.ConversationShape
import fr.emse.canari.push.UnsendableCause
import fr.emse.canari.push.FallbackLine
import fr.emse.canari.push.ForegroundGuard
import fr.emse.canari.push.GenericBannerLedger
import fr.emse.canari.push.HandedQuickReplies
import fr.emse.canari.push.throwableSite
import fr.emse.canari.push.GroupLocality
import fr.emse.canari.push.GroupPictureAnswer
import fr.emse.canari.push.KeyGroupPushJoin
import fr.emse.canari.push.NotificationLevelGate
import fr.emse.canari.push.OutboxNudge
import fr.emse.canari.push.PushRecoveryLadder
import fr.emse.canari.push.PushShowOutcome
import fr.emse.canari.push.OutboxRetry
import fr.emse.canari.push.QueuedSendAnswer
import fr.emse.canari.push.ReadElsewhereMarks
import fr.emse.canari.push.RepostAlert
import fr.emse.canari.push.SeedFrameLadder
import fr.emse.canari.push.WakeAnswer
import fr.emse.canari.push.WakeOrder
import fr.emse.canari.push.NetworkDiagnostics
import fr.emse.canari.push.HeldStore
import fr.emse.canari.push.WakeLineShade
import fr.emse.canari.push.WakeReplayPasses
import fr.emse.canari.push.DrawnWakes
import fr.emse.canari.push.WakeReport
import fr.emse.canari.push.FixedNotifIds
import fr.emse.canari.push.SocialPushIcon
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

// Local alias: avoids renaming PushContext across every method signature.
private typealias PushContext = MlsContextLoader.PushContext

class CanariFirebaseMessagingService : FirebaseMessagingService() {

    /**
     * An outbox mirror entry (cleartext AppMessage proto, base64). Declared as a nested class of
     * the outer class (not the companion object): Kotlin lifts companion FUNCTIONS to the class
     * name but NOT nested classes, so a companion-nested type is unreachable as
     * `CanariFirebaseMessagingService.OutboxMirrorEntry` from CanariNotificationActionReceiver.
     */
    internal data class OutboxMirrorEntry(
        val id: String,
        val groupId: String,
        val proto: String,
        val sentAt: Long,
        /** Silent send (no recipient notification): true for control events. */
        val silent: Boolean,
        /**
         * Append to the group's shared log. Independent of [silent], and true for every outbox
         * entry: a mutation sent from here must be as durable as one sent from the foreground, or
         * which path delivered it would decide whether an absent device can ever learn about it.
         */
        val durable: Boolean,
        /**
         * A drain learned it will NEVER go from here ([OutboxRetry.Prospect.NEVER]: refused by the
         * server, its group not held, malformed). No native writer deletes it, and every later drain
         * skips it; the page adopts it as a failed message with its Retry, at its next login or
         * its next return to the front (`outboxMirror.ts`). The page's own write keeps it
         * (`outbox_mirror.rs`).
         */
        val unsendable: Boolean = false,
        /**
         * Who wrote the line: `"page"` for the page's outbox (`store_outbox_mirror`), null for a
         * line queued here. The page's write replaces ITS lines and keeps every other one, so a
         * native rewrite must carry this through unchanged - dropped, a page line would read as
         * native and outlive the page's own settlement of it.
         */
        val owner: String? = null,
        /**
         * WHY a drain marked it [unsendable] - an [UnsendableCause.wire], set with the mark and only
         * with it. The page adopts the failure as that cause, not as the 5xx run its parked count
         * otherwise reads as; the page's own write keeps it (`NATIVE_VERDICTS`, `outbox_mirror.rs`).
         */
        val unsendableCause: String? = null,
        /**
         * Only a reaction placement: the author whose devices the frame rings (a clear hint, the emoji
         * stays sealed). Sent as `notifyUserId` so a reaction drained from here rings its author's
         * devices exactly as the foreground flush does (`deliveryForOutboxEntry`).
         */
        val notifyUserId: String? = null,
    )

    companion object {
        const val TAG = "CanariFCM"

        /**
         * The decrypted line of a replayed frame whose post the system server refused, in MEMORY ONLY
         * for at most [DecryptedRetention.MAX_RETRIES] retries (owner, 2026-12-28): MLS is never asked
         * for the same frame twice. A process that dies loses it - the notification with it, never the
         * message. Keyed by the frame's queued id; touched on the push lane only.
         */
        private val postRetention = DecryptedRetention<PushDecrypt.Message>()

        /**
         * Whether [e] is the system server's failure - the binder's `RemoteException` (a
         * `TransactionTooLargeException`, a `DeadObjectException`, a `DeadSystemException` when the
         * system died), as the CAUSE of the RuntimeException `rethrowFromSystemServer` raises (the only form
         * that reaches a `catch (RuntimeException)`: a direct `RemoteException` is a checked one). Classified by TYPE, never
         * by message: anything else is a defect of ours and is settled as failed at once.
         */
        internal fun isSystemServerFault(e: Throwable): Boolean =
            e is android.os.RemoteException || e.cause is android.os.RemoteException

        /**
         * The groups whose push was titled by the name the push carried, said ONCE per process each
         * ([groupTitle]): the `[LEGACY]` line measures the drain until slice C, and a line repeated
         * on every push of one group is one its reader learns to skip.
         */
        private val legacyTitledGroups: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

        /**
         * Seals one push-cache line under the install's native cache key (Rust `native_cache`).
         * Returns null when [cacheKeyB64] is empty or unusable, and the caller then writes NOTHING.
         * On the companion because the notification action receiver writes the cache too.
         */
        external fun nativeSealCacheLine(cacheKeyB64: String, line: String): String?

        /**
         * Whether the page holds the gateway socket the caller's MLS invite arrives on, and so rings
         * an incoming call itself (Rust `page_ring`, stated by the page's socket setter, voided by
         * every new document).
         */
        private external fun nativePageRingsInApp(): Boolean

        /**
         * Seals one quick reply [line] and appends it to `pending_quick_replies.ndjson` in
         * [dataDir], under the lock every Rust reader of that file holds (Rust
         * `hand_quick_reply_in`). Answers a `QuickReplyHandoff` code: [QUICK_REPLY_HANDED],
         * [QUICK_REPLY_NO_KEY] (nothing written - never a reply in the clear) or
         * [QUICK_REPLY_WRITE_FAILED].
         */
        external fun nativeHandQuickReplyToPage(dataDir: String, cacheKeyB64: String, line: String): Int

        /** [nativeHandQuickReplyToPage]'s answers (Rust `QuickReplyHandoff`). */
        const val QUICK_REPLY_HANDED = 0
        const val QUICK_REPLY_NO_KEY = 1
        const val QUICK_REPLY_WRITE_FAILED = 2

        /**
         * Whether the Rust foreground guard holds (`foreground_is_active`) - THE fact a background
         * `mls.bin` write is refused on, so a quick reply typed then goes to the page
         * ([fr.emse.canari.push.QuickReplyRoute]).
         */
        external fun nativeForegroundGuardHolds(): Boolean

        /**
         * Appends one outbox line (JSON, with an `id`) to `outbox_journal.ndjson` in [dataDir] under
         * the Rust journal lock ONLY - never [OUTBOX_LOCK], which a drain holds through its POSTs
         * (Rust `outbox_mirror::append_journal`). Answers a [NativePushAnswer] token: `ok` when the line is
         * durably queued, else `failed:<cause>`.
         */
        external fun nativeAppendOutboxJournal(dataDir: String, line: String): String?

        /**
         * Folds the journal (and every mirror file moved aside unreadable) into the outbox mirror in
         * [dataDir] (Rust `outbox_mirror::fold_into_mirror`). The caller holds [OUTBOX_LOCK]. Answers a
         * [NativePushAnswer] token; anything but `ok` leaves the journal for the next holder.
         */
        external fun nativeFoldOutboxMirror(dataDir: String): String?

        /**
         * The journal's lines not folded yet in [dataDir] - the files being folded, then the
         * journal - read under the Rust journal lock, a LEAF: nothing else is taken while it is
         * held (Rust `outbox_mirror::read_journal_text`). Null when it could not be read.
         */
        external fun nativeReadOutboxJournal(dataDir: String): String?

        /**
         * Replaces the outbox mirror in [dataDir] with [body] DURABLY - a temp file, synced, renamed
         * over, the directory synced - or deletes it when [body] is empty (Rust
         * `outbox_mirror::write_durably`, the one durable write of every platform). Rust's, because
         * a JVM directory sync is refused on Android. The caller holds [OUTBOX_LOCK]. Answers a
         * [NativePushAnswer] token.
         */
        external fun nativeWriteOutboxMirror(dataDir: String, body: String): String?

        /**
         * The ids of the quick replies waiting in `pending_quick_replies.ndjson`, one per line, read
         * under the lock its take holds; null when the file or the key cannot be read.
         */
        external fun nativeQuickReplyIdsWaiting(dataDir: String, cacheKeyB64: String): String?

        /**
         * THE PAGE SETTLED A QUICK REPLY THE RECEIVER HANDED IT (Rust `tell_quick_reply_settled`,
         * from `acknowledge_quick_reply`, or from a take that dropped another account's line):
         * [outcome] is a Rust `QuickReplyOutcome` code. The banner drawn "sending" at the hand-over
         * follows it ([HandedQuickReplies.Settlement]): answered only on the page's DURABLE acceptance
         * (sent, or queued in its outbox), "not sent" on a failure or a loss, still "sending" on a
         * put-back. Returns whether the reply was known here and drawn; false sends the page to show
         * it itself.
         */
        @JvmStatic
        fun quickReplySettledByPage(replyId: String, outcome: Int): Boolean {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.e(TAG, "quickReplySettledByPage: no Application context - reply id=${replyId.take(8)} not drawn")
                return false
            }
            if (!HandedQuickReplies.Settlement.known(outcome)) {
                Log.e(TAG, "quickReplySettledByPage: reply id=${replyId.take(8)} settled with an unknown outcome $outcome - drawn not sent")
            }
            val settlement = HandedQuickReplies.Settlement.of(outcome)
            synchronized(HandedQuickReplyStore.LOCK) {
                val handed = if (settlement.settles) {
                    HandedQuickReplyStore.take(context, replyId)
                } else {
                    HandedQuickReplyStore.peek(context, replyId)
                }
                if (handed == null) {
                    Log.w(TAG, "quickReplySettledByPage: reply id=${replyId.take(8)} is not recorded here - the page shows what became of it")
                    return false
                }
                drawHandedSettlement(context, handed, settlement)
            }
            return true
        }

        /**
         * THE APP'S OUTBOX TOOK A NATIVE QUICK REPLY OVER (Rust `release_native_reply`, from the page's
         * adoption of a mirror line, or its finding the line already sent): the pending line the
         * handler (or a dead handler's sweep) re-posted would stay for good - the drain no longer sees
         * the id - so the in-flight record is dropped and the line removed, [replyDelivered]'s way: a
         * takeover is not a read, only that line goes. Returns whether a record was still held (false:
         * the handler had decided already; the line is cleared all the same). Idempotent.
         */
        @JvmStatic
        fun quickReplyTakenByApp(replyId: String, groupId: String): Boolean {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.e(TAG, "quickReplyTakenByApp: no Application context - reply id=${replyId.take(8)} not cleared")
                return false
            }
            Log.d(TAG, "quickReplyTakenByApp: reply id=${replyId.take(8)} group=${ConversationRef.of(groupId)}")
            return InFlightReplyStore.adopted(context, replyId) { clearPendingReplyLine(context, groupId, replyId) }
        }

        /** Removes the pending line of reply [messageId] from the banner of [groupId] ([replyDelivered]: nothing else goes). */
        internal fun clearPendingReplyLine(context: Context, groupId: String, messageId: String) =
            replyDelivered(context, groupId, messageId)

        /**
         * THE REPLIES OF [accountId] NO TAKE CAN SETTLE ANY MORE (Rust `unclaimed_quick_replies`):
         * recorded as handed over and absent from the file, so a page life took each one. Answered as
         * ids, one per line, and NOTHING is drawn here: only the page knows whether it holds the
         * reply durably (its outbox, its message row - the reply's id IS its message id), so the page
         * settles each one through [quickReplySettledByPage]: sent or pending, failed, or lost when it
         * holds nothing (review of #3927: deciding "lost" here drew "retype it" over a reply that had
         * been sent, and the member sent it twice). Null when the file cannot be read: nothing is
         * answered, and the records stay for the next ask.
         */
        @JvmStatic
        fun unclaimedHandedQuickReplies(accountId: String): String? {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.e(TAG, "unclaimedHandedQuickReplies: no Application context - nothing answered")
                return null
            }
            synchronized(HandedQuickReplyStore.LOCK) {
                val records = HandedQuickReplyStore.all(context)
                if (records.none { it.accountId == accountId }) {
                    Log.d(TAG, "unclaimedHandedQuickReplies: no reply of this account recorded - none to settle")
                    return ""
                }
                val waiting = nativeQuickReplyIdsWaiting(
                    MlsContextLoader.tauriDataDir(context).absolutePath,
                    NativeCacheKey.retrieve(context),
                )
                if (waiting == null) {
                    Log.e(TAG, "unclaimedHandedQuickReplies: the waiting replies could not be read - nothing answered, the records kept")
                    return null
                }
                val unclaimed = HandedQuickReplies.unclaimed(records, accountId, waiting.lines().filter { it.isNotEmpty() }.toSet())
                Log.i(TAG, "unclaimedHandedQuickReplies: ${unclaimed.size} reply(ies) a page life took and never settled - the page weighs each against what it holds") // log-safe: a count, no content
                return unclaimed.joinToString("\n") { it.replyId }
            }
        }

        /** Draws [settlement] on the banner of [handed]. The caller holds [HandedQuickReplyStore.LOCK]. */
        private fun drawHandedSettlement(
            context: Context,
            handed: HandedQuickReplies.Handed,
            settlement: HandedQuickReplies.Settlement,
        ) {
            val id = handed.replyId.take(8)
            when (settlement) {
                HandedQuickReplies.Settlement.ANSWERED -> {
                    Log.i(TAG, "drawHandedSettlement: reply id=$id held by the page - answered group=${ConversationRef.of(handed.groupId)}")
                    answerReplyNotification(context, handed.groupId, handed.replyId, handed.text, handed.repliedAt, 0L, handed.notifiedAt, handed.notifiedServerAt)
                }
                HandedQuickReplies.Settlement.STILL_SENDING ->
                    Log.d(TAG, "drawHandedSettlement: reply id=$id put back by the page - still sending group=${ConversationRef.of(handed.groupId)}")
                HandedQuickReplies.Settlement.NOT_SENT_IN_APP -> {
                    Log.w(TAG, "drawHandedSettlement: reply id=$id failed in the page's queue - not sent, its retry is in the app group=${ConversationRef.of(handed.groupId)}")
                    repostReplyPending(context, handed.groupId, handed.replyId, handed.text, handed.notifiedAt, handed.notifiedServerAt, ReplyLine.NOT_SENT_IN_APP)
                }
                HandedQuickReplies.Settlement.NOT_SENT_RETYPE -> {
                    Log.w(TAG, "drawHandedSettlement: reply id=$id LOST - not sent, to be typed again group=${ConversationRef.of(handed.groupId)}")
                    repostReplyPending(context, handed.groupId, handed.replyId, handed.text, handed.notifiedAt, handed.notifiedServerAt, ReplyLine.NOT_SENT_RETYPE)
                }
            }
        }

        /**
         * The line a quick reply leaves on its banner while it is not answered. [awaited]: it carries
         * the reply's id ([LINE_PENDING_REPLY_ID]) - a delivery or a settlement of that id replaces
         * it; a line not awaited says something final, which nothing native will clear.
         */
        internal enum class ReplyLine(val text: Int, val awaited: Boolean) {
            /** Queued in the native outbox: its retry is scheduled. */
            RETRYING(R.string.notif_reply_pending, true),

            /** Handed to the page in front, which has not settled it yet. */
            SENDING(R.string.notif_reply_sending, true),

            /** Nothing will send it: not handed over, or lost - the user types it again. */
            NOT_SENT_RETYPE(R.string.notif_reply_not_sent_retype, false),

            /** Failed in the page's queue: the app shows it with its Retry. */
            NOT_SENT_IN_APP(R.string.notif_reply_not_sent_in_app, false),
        }

        /**
         * WHETHER THE OPEN APP RINGS THIS CALL ITSELF - the one question the native ring asks before
         * it stands back. The app being in front is not the answer: at the PIN gate the page holds
         * no socket, the server skips the caller's invite (a transport frame, delivered to an online
         * device only), and nothing rang at all while the push was dropped for the app being in
         * front (Mi 9T, 1.5.2-alpha.3, 2026-10-31). A signed-in page in front holds the socket and
         * rings from the invite; ringing natively too would ring the call twice.
         */
        private fun foregroundPageRings(): Boolean = MainActivity.isInForeground && nativePageRingsInApp()

        /** The `open_graine_push` refusals that accuse somebody, rather than miss a seed. */
        private val GRAINE_V2_REFUSALS =
            setOf("author-mismatch", "signature-missing", "signature-refused")

        /**
         * The one thread on which every push that touches `mls.bin` runs. See
         * [runSerializedWithWakeLock] for what it replaced and why.
         *
         * It lives in the companion object because the FCM service object is recreated per
         * delivery: a lane held as an instance field would be a new lane per push, which is the
         * unbounded thread-per-push it exists to prevent, wearing a queue as a disguise.
         */
        private val MLS_PUSH_LANE: ExecutorService =
            Executors.newSingleThreadExecutor { r -> Thread(r, "canari-fcm-mls").also { mlsLaneThread = it } }

        /**
         * The lane's one thread, so [runSerializedWithWakeLock] knows a RE-QUEUE OF THE SAME FRAME
         * behind its Welcome, made on the lane, which goes straight back to it - everything else,
         * new work a lane task spawns included, takes a [WAKE_ORDER] ticket.
         */
        @Volatile private var mlsLaneThread: Thread? = null

        /**
         * Where wake-up fetches run - OFF [MLS_PUSH_LANE], which they would otherwise hold for a
         * network round trip each. Four threads: a burst fetches in parallel, and the frames are
         * still dispatched in arrival order by [WAKE_ORDER]. Bounded, so a burst queues here rather
         * than becoming a thread per push. Companion-scoped for the reason the lane is.
         */
        private val WAKE_FETCH_POOL: ExecutorService =
            Executors.newFixedThreadPool(4) { r -> Thread(r, "canari-fcm-wake") }

        /**
         * Where the HTTP call of a wake fetch runs, so the fetch thread can hold it to
         * [WAKE_FETCH_DEADLINE_MS] as a WHOLE: `connectTimeout` does not cover the DNS lookup, and
         * `readTimeout` bounds each read, not the response. A call past its deadline is disconnected
         * and abandoned; a DNS lookup cannot be interrupted, so its thread ends with the lookup -
         * which is why this pool is not the fetch pool.
         */
        private val WAKE_HTTP_POOL: ExecutorService =
            Executors.newCachedThreadPool { r -> Thread(r, "canari-fcm-wake-http") }

        /**
         * THE BOUND OF ONE WAKE TICKET, COUNTED FROM THE PUSH'S ARRIVAL: queueing for a fetch thread,
         * DNS, connect and the last byte all fit in it, and the ticket is settled when it runs out
         * whatever the fetch is doing ([WAKE_ORDER]'s deadline). Twice the 5 s connect + 5 s read a
         * healthy call is allowed. Past it the wake is a failure, logged at ERROR, never retried.
         */
        private const val WAKE_FETCH_DEADLINE_MS = 20_000L

        /** The wake lock of one fetch is what is left of its budget, plus this, to settle its ticket. */
        private const val WAKE_FETCH_WAKELOCK_MARGIN_MS = 10_000L

        /**
         * What the FETCH may spend of its ticket's [WAKE_FETCH_DEADLINE_MS], strictly less than all
         * of it: the fetch gives up first and settles its own ticket with the phase it stalled in,
         * so a timeout is one accusing line (the fetch's), and the deadline is left to settle only
         * a fetch that never got a thread. The 2 s between them are for the fetch to settle.
         */
        private const val WAKE_FETCH_BUDGET_MS = WAKE_FETCH_DEADLINE_MS - 2_000L

        /**
         * Where every wake ticket's deadline fires, [WAKE_FETCH_DEADLINE_MS] after the push ARRIVED.
         * One thread: a deadline only settles a ticket, which is a map write and the release of
         * whatever is now at the head - nothing here waits on the network.
         */
        private val WAKE_DEADLINES: java.util.concurrent.ScheduledExecutorService =
            Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "canari-fcm-wake-deadline") }

        /**
         * The ARRIVAL ORDER of every push bound for [MLS_PUSH_LANE], wake-up or full, kept across the
         * wake-ups' parallel fetches - and bounded: no wake ticket stays unsettled longer than
         * [WAKE_FETCH_DEADLINE_MS] after it arrived, so nothing waits longer than that behind the
         * latest wake ahead of it. See [WakeOrder].
         */
        private val WAKE_ORDER = WakeOrder(WAKE_FETCH_DEADLINE_MS) { delayMs, task ->
            WAKE_DEADLINES.schedule({
                // A scheduled executor swallows what a task throws; this is the only place it shows.
                try {
                    task()
                } catch (e: Throwable) {
                    Log.e(TAG, "[PUSH_WAKE] an action released by a deadline threw: ${throwableSite(e)}")
                }
            }, delayMs, TimeUnit.MILLISECONDS)
        }

        /**
         * The ONE id every "could not be loaded" notification is posted under: a burst of failed
         * fetches is one notification that says so, not one per frame - they all say the same thing
         * and all open the same place.
         */
        private const val WAKE_UNAVAILABLE_NOTIF_ID = FixedNotifIds.WAKE_UNAVAILABLE

        /** The extra the "could not be loaded" line carries its identity in ([WakeLineShade]). */
        private const val EXTRA_WAKE_LINE_ID = "fr.emse.canari.WAKE_LINE_ID"

        /** The one thread a pass over the held wakes waits on ([WakeReplayPasses]); it blocks, nothing else does. */
        private val WAKE_PASS_THREAD: ExecutorService =
            Executors.newSingleThreadExecutor { r -> Thread(r, "canari-wake-pass") }

        /**
         * The held wakes' passes: ONE at a time, a probe first, then two at a time - half of
         * [WAKE_FETCH_POOL], which live wakes share - stopped at the first fact about the device.
         */
        private val WAKE_PASSES = WakeReplayPasses(batchSize = 2) { WAKE_PASS_THREAD.execute(it) }

        /** Whether this process watches for the network's recovery ([watchRecovery]): once per process. */
        private val RECOVERY_WATCHED = AtomicBoolean(false)

        /** The admissions a run holds on the lane in this process run, by envelope id ([AdmissionHold.InFlight]). */
        private val ADMISSIONS_IN_FLIGHT = AdmissionHold.InFlight()

        /**
         * How many Welcomes for each group are queued on [MLS_PUSH_LANE] and not yet finished.
         *
         * THE PROOF THE WELCOME-RACE RETRY NEVER HAD. A frame for a group this device is being
         * Welcomed into can reach the lane BEFORE its Welcome - the server fans the admitter's
         * first frames out while the Welcome is still being sent - and the ladder then slept
         * 3 x 1.8 s waiting for a join that could not happen: the Welcome was queued BEHIND it on
         * this single thread. Measured on NOTIF-21, 2026-09-28: two key-group frames spent ten
         * seconds each asleep in front of their own Welcome, which joined 24 s after it arrived.
         *
         * Counted when the task is HANDED TO THE LANE - inside its [WakeOrder] release, right
         * before `execute` - and released when its task ENDS, whatever the outcome. So a count above
         * zero means "a Welcome for this group is ON the lane behind you", and a frame re-queued
         * then runs after it; a Welcome still waiting on an earlier wake is not counted, because
         * nothing behind it on the lane can be waiting for it. One re-queue per
         * Welcome at most: by the time the re-queued frame runs, the Welcome has released it.
         */
        private val WELCOMES_ON_LANE = java.util.concurrent.ConcurrentHashMap<String, Int>()

        /** High-priority channel: DMs and group messages (sound + vibration). */
        const val CHANNEL_MESSAGES = "canari_messages_v3"

        /** Normal-priority channel: reactions and other post activity (silent). */
        const val CHANNEL_SOCIAL   = "canari_social"

        /**
         * The channel a social push is filed on, hence its sound (owner, 2026-12-09 and 2026-12-13):
         * a form or booking notice, a comment, a new post, a reaction to a post or a follower have
         * a house sound; everything else (agenda, lives, birthdays, bookings) stays silent. The key
         * lists are [SocialSoundKinds], mirrored by `push-payload.ts` and `canari_push.mm`.
         */
        internal fun socialChannelFor(msgType: String?, commentId: String?, contentKey: String?): String =
            when (SocialSoundKinds.kindOf(msgType, commentId, contentKey)) {
                SocialSoundKinds.Kind.FORM -> CHANNEL_FORMS
                SocialSoundKinds.Kind.COMMENT -> CHANNEL_COMMENTS
                SocialSoundKinds.Kind.POST -> CHANNEL_POSTS
                SocialSoundKinds.Kind.ENGAGEMENT -> CHANNEL_ENGAGEMENT
                SocialSoundKinds.Kind.SILENT -> CHANNEL_SOCIAL
            }

        /**
         * Normal-priority channel: a new post or repost, with the "post" gazouillis (owner,
         * 2026-12-13). A new id because [CHANNEL_SOCIAL] was created silent and a channel's sound
         * is immutable; it carries the importance the user gave [CHANNEL_SOCIAL].
         */
        const val CHANNEL_POSTS = "canari_posts"

        /**
         * Normal-priority channel: a reaction to a post, a follow request or its acceptance, a campus
         * trend, with the "social" pips (owner, 2026-12-13). The agenda, lives, birthdays and bookings
         * stay on the silent [CHANNEL_SOCIAL].
         */
        const val CHANNEL_ENGAGEMENT = "canari_engagement"

        /** Normal-priority channel: "a new device was added to your account", with the "device" gazouillis (owner, 2026-12-13). */
        const val CHANNEL_DEVICE = "canari_device"

        /** Normal-priority channel: the pending-send nudge, with the "sync" gazouillis (owner, 2026-12-13). */
        const val CHANNEL_SYNC = "canari_sync"

        /**
         * Normal-priority channel: a comment or reply on MY post or comment, with the "comment"
         * gazouillis (owner, 2026-12-09). Split from [CHANNEL_SOCIAL] because a channel's sound is
         * immutable and the rest of the social traffic stays silent.
         */
        const val CHANNEL_COMMENTS = "canari_comments"

        /**
         * Normal-priority channel: form and booking reminders, with the "confirm" gazouillis. A new
         * id (`_v2`) because the first channel was created silent and a sound cannot be added later.
         */
        const val CHANNEL_FORMS    = "canari_forms_v2"

        /**
         * Max-priority channel: incoming call rings (WP-XP-5, ringtone + bypass-DND request), with
         * Canari's own ring since 2026-11-01 - a new id, because a channel's sound is immutable. The
         * id lives in the pure [fr.emse.canari.call.IncomingRing], where its JVM test holds it.
         */
        const val CHANNEL_CALLS    = fr.emse.canari.call.IncomingRing.CHANNEL_ID

        /** High-priority channel: messages that @-mention the user (WP-XP-5, bypass-DND request). */
        const val CHANNEL_MENTIONS = "canari_mentions_v3"

        const val PREFS_NAME    = "canari_prefs"
        const val KEY_FCM_TOKEN = "fcm_token"

        /** Notification quick actions (WP-XP-1): reply inline / mark as read from the shade. */
        const val ACTION_QUICK_REPLY = "fr.emse.canari.ACTION_QUICK_REPLY"
        const val ACTION_MARK_READ   = "fr.emse.canari.ACTION_MARK_READ"
        const val EXTRA_GROUP_ID     = "groupId"
        /**
         * The `sentAt` of the newest message the notification is about, in ms, as stated by its
         * SENDER. Carried in the action intents so "mark as read" and a quick reply can name the
         * instant they acknowledge without looking anything up - see
         * [CanariNotificationActionReceiver.sendReadWatermark] for why a lookup was wrong.
         */
        const val EXTRA_SENT_AT      = "sentAt"
        /**
         * The SERVER's `createdAt` of that same message, in ms, 0 when the notification does not
         * know it. The conversation is ordered and read on the server's clock (readState.ts, owner
         * 2026-10-31), so the shade's read mark states it beside [EXTRA_SENT_AT]: the frame carries
         * it as `serverAt` and `read_watermarks.ndjson` as a second field.
         */
        const val EXTRA_SERVER_AT    = "serverAt"

        /**
         * The instants a message line of the shade carries in its own extras, written when this side
         * posts it ([showMessageNotification]): the sender's and the server's. They are what a read
         * on another device is weighed against before the banner is removed
         * ([ReadElsewhereMarks.recordThenCancel]) - the shade's own record of what it shows, which
         * survives the process, unlike anything held in memory here.
         */
        const val LINE_SENT_AT = "canari.line.sentAt"
        /** The sender's id on a line, so the in-shade match tells two senders of one instant apart ([AlertedMessage]). */
        const val LINE_SENDER_ID = "canari.line.senderId"
        const val LINE_SERVER_AT = "canari.line.serverAt"

        /**
         * Set on this account's ANSWER drawn on a banner after a quick reply
         * ([answerReplyNotification]): every read covers it ([ReadElsewhereMarks.Line.own]).
         */
        const val LINE_OWN = "canari.line.own"

        /**
         * Set on a generic "Nouveau message" line standing in for a message this device could not open
         * ([showMessageNotification]'s `showsMessage` false). Read back from the shade's newest line
         * to decide whether the system may suggest answers ([PlaceholderReplies]).
         */
        const val LINE_PLACEHOLDER = "canari.line.placeholder"

        /**
         * Whether the newest line SOMEBODY ELSE wrote in [lines] is a placeholder ([LINE_PLACEHOLDER]):
         * this account's answers ([LINE_OWN]) and pending replies ([LINE_PENDING_REPLY]) are skipped
         * ([PlaceholderReplies.newestIsPlaceholder]).
         */
        internal fun newestIsPlaceholder(lines: List<NotificationCompat.MessagingStyle.Message>): Boolean =
            PlaceholderReplies.newestIsPlaceholder(lines.map {
                PlaceholderReplies.Line(
                    placeholder = it.extras.getBoolean(LINE_PLACEHOLDER, false),
                    own = it.extras.getBoolean(LINE_OWN, false) || it.extras.getBoolean(LINE_PENDING_REPLY, false),
                )
            })

        /**
         * Set on the PENDING REPLY drawn in the shade (this account's inline send that has not gone
         * out): no read on another device covers it, so a banner holding one stays - it is the only
         * place that says "not sent yet". Explicit, never inferred from a name a peer may share.
         */
        const val LINE_PENDING_REPLY = "canari.line.pendingReply"

        /**
         * The message id of the pending reply a [LINE_PENDING_REPLY] line stands for: its delivery,
         * by whichever drain sends it, clears that line ([replyDelivered]).
         */
        const val LINE_PENDING_REPLY_ID = "canari.line.pendingReplyId"

        /** The user swiped a conversation notification away ([bannerDismissedIntent]). */
        const val ACTION_BANNER_DISMISSED = "fr.emse.canari.ACTION_BANNER_DISMISSED"

        /** The id of the notification the user swiped away, on [ACTION_BANNER_DISMISSED]. */
        const val EXTRA_BANNER_NOTIF_ID = "bannerNotifId"
        const val KEY_TEXT_REPLY     = "canari_quick_reply_text"

        /** Incoming-call ring (WP-XP-5): decline action + extras for the ring notification. */
        const val ACTION_CALL_DECLINE = "fr.emse.canari.ACTION_CALL_DECLINE"
        const val EXTRA_CALL_ID       = "callId"
        /** `CallEndReason.CALL_END_REASON_DECLINED` in libs/proto/canari.proto: the callee refused the ring. */
        const val CALL_END_REASON_DECLINED = 2

        /**
         * Mirrors CALLS_NATIVE_RING_COMPILED in frontend/src/lib/features.ts (CALLS_COMPILED until
         * 2026-10-21) - the native ring as the store binaries carry it, ON since the owner's
         * decision of 2026-10-30 (1.5.2). Duplicated rather than read from the webview because this
         * service handles pushes while no webview exists. It moves with USE_FULL_SCREEN_INTENT in
         * AndroidManifest.xml - Play gates that permission on the app being a calling app, exactly
         * as App Review gates the iOS `voip` background mode.
         * `callsCompiled.test.ts` fails if any of the four ring switches disagrees with features.ts.
         *
         * It gates the native RING and nothing else. It used to decide whether a silent push was
         * decrypted at all - 10.7 s of Argon2 per frame on a Mi 9T (NOTIF-11, 2026-09-07) - so
         * turning calls on would have reopened that lane; the silent guard in `handleMlsFrame` no
         * longer reads it (2026-10-18), and says why.
         */
        private const val CALLS_ENABLED = true

        /** A ring is abandoned after 60s (same order as the OS phone app). */
        /** How long a ring lasts at most; the call screen bounds itself by it too. */
        internal const val CALL_RING_TIMEOUT_MS = 60_000L

        /** Distinct ID range for ring notifications (stable per callId, far above the counters). */
        private const val CALL_NOTIF_ID_BASE = 700_000

        // The calls whose native ring is up live in `CallRingPlayer.rings` ([RingSequencer]), the one
        // state the native ring and the in-app player share: a ring delivered twice (FCM may
        // redeliver) rings once, and a call the app rings, or one that ended, is never posted.

        // Starts at 10_000 to avoid overlapping the stable IDs (1000-9998) or the summary (9999).
        private val notificationIdCounter = java.util.concurrent.atomic.AtomicInteger(10_000)

        /** Avatar file cache validity duration: 24 hours. */
        private const val AVATAR_CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1_000L

        /** Maximum number of entries kept in fcm_message_cache.ndjson. */
        private const val MAX_FCM_CACHE_ENTRIES = 50

        /** The event the page takes the cache on (`NATIVE_FCM_CACHE_EVENT`, `fcmCacheSignal.ts`). */
        private const val FCM_CACHE_EVENT = "canari:fcm-cache"

        /** Lock protecting concurrent writes to fcm_message_cache.ndjson. */
        private val CACHE_LOCK = java.util.concurrent.locks.ReentrantLock()

        /**
         * Lock protecting getStableNotifId: the read-increment-write of the SharedPreferences
         * counter is not atomic, hence the race between parallel FCM threads.
         */
        private val NOTIF_ID_LOCK = Any()

        /**
         * A channel push whose ciphertext this device cannot open YET, held until its seed lands.
         *
         * @property data         the push frame verbatim, because the retry asks it the same questions.
         * @property genericStamp the MessagingStyle instant of the generic line posted in its place,
         *                        0 while that post is still in flight - which is what tells the
         *                        drain below to leave this entry to the posting path instead.
         */
        private class PendingChannelFrame(val data: Map<String, String>) {
            var genericStamp: Long = 0L
        }

        /**
         * How many unopenable channel frames are held at once.
         *
         * CAPACITY, NOT A CLOCK. Nothing here expires: an entry leaves when its seed arrives and it
         * is redrawn, or when a newer frame pushes it out. A frame whose key material never comes
         * is a frame the app could never have opened, and holding it costs one small map entry
         * until the eighth message after it - which is well past any shade, `MAX_NOTIF_MESSAGES`
         * being 6.
         */
        private const val MAX_PENDING_CHANNEL_FRAMES = 8

        /** The registry itself, bounded by insertion order. Every access holds [PENDING_CHANNEL_LOCK]. */
        private val PENDING_CHANNEL_FRAMES =
            object : LinkedHashMap<String, PendingChannelFrame>(16, 0.75f, false) {
                override fun removeEldestEntry(
                    eldest: MutableMap.MutableEntry<String, PendingChannelFrame>,
                ): Boolean {
                    val full = size > MAX_PENDING_CHANNEL_FRAMES
                    if (full) {
                        // ACCUSING, because reaching it means eight key frames in a row did not
                        // arrive: the banner for this message will stay generic for ever.
                        Log.w(TAG, "pendingChannelFrames: registry full -> dropped ${eldest.key}, its banner stays generic")
                    }
                    return full
                }
            }

        /**
         * Held across BOTH the seed lookup and the registry write, which is the whole point.
         *
         * The two paths USED to overlap by construction - `handleChannelMessage` ran on its own
         * `fcm_channel` thread and the absorber on the MLS lane. Since channel-encryption section 19
         * both run on the MLS lane, so the window this lock closed (a lookup that missed, the seed
         * stored, THEN the registration) cannot open any more; with the `genericStamp == 0` claim
         * in the drain and `arrivedMeanwhile` in the handler, it is the last of the two-lane
         * machinery. It all serves the HOLD alone, which only a push with no seed frame reaches -
         * a sender older than section 19 - and it leaves with that population
         * ([legacy-compatibility](../../../../../../../../../../docs/wiki/legacy-compatibility.md)).
         */
        private val PENDING_CHANNEL_LOCK = Any()

        /** Android group key to bundle message notifications under a single line. */
        private const val GROUP_KEY_MESSAGES = "canari_messages_group"

        /** Reserved ID for the group summary notification (must not collide with getStableNotifId). */
        private const val GROUP_SUMMARY_ID   = FixedNotifIds.GROUP_SUMMARY

        /**
         * Reserved ID for the "messages pending sync" nudge: withdrawn when the outbox mirror empties
         * ([settleOutboxNudgeLocked]), and on the messages channel, so the app's open clears it too.
         */
        private const val OUTBOX_NUDGE_NOTIF_ID = FixedNotifIds.OUTBOX_NUDGE

        /** Reserved ID for the "a new device was added to your account" notification. */
        private const val NEW_DEVICE_NOTIF_ID = FixedNotifIds.NEW_DEVICE

        /** App-private cleartext mirror of the outbox (written by the TS) drained by the background send. */
        private const val OUTBOX_PENDING_FILE = "outbox_pending.ndjson"

        /** List of messageIds delivered in the background (read then cleared by the TS at login). */
        private const val OUTBOX_SENT_FILE = "outbox_sent.ndjson"

        /**
         * How many queued messages one drain takes on. The cap is on the ENCRYPT, deliberately:
         * encrypting consumes a ratchet generation whether or not the frame is ever POSTed, so
         * encrypting a backlog the drain has no time to deliver would run this sender's generation
         * far ahead of what the peer receives - eventually past OpenMLS's maximum forward distance,
         * which no retry can repair. Whatever is left over is not touched at all and is drained
         * next time (FCM, boot, or OutboxRetryWorker), so a backlog of any size converges across
         * successive drains. iOS twin: kCanariDrainMaxBatch.
         */
        private const val DRAIN_MAX_BATCH = 100

        /**
         * Wall-clock budget for the POST half of an outbox drain. A BroadcastReceiver holding
         * goAsync() is killed by the OS at 60 s whatever it is doing, and the drain also has to pay
         * for the token re-registration and the batch encrypt before it gets here. Exceeding it is
         * not an error - the remainder stays queued - but unlike the batch cap it does leave already
         * encrypted frames unsent, so it is the safety net for a slow network rather than the
         * normal exit. iOS twin: kCanariDrainPostBudgetMs.
         */
        private const val DRAIN_POST_BUDGET_MS = 35_000L

        /**
         * How many deliveries may accumulate before the mirror is rewritten. The mirror is the only
         * record of what is still owed, so between two rewrites a hard kill re-sends everything
         * already delivered - this bounds that window instead of letting it be the whole backlog.
         */
        private const val DRAIN_CHECKPOINT_EVERY = 25

        /**
         * The inline mention token a decrypted body carries: `@[` + 64 lowercase hex + `]`, or the
         * `@[everyone]` a picked `@tous` writes (`NotificationLevelGate.EVERYONE_TOKEN`).
         *
         * Spelt once and used twice - to decide whether a message names ME (which chooses the
         * notification channel) and to render the tokens for a reader. It used to be spelt only as
         * the literal `"@[" + myUserId + "]"`, which answers the first question and cannot answer
         * the second at all.
         */
        private val MENTION_TOKEN = Regex("@\\[([0-9a-fA-F]{64}|everyone)\\]", RegexOption.IGNORE_CASE)

        /** Maximum number of messages stacked in a per-conversation MessagingStyle notification. */
        private const val MAX_NOTIF_MESSAGES = 6

        /**
         * Number of decrypt retries when the 1st message of a new conversation arrives before
         * the concurrent Welcome push has joined the group (or while it holds MlsStateLock).
         * Avoids showing a generic "Nouveau message de X" fallback.
         */
        /**
         * The silent-skip explains itself ONCE PER PROCESS, and then stops.
         *
         * It fired per message first, and a campaign row recorded it three times as unexplained
         * dirt within a minute. It states a COMPILE-TIME CONSTANT: a line that says the same thing
         * on every message for the life of the build is one its reader learns to skip, and the one
         * a real defect then hides behind. Once is what a reader needs to understand why a silent
         * push produced nothing; the second is noise.
         *
         * In the companion object because the service object is recreated per delivery - an
         * instance field would reset on every push and say it once PER PUSH, which is the thing
         * being fixed. Same reason as [MLS_PUSH_LANE].
         */
        private val silentSkipExplained = AtomicBoolean(false)

        /**
         * What the app's coming to the front retires - AND WHAT IT DOES NOT (owner, 2026-11-21:
         * "N'effacer que les lues"). Opening the app used to cancel EVERY message, mention and
         * reaction banner, read or not, so a banner for a conversation nobody had opened was gone a
         * second after the app came up (Mi 9T, `1.7.3-alpha.3`). A message, mention or reaction banner
         * now goes only when ITS CONVERSATION is read or ended - never because the app came up:
         * opened on this device (the page's `read_here` hand-over, `readElsewhereFromWebSocket`), read
         * on another (`read_watermark` / `channel.read` / the silent-from-self push), answered or
         * marked read from the banner, and ended - deleted, left, excluded, the salon or community
         * gone - by the page's observation of the conversation list (`conversation_ended`).
         *
         * What it still retires is what the open app TAKES OVER, each by the event that makes it so:
         * - the incoming-call RINGS (channel [CHANNEL_CALLS]): the in-app overlay rings now, and the
         *   ring's own screen must never outlive it;
         * - the notices on the messages channel that INVITE TO OPEN THE APP, which opening satisfies:
         *   the outbox nudge, "a new device was added" and the background worker's failure notice.
         *   The wake-up push's "could not be loaded" line is NOT here: it goes with [retireWakeLine],
         *   which the held-frame takeover calls only while no held ENVELOPE wake stands behind it.
         *   None names a conversation, so no conversation event could ever retire them.
         * No missed-call notification exists, so no call banner can stay behind. The group summary
         * follows its children (`refreshBadgeSummary` at every conversation cancel).
         */
        fun retireTakenOverNotifications(context: Context) {
            try {
                val manager =
                    context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                // The rings' notifications, found by channel in the shade - the ring record below
                // only knows the ones this process posted.
                for (sbn in manager.activeNotifications) {
                    if (sbn.notification.channelId == CHANNEL_CALLS) manager.cancel(sbn.id)
                }
                // Ring dedupe entries die with their notifications, so a re-ring can post again -
                // and so does each ring's call screen, which must never outlive its ring. Under the
                // rings' lock, so a post cannot land between the snapshot above and this clear.
                CallRingPlayer.rings.clearNative { ringing ->
                    manager.cancel(callNotifId(ringing))
                    IncomingCallActivity.finishFor(ringing, "the app came to the foreground")
                }
                CallRingAnswer.forgetAll(context)
                // The notices that ask to open the app: it is open.
                for (id in listOf(OUTBOX_NUDGE_NOTIF_ID, NEW_DEVICE_NOTIF_ID, FixedNotifIds.BACKGROUND_FAILURE)) {
                    manager.cancel(id)
                }
                Log.d(TAG, "retireTakenOverNotifications: rings and the open-the-app notices retired - message, mention and reaction banners stay until their conversation is read or ended")
            } catch (e: Exception) {
                Log.w(TAG, "retireTakenOverNotifications: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
            }
        }

        /**
         * Withdraws the wake-up push's "could not be loaded" line ([WAKE_UNAVAILABLE_NOTIF_ID]): the
         * queue it asked to drain is draining now. Called by [HeldFrameWorker] under the hold's
         * lock, only when no held VISIBLE envelope wake stands behind the line ([HeldFrames.visibleEnvelopeWakesHeld]): a held silent admission draws nothing.
         */
        fun retireWakeLine(context: Context) {
            try {
                (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(WAKE_UNAVAILABLE_NOTIF_ID)
                Log.d(TAG, "retireWakeLine: the could-not-be-loaded line withdrawn")
            } catch (e: Exception) {
                Log.w(TAG, "retireWakeLine: ${e.javaClass.simpleName}")
            }
        }

        // --- Shared with CanariNotificationActionReceiver (quick reply / mark as read) ---------
        //
        // These take an explicit `context`/`service` instead of an implicit Service-as-Context
        // receiver so the notification-action BroadcastReceiver can reuse the exact same
        // outbox-drain and notification-cancel logic as the FCM service, with zero duplication.
        // `service` only backs the JNI-bound `nativeSendMessagesBackground` call (native code
        // never touches Context/Service framework state), so a bare `CanariFirebaseMessagingService()`
        // instance - never `attachBaseContext`-ed - is safe to pass there, but NOT as `context`.

        /**
         * Retrieves the push secret. `pending_push_secret.txt` WINS over the Keystore whenever it
         * exists, because it is newer by construction: `POST /mls/push/register` mints a fresh
         * secret on EVERY call and invalidates the previous one server-side, the WebView writes
         * that secret to the file (`store_push_secret`), and the only thing that ever moves the
         * file into the Keystore is [CanariApplication.processPendingPushSecret] - which runs once
         * per process, at `onCreate`, i.e. strictly BEFORE the registration that wrote the file.
         *
         * Reading the Keystore first therefore returned the PREVIOUS process's secret for the whole
         * life of a process, and the server answered 403 to every background send made from a
         * merely backgrounded app. A killed app hid it: FCM starts a fresh process, `onCreate`
         * migrates the file, and the Keystore is fresh again. That asymmetry is the whole of
         * "the notification quick reply is broken" (WP-NOTIF-1).
         *
         * The file is consumed here exactly as at startup - stored into the Keystore, zeroed over
         * its own byte length, deleted - so the two paths converge on one representation and the
         * file's presence never means anything but "newer than the Keystore".
         */
        internal fun retrievePushSecret(context: Context): String? {
            synchronized(PushSecretKeystore.handoffLock) {
                try {
                    val file = File(MlsContextLoader.tauriDataDir(context), "pending_push_secret.txt")
                    if (file.exists()) {
                        val rawBytes = file.readBytes()
                        val secret = rawBytes.toString(Charsets.UTF_8).trim()
                        if (secret.isNotEmpty()) {
                            PushSecretKeystore.store(context, secret)
                            file.writeBytes(ByteArray(rawBytes.size) { 0 })
                            file.delete()
                            Log.i(TAG, "retrievePushSecret: newer secret adopted from pending_push_secret.txt -> Keystore")
                            return secret
                        }
                        // An empty file is a half-written handoff, not an answer: leave it for the next
                        // reader and fall through to the Keystore rather than deleting a secret nobody
                        // has read yet.
                        Log.w(TAG, "retrievePushSecret: pending_push_secret.txt present but empty - falling through to the Keystore")
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "retrievePushSecret: pending_push_secret.txt unreadable: ${e.javaClass.simpleName}")
                }

                val stored = PushSecretKeystore.retrieve(context)
                if (stored == null) {
                    Log.e(TAG, "retrievePushSecret: no pending file and no Keystore entry - background send cannot authenticate")
                }
                return stored
            }
        }

        /**
         * The group's own picture from the local cache, or null: no network (a post never waits), the
         * page's statement of the group's image (`ShareTargets`) read through the plugin, and the same
         * file cache the share sheet fills. A miss is answered by the placeholder now; the next
         * publish of the share targets fetches it and the next post finds it.
         */
        private fun Context.groupPictureFromCache(groupId: String): Bitmap? =
            ConversationShortcutIcon.groupPicture(
                statedMediaId = { ConversationShortcuts.groupMediaId(this, groupId) },
                cached = { mediaId ->
                    (shortcutIconSource.cached(this, ShortcutIcons.Avatar(ShortcutIcons.AVATAR_MEDIA, mediaId)) as? ShortcutIcons.Cached.Hit)?.picture
                },
                onUnreadable = { e ->
                    Log.w(TAG, "groupPictureFromCache: the stated picture could not be read: ${e.javaClass.simpleName} (groupId=${ConversationRef.of(groupId)})")
                },
            )

        /**
         * Publishes the long-lived sharing shortcut that makes a message notification a
         * CONVERSATION to the platform (API 30+): its icon becomes the header circle and the app's
         * small icon the corner badge, so the notification shows ONE identity. Re-published on every
         * post so a changed avatar replaces the old one; the shortcut id is stable per conversation.
         *
         * Pushed through `ConversationShortcuts` (tauri-plugin-gallery), which RECORDS the id first
         * so the sign-out can erase it - the shortcut carries the conversation's name and a face of
         * this account - and bounds how many are kept (docs/wiki/frontend/sharing.md).
         *
         * @param label the conversation's name: the group title, or the other person for a DM.
         * @param icon the CONVERSATION's picture ([ConversationShortcutIcon]): the peer's face for a
         *        DM, the group's own picture or initials for a group - never the sender of a group.
         * @param person the peer of a DM; null for a group, which has no single person.
         * @return the shortcut id to hand to `setShortcutId`, or null when the platform refused
         *         (logged), in which case the caller keeps the plain large icon.
         */
        internal fun publishConversationShortcut(
            context: Context,
            groupId: String,
            label: String,
            icon: Bitmap,
            person: Person?,
            tapIntent: Intent,
        ): String? {
            val id = "${ConversationShortcuts.ID_PREFIX}$groupId"
            return try {
                val info = ShortcutInfoCompat.Builder(context, id)
                    .setShortLabel(label.ifEmpty { context.getString(R.string.app_name) })
                    .setLongLived(true)
                    .setIcon(ShortcutIcons.adaptive(icon))
                    .setIntent(tapIntent)
                    .apply { person?.let { setPerson(it) } }
                    .setCategories(setOf("androidx.core.content.pm.SHORTCUT_CATEGORY_CONVERSATION"))
                    .build()
                if (ConversationShortcuts.push(context, info) { MlsContextLoader.signedInUserId(context) }) id else null
            } catch (e: Exception) {
                Log.e(TAG, "publishConversationShortcut: refused for group=${ConversationRef.of(groupId)}: ${e.javaClass.simpleName}")
                null
            }
        }

        /**
         * Builds the inline "Repondre" action (RemoteInput text field), routed to
         * [CanariNotificationActionReceiver]. Its PendingIntent MUST be mutable: RemoteInput writes
         * the typed text into the intent extras when the system delivers the broadcast, which
         * `FLAG_IMMUTABLE` would silently drop.
         *
         * [res] is the locale-resolved context and is passed in rather than derived: [appLocaleContext]
         * costs one `push_context.json` read per call and is meant to be resolved once per notification.
         */
        internal fun buildReplyAction(
            context: Context,
            res: Context,
            groupId: String,
            notifId: Int,
            sentAt: Long,
            serverAt: Long,
            /** [PlaceholderReplies.Flags.generatedReplies]: false when the newest line is not the message. */
            allowGeneratedReplies: Boolean,
        ): NotificationCompat.Action {
            val remoteInput = RemoteInput.Builder(KEY_TEXT_REPLY)
                .setLabel(res.getString(R.string.notif_action_reply))
                .build()
            val intent = Intent(context, CanariNotificationActionReceiver::class.java).apply {
                action = ACTION_QUICK_REPLY
                putExtra(EXTRA_GROUP_ID, groupId)
                putExtra(EXTRA_SENT_AT, sentAt)
                putExtra(EXTRA_SERVER_AT, serverAt)
            }
            val pendingIntent = PendingIntent.getBroadcast(
                context, notifId, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            )
            return NotificationCompat.Action.Builder(
                R.drawable.ic_notification, res.getString(R.string.notif_action_reply), pendingIntent
            ).addRemoteInput(remoteInput).setAllowGeneratedReplies(allowGeneratedReplies).build()
        }

        /** Builds the "Marquer comme lu" action, routed to [CanariNotificationActionReceiver]. */
        internal fun buildMarkReadAction(
            context: Context,
            res: Context,
            groupId: String,
            notifId: Int,
            sentAt: Long,
            serverAt: Long,
        ): NotificationCompat.Action {
            val intent = Intent(context, CanariNotificationActionReceiver::class.java).apply {
                action = ACTION_MARK_READ
                putExtra(EXTRA_GROUP_ID, groupId)
                putExtra(EXTRA_SENT_AT, sentAt)
                putExtra(EXTRA_SERVER_AT, serverAt)
            }
            // A distinct requestId (notifId + 1) so this PendingIntent does not collide/merge with
            // the reply action's (same notifId would make FLAG_UPDATE_CURRENT overwrite one with
            // the other).
            val pendingIntent = PendingIntent.getBroadcast(
                context, notifId + 1, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            return NotificationCompat.Action.Builder(
                R.drawable.ic_notification, res.getString(R.string.notif_action_mark_read), pendingIntent
            ).build()
        }

        /**
         * Re-posts a conversation's notification after a quick reply failed to leave the device.
         *
         * Android consumes the RemoteInput the instant the action fires: it replaces the action row
         * with an indeterminate spinner and NEVER resolves it on its own. Leaving the notification
         * untouched - which is what the failure branch used to do, calling it "the immediate retry
         * affordance" - therefore leaves a notification reading "sending" forever, offering no retry
         * at all. The reply is NOT lost (it stays in `outbox_pending.ndjson`), so this must not
         * cancel the send; what it cancels is the spinner.
         *
         * Re-posting under the same id ends the spinner, restores both actions, and shows the typed
         * text as a pending message of the thread, so the shade states what is actually true.
         * `setOnlyAlertOnce` keeps it silent: nothing new arrived, only our own send failed.
         *
         * Best-effort by nature - if the notification is already gone there is nothing to correct.
         */
        internal fun repostReplyPending(
            context: Context,
            groupId: String,
            messageId: String,
            replyText: String,
            sentAt: Long,
            serverAt: Long,
            line: ReplyLine = ReplyLine.RETRYING,
        ): Long? {
            try {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                val notifId = getStableNotifId(context, groupId)
                val res = appLocaleContext(context)
                // THE SAME RECORD AS A MESSAGE POST ([ReadElsewhereMarks]), asked FIRST and under its
                // lock: the banner it builds on - lines and template - is what this process last
                // posted, the shade only when it posted nothing (the shade lags a `notify`, and
                // still shows a banner this process removed). What it posts is recorded under the
                // same lock, so a read weighs this re-post exactly as the shade will show it.
                synchronized(READ_ELSEWHERE.lock) {
                    // DECIDED FROM WHAT THE RECORD KNOWS, UNDER ITS LOCK: a second drain may have
                    // delivered this reply between the quick reply's failed drain and here. Its
                    // [replyDelivered] took this lock after the outbox lock was released, so either
                    // it ran first and this sees it, or it runs after and clears the line posted here.
                    // Delivered meanwhile: the user DID answer from the banner - the caller runs the
                    // first-try success (cancel and watermark), never leaves the spinner running.
                    // Only a reply of the native outbox is awaited there; a page's never is.
                    if (line == ReplyLine.RETRYING) AWAITED_REPLIES.deliveredAt(messageId)?.let { receivedAt ->
                        Log.d(TAG, "repostReplyPending: reply id=${messageId.take(8)} delivered by another drain - answered, not re-posted group=${ConversationRef.of(groupId)}")
                        return receivedAt
                    }
                    val held = READ_ELSEWHERE.bannerOf(groupId) { shadeBannerOf(manager, notifId) }
                    val existing = held?.posted as? android.app.Notification
                    if (held == null || existing == null) {
                        Log.d(TAG, "repostReplyPending: no banner for group=${ConversationRef.of(groupId)} (removed, or never posted) - nothing to correct")
                        return null
                    }
                    val previous = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(existing)
                    if (previous == null) {
                        Log.w(TAG, "repostReplyPending: no MessagingStyle on the notification for group=${ConversationRef.of(groupId)}")
                        return null
                    }
                    val style = NotificationCompat.MessagingStyle(previous.user)
                    previous.conversationTitle?.let { style.conversationTitle = it }
                    style.isGroupConversation = previous.isGroupConversation
                    // Attributed to US, like the in-flight reply Android was drawing, so the thread
                    // reads as the user's own pending message and not as a new incoming one - and
                    // marked so ([LINE_PENDING_REPLY]): no read elsewhere covers it, so the banner
                    // that says "not sent yet" stays, until THIS message is delivered
                    // ([LINE_PENDING_REPLY_ID], [replyDelivered]).
                    // A line NOT awaited carries no id: nothing will deliver it, and no delivery or
                    // settlement of another reply may take it for its own.
                    val pending = NotificationCompat.MessagingStyle.Message(
                        res.getString(line.text, replyText),
                        System.currentTimeMillis(),
                        previous.user
                    ).apply {
                        extras.putBoolean(LINE_PENDING_REPLY, true)
                        if (line.awaited) extras.putString(LINE_PENDING_REPLY_ID, messageId)
                    }
                    // This reply's earlier line (its "sending") is REPLACED, never shown twice.
                    held.messages
                        .filter { it.extras.getString(LINE_PENDING_REPLY_ID) != messageId }
                        .takeLast(MAX_NOTIF_MESSAGES - 1)
                        .forEach { style.addMessage(it) }
                    style.addMessage(pending)
                    repostBanner(context, manager, groupId, notifId, existing, style, sentAt, serverAt)
                }
                Log.i(TAG, "repostReplyPending: re-posted ${line.name} group=${ConversationRef.of(groupId)} - spinner cleared, actions restored") // log-safe: an enum constant's name (ReplyLine), no content
            } catch (e: Exception) {
                Log.e(TAG, "repostReplyPending: ${e.message}", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
            }
            return null
        }

        /**
         * Removes the GENERIC lines of instants [stamps] from [groupId]'s notification, re-posted silently with
         * every other line - or the notification itself when nothing else is left. For a held frame
         * whose replay decrypted to nothing a line can show: its generic line stood for no message.
         */
        internal fun dropLines(context: Context, groupId: String, stamps: Set<Long>) {
            if (stamps.isEmpty()) return
            try {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                val notifId = getStableNotifId(context, groupId)
                val emptied = synchronized(READ_ELSEWHERE.lock) {
                    val held = READ_ELSEWHERE.bannerOf(groupId) { shadeBannerOf(manager, notifId) }
                    val existing = held?.posted as? android.app.Notification
                    val previous = existing?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
                    if (held == null || existing == null || previous == null) {
                        Log.d(TAG, "dropLines: no banner for group=${ConversationRef.of(groupId)} - nothing to remove")
                        return
                    }
                    // ONLY THE GENERIC LINES OF THIS FRAME: a real line that happens to carry the same
                    // instant (another trigger's post of another message) is never removed.
                    val left = held.messages.filterNot {
                        it.timestamp in stamps && it.extras.getBoolean(LINE_PLACEHOLDER, false)
                    }
                    if (left.size == held.messages.size) return
                    if (left.isEmpty()) {
                        true
                    } else {
                        val style = NotificationCompat.MessagingStyle(previous.user)
                        previous.conversationTitle?.let { style.conversationTitle = it }
                        style.isGroupConversation = previous.isGroupConversation
                        left.forEach { style.addMessage(it) }
                        // The newest MESSAGE line: a reaction's instants are the reactor's clock, no read mark.
                        val newest = left.lastOrNull { !it.extras.getBoolean(ReactionBanner.LINE_REACTION, false) }?.extras
                        repostBanner(
                            context, manager, groupId, notifId, existing, style,
                            sentAt = newest?.getLong(LINE_SENT_AT, 0L) ?: 0L,
                            serverAt = newest?.getLong(LINE_SERVER_AT, 0L) ?: 0L,
                        )
                        false
                    }
                }
                if (emptied) cancelConversationNotification(context, groupId, keepPendingReply = true)
                Log.d(TAG, "dropLines: ${stamps.size} line(s) removed group=${ConversationRef.of(groupId)} emptied=$emptied") // log-safe: a count and a flag
            } catch (e: Exception) {
                Log.e(TAG, "dropLines: failed group=${ConversationRef.of(groupId)}: ${throwableSite(e)}")
            }
        }

        /**
         * Re-posts a conversation banner from [style], on the channel, shortcut and tap of the post it
         * replaces ([existing]), silently, with its quick actions - and records it ([READ_ELSEWHERE]).
         * Called under [READ_ELSEWHERE]'s lock.
         */
        private fun repostBanner(
            context: Context,
            manager: NotificationManager,
            groupId: String,
            notifId: Int,
            existing: android.app.Notification,
            style: NotificationCompat.MessagingStyle,
            sentAt: Long,
            serverAt: Long,
        ) {
            val res = appLocaleContext(context)
            val channel = existing.channelId ?: CHANNEL_MESSAGES
            // A banner of reactions only is not part of the bundle ([ReactionBanner]).
            val bundled = ReactionBanner.carriesMessage(style.messages.map { it.extras.getBoolean(ReactionBanner.LINE_REACTION, false) })
            val builder = NotificationCompat.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_notification)
                .setStyle(style)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(existing.contentIntent)
                .setOnlyAlertOnce(true)
                // The SAME conversation shortcut: without it the re-post drops to the legacy
                // layout, losing the header face and - for a DM - the one-name shape
                // ([ConversationShape]).
                .apply { existing.shortcutId?.let { setShortcutId(it) } }
                .apply { if (bundled) setGroup(GROUP_KEY_MESSAGES) }
            // A banner of reactions only offers no Reply / Mark-as-read: there is no message to
            // answer or to read, the same rule as the main post path.
            if (bundled && groupId.isNotEmpty() && !groupId.startsWith("channel_")) {
                // The suggestions answer the newest line SOMEBODY ELSE wrote, which may be a
                // placeholder ([PlaceholderReplies]); this account's own lines are skipped.
                val replies = PlaceholderReplies.of(newestIsPlaceholder(style.messages))
                builder.setAllowSystemGeneratedContextualActions(replies.systemContextualActions)
                builder.addAction(buildReplyAction(context, res, groupId, notifId, sentAt, serverAt, replies.generatedReplies))
                builder.addAction(buildMarkReadAction(context, res, groupId, notifId, sentAt, serverAt))
            }
            val notif = conversationBanner(context, builder, groupId, notifId)
            manager.notify(notifId, notif)
            READ_ELSEWHERE.remember(groupId, ReadElsewhereMarks.Banner(notifId, channel, style.messages.toList(), notif))
        }

        /** The quick replies whose handler runs - see [AwaitedReplies] (its own leaf lock). */
        private val AWAITED_REPLIES = AwaitedReplies()

        /** A quick reply's handler starts ([AwaitedReplies.await]) - before its entry is queued. */
        internal fun awaitReplyDelivery(messageId: String) = AWAITED_REPLIES.await(messageId)

        /** When a drain delivered quick reply [messageId] while its handler runs, else null. */
        internal fun replyDeliveredAt(messageId: String): Long? = AWAITED_REPLIES.deliveredAt(messageId)

        /** A quick reply's handler ends ([AwaitedReplies.settle]). */
        internal fun settleReplyDelivery(messageId: String) = AWAITED_REPLIES.settle(messageId)

        /** Where a quick reply stands in the outbox mirror ([mirrorPresence]). */
        enum class MirrorPresence {
            /** Still queued: its send failed. */
            QUEUED,

            /**
             * Not there, and not seen delivered: adopted by the app's outbox, which then sent or
             * settled it. The page's write keeps every line it does not hold (`outbox_mirror.rs`).
             */
            ABSENT,

            /** The mirror could not be read: whether it is queued is unknown. */
            UNREADABLE,
        }

        /** Where [messageId] stands in the outbox mirror - read under the outbox lock, whole. */
        internal fun mirrorPresence(context: Context, messageId: String): MirrorPresence =
            synchronized(OUTBOX_LOCK) {
                val entries = readOutboxQueuedOrNull(context) ?: return@synchronized MirrorPresence.UNREADABLE
                if (entries.any { it.id == messageId }) MirrorPresence.QUEUED else MirrorPresence.ABSENT
            }

        /**
         * A reply this device queued was DELIVERED: the banner stops showing it as "not sent yet"
         * ([ReadElsewhereMarks.replyDelivered]). A LATE DELIVERY IS NOT A READ: only that line goes;
         * every peer line and every reply still queued stays. With no line left the banner goes
         * (its reactions go with it, as the lines of one banner), else it is rebuilt silently from its own
         * template.
         *
         * Called by [drainOutboxBackground] for every entry it delivered - the ONE drain every
         * native send goes through (the quick reply's first try, [OutboxRetryWorker], a push-woken
         * drain, the boot drain), so no delivery path OF A LIVE PROCESS can leave the notice behind
         * (a process that dies first: [InFlightReplyStore.sweepAtStart], and the app's own takeover, [quickReplyTakenByApp]). Only the quick
         * reply's FIRST-TRY success treats answering as reading, with its watermark
         * ([CanariNotificationActionReceiver]).
         */
        private fun replyDelivered(context: Context, groupId: String, messageId: String) {
            if (groupId.isEmpty()) return
            val prefs = context.getSharedPreferences("canari_notif_ids", Context.MODE_PRIVATE)
            val stableId = prefs.getInt(groupId, -1).takeIf { it != -1 }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            var cancelledId = 0
            val outcome = READ_ELSEWHERE.replyDelivered(
                groupId,
                messageId,
                shade = { stableId?.let { shadeBannerOf(manager, it) } },
                cancel = { id ->
                    cancelledId = id
                    manager.cancel(id)
                },
                holds = { holdsDirectReply(manager, it) },
                repost = rebuildBanner(context, manager, groupId),
            )
            context.recordShowOutcome(PushShowOutcome.of(outcome), groupId, null, manager, detail = "by=reply-delivered")
            when (outcome) {
                ReadElsewhereMarks.Delivery.NONE, ReadElsewhereMarks.Delivery.NOT_REBUILT -> Unit
                ReadElsewhereMarks.Delivery.KEPT_UNTIL_READ ->
                    Log.d(TAG, "replyDelivered: reply delivered - its banner is held after another inline answer, updated and kept group=${ConversationRef.of(groupId)}")
                ReadElsewhereMarks.Delivery.CANCELLED -> {
                    synchronized(GENERIC_BANNERS_LOCK) { GENERIC_BANNERS.groupCleared(groupId) }
                    Log.d(TAG, "replyDelivered: reply delivered - its banner held nothing else, removed group=${ConversationRef.of(groupId)}")
                    refreshBadgeSummary(context, justCancelled = cancelledId)
                }
                // The summary counts conversations, not lines: a rebuild changes nothing it shows.
                ReadElsewhereMarks.Delivery.REPOSTED ->
                    Log.d(TAG, "replyDelivered: reply delivered - its line removed, the others stay group=${ConversationRef.of(groupId)}")
            }
        }

        /**
         * Rebuilds conversation banner `held` with only `kept` lines, SILENTLY, from its own template
         * - for a delivery or an answer that leaves lines standing. WHAT IT DRAWS IS EXACTLY `kept`,
         * which the record then holds: the style is always set explicitly, because
         * `NotificationCompat.Builder(context, template)` restores the template's MessagingStyle and
         * would otherwise redraw every old line (round-15 review: a held [r0], r0 delivered, drew
         * "non envoyé" again). With NO line it posts an EMPTY conversation (the title alone, no
         * text): only a banner the platform holds is re-posted so, and any app post ends that hold.
         * Null, logged at WARN, when the banner has no template or no MessagingStyle (no fallback
         * sender is invented): it is then left as it was, and so is its record.
         */
        private fun rebuildBanner(
            context: Context,
            manager: NotificationManager,
            groupId: String,
        ): (ReadElsewhereMarks.Banner<NotificationCompat.MessagingStyle.Message>, List<NotificationCompat.MessagingStyle.Message>) -> ReadElsewhereMarks.Banner<NotificationCompat.MessagingStyle.Message>? =
            rebuild@{ held, kept ->
                val template = held.posted as? android.app.Notification
                val previous = template?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
                if (template == null || previous == null) {
                    Log.w(TAG, "rebuildBanner: no template or MessagingStyle for group=${ConversationRef.of(groupId)} template=${template != null} - banner left as it was")
                    return@rebuild null
                }
                // ALWAYS AN EXPLICIT STYLE, `kept` and nothing else - the template's own would redraw
                // its old lines.
                val style = NotificationCompat.MessagingStyle(previous.user)
                previous.conversationTitle?.let { style.conversationTitle = it }
                style.isGroupConversation = previous.isGroupConversation
                kept.forEach { style.addMessage(it) }
                // SILENT: nothing new arrived, one of our own sends went out. The template's text is
                // cleared too: an empty conversation says nothing it said before.
                val builder = NotificationCompat.Builder(context, template)
                    .setStyle(style)
                    .setOnlyAlertOnce(true)
                if (kept.isEmpty()) builder.setContentText(null)
                val notif = conversationBanner(context, builder, groupId, held.notifId)
                manager.notify(held.notifId, notif)
                ReadElsewhereMarks.Banner(held.notifId, held.channelId, style.messages.toList(), notif)
            }

        /**
         * `Notification.FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY` (API 35), `@hide` in the SDK and so
         * named here: the bit `NotificationManagerService` sets on a record it keeps after an
         * inline reply, read back from the shade's own copy by [isHeldByDirectReply].
         */
        private const val FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY = 0x00010000

        /**
         * Whether the platform HOLDS [notification] after an inline answer: Android 15+ keeps a
         * banner answered inline with `FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY` and drops an app's
         * cancel on it ([ReadElsewhereMarks]'s class comment). Read on a Mi 9T, SDK 36: `notif
         * removed` logged, the record kept with that flag and the "Vous ..." line on screen.
         */
        private fun isHeldByDirectReply(notification: android.app.Notification): Boolean =
            android.os.Build.VERSION.SDK_INT >= 35 && notification.flags and FLAG_LIFETIME_EXTENDED_BY_DIRECT_REPLY != 0

        /**
         * [isHeldByDirectReply] for the banner the shade shows under [notifId] - THE FACT every
         * cancel of a recorded banner asks first ([ReadElsewhereMarks]). AOSP
         * `NotificationManagerService` (android15-release, android16-release, main): an app's cancel
         * carries the flag in its must-NOT-have flags, is dropped on such a record and re-extends it
         * (`maybeNotifySystemUiListenerLifetimeExtendedLocked`); an app's post strips the flag but
         * lands on the handler later (`PostNotificationRunnable`, up to 200 ms behind an assistant)
         * than a cancel sent behind it. So a held banner is updated and kept, never cancelled, and
         * the next event asks this again. A shade that cannot be read answers "not held", logged at
         * ERROR: the cancel then goes as before.
         */
        private fun holdsDirectReply(manager: NotificationManager, notifId: Int): Boolean {
            if (android.os.Build.VERSION.SDK_INT < 35) return false
            val shown = try {
                manager.activeNotifications.firstOrNull { it.id == notifId && it.tag == null }?.notification
            } catch (e: RuntimeException) {
                // ONLY the system server's failure is "unreadable": `getActiveNotifications` rethrows
                // the binder's RemoteException through `rethrowFromSystemServer` - a RuntimeException
                // caused by it (a DeadSystemException when the system died). Anything else is a defect
                // here, and is not read as an answer.
                if (e.cause !is android.os.RemoteException) throw e
                Log.e(TAG, "holdsDirectReply: activeNotifications unavailable - read as not held, a held banner's cancel would be dropped: ${throwableSite(e)}")
                return false
            } ?: return false
            val held = isHeldByDirectReply(shown)
            if (held) Log.d(TAG, "holdsDirectReply: id=$notifId held after an inline answer - updated silently, kept for the next event")
            return held
        }

        /**
         * The ANSWER as the banner shows it after a quick reply - this account's own line, as
         * Android draws an inline reply: [replyText] by the conversation's user ([held]'s template),
         * stamped with its send and the server's receive time and marked [LINE_OWN] (every read
         * covers it). Null when the template carries no MessagingStyle - logged at WARN.
         */
        private fun answerLine(
            held: ReadElsewhereMarks.Banner<NotificationCompat.MessagingStyle.Message>,
            replyText: String,
            sentAt: Long,
            receivedAt: Long,
        ): NotificationCompat.MessagingStyle.Message? {
            val template = held.posted as? android.app.Notification
            val style = template?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }
            if (style == null) {
                Log.w(TAG, "answerLine: no MessagingStyle on the banner's template id=${held.notifId} - the answer is not drawn")
                return null
            }
            return NotificationCompat.MessagingStyle.Message(replyText, sentAt, style.user).apply {
                extras.putBoolean(LINE_OWN, true)
                extras.putLong(LINE_SENT_AT, sentAt)
                extras.putLong(LINE_SERVER_AT, receivedAt)
            }
        }

        /**
         * THE BANNER SIDE OF A QUICK REPLY'S SUCCESS ([ReadElsewhereMarks.answerReply]): the user
         * answered from it, so what the watermark ([notifiedAt], [notifiedServerAt]) covers is read -
         * and a line newer than it, or of ANOTHER reply still queued, stays unread. A banner that
         * stays keeps its history, the message answered included, with the answer ([replyText])
         * appended as this account's own line, posted silently the standard way and bounded to
         * [MAX_NOTIF_MESSAGES] lines - which is what the platform-held banner after the inline
         * answer shows, the update releasing the hold ([holdsDirectReply]); it stays recorded for
         * the next read. With nothing unread and no hold, the banner goes, the reaction lines it
         * holds with it (a reaction is a line of the conversation's banner, 2026-12-27). Called by the receiver's success action, beside the watermark.
         */
        internal fun answerReplyNotification(
            context: Context,
            groupId: String,
            messageId: String,
            replyText: String,
            sentAt: Long,
            receivedAt: Long,
            notifiedAt: Long,
            notifiedServerAt: Long,
        ) {
            val prefs = context.getSharedPreferences("canari_notif_ids", Context.MODE_PRIVATE)
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val stableId = prefs.getInt(groupId, -1).takeIf { it != -1 }
            var cancelledId = 0
            // What the reply's watermark announces ([CanariNotificationActionReceiver]): only the
            // lines it covers count as read.
            val watermark = buildList {
                if (notifiedServerAt > 0L) add(ReadElsewhereMarks.Read(notifiedServerAt, serverClock = true))
                if (notifiedAt > 0L) add(ReadElsewhereMarks.Read(notifiedAt, serverClock = false))
            }
            // Answering is reading: the reaction lines of the banner go with it ([ReactionBanner]).
            val outcome = synchronized(READ_ELSEWHERE.lock) {
                READ_ELSEWHERE.answerReply(
                    groupId,
                    messageId,
                    watermark,
                    stableId,
                    shade = { stableId?.let { shadeBannerOf(manager, it) } },
                    holds = { holdsDirectReply(manager, it) },
                    ownLine = { held -> answerLine(held, replyText, sentAt, receivedAt) },
                    repost = rebuildBanner(context, manager, groupId),
                    cancel = { id ->
                        cancelledId = id
                        manager.cancel(id)
                    },
                    maxLines = MAX_NOTIF_MESSAGES,
                )
            }
            context.recordShowOutcome(PushShowOutcome.of(outcome), groupId, null, manager, detail = "by=answer-reply")
            when (outcome) {
                ReadElsewhereMarks.Delivery.CANCELLED -> {
                    synchronized(GENERIC_BANNERS_LOCK) { GENERIC_BANNERS.groupCleared(groupId) }
                    Log.d(TAG, "answerReplyNotification: answered - banner removed group=${ConversationRef.of(groupId)} id=$cancelledId")
                    refreshBadgeSummary(context, justCancelled = cancelledId)
                }
                ReadElsewhereMarks.Delivery.REPOSTED ->
                    Log.d(TAG, "answerReplyNotification: answered - a line newer than the watermark or another queued reply keeps the banner, the answer shown group=${ConversationRef.of(groupId)}")
                ReadElsewhereMarks.Delivery.KEPT_UNTIL_READ ->
                    Log.d(TAG, "answerReplyNotification: answered - KEPT_UNTIL_READ: the platform held the banner, updated with the answer and left for the next read group=${ConversationRef.of(groupId)}")
                ReadElsewhereMarks.Delivery.NONE ->
                    Log.d(TAG, "answerReplyNotification: answered - no banner known, stable id cancelled group=${ConversationRef.of(groupId)}")
                ReadElsewhereMarks.Delivery.NOT_REBUILT -> Unit
            }
        }

        /**
         * Returns a stable, unique notification ID for [groupId], persisted in
         * SharedPreferences. Avoids groupId.hashCode() collisions between conversations.
         */
        /**
         * The [getStableNotifId] key for the ONE notification a post's comments and reactions share
         * (owner, 2026-11-14): the server's `collapseId` (`post_activity_<postId>`), in a namespace of
         * its own so it can never collide with a conversation's.
         */
        internal fun collapsedNotifKey(collapseId: String): String = "collapse:$collapseId"

        /**
         * The messages this device has ALREADY ALERTED FOR, newest last, bounded.
         *
         * A DISMISSAL IS A DECISION AND IT HAS TO OUTLIVE THE PROCESS THAT TOOK IT. The shade is the
         * only other record of what has been announced, and swiping a notification away erases it -
         * after which a redelivery is indistinguishable from a first arrival. That is `G2`, reported
         * 2026-09-18: *"une notification que j'ai ignoree se raffiche au lancement de l'app"*. The
         * launch is what redelivers, because a push that the app was never awake to acknowledge is
         * still queued, and the drain hands it back to this builder.
         *
         * SO IT IS A SET, NOT A WATERMARK. `sentAt` is the SENDER'S clock and nothing synchronises
         * the senders in a group, so "newest instant already announced" would swallow a genuinely
         * new message from anyone whose clock runs behind. The question being asked is "have I
         * announced THIS message", and only a set answers it.
         *
         * IT IS THE SAME PREDICATE THE SHADE IS ASKED, deliberately: the sender and `sentAt`
         * ([AlertedMessage]), exactly what [showMessageNotification] matches against `style.messages`.
         * One rule, two stores - the live post while it is there, and this once it is gone.
         */
        private const val ALERTED_PREFS = "canari_alerted_messages"
        private const val ALERTED_KEY = "keys"
        // 512, not the 128 it was: every line the push could not decrypt now takes a key too, and a
        // catch-up banner records each message it stands for (2026-12-01); a night of an active
        // account's salons and groups is what this set must outlast - an evicted key is a message
        // announced again, and [rememberAlerted] says when one goes. NOT MEASURED ON A DEVICE: the
        // bench phone runs a release build, whose private files `run-as` cannot read. Sized by
        // arithmetic instead - a key is ~110 bytes (two UUIDs, two instants), so ~56 KB at the cap.
        private const val MAX_ALERTED_KEYS = 512
        private val ALERTED_LOCK = Any()

        /**
         * Identifies one announced message, BY ITS SENDER'S INSTANT AND NOTHING ELSE.
         *
         * The body is deliberately not part of it, and that is the correction of a weakness the
         * in-shade match below shipped with: the two triggers RENDER the same message differently.
         * A push builds its text with `renderMentions` over the decrypted plaintext; the WebSocket
         * frame builds its own with `getPreviewText`, which labels a media message, a poll and a
         * bare link rather than quoting them. The two strings agree for plain prose and part company
         * for everything else, so a key holding one could never match the other - exactly where a
         * duplicate is most visible.
         *
         * `groupId` + the sender + the sender's `sentAt` is what both triggers carry unchanged. The
         * sender is part of it since 2026-11-25: two members writing in one millisecond are two
         * messages ([AlertedMessage]); a trigger that does not know the sender (a blind salon push)
         * matches any, so the two triggers of one message are still one.
         *
         * It also means no message text is written outside the encrypted database.
         *
         * AND THE SERVER'S INSTANT BESIDE IT, since 2026-12-01: a line the push could not decrypt
         * knows no `sentAt`, and it used to record nothing - so the app's drain announced that
         * message a second time the next morning. `serverAt` (the queued row's `createdAt`) is what
         * the push and the drain both read off the same row; [AlertedMessage.same] falls back to it.
         */
        private fun alertedKey(notifKey: String, senderId: String, sentAt: Long, serverAt: Long): String =
            AlertedMessage.key(notifKey, senderId, sentAt, serverAt)

        /**
         * The keys of [keys] no announced message matches ([AlertedMessage.unannounced]) - the set is
         * read once, however many messages one banner stands for.
         */
        private fun Context.unannouncedOf(keys: List<String>): List<String> {
            if (keys.isEmpty()) return keys
            val stored = synchronized(ALERTED_LOCK) {
                getSharedPreferences(ALERTED_PREFS, Context.MODE_PRIVATE)
                    .getString(ALERTED_KEY, "")
                    .orEmpty()
                    .split('\n')
            }
            return AlertedMessage.unannounced(stored, keys)
        }

        /**
         * Records that this message has been announced, bounded to the newest [MAX_ALERTED_KEYS].
         *
         * `commit()` rather than `apply()`, for the reason the whole record exists: the case it
         * serves is the app being killed between the notification and the next launch, and an
         * `apply()` still in flight at that moment is an announcement nothing remembers. Its cost
         * (one write of the whole set, ~56 KB at the cap) is paid on the builder's own thread - the
         * push service's or [WS_NOTIF_LANE], never the main thread - and outside [READ_ELSEWHERE]'s
         * lock, once per post.
         */
        private fun Context.rememberAlerted(keys: List<String>) = synchronized(ALERTED_LOCK) {
            if (keys.isEmpty()) return@synchronized
            val prefs = getSharedPreferences(ALERTED_PREFS, Context.MODE_PRIVATE)
            val kept = prefs.getString(ALERTED_KEY, "")
                .orEmpty()
                .splitToSequence('\n')
                .filter { it.isNotEmpty() && it !in keys }
                .toMutableList()
            kept.addAll(keys)
            // AN EVICTED KEY IS A MESSAGE THAT MAY BE ANNOUNCED AGAIN: said, with how many, so a
            // repeat in a log can be laid against the cap rather than guessed at.
            val evictedCount = kept.size - MAX_ALERTED_KEYS
            if (evictedCount > 0) {
                kept.subList(0, evictedCount).clear()
                Log.i(TAG, "rememberAlerted: set full - $evictedCount oldest key(s) evicted (cap $MAX_ALERTED_KEYS)")
            }
            prefs.edit().putString(ALERTED_KEY, kept.joinToString("\n")).commit()
        }

        private const val WAKE_NOTICES_KEY = "wakes"
        // A notice is spent when its message is posted; the bound is for the ones whose message never
        // comes (the row was deleted, or read before the app drained it).
        private const val MAX_WAKE_NOTICES = 128

        /**
         * THE QUEUE ROWS A WAKE'S "COULD NOT BE LOADED" NOTICE ALERTED FOR ([AlertedMessage.coveredByNotice]).
         * Durable, `commit()`ed: the case it serves is the app opened after the process died.
         */
        private fun Context.wakeNoticesStored(): List<String> = synchronized(ALERTED_LOCK) {
            getSharedPreferences(ALERTED_PREFS, Context.MODE_PRIVATE)
                .getString(WAKE_NOTICES_KEY, "")
                .orEmpty()
                .split('\n')
                .filter { it.isNotEmpty() }
        }

        /** Records that a notice which ALERTED stood for [queuedId]'s message. Written after the notice is posted. */
        private fun Context.rememberWakeNotice(queuedId: String) = synchronized(ALERTED_LOCK) {
            val prefs = getSharedPreferences(ALERTED_PREFS, Context.MODE_PRIVATE)
            val stored = prefs.getString(WAKE_NOTICES_KEY, "").orEmpty().split('\n')
            val next = AlertedMessage.rememberedWake(stored, queuedId, MAX_WAKE_NOTICES)
            val ok = prefs.edit().putString(WAKE_NOTICES_KEY, next.joinToString("\n")).commit()
            Log.d(TAG, "[PUSH_WAKE] the notice's alert is remembered for queued=$queuedId recorded=$ok held=${next.size}")
        }

        /** Takes spent notices out of the set. */
        private fun Context.forgetWakeNotices(queuedIds: List<String>) = synchronized(ALERTED_LOCK) {
            if (queuedIds.isEmpty()) return@synchronized
            val prefs = getSharedPreferences(ALERTED_PREFS, Context.MODE_PRIVATE)
            val kept = AlertedMessage.forgottenWakes(prefs.getString(WAKE_NOTICES_KEY, "").orEmpty().split('\n'), queuedIds)
            prefs.edit().putString(WAKE_NOTICES_KEY, kept.joinToString("\n")).commit()
        }

        internal fun getStableNotifId(context: Context, groupId: String): Int =
            synchronized(NOTIF_ID_LOCK) {
                val prefs = context.getSharedPreferences("canari_notif_ids", Context.MODE_PRIVATE)
                val existing = prefs.getInt(groupId, -1)
                if (existing != -1) return@synchronized existing
                // A fixed id ([FixedNotifIds]) is never handed to a conversation: the counter only
                // grows, and would otherwise walk into them. An id already stored above is kept.
                val next = FixedNotifIds.skipReserved(prefs.getInt("__counter__", 1000))
                // commit() guarantees the counter is incremented before exiting the synchronized block.
                prefs.edit().putInt(groupId, next).putInt("__counter__", next + 1).commit()
                next
            }

        /**
         * Removes a conversation's notification (message read/sent from another device, or a
         * "mark as read" notification quick action). Never creates an ID: if no notification
         * exists for this group, does nothing. Also removes the group summary if no message
         * notification remains.
         *
         * @param read how far the conversation was read, for a dismissal that knows it
         *   ([readElsewhereFromWebSocket]): recorded in the SAME critical section as the cancel
         *   ([ReadElsewhereMarks.recordThenCancel]), where every post checks it, so the post and the
         *   dismissal of one message cannot interleave, whichever reaches the native side first.
         * @param keepPendingReply for a dismissal with no mark that announces a read on another device
         *   (the push's silent-from-self): a banner holding this account's pending reply stays - that
         *   read says nothing about a send that has not gone out ([ReadElsewhereMarks.withdraw]).
         */
        internal fun cancelConversationNotification(
            context: Context,
            groupId: String,
            read: ReadElsewhereMarks.Read? = null,
            keepPendingReply: Boolean = false,
        ) {
            val prefs = context.getSharedPreferences("canari_notif_ids", Context.MODE_PRIVATE)
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            // THE ID AND THE SHADE ARE READ INSIDE THE CRITICAL SECTION: a first-ever banner posted
            // between an outside lookup and the cancel would otherwise stand. THE ID COMES WITH THE
            // BANNER, whichever source supplied it - what this process posted, or the shade - and a
            // banner this process already removed is found by neither, so a second dismissal of it
            // (the salon's `channel.read`, then its `channel_read` push) has nothing to do.
            val shade = { prefs.getInt(groupId, -1).takeIf { it != -1 }?.let { shadeBannerOf(manager, it) } }
            var notifId = -1
            val cancelById = { id: Int ->
                notifId = id
                manager.cancel(id)
            }
            val holds = { id: Int -> holdsDirectReply(manager, id) }
            val repost = rebuildBanner(context, manager, groupId)
            // A reaction is a line of the banner ([ReactionBanner]): any read covers it, so only a message
            // line the read leaves UNREAD (or a pending reply) keeps the banner up.
            // THE DECISION IS RECORDED ONCE THE LOCK IS RELEASED (`finally`), whichever branch returns.
            var decided: PushShowOutcome.Outcome? = null
            try { synchronized(READ_ELSEWHERE.lock) {
                if (read != null) {
                    val outcome = READ_ELSEWHERE.recordThenCancel(groupId, read, shade, holds, repost, cancelById)
                    decided = PushShowOutcome.of(outcome)
                    when (outcome) {
                        ReadElsewhereMarks.ReadOutcome.UNREAD -> {
                            Log.d(TAG, "cancelConversationNotification: kept group=${ConversationRef.of(groupId)} - a line newer than the read stays unread")
                            return
                        }
                        ReadElsewhereMarks.ReadOutcome.PENDING_ONLY -> {
                            Log.d(TAG, "cancelConversationNotification: kept group=${ConversationRef.of(groupId)} - read, but it holds a reply not sent yet")
                            return
                        }
                        ReadElsewhereMarks.ReadOutcome.HELD -> {
                            Log.d(TAG, "cancelConversationNotification: kept group=${ConversationRef.of(groupId)} - read, but held after an inline answer, re-posted empty for the next event")
                            return
                        }
                        ReadElsewhereMarks.ReadOutcome.NO_BANNER -> {
                            Log.d(TAG, "cancelConversationNotification: no banner for group=${ConversationRef.of(groupId)} - read")
                            return
                        }
                        ReadElsewhereMarks.ReadOutcome.CANCELLED -> Unit
                    }
                } else {
                    // With no banner known and nothing to keep, the stable id is still cancelled -
                    // silently: ordered after its `notify`, it reaches a banner the record lost sight of.
                    val stableId = prefs.getInt(groupId, -1).takeIf { it != -1 }
                    val withdrawal = READ_ELSEWHERE.withdraw(groupId, keepPendingReply, stableId, shade, holds, repost, cancelById)
                    decided = PushShowOutcome.of(withdrawal)
                    when (withdrawal) {
                        ReadElsewhereMarks.Withdrawal.KEPT_PENDING_REPLY -> {
                            // The conversation is read; only the send that has not gone out stays.
                            Log.d(TAG, "cancelConversationNotification: kept group=${ConversationRef.of(groupId)} - it holds a reply not sent yet")
                            return
                        }
                        ReadElsewhereMarks.Withdrawal.HELD -> {
                            Log.d(TAG, "cancelConversationNotification: kept group=${ConversationRef.of(groupId)} - held after an inline answer, updated for the next event")
                            return
                        }
                        ReadElsewhereMarks.Withdrawal.NONE -> {
                            Log.d(TAG, "cancelConversationNotification: no notif for group=${ConversationRef.of(groupId)}")
                            return
                        }
                        ReadElsewhereMarks.Withdrawal.CANCELLED -> Unit
                    }
                }
            } } finally {
                decided?.let { context.recordShowOutcome(it, groupId, null, manager) }
                // EVERY PATH REFRESHES THE SUMMARY, the early returns above included: a reaction
                // cancelled alone, a banner kept for a newer line or a pending reply, a conversation
                // with no banner - each can change what the summary and the launcher badge count, and
                // only the fully cancelled path used to recompute them. Group summary + launcher badge
                // (WP-XP-2): the unread count is recomputed and the summary dropped when no message
                // notification remains. `justCancelled` because the cancel is asynchronous too: the
                // shade can still report this conversation as active, which would keep a summary
                // whose last child has just gone.
                refreshBadgeSummary(context, justCancelled = notifId)
            }
            // The real posts this notification stood for are gone: none may cover a later refused
            // push (see [GenericBannerLedger.groupCleared]).
            synchronized(GENERIC_BANNERS_LOCK) { GENERIC_BANNERS.groupCleared(groupId) }
            Log.d(TAG, "cancelConversationNotification: notif removed group=${ConversationRef.of(groupId)} id=$notifId")
        }

        /**
         * A conversation ENDED (deleted, left, excluded, its salon or community gone): withdraws its
         * banner (reaction lines included) and the summary's share, UNCONDITIONALLY - a
         * pending reply, a line with no server instant and a banner the platform holds after an inline
         * answer included - and records NO read mark ([ReadElsewhereMarks.end]). An ending is not a
         * read, so it never travels [cancelConversationNotification]: a mark outlives the process's
         * session and would silence the conversation once the account came back to it.
         *
         * @return the notification id cancelled for the banner, or -1 when none.
         */
        internal fun endConversationNotifications(context: Context, groupId: String, reason: String): Int {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val prefs = context.getSharedPreferences("canari_notif_ids", Context.MODE_PRIVATE)
            var cancelledBanner = -1
            synchronized(READ_ELSEWHERE.lock) {
                // `getInt` rather than [getStableNotifId]: an ending never mints an id.
                val stableId = prefs.getInt(groupId, -1).takeIf { it != -1 }
                val ids = READ_ELSEWHERE.end(groupId, stableId) { manager.cancel(it) }
                cancelledBanner = ids.firstOrNull() ?: -1
            }
            synchronized(GENERIC_BANNERS_LOCK) { GENERIC_BANNERS.groupCleared(groupId) }
            refreshBadgeSummary(context, justCancelled = cancelledBanner)
            Log.d(TAG, "endConversationNotifications: group=${ConversationRef.of(groupId)} ended, banner id=$cancelledBanner (-1: none was recorded) ($reason)") // log-safe: a notification id (integer) and a fixed reason label
            return cancelledBanner
        }

        /**
         * Everything a SIGN-OUT must take down of what the account showed: every message and mention
         * notification (reaction lines included) and the summary, the records that remember them, the generic-banner
         * ledger and the read marks. Opening the app no longer sweeps (owner, 2026-11-21), so nothing
         * else would remove the previous account's lines - message text included - before the next
         * account signed in (what iOS does: `removeAllDeliveredNotifications` at its sign-out).
         */
        internal fun clearAccountNotifications(context: Context) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            synchronized(READ_ELSEWHERE.lock) {
                // By id from the record first (the shade lags a `notify`), then whatever the shade holds.
                READ_ELSEWHERE.clear { manager.cancel(it) }
                for (sbn in manager.activeNotifications) {
                    val channelId = sbn.notification.channelId
                    if (channelId == CHANNEL_MESSAGES || channelId == CHANNEL_MENTIONS) {
                        manager.cancel(sbn.id)
                    }
                }
            }
            synchronized(GENERIC_BANNERS_LOCK) { GENERIC_BANNERS.allCleared() }
            manager.cancel(GROUP_SUMMARY_ID)
            // A native quick reply still in flight carries the previous account's TEXT: it goes with it.
            InFlightReplyStore.clearAll(context)
            // The school mail's notices too (mail lot 4): a subject and a sender of the account that
            // left must not stay in the shade for the next one, nor open its Mail tab.
            // The mail watch's shown lists go in the same locked step: no list keeps the id of a
            // notice this removed, which would keep the group summary up with no child (review of #4338).
            var mailCancelledCount = 0
            MailShownNotices.signedOut(context) {
                for (sbn in manager.activeNotifications) {
                    if (sbn.tag in MAIL_NOTICE_TAGS) {
                        manager.cancel(sbn.tag, sbn.id)
                        mailCancelledCount++
                    }
                }
            }
            Log.i(TAG, "clearAccountNotifications: every message and mention notification, the summary and $mailCancelledCount mail notice(s) removed - the account signed out")
        }

        /** The WebView's hand-over of an ENDED conversation, on [WS_NOTIF_LANE] (`end_conversation_notifications`). */
        @JvmStatic
        fun endConversationFromWebSocket(groupId: String, reason: String): Boolean {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.w(TAG, "endConversationFromWebSocket: no Application context - group=${ConversationRef.of(groupId)} NOT withdrawn ($reason)")
                return false
            }
            WS_NOTIF_LANE.execute {
                try {
                    endConversationNotifications(context, groupId, reason)
                } catch (e: Exception) {
                    // EVERY SWALLOWED BRANCH LOGS: the banner of an ended conversation stays.
                    Log.e(TAG, "endConversationFromWebSocket: failed for ${ConversationRef.of(groupId)}: ${throwableSite(e)}")
                }
            }
            return true
        }

        /**
         * The NOTICE BANNERS standing in the shade, one line per link with the latest post time under
         * it ([NoticeBannerTag.encode]) - the page's `list_delivered_notices` (`noticeShade.ts`), which
         * resolves each link with its own router. Read from each banner's TAG and post time only
         * ([NoticeBannerTag.standing]): the notification plugin's `getActive`, the listing until
         * 2026-12-05, read every extra with `Bundle.getString` and logged a ClassCastException stack per
         * notification on Android 16. A shade the system server cannot answer THROWS: the Rust door
         * describes and clears it, and the page reads nothing standing.
         */
        @JvmStatic
        fun noticeBannerLinksFromWebView(): String {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.w(TAG, "noticeBannerLinksFromWebView: no Application context - the notice banners were NOT listed")
                return ""
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val listed = NoticeBannerTag.standing(manager.activeNotifications.map { it.tag to it.postTime })
            Log.d(TAG, "noticeBannerLinksFromWebView: ${listed.size} notice link(s) standing")
            return NoticeBannerTag.encode(listed)
        }

        /**
         * Takes down the notice banners the page saw (`remove_delivered_notices`): those whose link is
         * in [encoded] ([NoticeBannerTag.encode], as the listing gave it) AND that were posted no later
         * than the listing saw for that link - a banner posted after it announces a notice the page has
         * not marked seen, and stays. Done before it returns. `false` when nothing was asked (no context,
         * no parsable line); a shade the system server cannot answer THROWS, as
         * [noticeBannerLinksFromWebView] does.
         */
        @JvmStatic
        fun removeNoticeBannersFromWebView(encoded: String): Boolean {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.w(TAG, "removeNoticeBannersFromWebView: no Application context - the seen notices' banners stay")
                return false
            }
            val asked = NoticeBannerTag.decode(encoded)
            if (asked.malformedCount > 0) {
                Log.e(TAG, "removeNoticeBannersFromWebView: ${asked.malformedCount} line(s) of the ask did not parse - their banners stay")
            }
            if (asked.bounds.isEmpty()) {
                Log.w(TAG, "removeNoticeBannersFromWebView: asked with no link - nothing taken down")
                return false
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val gone = NoticeBannerTag.toWithdraw(
                manager.activeNotifications.asList(), { it.tag }, { it.postTime }, asked.bounds,
            )
            for (sbn in gone) manager.cancel(sbn.tag, sbn.id)
            Log.d(TAG, "removeNoticeBannersFromWebView: ${gone.size} banner(s) cancelled for ${asked.bounds.size} seen link(s)")
            return true
        }

        /**
         * Conversation notification [notifId] as the SHADE holds it, for [ReadElsewhereMarks.bannerOf]
         * when this process has posted nothing for it (the shade lags a post this process made; its
         * own record answers then). Null when none is posted. A shade that cannot be read is reported
         * as nothing posted, at a level that accuses: a read then keeps the banner (noise, never a
         * lost message), a post then starts a new thread.
         */
        private fun shadeBannerOf(
            manager: NotificationManager,
            notifId: Int,
        ): ReadElsewhereMarks.Banner<NotificationCompat.MessagingStyle.Message>? {
            val shown = try {
                manager.activeNotifications.firstOrNull { it.id == notifId && it.tag == null }?.notification
            } catch (e: RuntimeException) {
                // ONLY the system server's failure, as [holdsDirectReply] reads it: anything else is a
                // defect here, and is not read as "nothing posted".
                if (e.cause !is android.os.RemoteException) throw e
                Log.e(TAG, "shadeBannerOf: activeNotifications unavailable - read as nothing posted: ${throwableSite(e)}")
                return null
            } ?: return null
            return ReadElsewhereMarks.Banner(
                notifId,
                shown.channelId,
                NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(shown)?.messages.orEmpty(),
                shown,
            )
        }

        /**
         * What a line of a conversation notification counts as for a read
         * ([ReadElsewhereMarks.Line.of]): its stamps ([LINE_SENT_AT], [LINE_SERVER_AT]), or an
         * uncoverable line for a pending reply ([LINE_PENDING_REPLY] - never inferred from a name)
         * and for a line that carries no stamp.
         */
        private fun lineOfMessage(line: NotificationCompat.MessagingStyle.Message): ReadElsewhereMarks.Line {
            val stamps = line.extras
            return ReadElsewhereMarks.Line.of(
                pendingReply = stamps.getBoolean(LINE_PENDING_REPLY, false),
                pendingReplyId = stamps.getString(LINE_PENDING_REPLY_ID),
                sentAt = if (stamps.containsKey(LINE_SENT_AT)) stamps.getLong(LINE_SENT_AT) else null,
                serverAt = if (stamps.containsKey(LINE_SERVER_AT)) stamps.getLong(LINE_SERVER_AT) else null,
                own = stamps.getBoolean(LINE_OWN, false),
                reaction = stamps.getBoolean(ReactionBanner.LINE_REACTION, false),
            )
        }

        /**
         * Builds a CONVERSATION BANNER - a message post or the pending reply's re-post - the one way
         * either builder may: with the delete intent that forgets the record when the user swipes it
         * away ([bannerDismissedIntent], [ReadElsewhereMarks.forget]). Otherwise the next post would
         * rebuild on the swiped lines - a reply already delivered still marked "not sent" included
         * (device reading of #3912, 2026-11-20, when the re-post was built without it).
         */
        private fun conversationBanner(
            context: Context,
            builder: NotificationCompat.Builder,
            groupId: String,
            notifId: Int,
        ): android.app.Notification =
            builder.setDeleteIntent(bannerDismissedIntent(context, groupId, notifId)).build()

        /**
         * The delete intent of a conversation notification: the user swiped it away, so what this
         * process recorded as posted is forgotten ([forgetPostedBanner]). It names the notification,
         * so a swipe of another notification of the conversation cannot forget this one's record.
         */
        private fun bannerDismissedIntent(context: Context, groupId: String, notifId: Int): PendingIntent =
            PendingIntent.getBroadcast(
                context,
                notifId,
                Intent(context, CanariNotificationActionReceiver::class.java).apply {
                    action = ACTION_BANNER_DISMISSED
                    putExtra(EXTRA_GROUP_ID, groupId)
                    putExtra(EXTRA_BANNER_NOTIF_ID, notifId)
                },
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

        /**
         * The user dismissed [groupId]'s banner [notifId]: forget what this process recorded as
         * posted for it. A process cold-started by the swipe holds no record, and says nothing.
         */
        internal fun forgetPostedBanner(groupId: String, notifId: Int) {
            if (READ_ELSEWHERE.forget(groupId, notifId)) {
                Log.d(TAG, "forgetPostedBanner: dismissed by the user - group=${ConversationRef.of(groupId)} id=$notifId")
            }
        }

        /**
         * The user TAPPED a conversation banner, and [intent] is the tap: forget what this process
         * recorded as posted for it. `setAutoCancel(true)` takes a tapped banner out of the shade, and
         * the system sends the delete intent ([bannerDismissedIntent]) on a swipe only, never on a
         * click (NotificationManagerService cancels a clicked notification with `sendDelete` false).
         * Without this the record outlived the banner: the next post of an already-announced message
         * read it as "still in the shade", skipped the ledger and re-posted the id - and a `notify` on
         * an id the shade no longer shows is a NEW post, which alerts (owner's Pixel log, 2026-12-01:
         * the boot drain re-raised the evening's messages with no `posted` line). A tap that is not a
         * banner's (a deep link, a reaction) carries no id and changes nothing.
         */
        internal fun forgetTappedBanner(intent: Intent?) {
            val notifId = intent?.getIntExtra(EXTRA_BANNER_NOTIF_ID, 0) ?: 0
            val groupId = intent?.getStringExtra(EXTRA_GROUP_ID).orEmpty()
            if (notifId == 0 || groupId.isEmpty()) return
            val dropped = READ_ELSEWHERE.tapped(groupId, notifId)
            Log.d(TAG, "forgetTappedBanner: tapped by the user - group=${ConversationRef.of(groupId)} id=$notifId recordDropped=$dropped")
        }

        /**
         * Appends one entry to `fcm_message_cache.ndjson`, the cross-process file the app drains at
         * boot (`consumeFcmCache`). Bounded to [MAX_FCM_CACHE_ENTRIES] lines (read, truncate,
         * rewrite) so a long-closed app that received many pushes cannot grow it without limit.
         * Lives on the companion because two callers write it: the push path (an incoming message
         * decrypted while the app is dead) and the notification quick reply (an OUTGOING message
         * sent while the app is dead - see [CanariNotificationActionReceiver.handleReply]).
         *
         * Each line is SEALED under the install's native cache key ([NativeCacheKey],
         * `nativeSealCacheLine`) before it touches the disk. With no key the entry is NOT written -
         * never in the clear: the message is still on the server, and the app's sync fetches it.
         */
        internal fun appendFcmCacheEntry(
            context: Context,
            entry: JSONObject,
            messageId: String,
            groupId: String,
            /** The install's cache key when the caller already read it for this push; read here otherwise. */
            cacheKey: String? = null,
        ) {
            try {
                val sealed = nativeSealCacheLine(cacheKey ?: NativeCacheKey.retrieve(context), entry.toString())
                if (sealed == null) {
                    Log.e(TAG, "writeFcmCache: no cache key - entry NOT written messageId=${messageId.take(8)}")
                    return
                }
                val file = File(MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }, "fcm_message_cache.ndjson")
                CACHE_LOCK.lock()
                try {
                    val existing = if (file.exists())
                        file.readLines().filter { it.isNotBlank() }
                    else emptyList()
                    val kept = if (existing.size >= MAX_FCM_CACHE_ENTRIES)
                        existing.drop(existing.size - MAX_FCM_CACHE_ENTRIES + 1)
                    else existing
                    file.writeText((kept + sealed).joinToString("\n") + "\n")
                } finally {
                    CACHE_LOCK.unlock()
                }
                Log.d(TAG, "writeFcmCache: ✓ messageId=${messageId.take(8)} groupId=${ConversationRef.of(groupId)}")
                // THE PAGE IS TOLD ONCE THE ENTRY IS ON DISK, and takes it then - no clock polls the
                // file (`fcmCacheSignal.ts`). A page not alive takes it at its login or next return.
                if (MainActivity.tellPage(FCM_CACHE_EVENT)) {
                    Log.d(TAG, "writeFcmCache: the live page was told messageId=${messageId.take(8)}")
                } else {
                    Log.d(TAG, "writeFcmCache: no live page - taken at its login or next return messageId=${messageId.take(8)}")
                }
            } catch (e: Throwable) {
                // UnsatisfiedLinkError included: the seal is a JNI call, and an older native library
                // has no such symbol - a crash here would take the notification with it.
                Log.e(TAG, "writeFcmCache: failed: ${e.javaClass.simpleName}")
            }
        }

        /**
         * Records a message this device SENT from a notification quick reply into the same cache,
         * so the app injects it into the conversation at next open.
         *
         * A quick reply is built and delivered entirely natively: it never becomes a TypeScript
         * outbox entry, and `reconcileOutboxSent` only DELETES entries. Without this, a reply that
         * peers received left no trace whatsoever on the device that sent it - which reads, from
         * the app, exactly like a reply that was never sent. `senderId` is OUR user id, which is
         * all the injection path needs to treat the row as our own (`mapStoredMessagesToChatMessages`
         * derives `isOwn` from it, so it also does not raise a phantom unread).
         *
         * `senderName` is deliberately left empty: it only ever labels a conversation the app has
         * never seen, and for a reply the conversation necessarily exists already.
         */
        internal fun writeSentMessageToCache(
            context: Context,
            groupId: String,
            selfUserId: String,
            messageId: String,
            text: String,
            sentAt: Long,
            /**
             * The `receivedAt` the reply's POST answered, in ms: the row's `serverTimestamp`, so it is
             * placed where the server accepted it, as a foreground send is - whichever drain delivered
             * it, the time is recorded at the send ([AwaitedReplies]). 0 only when the server's answer
             * carried none, and the row then keeps `sentAt`.
             */
            serverTimestamp: Long,
        ) {
            if (messageId.isEmpty() || selfUserId.isEmpty()) {
                Log.w(TAG, "writeSentMessageToCache: missing messageId/userId -> entry ignored")
                return
            }
            val entry = JSONObject().apply {
                put("groupId",    groupId)
                put("messageId",  messageId)
                put("senderId",   selfUserId)
                put("senderName", "")
                put("content",    text)
                put("timestamp",  sentAt)
                if (serverTimestamp > 0L) put("serverTimestamp", serverTimestamp)
                put("type",       "text")
            }
            if (serverTimestamp <= 0L) {
                Log.w(TAG, "writeSentMessageToCache: no receive time for msg=${messageId.take(8)} - the row is placed by its sentAt until the app dates it")
            }
            appendFcmCacheEntry(context, entry, messageId, groupId)
        }

        /**
         * Records "this conversation is read up to `at`" in `read_watermarks.ndjson`, the
         * cross-process file the app merges at boot (`consumeNativeReadWatermarks`).
         *
         * THE FRAME IS NOT ENOUGH, and that is the whole reason this file exists. The
         * `read_watermark` control event queued alongside this call reaches PEERS and our own other
         * devices; nothing carries it to THIS device's database, whose conversation row draws the
         * badge. Without it the user acknowledged a conversation from the shade, opened the app and
         * found it unread - which looks exactly like the action having done nothing.
         *
         * ONE LINE PER CONVERSATION, keeping the larger `at` and the larger `serverAt`: the merge on
         * the far side is `max` anyway, so collapsing here bounds the file by the number of
         * conversations instead of by a ring-buffer cap that could drop the very entry it was
         * written for. `serverAt` (the server's `createdAt` of the same message, 0 when unknown) is
         * the mark on the clock the conversation is ordered by; `at` stays, for the stamped map and
         * for [shadeReadWatermark].
         */
        internal fun appendReadWatermark(context: Context, groupId: String, at: Long, serverAt: Long) {
            if (groupId.isEmpty() || at <= 0L) {
                Log.w(TAG, "appendReadWatermark: group=${ConversationRef.of(groupId)} at=$at -> nothing to record")
                return
            }
            try {
                val file = readWatermarksFile(context)
                CACHE_LOCK.lock()
                try {
                    val byGroup = parseReadWatermarks(file)
                    val held = byGroup[groupId]
                    byGroup[groupId] = ShadeReadMark(
                        maxOf(held?.at ?: 0L, at),
                        maxOf(held?.serverAt ?: 0L, serverAt),
                    )
                    file.writeText(
                        byGroup.entries.joinToString("\n") { (g, mark) ->
                            JSONObject().apply {
                                put("groupId", g)
                                put("at", mark.at)
                                if (mark.serverAt > 0L) put("serverAt", mark.serverAt)
                            }.toString()
                        } + "\n"
                    )
                } finally {
                    CACHE_LOCK.unlock()
                }
                Log.d(TAG, "appendReadWatermark: group=${ConversationRef.of(groupId)} at=$at serverAt=$serverAt recorded for the next boot")
            } catch (e: Exception) {
                Log.w(TAG, "appendReadWatermark: failed: ${e.javaClass.simpleName}")
            }
        }

        /** One conversation's line of `read_watermarks.ndjson`: the stamped mark and the server one (0 = unknown). */
        internal data class ShadeReadMark(val at: Long, val serverAt: Long)

        /**
         * A push's ISO 8601 `createdAt` as ms, 0 when absent or unreadable. An unreadable one is
         * logged: the shade's read mark then falls back to the stamped clock alone, and a format
         * drift on the server must not stay invisible.
         */
        internal fun serverInstantOf(iso: String?): Long {
            if (iso.isNullOrEmpty()) return 0L
            return try {
                java.time.Instant.parse(iso).toEpochMilli().coerceAtLeast(0L)
            } catch (e: Exception) {
                Log.w(TAG, "serverInstantOf: unreadable createdAt '${iso.take(40)}': ${e.javaClass.simpleName}")
                0L
            }
        }

        /** The one location of `read_watermarks.ndjson`, for its writer and its two readers. */
        private fun readWatermarksFile(context: Context): File =
            File(MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }, "read_watermarks.ndjson")

        /**
         * Parses `read_watermarks.ndjson` into groupId -> highest `at`. Caller holds [CACHE_LOCK].
         * An unparsable line is dropped and said so; a missing file is an empty map.
         */
        private fun parseReadWatermarks(file: File): LinkedHashMap<String, ShadeReadMark> {
            val byGroup = LinkedHashMap<String, ShadeReadMark>()
            if (!file.exists()) return byGroup
            for (line in file.readLines()) {
                if (line.isBlank()) continue
                try {
                    val o = JSONObject(line)
                    val g = o.optString("groupId")
                    val a = o.optLong("at", 0L)
                    val s = o.optLong("serverAt", 0L).coerceAtLeast(0L)
                    if (g.isNotEmpty() && a > 0L) {
                        val held = byGroup[g]
                        byGroup[g] = ShadeReadMark(maxOf(held?.at ?: 0L, a), maxOf(held?.serverAt ?: 0L, s))
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "parseReadWatermarks: unparsable line dropped: ${e.javaClass.simpleName}")
                }
            }
            return byGroup
        }

        /**
         * How far the user has read [groupId] FROM THE SHADE and the app has not yet merged, or 0.
         *
         * Asked by [showMessageNotification] before it posts, because a message the user has
         * already answered or marked read is not news - and the WebSocket trigger cannot know it:
         * the app merges this file only at login and resume, so a socket that reconnects in the
         * background pulls the un-ACKed incoming row and asks for its banner again. Measured on a
         * Mi 9T, 2026-10-01: a reply sent from the shade came back 2.5 s later as a fresh
         * notification without the reply line. Once the app has merged the file its own
         * conversation row carries the watermark, and `notifyInbound` asks the same question there.
         */
        internal fun shadeReadWatermark(context: Context, groupId: String): ShadeReadMark {
            val none = ShadeReadMark(0L, 0L)
            if (groupId.isEmpty()) return none
            return try {
                CACHE_LOCK.lock()
                try {
                    parseReadWatermarks(readWatermarksFile(context))[groupId] ?: none
                } finally {
                    CACHE_LOCK.unlock()
                }
            } catch (e: Exception) {
                Log.w(TAG, "shadeReadWatermark: unreadable for group=${ConversationRef.of(groupId)}: ${e.javaClass.simpleName}")
                none
            }
        }

        /**
         * Whether a message is covered by what the user read from the shade. ON THE SERVER'S CLOCK
         * when both sides carry it - the message's `serverAt` and the mark's - because that is the
         * clock the conversation is ordered and read by (owner 2026-10-31): a sender whose phone
         * runs late stamps a NEW message below a mark taken on a newer one, and the stamped
         * comparison swallowed its banner. On the sender's stamps otherwise, as before: a mark
         * written by a build that did not record `serverAt`, or a message whose push carried none.
         */
        internal fun coveredByShadeMark(sentAt: Long, serverAt: Long, mark: ShadeReadMark): Boolean =
            if (serverAt > 0L && mark.serverAt > 0L) serverAt <= mark.serverAt else sentAt <= mark.at

        /** Stable ring-notification ID for a callId (distinct range, no counter collision). */
        private fun callNotifId(callId: String): Int =
            CALL_NOTIF_ID_BASE + (callId.hashCode() and 0xFFFF)

        /**
         * What one read of `display_names.json` answered: the `names` map, or why there is none.
         *
         * @property names  the map, null whenever [unusable] is set.
         * @property unusable null when the file names this account; otherwise the token
         *   [ChannelBannerAuthor.NameBook.Unusable] carries: `no-account`, `no-name-file`,
         *   `other-account`, `no-names`, `unreadable`.
         * @property detail the exception CLASS of (never its message: org.json quotes the whole file) an `unreadable` file, for its log line.
         */
        internal class DisplayNamesRead(val names: JSONObject?, val unusable: String?, val detail: String? = null)

        /**
         * Reads `display_names.json` for [me] once, keeping the REASON when it cannot be used - absent,
         * unreadable, or written for another account (the file is one per install, two accounts may
         * sign in on one phone). Written by `store_display_names` (Rust, `commands/display_names.rs`)
         * with every name the WebView resolved for this account. Says nothing: each caller logs the
         * answer at the level its own question deserves ([loadDisplayNames], the salon author).
         */
        internal fun readDisplayNames(context: Context, me: String?): DisplayNamesRead {
            if (me == null) return DisplayNamesRead(null, "no-account")
            val file = File(MlsContextLoader.tauriDataDir(context), "display_names.json")
            if (!file.exists()) return DisplayNamesRead(null, "no-name-file")
            return try {
                val root = JSONObject(file.readText())
                if (!root.optString("userId").equals(me, ignoreCase = true)) {
                    DisplayNamesRead(null, "other-account")
                } else {
                    root.optJSONObject("names")?.let { DisplayNamesRead(it, null) }
                        ?: DisplayNamesRead(null, "no-names")
                }
            } catch (e: Exception) {
                DisplayNamesRead(null, "unreadable", e.javaClass.simpleName)
            }
        }

        /**
         * Parses `seen_posts.json` - the posts this device displayed, written by the WebView
         * (`seenPosts.svelte.ts`, Rust `store_seen_posts`) - or null when there is none (absent,
         * unreadable: said under [label]). The owner check is the pure rule's ([SeenTrends.withholds]).
         */
        internal fun readSeenPosts(context: Context, label: String): SeenTrends.Book? {
            val file = File(MlsContextLoader.tauriDataDir(context), "seen_posts.json")
            if (!file.exists()) {
                // RECORDED: the one line a trend shown for want of a record leaves ([isSeenTrend] adds none).
                Log.iRecorded(TAG, "$label no seen_posts.json yet - no trend is withheld")
                return null
            }
            return try {
                val root = JSONObject(file.readText())
                val ids = HashSet<String>()
                root.optJSONObject("posts")?.let { all -> for (id in all.keys()) ids.add(id.lowercase()) }
                SeenTrends.Book(root.optString("userId").lowercase(), ids)
            } catch (e: Exception) {
                // A WARN is a recorded line (FcmLog.w hands it to the in-app log): the trend that follows
                // is shown for a post that may have been displayed, and the export must say why.
                Log.w(TAG, "$label seen_posts.json unreadable, no trend is withheld: ${e.javaClass.simpleName}")
                null
            }
        }

        /**
         * Whether this push is a campus trend for a post the device already displayed, and so shows
         * nothing (owner, 2026-11-24, "Verif sur l'appareil"). The file is read only for a trend, so
         * every other push pays nothing and says nothing (it is not a trend: no decision is taken).
         *
         * EVERY END OF A TREND'S DECISION IS ONE RECORDED LINE ([SeenTrends.Verdict]), with no post id:
         * a trend shown because its post was never displayed is the ordinary case, but the reading of
         * 1.8.3-alpha.1 showed a bare `false` hides a server push that named no post - so the shown
         * cases say which they are, and that one ACCUSES at WARN.
         */
        internal fun isSeenTrend(context: Context, data: Map<String, String>): Boolean {
            val key = data["contentKey"]
            if (key == null || key !in SeenTrends.TREND_KEYS) return false
            val postId = data["postId"]
            // No post named: nothing to look up, so the file is not read (the verdict is the same).
            val book = if (postId.isNullOrBlank()) null else readSeenPosts(context, "[SEEN_TREND]")
            val me = MlsContextLoader.loadPushContext(context)?.userId
            val verdict = SeenTrends.decide(book, me, key, postId)
            when (verdict) {
                // THE withheld line is the RECORDED outcome, like every other end of a push
                // ([PushShowOutcome], `outcome=suppressed-seen-trend`): no post id, no text.
                SeenTrends.Verdict.WITHHELD ->
                    context.recordShowOutcome(PushShowOutcome.Outcome.SUPPRESSED_SEEN_TREND, null, null, detail = "seen-trend")
                SeenTrends.Verdict.NO_POST_ID ->
                    Log.w(TAG, "[SEEN_TREND] a campus trend names no postId - shown, the device cannot tell a displayed post (server payload)")
                // Said once, by [readSeenPosts] (absent, unreadable): one line, not two.
                SeenTrends.Verdict.NO_RECORD -> Unit
                else -> Log.iRecorded(TAG, "[SEEN_TREND] a campus trend shown: ${verdict.reason}")
            }
            return verdict.withheld
        }

        /**
         * Parses `conversation_nicknames.json` - the nicknames this account may see, per conversation,
         * written by the WebView (`nicknameMirror.ts`, Rust `store_conversation_nicknames`) - or null
         * when there is none (absent, unreadable: said under [label]). The owner check is the pure
         * rule's ([ConversationNicknames.of]), so a foreign file is parsed and then never answers.
         */
        internal fun readConversationNicknames(context: Context, label: String): ConversationNicknames.Book? {
            val file = File(MlsContextLoader.tauriDataDir(context), "conversation_nicknames.json")
            if (!file.exists()) {
                Log.d(TAG, "$label no conversation_nicknames.json yet - profile names only")
                return null
            }
            return try {
                val root = JSONObject(file.readText())
                val scopes = HashMap<String, Map<String, String>>()
                root.optJSONObject("scopes")?.let { all ->
                    for (scope in all.keys()) {
                        val members = all.optJSONObject(scope) ?: continue
                        scopes[scope] = members.keys().asSequence()
                            .mapNotNull { id -> members.optString(id).takeIf { it.isNotBlank() }?.let { id to it } }
                            .toMap()
                    }
                }
                val channels = HashMap<String, String>()
                root.optJSONObject("channels")?.let { all ->
                    for (id in all.keys()) all.optString(id).takeIf { it.isNotBlank() }?.let { channels[id] = it }
                }
                ConversationNicknames.Book(root.optString("userId").lowercase(), scopes, channels)
            } catch (e: Exception) {
                Log.w(TAG, "$label conversation_nicknames.json unreadable: ${e.javaClass.simpleName}")
                null
            }
        }

        /**
         * THE ONE DOOR A NICKNAME HAS INTO A NATIVE NOTIFICATION (owner, 2026-11-14): a lookup of the
         * nickname a member carries in ONE conversation - [conversation] a group id, or a salon id when
         * [salon] - for the account [me]. The file is read once, at the first lookup; each answer is
         * logged under [label] (named or not, never the name). Null means "no nickname": the caller
         * keeps the name it already had.
         */
        internal fun nicknameLookup(
            context: Context,
            me: String?,
            salon: Boolean,
            conversation: String,
            label: String,
        ): (String) -> String? {
            val book by lazy { readConversationNicknames(context, label) }
            return { memberId ->
                if (memberId.isBlank() || conversation.isBlank()) {
                    null
                } else {
                    ConversationNicknames.of(book, me, salon, conversation, memberId).also {
                        Log.d(TAG, "$label nickname in conversation=${it != null} member=${memberId.take(8)}")
                    }
                }
            }
        }

        /** [read] as the pure salon-author rule takes it. */
        internal fun nameBookOf(read: DisplayNamesRead): ChannelBannerAuthor.NameBook =
            read.names?.let { names -> ChannelBannerAuthor.NameBook.Held { id -> names.optString(id).takeIf { it.isNotBlank() } } }
                ?: ChannelBannerAuthor.NameBook.Unusable(read.unusable ?: "no-names")

        /**
         * The `names` map of `display_names.json`, or null when it cannot be used - see
         * [readDisplayNames]. [label] says which banner asked; the reason is logged under it.
         */
        internal fun loadDisplayNames(context: Context, me: String?, label: String): JSONObject? =
            logDisplayNamesRead(readDisplayNames(context, me), label).names

        /**
         * Logs why a read of `display_names.json` names nobody, under [label]; returns [read]. An
         * unreadable file is a WARN: a writer produced it. The rest are states a banner meets.
         */
        internal fun logDisplayNamesRead(read: DisplayNamesRead, label: String): DisplayNamesRead {
            when (read.unusable) {
                null, "no-account" -> Unit
                "no-name-file" -> Log.d(TAG, "$label no display_names.json yet - nobody is named")
                "other-account" -> Log.d(TAG, "$label display_names.json belongs to another account - not used")
                "unreadable" -> Log.w(TAG, "$label display_names.json unreadable: ${read.detail}")
                // This account's file with no map in it: a writer produced it, like an unreadable one.
                "no-names" -> Log.w(TAG, "$label display_names.json names nobody (no-names)")
                else -> Log.d(TAG, "$label display_names.json names nobody (${read.unusable})")
            }
            return read
        }

        /**
         * THE CALLER, NAMED FROM THE PHONE'S OWN COPY, NEVER FROM THE PUSH (decision 6, WP-C5): the
         * `call_ring` payload carries ids only. Null for a caller this phone never named: the ring
         * then reads "Appel Canari" / "Canari call", the iPhone's word for the same case
         * (`CanariCallerDisplayName`), and shows no photo either.
         */
        private fun knownCallerName(context: Context, callerId: String, groupId: String): String? {
            val me = MlsContextLoader.loadUserId(context)?.lowercase()
            // Their nickname in the call's conversation first (owner, 2026-11-14), as the call screen
            // in the app names them.
            val name = callerId.lowercase().takeIf { it.isNotEmpty() }?.let { id ->
                nicknameLookup(context, me, salon = false, conversation = groupId, label = "[CALL_NAME]")(id)
                    ?: loadDisplayNames(context, me, "[CALL_NAME]")?.optString(id)
            }?.takeIf { it.isNotBlank() }
            Log.d(TAG, "[CALL_NAME] caller named=${name != null}")
            return name
        }

        /** Whether [callId] still rings on this device - the call screen asks before it shows. */
        internal fun isRinging(callId: String): Boolean = callId.isNotEmpty() && CallRingPlayer.rings.nativeRinging(callId)

        /**
         * Whether a call holds the phone's sound - the ongoing-call service holds one, or a call rings
         * natively ([CallSoundHold]). Every notification posted while it is true is posted silent.
         */
        internal fun callHoldsSound(): Boolean =
            CallSoundHold.held(CallForegroundService.running, CallRingPlayer.rings.nativeCount(), CallRingPlayer.ringingCallId != null)

        /**
         * Shows the full-priority incoming-call notification (WP-XP-5): CallStyle on API 31+
         * (system call UI with Answer/Decline), classic high-priority notification with the same
         * actions below. Rings on the CHANNEL_CALLS ringtone channel, carries a full-screen intent
         * that opens [IncomingCallActivity] (shown at once on a locked or idle device when the OS
         * grants USE_FULL_SCREEN_INTENT), names the caller from this phone's copy, draws the photo
         * once it is read, and self-expires after [CALL_RING_TIMEOUT_MS]. Called by the server's
         * `call_ring` push, and by [CallRingPlayer] when the app leaves the screen while it rings -
         * always OFF the main thread (the photo is a Keystore read and a fetch).
         *
         * THE CLAIM AND THE POST ARE ONE CRITICAL SECTION ([RingSequencer.claimNative]): a call the
         * app rings, one already posted, or one answered, ended or silenced is refused and logged;
         * and an in-app start cannot fall between the claim and `notify`, which is how a late post
         * used to leave two rings of one call.
         *
         * [silent]: the call was SILENCED by the power button while the app rang it
         * ([RingSequencer.leftScreen]). The notice is posted with no sound, no vibration and no
         * full-screen screen - only so a locked phone can still answer or decline it, as the system
         * dialler leaves a silenced call.
         */
        internal fun showIncomingCallNotification(
            context: Context,
            groupId: String,
            callId: String,
            callerId: String,
            hasVideo: Boolean,
            silent: Boolean = false,
        ) {
            // The switch is checked here, at the one ring: a system call UI for a call the webview
            // would refuse to join is worse than no ring at all.
            if (!CALLS_ENABLED) {
                Log.d(TAG, "showIncomingCallNotification: calls disabled -> ignoring ring call=$callId")
                return
            }
            if (foregroundPageRings()) {
                Log.d(TAG, "showIncomingCallNotification: the page in front holds the socket -> it rings in-app, skip call=$callId")
                return
            }
            if (MainActivity.isInForeground) {
                Log.i(TAG, "showIncomingCallNotification: app in front with no socket (PIN gate) -> the native ring is the only one call=$callId")
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            CanariApplication.ensureChannels(context, manager)
            val res = appLocaleContext(context)
            val notifId = callNotifId(callId)
            val name = knownCallerName(context, callerId, groupId)
            val title = name ?: res.getString(R.string.notif_call_unknown_caller)
            val body = res.getString(if (hasVideo) R.string.notif_incoming_video_call else R.string.notif_incoming_call)
            // A caller this phone never named is not shown by face either (decision 6): the photo
            // is fetched, here and on the call screen, only for a caller the phone has named.
            val photoOf = if (name != null) callerId else ""

            // THE PHOTO IS IN THE FIRST POST OR NOT ON THE RING ([RingPhoto]): posting this id again
            // for the picture stopped the looping sound Android had just started, so a cached
            // caller (the usual one) rang for under a second. Only what is on the phone is read here.
            val cached = if (photoOf.isEmpty()) null else context.run { cachedIconState(avatarCacheFile(photoOf)) }
            val photoPlan = RingPhoto.plan(
                named = photoOf.isNotEmpty(),
                cache = when (cached) {
                    is ShortcutIcons.Cached.Hit -> RingPhoto.Cache.HIT
                    ShortcutIcons.Cached.Absent -> RingPhoto.Cache.ABSENT
                    ShortcutIcons.Cached.Miss -> RingPhoto.Cache.MISS
                    null -> RingPhoto.Cache.MISS // no photo asked for: [RingPhoto.plan] ignores the cache of an unnamed caller
                },
            )
            val avatar = (cached as? ShortcutIcons.Cached.Hit)?.picture.takeIf { photoPlan == RingPhoto.Plan.IN_FIRST_POST }
            Log.d(TAG, "showIncomingCallNotification: caller photo inFirstPost=${photoPlan == RingPhoto.Plan.IN_FIRST_POST} warmCache=${photoPlan == RingPhoto.Plan.NONE_WARM_CACHE} call=$callId")

            // Refused (and said so by the sequencer): a call the app rings, one already up, or one
            // that may not ring again.
            CallRingPlayer.rings.claimNative(callId, silent) {
                // Answer = the conversation's link (navigation only) plus a PRIVATE answer: the call id
                // and this ring's nonce as extras, which [CallRingAnswer.takeAnswer] turns into the
                // pending accept from the facts recorded here. The webview joins on those facts once
                // unlocked and caught up, never waiting for the caller's MLS invite (calls-answer-from-ring.md, "An
                // answer from the ring joins on the ring's facts").
                val answerNonce = CallRingAnswer.record(context, groupId, callId, callerId, hasVideo)
                val answerIntent = Intent(context, MainActivity::class.java).apply {
                    action = Intent.ACTION_VIEW
                    setData(Uri.parse("fr.emse.canari://chat/$groupId"))
                    CallRingAnswer.putAnswer(this, callId, answerNonce)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                val answerPending = PendingIntent.getActivity(
                    context, notifId, answerIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                val declineIntent = Intent(context, CanariNotificationActionReceiver::class.java).apply {
                    action = ACTION_CALL_DECLINE
                    putExtra(EXTRA_GROUP_ID, groupId)
                    putExtra(EXTRA_CALL_ID, callId)
                }
                val declinePending = PendingIntent.getBroadcast(
                    context, notifId + 1, declineIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )

                // THE FULL SCREEN IS A CALL SCREEN, NEVER THE ANSWER. It used to be [answerPending]: on a
                // locked phone Android launches the full-screen intent BY ITSELF, which would have
                // answered every call nobody touched. [IncomingCallActivity] shows over the lock screen
                // and answers only on the user's tap.
                val fullScreenPending = PendingIntent.getActivity(
                    context, notifId + 2,
                    IncomingCallActivity.intentFor(context, callId, photoOf, title, hasVideo, answerPending, declinePending),
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )

                // ANDROID 14+ GRANTS THE FULL SCREEN ONLY TO A CALLING APP THE PLAY CONSOLE DECLARED.
                // Without the grant the same notification rings as a heads-up - Android's own behaviour,
                // not a path of ours - and the log says which one this phone got, so a reading of a
                // locked phone that did not light up names its cause.
                if (!silent && android.os.Build.VERSION.SDK_INT >= 34) {
                    val fsi = manager.canUseFullScreenIntent()
                    if (fsi) Log.d(TAG, "showIncomingCallNotification: full-screen intent granted")
                    else Log.w(TAG, "showIncomingCallNotification: full-screen intent NOT granted - the ring is a heads-up, not the locked-screen call screen")
                }

                val notif = buildIncomingCallNotification(
                    context, title, body, hasVideo, answerPending, declinePending, fullScreenPending, avatar = avatar, res = res,
                    silent = silent,
                )
                manager.notify(notifId, notif)
                Log.d(TAG, "showIncomingCallNotification: ringing call=$callId group=${ConversationRef.of(groupId)} video=$hasVideo silent=$silent")
                Unit
            } ?: return

            // The ring's end is armed BEFORE the photo is fetched: a fetch on a slow radio must
            // never delay it. Belt-and-braces with setTimeoutAfter (API 26+); it also drops the
            // dedupe entry and closes the call screen.
            android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
                cancelIncomingCallNotification(context, callId)
            }, CALL_RING_TIMEOUT_MS)

            // A PHOTO NOT YET ON THE PHONE IS FETCHED FOR THE NEXT CALL, never drawn onto this ring
            // ([RingPhoto]). The fetch fills the cache; this runs on the push handler's own thread.
            if (photoPlan == RingPhoto.Plan.NONE_WARM_CACHE) {
                val warmed = context.fetchAvatar(photoOf)
                Log.d(TAG, "showIncomingCallNotification: caller photo ${if (warmed != null) "cached" else "not available"} for the next call, this ring is not re-posted")
            }
        }

        /**
         * The ring notification itself: CallStyle on API 31+ (the system call screen with Answer and
         * Decline), a classic high-priority notification with the same actions below. [avatar] is
         * the CallStyle person's icon and the large icon, null until fetched.
         *
         * [silent] (a call the power button silenced): no sound, no vibration, no loop, and NO
         * full-screen intent - so not CallStyle either, which Android refuses without one (or a
         * foreground service): the classic layout's Answer and Decline, on the lock screen.
         */
        private fun buildIncomingCallNotification(
            context: Context,
            title: String,
            body: String,
            hasVideo: Boolean,
            answerPending: PendingIntent,
            declinePending: PendingIntent,
            fullScreen: PendingIntent,
            avatar: Bitmap?,
            res: Context,
            silent: Boolean = false,
        ): android.app.Notification {
            val person = Person.Builder().setName(title).setImportant(true)
                .apply { avatar?.let { setIcon(IconCompat.createWithBitmap(it)) } }
                .build()

            val builder = NotificationCompat.Builder(context, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(body)
                .setCategory(NotificationCompat.CATEGORY_CALL)
                .setPriority(NotificationCompat.PRIORITY_MAX)
                .setOngoing(true)
                .setAutoCancel(false)
                .setTimeoutAfter(CALL_RING_TIMEOUT_MS)
                .setContentIntent(fullScreen)
            if (silent) builder.setSilent(true) else builder.setFullScreenIntent(fullScreen, true)
            if (!silent && android.os.Build.VERSION.SDK_INT >= 31) {
                builder.setStyle(
                    NotificationCompat.CallStyle.forIncomingCall(person, declinePending, answerPending)
                        .setIsVideo(hasVideo)
                )
            } else {
                builder
                    .addAction(
                        NotificationCompat.Action.Builder(
                            R.drawable.ic_notification,
                            res.getString(R.string.notif_action_decline_call),
                            declinePending
                        ).build()
                    )
                    .addAction(
                        NotificationCompat.Action.Builder(
                            R.drawable.ic_notification,
                            res.getString(R.string.notif_action_answer_call),
                            answerPending
                        ).build()
                    )
            }
            if (avatar != null) builder.setLargeIcon(avatar)
            // The photo's re-post must not restart the ringtone or re-launch the call screen.
            builder.setOnlyAlertOnce(true)
            val notif = builder.build()
            // Loop the ringtone until the ring is answered, declined, cancelled or times out.
            if (!silent) notif.flags = notif.flags or android.app.Notification.FLAG_INSISTENT
            return notif
        }

        /**
         * The call ENDED for this phone (the caller hung up, answered elsewhere, the timeout, a
         * decline, the page left the incoming state): it may not ring again ([RingClosed.ENDED]),
         * its in-app ring stops and its native ring goes, in one critical section of
         * [CallRingPlayer.rings].
         */
        internal fun cancelIncomingCallNotification(context: Context, callId: String, reason: String = "the ring of this call ended") {
            if (callId.isEmpty()) return
            // The answer record dies with the ring, whether or not this process still shows it.
            CallRingAnswer.forget(context, callId)
            CallRingPlayer.rings.close(callId, RingClosed.ENDED, reason)
        }

        /**
         * Takes the native ring of [callId] down - its notification and its call screen - WITHOUT
         * ending the call: the app now rings it ([RingSequencer.startInApp]), or it ended
         * ([RingSequencer.close]). Called under the rings' lock only.
         */
        internal fun takeDownRingNotification(context: Context, callId: String) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.cancel(callNotifId(callId))
            // The full-screen call screen goes with its ring, whoever ended it.
            IncomingCallActivity.finishFor(callId, "the ring stopped")
            Log.d(TAG, "takeDownRingNotification: native ring taken down call=$callId")
        }

        /**
         * Counts distinct unread conversations = active message notifications, excluding every fixed
         * id (the group summary, the outbox nudge, the worker's notice). Backs the launcher app-icon badge (WP-XP-2).
         *
         * **[justPosted] AND [justCancelled] ARE NOT AN OPTIMISATION - THEY CORRECT A READ-AFTER-
         * WRITE.** `NotificationManager.notify` and `cancel` hand the record to system_server over a
         * binder queue and return; `activeNotifications` is a SECOND binder call, answered from
         * whatever has already been processed. Asking it about a post made microseconds earlier
         * therefore routinely answers "not there", and about a cancel "still there". The caller
         * knows which record it just moved, so it carries that fact here rather than learning the
         * wrong answer from a layer that has not caught up. 0 means "nothing moved": a conversation
         * id is never 0 ([getStableNotifId] counts from 1000, and 0 is what a notification with no
         * conversation gets).
         */
        internal fun countUnreadConversations(
            manager: NotificationManager,
            justPosted: Int = 0,
            justCancelled: Int = 0,
        ): Int {
            return try {
                // A FIXED ID IS NEVER A CONVERSATION ([FixedNotifIds.ALL]): the summary, the
                // outbox nudge, the worker's foreground notice (both on the messages channel)
                // and every other reserved notice - one predicate, not a list kept by hand.
                // A BANNER OF REACTIONS ONLY IS NOT UNREAD EITHER ([ReactionBanner.unreadIds]).
                val shown = manager.activeNotifications.map { sbn ->
                    val channelId = sbn.notification.channelId
                    ReactionBanner.Shown(
                        sbn.id,
                        channelId,
                        if (sbn.id in FixedNotifIds.ALL || (channelId != CHANNEL_MESSAGES && channelId != CHANNEL_MENTIONS)) emptyList()
                        else NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(sbn.notification)
                            ?.messages.orEmpty().map { it.extras.getBoolean(ReactionBanner.LINE_REACTION, false) },
                    )
                }
                val ids = ReactionBanner.unreadIds(shown, setOf(CHANNEL_MESSAGES, CHANNEL_MENTIONS), FixedNotifIds.ALL)
                if (justPosted != 0) ids.add(justPosted)
                if (justCancelled != 0) ids.remove(justCancelled)
                ids.size
            } catch (e: Exception) {
                Log.w(TAG, "countUnreadConversations: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                0
            }
        }

        /**
         * (Re)builds the grouped-messages summary, carrying the unread-conversation count as its
         * badge number so the launcher app-icon badge mirrors the real unread count (WP-XP-2).
         * Cancels the summary entirely when nothing is unread. Called after every message
         * notification post or cancel (push receipt + read-state sync) - the single source of
         * truth for both the group summary and the badge.
         *
         * **THE CANCEL BRANCH TOOK THE NOTIFICATION THAT HAD JUST BEEN POSTED WITH IT.** Cancelling
         * a group SUMMARY cancels that group's children, the ones still ENQUEUED included - and
         * this runs synchronously after `manager.notify`, so on the first message into an empty
         * shade [countUnreadConversations] answered 0 about the post it had not yet seen, the
         * summary was cancelled, and the banner died between being built and being posted. The app
         * logged a successful `showNotification:`; only the OS said otherwise, with
         * `Cannot find enqueued record for key`. Measured on hardware by NOTIF-18 on 2026-09-21,
         * where the shade stayed empty for 120 s after a push the phone had decrypted correctly.
         * [justPosted] is what makes the count right, so this branch no longer runs at that moment.
         *
         * @param justPosted The conversation notification id posted immediately before this call,
         *   or 0. A post that adds only a reaction to no message passes 0: it is not part of the bundle.
         * @param justCancelled The conversation notification id cancelled immediately before this
         *   call, or 0.
         */
        internal fun refreshBadgeSummary(context: Context, justPosted: Int = 0, justCancelled: Int = 0) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val count = countUnreadConversations(manager, justPosted, justCancelled)
            if (count == 0) {
                manager.cancel(GROUP_SUMMARY_ID)
                return
            }
            // The summary is also mandatory on Android 7+ for grouping to work: without it, the
            // per-conversation notifications are not grouped.
            val summary = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
                .setSmallIcon(R.drawable.ic_notification)
                .setGroup(GROUP_KEY_MESSAGES)
                .setGroupSummary(true)
                // THE SUMMARY NEVER ALERTS. It is re-notified on every post and every cancel, and
                // without these two it counted as a noisy post of its own: on a Pixel 6a a channel
                // push followed 44 ms by a channel_read push re-alerted the conversation, and
                // Android logged "Muting recently noisy" on this id (2026-10-09). Only a child
                // (the message line) may make a sound.
                .setOnlyAlertOnce(true)
                .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
                .setAutoCancel(true)
                .setNumber(count)
                .build()
            manager.notify(GROUP_SUMMARY_ID, summary)
            Log.d(TAG, "refreshBadgeSummary: badge=$count")
        }

        /**
         * Drains the outbox mirror: encrypts the WHOLE batch against one load of mls.bin (JNI under
         * MlsStateLock), then POSTs each ciphertext and marks the send. Rewrites the mirror with the
         * remaining entries and logs the delivered ids for TS reconciliation at login. Returns the
         * number of NOT-sent entries (group not joined yet, network, etc.).
         *
         * The encrypt half is one JNI call for the whole batch on purpose: per-message it was one
         * full CBOR decode and one full re-serialise of the entire MLS keystore EACH, i.e.
         * O(N x |mls.bin|) inside the 60 s goAsync() deadline, which is what ANRed the app after a
         * store update (WP-ANR-1). iOS twin: CanariDrainOutboxBackground in canari_push.mm.
         */
        internal fun drainOutboxBackground(
            context: Context,
            service: CanariFirebaseMessagingService,
            ctx: PushContext,
            /**
             * Told of each entry THIS drain delivered, with the server's receive time its POST
             * answered - how a quick reply learns the `receivedAt` its cache row is dated by.
             */
            onSent: (SentOutboxId) -> Unit = {},
        ): Int = drainOutbox(context, service, ctx, onSent).size

        /**
         * [drainOutboxBackground], answering WHY each entry it left remains
         * ([OutboxRetry.Prospect], one per entry still queued) - what [OutboxRetryWorker] decides on.
         */
        internal fun drainOutbox(
            context: Context,
            service: CanariFirebaseMessagingService,
            ctx: PushContext,
            onSent: (SentOutboxId) -> Unit = {},
        ): List<OutboxRetry.Prospect> {
            val delivered = mutableListOf<OutboxMirrorEntry>()
            val remaining = synchronized(OUTBOX_LOCK) {
                val left = drainOutboxLocked(context, service, ctx, onSent, delivered)
                // THE NUDGE FOLLOWS THE MIRROR, whichever caller drained (the worker, a push-woken
                // drain, the boot drain, a quick reply's first try): read back under the same lock
                // that rewrote it, so a post asked for meanwhile is ordered with this withdrawal. A
                // withdrawal's line is written only when the shade showed a nudge to withdraw. An
                // entry this drain marked as never going is TOLD: the nudge is asked for.
                val tells = OutboxRetry.tells(left)
                if (tells) {
                    Log.w(TAG, "drainOutboxBackground: ${left.count { it == OutboxRetry.Prospect.NEVER }} message(s) will not go from here - kept, marked, the member told") // log-safe: a count, no content
                }
                settleOutboxNudgeLocked(context, asked = tells, where = "drainOutboxBackground")
                left
            }
            // EVERY DELIVERY CLEARS ITS "NOT SENT YET" NOTICE, whichever caller drained: after the
            // outbox lock is released (no lock order to keep with the banner record), and after the
            // delivered ids are durable (`appendOutboxSent`) - the visible trace never goes first.
            for (entry in delivered) {
                try {
                    replyDelivered(context, entry.groupId, entry.id)
                } catch (e: Exception) {
                    Log.e(TAG, "drainOutboxBackground: clearing the pending notice failed id=${entry.id.take(8)}: ${throwableSite(e)}")
                }
            }
            return remaining
        }

        /**
         * Serialises every read-modify-write of `outbox_pending.ndjson` in this process: the drain,
         * the page's write and read (Rust, [outboxLock]), and every fold of the journal into it.
         * NOT the append: [enqueueOutboxMirror] writes the journal under the Rust journal lock alone,
         * so a reply typed in the shade is on disk before any drain's POSTs end (#3929 review).
         *
         * ONE ENTRY, ONE SEND. A drain reads the mirror, encrypts, POSTs, and only then rewrites it,
         * so two drains overlapping read the same entry and both sent it. Measured on a Mi 9T,
         * 2026-10-01: the quick-reply send and an [OutboxRetryWorker] run 5 ms apart both posted
         * entry `f79aac25`, each under its own ratchet generation. The second drain now waits and
         * reads the mirror the first one rewrote, where the delivered entry no longer is. An append
         * cannot be erased by a rewrite: it lands in the journal, which only a holder of this lock
         * folds into the mirror, at its start.
         *
         * Ordered BEFORE [MlsStateLock], which the drain takes inside it and only with a timeout.
         * The leaf locks taken under it, never the other way round: [AwaitedReplies]' own (a reply's
         * delivery, at the send) and, through the nudge's post ([callHoldsSound]),
         * `RingSequencer.lock` (`CallRingPlayer.rings.nativeCount`), and Rust's journal lock (the
         * fold) - which an appender takes ALONE.
         */
        private val OUTBOX_LOCK = Any()

        /**
         * [OUTBOX_LOCK] itself, for the page's write and read of the mirror (`outbox_mirror.rs`),
         * which take this monitor from Rust over JNI: a file lock could not serialise with it, the
         * page and this service being one process. Rust takes it holding no lock of its own and
         * takes nothing under it, so the order above stands.
         */
        @JvmStatic
        fun outboxLock(): Any = OUTBOX_LOCK

        /** What [encryptQueuedMessages] did with a batch. */
        private sealed interface EncryptBatch {
            /**
             * Entry id -> ciphertext for every entry that encrypted; [failed], entry id -> whether a
             * later drain can encrypt it, as the native batch classified it.
             */
            data class Encrypted(
                val ciphertexts: Map<String, String>,
                val failed: Map<String, OutboxRetry.Prospect> = emptyMap(),
            ) : EncryptBatch

            /** The whole batch failed; [prospect] says whether a later drain can do better. */
            data class Failed(val prospect: OutboxRetry.Prospect, val why: String = "") : EncryptBatch
        }

        /**
         * Queues [entry] for the outbox - the one way native code queues a frame. Into the JOURNAL
         * ([nativeAppendOutboxJournal]), never under [OUTBOX_LOCK]: a drain holds that lock through
         * its POSTs, and a reply typed in the shade waited for it in memory, inside `goAsync`'s
         * window, where the process can end (#3929 review). Durable on return; the next holder of
         * [OUTBOX_LOCK] folds it into the mirror ([foldOutboxJournalLocked]), so a drain running now
         * can neither miss nor erase it. False, logged, when nothing was queued.
         */
        internal fun enqueueOutboxMirror(context: Context, entry: OutboxMirrorEntry): Boolean {
            val dir = MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }.absolutePath
            val answer = NativePushAnswer.parse(NativePushAnswer.JOURNAL_APPEND, nativeAppendOutboxJournal(dir, outboxLineJson(entry).toString()))
            val queued = answer == NativePushAnswer.Outcome.Ok
            if (!queued) Log.e(TAG, "enqueueOutboxMirror: id=${entry.id.take(8)} NOT queued - the journal append ${NativePushAnswer.describe(answer)}") // log-safe: NativePushAnswer.describe names a closed contract cause or an answer token, no content or path
            return queued
        }

        /**
         * Folds the outbox journal into the mirror; the caller holds [OUTBOX_LOCK] and GOES ON ONLY
         * ON TRUE. A fold that fails - a source it could not delete included - leaves the journal
         * for the next holder, and its caller must send and drop nothing: a line it dropped could
         * otherwise come back from an undeleted source as native (`outbox_mirror::fold_into_mirror`).
         */
        private fun foldOutboxJournalLocked(context: Context, where: String): Boolean {
            val dir = MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }.absolutePath
            val answer = NativePushAnswer.parse(NativePushAnswer.MIRROR_FOLD, nativeFoldOutboxMirror(dir))
            val folded = answer == NativePushAnswer.Outcome.Ok
            if (!folded) {
                Log.e(TAG, "$where: the outbox journal was not folded (${NativePushAnswer.describe(answer)}) - nothing is sent on it, the next holder of the outbox lock folds again") // log-safe: NativePushAnswer.describe names a closed contract cause or an answer token, no content or path
            }
            return folded
        }

        /**
         * Encrypts ONE transport frame and posts it now, WITHOUT the outbox mirror. Returns true
         * when the server took it.
         *
         * For a frame that means something only at this moment - the native ring's Decline, which
         * ends a ring that lasts a minute. The mirror is a durable queue: an entry that failed there
         * would be retried, or adopted by the app at its next login, and a hangup delivered after its
         * call ended is noise at best and, sent under a later call's id, wrong. So it is sent once,
         * `silent` (it must never notify) and not `durable` (no copy in the shared log, exactly as the
         * in-app `DELIVERY.transport` send), and a failure is logged and dropped: the caller then
         * rings out its window, as it did before this existed.
         *
         * Under [OUTBOX_LOCK] so it never interleaves with a drain of this process.
         */
        internal fun sendTransportFrameNow(
            context: Context,
            service: CanariFirebaseMessagingService,
            ctx: PushContext,
            groupId: String,
            messageId: String,
            protoB64: String,
        ): Boolean = synchronized(OUTBOX_LOCK) {
            val secret = retrievePushSecret(context)
            if (secret == null) {
                Log.w(TAG, "sendTransportFrameNow: pushSecret absent -> frame id=${messageId.take(8)} not sent")
                return@synchronized false
            }
            val entry = OutboxMirrorEntry(messageId, groupId, protoB64, System.currentTimeMillis(), silent = true, durable = false)
            val ciphertext = (encryptQueuedMessages(context, service, ctx, listOf(entry)) as? EncryptBatch.Encrypted)?.ciphertexts?.get(messageId)
            if (ciphertext == null) {
                Log.w(TAG, "sendTransportFrameNow: encrypt failed id=${messageId.take(8)} group=${ConversationRef.of(groupId)} -> not sent")
                return@synchronized false
            }
            val sent = sendQueuedMessagePush(ctx, secret, groupId, ciphertext, messageId, silent = true, durable = false) is QueuedSendAnswer.Outcome.Sent
            Log.d(TAG, "sendTransportFrameNow: id=${messageId.take(8)} group=${ConversationRef.of(groupId)} sent=$sent")
            sent
        }

        /** The body of [drainOutboxBackground]; the caller holds [OUTBOX_LOCK]. One [OutboxRetry.Prospect] per entry left. */
        private fun drainOutboxLocked(
            context: Context,
            service: CanariFirebaseMessagingService,
            ctx: PushContext,
            onSent: (SentOutboxId) -> Unit,
            delivered: MutableList<OutboxMirrorEntry>,
        ): List<OutboxRetry.Prospect> {
            // What the native side queued meanwhile, into the mirror first: read after this, the
            // journal holds only what is appended DURING this drain, folded by the next holder.
            if (!foldOutboxJournalLocked(context, "drainOutbox")) {
                // What is really queued, the journal included: none when nothing is (no phantom
                // nudge), one "not yet" when it cannot even be read - unknown is not empty.
                val queued = readOutboxQueuedOrNull(context)?.count { !it.unsendable } ?: 1
                return List(queued) { OutboxRetry.Prospect.NOT_YET }
            }
            val mirror = readOutboxMirror(context)
            // AN ENTRY ALREADY MARKED UNSENDABLE IS NEVER SENT AGAIN FROM HERE - not re-encrypted, not
            // re-POSTed by every push-woken drain - and never dropped: it stays for the page.
            val parked = mirror.filter { it.unsendable }
            val entries = mirror.filterNot { it.unsendable }
            if (entries.isEmpty()) {
                if (parked.isNotEmpty()) Log.d(TAG, "drainOutboxBackground: ${parked.size} message(s) marked unsendable, none to send - left for the app")
                return emptyList()
            }
            val secret = retrievePushSecret(context)
            if (secret == null) {
                // BLOCKED: no secret to authenticate with until the app registers again.
                Log.w(TAG, "drainOutboxBackground: pushSecret absent -> ${entries.size} message(s) remain queued")
                return List(entries.size) { OutboxRetry.Prospect.BLOCKED }
            }
            // The native side ATTEMPTS at most DRAIN_MAX_BATCH entries, and only those can burn a
            // generation. It sees the whole queue so that a group held behind an unsettled staged
            // commit takes none of those slots: its entries stay queued and the others fill the batch.
            Log.d(TAG, "drainOutboxBackground: ${entries.size} message(s) queued, at most $DRAIN_MAX_BATCH attempted")
            val ciphertextsOf = when (val batch = encryptQueuedMessages(context, service, ctx, entries)) {
                is EncryptBatch.Encrypted -> batch
                is EncryptBatch.Failed -> {
                    // THE ONE LINE of a failed batch: the prospect and the native cause ride here (at warn,
                    // which the exported log keeps; an info line reaches logcat only), so a NOT_YET that
                    // hides an untyped OpenMls fault still names it.
                    Log.w(TAG, "drainOutboxBackground: batch encrypt failed (${batch.prospect}${if (batch.why.isEmpty()) "" else ": ${batch.why}"}) -> ${entries.size} message(s) stay queued")
                    return List(entries.size) { batch.prospect }
                }
            }
            val ciphertexts = ciphertextsOf.ciphertexts
            val deadline = System.currentTimeMillis() + DRAIN_POST_BUDGET_MS
            // Each delivered id WITH the server's receive time it was answered (0 when the answer
            // carried none): the app dates its own copy by it, as it does a foreground send.
            val sentIds = mutableListOf<SentOutboxId>()
            val failed = ciphertextsOf.failed
            val remaining = mutableListOf<OutboxMirrorEntry>()
            // WHY each entry of `remaining` remains, in the same order.
            val prospects = mutableListOf<OutboxRetry.Prospect>()
            var checkpointed = 0
            var index = 0
            // Set by a send answer refusing this DEVICE's credential: every later POST would meet
            // the same refusal, so the rest go back untouched - sendable, never marked.
            var credentialRefused = false
            for (entry in entries) {
                index++
                if (credentialRefused) {
                    remaining.add(entry)
                    prospects.add(OutboxRetry.Prospect.BLOCKED)
                    continue
                }
                if (System.currentTimeMillis() >= deadline) {
                    // Out of budget: everything not yet attempted goes back. The next drain
                    // continues from here - partial progress is kept, never discarded.
                    remaining.add(entry)
                    prospects.add(OutboxRetry.Prospect.NOT_YET)
                    continue
                }
                val ciphertext = ciphertexts[entry.id]
                if (ciphertext == null) {
                    // Not encrypted in this batch: a staged commit or past the batch cap (NOT_YET,
                    // no failure named), or a failure the native batch classified - its group not
                    // held here, this device removed from it, a malformed proto (NEVER, marked).
                    val prospect = failed[entry.id] ?: OutboxRetry.Prospect.NOT_YET
                    if (prospect == OutboxRetry.Prospect.NEVER) {
                        remaining.add(entry.copy(unsendable = true, unsendableCause = UnsendableCause.NOT_ENCRYPTABLE.wire))
                        Log.w(TAG, "drainOutboxBackground: id=${entry.id.take(8)} cannot be encrypted from this state - marked unsendable group=${ConversationRef.of(entry.groupId)}")
                    } else {
                        remaining.add(entry)
                    }
                    prospects.add(prospect)
                    continue
                }
                val answer = sendQueuedMessagePush(ctx, secret, entry.groupId, ciphertext, entry.id, entry.silent, entry.durable, entry.notifyUserId)
                if (answer is QueuedSendAnswer.Outcome.Sent) {
                    val receivedAt = answer.receivedAt
                    val sent = SentOutboxId(entry.id, receivedAt)
                    sentIds.add(sent)
                    delivered.add(entry)
                    // AT THE SEND, STILL UNDER THE OUTBOX LOCK: a quick reply awaiting this entry
                    // learns of it before any later drain - its own included - can return
                    // ([AwaitedReplies]). Lock order: OUTBOX_LOCK, then that leaf lock.
                    AWAITED_REPLIES.delivered(entry.id, receivedAt)
                    onSent(sent)
                    Log.d(TAG, "drainOutboxBackground: ✓ sent id=${entry.id.take(8)} group=${ConversationRef.of(entry.groupId)}")
                } else if (answer is QueuedSendAnswer.Outcome.Kept) {
                    // Refused for good: marked, so no later drain sends it again.
                    // Marked WITH its cause, typed here where the answer was read: the page says it.
                    val verdict = UnsendableCause.of(answer.cause)
                    remaining.add(if (verdict != null) entry.copy(unsendable = true, unsendableCause = verdict.wire) else entry)
                    prospects.add(answer.cause.prospect)
                    Log.w(TAG, "drainOutboxBackground: POST failed id=${entry.id.take(8)} -> stays queued (${answer.cause})") // log-safe: an enum constant's name (QueuedSendAnswer.KeptCause), no content
                    if (answer.cause.prospect == OutboxRetry.Prospect.BLOCKED) {
                        credentialRefused = true
                        Log.e(TAG, "drainOutboxBackground: the push secret was refused - ${entries.size - index} other message(s) not attempted, all kept sendable until the app registers again") // log-safe: a count, no content
                    }
                }
                // Checkpoint: a hard kill (the OS enforcing the goAsync deadline) would otherwise
                // leave every delivered message still in the mirror, and the next drain would send
                // them all again. This bounds that duplicate window to DRAIN_CHECKPOINT_EVERY.
                if (sentIds.size - checkpointed >= DRAIN_CHECKPOINT_EVERY) {
                    appendOutboxSent(context, sentIds.subList(checkpointed, sentIds.size))
                    checkpointed = sentIds.size
                    rewriteOutboxMirror(context, parked + remaining + entries.drop(index))
                }
            }
            if (sentIds.size > checkpointed) appendOutboxSent(context, sentIds.subList(checkpointed, sentIds.size))
            val stillQueued: List<OutboxMirrorEntry> = parked + remaining
            rewriteOutboxMirror(context, stillQueued)
            Log.d(TAG, "drainOutboxBackground: ${sentIds.size} sent, ${stillQueued.size} remaining")
            return prospects
        }

        /**
         * Encrypts every pending message in ONE JNI call under MlsStateLock (the JNI loads mls.bin
         * once, advances the ratchet per entry, and rewrites mls.bin once - before returning any
         * ciphertext, so a frame is never handed out while its ratchet advance is not durable).
         *
         * Answers [EncryptBatch.Encrypted] with entry id -> ciphertext (base64) for the entries that
         * encrypted; an entry missing from the map failed on its own (typically the group is not
         * joined on this device yet) and stays queued. [EncryptBatch.Failed] when the whole batch
         * failed - in which case NOTHING may be posted - with whether a later drain can do better:
         * NEVER only for `mls.bin` absent (this device holds no state to send with); a lock not
         * acquired, a refused write or a native failure are NOT_YET.
         */
        private fun encryptQueuedMessages(
            context: Context,
            service: CanariFirebaseMessagingService,
            ctx: PushContext,
            entries: List<OutboxMirrorEntry>,
        ): EncryptBatch {
            val notYet = EncryptBatch.Failed(OutboxRetry.Prospect.NOT_YET)
            val lockAcquired = try {
                MlsStateLock.LOCK.tryLock(10, java.util.concurrent.TimeUnit.SECONDS)
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                Log.e(TAG, "encryptQueuedMessages: interrupted during tryLock: ${e.message}") // log-safe: message of a system or native call (InterruptedException); this try parses and names no user input
                return notYet
            }
            if (!lockAcquired) {
                Log.w(TAG, "encryptQueuedMessages: MlsStateLock not acquired -> abort")
                return notYet
            }
            try {
                val stateBytes = MlsContextLoader.loadMlsState(context)
                if (stateBytes == null) {
                    Log.e(TAG, "encryptQueuedMessages: mls.bin absent -> abort")
                    return EncryptBatch.Failed(OutboxRetry.Prospect.BLOCKED)
                }
                val filesDir = MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }.absolutePath
                val payload = JSONArray()
                for (entry in entries) {
                    payload.put(
                        JSONObject()
                            .put("id", entry.id)
                            .put("groupId", entry.groupId)
                            .put("proto", entry.proto),
                    )
                }
                val jsonStr = service.nativeSendMessagesBackground(
                    filesDir, stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId, payload.toString(),
                    DRAIN_MAX_BATCH,
                )
                val json = JSONObject(jsonStr)
                if (!json.optBoolean("ok", false)) {
                    // CLASSIFIED WHERE IT WAS THROWN (Rust `SendBatchError`): a key that does not
                    // open the state is BLOCKED, a refused write or a passing failure NOT_YET.
                    val prospect = OutboxRetry.Prospect.of(json.optString("prospect").takeIf { it.isNotEmpty() }, batch = true)
                    // No line here: the drain's single warn line carries the prospect AND this cause.
                    return EncryptBatch.Failed(prospect, json.optString("error").take(120))
                }
                val results = json.optJSONArray("results") ?: JSONArray()
                val out = mutableMapOf<String, String>()
                val failed = mutableMapOf<String, OutboxRetry.Prospect>()
                for (i in 0 until results.length()) {
                    val r = results.optJSONObject(i) ?: continue
                    val id = r.optString("id")
                    if (id.isEmpty()) continue
                    if (!r.optBoolean("ok", false)) {
                        failed[id] = OutboxRetry.Prospect.of(r.optString("prospect").takeIf { it.isNotEmpty() })
                        Log.d(TAG, "encryptQueuedMessages: not encrypted id=${id.take(8)} (${r.optString("error").take(80)})")
                        continue
                    }
                    r.optString("ciphertext").takeIf { it.isNotEmpty() }?.let { out[id] = it }
                }
                return EncryptBatch.Encrypted(out, failed)
            } catch (e: Exception) {
                Log.e(TAG, "encryptQueuedMessages: exception: ${e.javaClass.simpleName}")
                return notYet
            } finally {
                MlsStateLock.LOCK.unlock()
            }
        }

        /**
         * POSTs the ciphertext of a pending message to the PushSecret endpoint and answers how the
         * server took it ([QueuedSendAnswer.Outcome]): sent with its receive time (`receivedAt`, 0 when
         * the answer has none), or kept with WHY - classified here, where the answer is read.
         */
        private fun sendQueuedMessagePush(
            ctx: PushContext,
            secret: String,
            groupId: String,
            ciphertextB64: String,
            messageId: String,
            silent: Boolean,
            durable: Boolean,
            notifyUserId: String? = null,
        ): QueuedSendAnswer.Outcome {
            return try {
                val url = URL("${ctx.baseUrl}/api/mls/push/send")
                val body = JSONObject().apply {
                    put("userId", ctx.userId)
                    put("deviceId", ctx.deviceId)
                    put("groupId", groupId)
                    put("proto", ciphertextB64)
                    put("messageId", messageId)
                    put("silent", silent)
                    put("durable", durable)
                    notifyUserId?.let { put("notifyUserId", it) }
                }.toString()
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout    = 10_000
                    requestMethod  = "POST"
                    doOutput       = true
                    setRequestProperty("Authorization", "PushSecret $secret")
                    setRequestProperty("Content-Type", "application/json")
                }
                try {
                    conn.outputStream.use { it.write(body.toByteArray()) }
                    val code = conn.responseCode
                    Log.d(TAG, "sendQueuedMessagePush: HTTP $code group=${ConversationRef.of(groupId)} msg=${messageId.take(8)}")
                    // THE SERVER'S RECEIVE TIME, the instant every recipient's copy is dated by: the
                    // app orders this message by it (messageOrder.ts). Only a JSON 2xx counts as sent;
                    // a non-JSON body and a body the transport lost are both kept (QueuedSendAnswer),
                    // and each is logged as what it is.
                    // A refusal's typed fields (`error`, `status`), read from its JSON body - never its prose.
                    val readRefusal = {
                        try {
                            val o = JSONObject(conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "")
                            QueuedSendAnswer.Refusal(o.optString("error").takeIf { it.isNotEmpty() }, o.optString("status").takeIf { it.isNotEmpty() })
                        } catch (e: Exception) {
                            Log.w(TAG, "sendQueuedMessagePush: HTTP $code with no typed body (${e.javaClass.simpleName}) - read as a refusal msg=${messageId.take(8)}")
                            QueuedSendAnswer.Refusal.UNREAD
                        }
                    }
                    val outcome = QueuedSendAnswer.classify(code, readRefusal) {
                        try {
                            val text = conn.inputStream.bufferedReader().use { it.readText() }
                            try {
                                QueuedSendAnswer.BodyRead.Json(JSONObject(text).optLong("receivedAt", 0L))
                            } catch (e: JSONException) {
                                QueuedSendAnswer.BodyRead.NotJson
                            }
                        } catch (e: IOException) {
                            QueuedSendAnswer.BodyRead.TransportFailed(e.message)
                        }
                    }
                    when (outcome) {
                        is QueuedSendAnswer.Outcome.Sent -> {
                            if (outcome.receivedAt == 0L) Log.w(TAG, "sendQueuedMessagePush: sent, the server answered no receive time msg=${messageId.take(8)}")
                        }
                        is QueuedSendAnswer.Outcome.Kept -> {
                            when (outcome.cause) {
                                QueuedSendAnswer.KeptCause.NOT_ACCEPTED_STATUS -> Unit
                                QueuedSendAnswer.KeptCause.REFUSED ->
                                    Log.w(TAG, "sendQueuedMessagePush: HTTP $code is a refusal of this frame - kept, and no background retry will send it msg=${messageId.take(8)}")
                                QueuedSendAnswer.KeptCause.CREDENTIAL_REFUSED ->
                                    Log.e(TAG, "sendQueuedMessagePush: HTTP $code refused this device's push secret - kept, nothing goes from here until the app registers again msg=${messageId.take(8)}")
                                QueuedSendAnswer.KeptCause.SENDER_BEING_READDED ->
                                    Log.w(TAG, "sendQueuedMessagePush: HTTP $code sender_not_active, this device's re-add in flight - kept for a retry msg=${messageId.take(8)}")
                                // Classified in the catch below, never by `classify`.
                                QueuedSendAnswer.KeptCause.TRANSPORT_FAILED -> Unit
                                QueuedSendAnswer.KeptCause.BODY_NOT_JSON ->
                                    Log.w(TAG, "sendQueuedMessagePush: HTTP $code with a body that is not JSON - no answer from the server, kept msg=${messageId.take(8)}")
                                QueuedSendAnswer.KeptCause.BODY_READ_FAILED ->
                                    Log.w(TAG, "sendQueuedMessagePush: HTTP $code and the body was lost in transport - the server may have taken it, kept for a deduplicated retry msg=${messageId.take(8)}: ${outcome.detail}")
                            }
                        }
                    }
                    outcome
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                Log.e(TAG, "sendQueuedMessagePush: exception: ${e.javaClass.simpleName}")
                QueuedSendAnswer.Outcome.Kept(QueuedSendAnswer.KeptCause.TRANSPORT_FAILED)
            }
        }

        /**
         * Tells the server this user has read a SALON up to [at] (`POST /api/mls/push/channel-read`,
         * PushSecret - a shut app has no session). The server-authoritative twin of a DM's read
         * watermark frame: it raises the salon's read receipt and clears the user's other devices'
         * banners. Returns true when the server took it.
         *
         * NO RETRY AND NO QUEUE, deliberately. The banner was cleared on this phone before the call,
         * so a failure costs a read receipt that rises anyway the next time the app opens the salon;
         * a durable queue would be a second store for a fact the server recomputes. The failure is
         * logged at warn, with the status the server answered.
         */
        internal fun postChannelRead(context: Context, channelId: String, at: Long): Boolean {
            val ctx = MlsContextLoader.loadPushContext(context)
            val secret = retrievePushSecret(context)
            if (ctx == null || secret == null) {
                Log.w(TAG, "postChannelRead: no push context or secret - the salon read mark is not sent channel=${ConversationRef.ofSalon(channelId)}")
                return false
            }
            return try {
                val body = JSONObject().apply {
                    put("userId", ctx.userId)
                    put("deviceId", ctx.deviceId)
                    put("channelId", channelId)
                    put("at", at)
                }.toString()
                val conn = (URL("${ctx.baseUrl}/api/mls/push/channel-read").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout    = 10_000
                    requestMethod  = "POST"
                    doOutput       = true
                    setRequestProperty("Authorization", "PushSecret $secret")
                    setRequestProperty("Content-Type", "application/json")
                }
                try {
                    conn.outputStream.use { it.write(body.toByteArray()) }
                    val code = conn.responseCode
                    if (code == 200 || code == 201) {
                        Log.d(TAG, "postChannelRead: HTTP $code channel=${ConversationRef.ofSalon(channelId)} at=$at")
                        true
                    } else {
                        Log.w(TAG, "postChannelRead: HTTP $code channel=${ConversationRef.ofSalon(channelId)} at=$at - the read mark did not move")
                        false
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                Log.w(TAG, "postChannelRead: exception: ${e.javaClass.simpleName}")
                false
            }
        }

        /**
         * Tells the server this user ANSWERED the ring of [callId] at the tap (`POST
         * /api/mls/push/call-answered`, PushSecret - the app may still be killed, and is behind the
         * phone's lock and the app's): the server then holds the call for this user while they
         * unlock and the app opens, past the ring window, for a bound (`CALL_ANSWER_JOIN_SEC`) - the
         * late-answer fix of 2026-12-05 (calls-answer-without-app-lock.md, "Answering without the app lock").
         *
         * NO RETRY AND NO QUEUE: the page still joins on the pending accept as before; without this
         * the answer only loses its hold past the window, which is what a lost POST costs. Every
         * refusal is the server's ANSWER (a 410 is a tap after the window) and is logged with it.
         */
        internal fun postCallAnswered(context: Context, groupId: String, callId: String): Boolean {
            val ctx = MlsContextLoader.loadPushContext(context)
            val secret = retrievePushSecret(context)
            if (ctx == null || secret == null) {
                Log.w(TAG, "postCallAnswered: no push context or secret - the answer of call=$callId reaches the server only when the app joins")
                return false
            }
            return try {
                val body = JSONObject().apply {
                    put("userId", ctx.userId)
                    put("deviceId", ctx.deviceId)
                    put("groupId", groupId)
                    put("callId", callId)
                }.toString()
                val conn = (URL("${ctx.baseUrl}/api/mls/push/call-answered").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 10_000
                    readTimeout    = 10_000
                    requestMethod  = "POST"
                    doOutput       = true
                    setRequestProperty("Authorization", "PushSecret $secret")
                    setRequestProperty("Content-Type", "application/json")
                }
                try {
                    conn.outputStream.use { it.write(body.toByteArray()) }
                    val code = conn.responseCode
                    if (code == 200 || code == 201) {
                        Log.i(TAG, "postCallAnswered: HTTP $code call=$callId - the server holds the answer")
                        true
                    } else {
                        Log.w(TAG, "postCallAnswered: HTTP $code call=$callId - the server holds no answer")
                        false
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                Log.w(TAG, "postCallAnswered: exception call=$callId: ${e.javaClass.simpleName}")
                false
            }
        }

        /** Reads the cleartext outbox mirror written by the TS. Returns [] if absent/unreadable. */
        internal fun readOutboxMirror(context: Context): List<OutboxMirrorEntry> =
            readOutboxMirrorOrNull(context) ?: emptyList()

        /**
         * The outbox mirror, or NULL when the file exists and could not be read - the failure told
         * apart where it is thrown, for a caller that must not read it as an empty queue
         * ([mirrorPresence]). [readOutboxMirror] is this with the failure read as nothing queued.
         */
        internal fun readOutboxMirrorOrNull(context: Context): List<OutboxMirrorEntry>? =
            readOutboxFileOrNull(File(MlsContextLoader.tauriDataDir(context), OUTBOX_PENDING_FILE))

        /**
         * EVERYTHING QUEUED, for a caller that only LOOKS: the mirror, then the journal's lines not
         * in it yet. Never for a read-modify-write - a drain reads the mirror alone after its fold,
         * or a line appended meanwhile would be sent from the mirror and folded in again from the
         * journal. NULL when either file exists and could not be read.
         */
        internal fun readOutboxQueuedOrNull(context: Context): List<OutboxMirrorEntry>? {
            val dir = MlsContextLoader.tauriDataDir(context)
            val mirror = readOutboxMirrorOrNull(context) ?: return null
            // Under the journal's own lock (Rust), so an append is never half-read.
            val journal = nativeReadOutboxJournal(dir.absolutePath) ?: run {
                Log.w(TAG, "readOutboxQueued: the outbox journal could not be read - what is queued is unknown")
                return null
            }
            val ids = mirror.mapTo(HashSet()) { it.id }
            return mirror + parseOutboxLines(journal.lines()).filter { ids.add(it.id) }
        }

        /** One outbox file's entries, [] when absent, NULL when it exists and could not be read. */
        private fun readOutboxFileOrNull(file: File): List<OutboxMirrorEntry>? {
            return try {
                if (!file.exists()) return emptyList()
                parseOutboxLines(file.readLines())
            } catch (e: Exception) {
                Log.w(TAG, "readOutboxMirror: ${e.javaClass.simpleName}")
                null
            }
        }

        /** The entries among outbox [lines]; a line that is no entry is skipped. */
        private fun parseOutboxLines(lines: List<String>): List<OutboxMirrorEntry> =
                lines.filter { it.isNotBlank() }.mapNotNull { line ->
                    try {
                        val o = JSONObject(line)
                        val id = o.optString("id")
                        val groupId = o.optString("groupId")
                        val proto = o.optString("proto")
                        if (id.isEmpty() || groupId.isEmpty() || proto.isEmpty()) null
                        // `durable` defaults to true: every entry the outbox mirrors carries
                        // conversation state, so a mirror file written before the field existed
                        // must not be read as a batch of frames nobody may ever recover.
                        else OutboxMirrorEntry(
                            id,
                            groupId,
                            proto,
                            o.optLong("sentAt", 0L),
                            o.optBoolean("silent", false),
                            o.optBoolean("durable", true),
                            o.optBoolean("unsendable", false),
                            o.optString("owner").takeIf { it.isNotEmpty() },
                            unsendableCause = o.optString("unsendableCause").takeIf { it.isNotEmpty() },
                            notifyUserId = o.optString("notifyUserId").takeIf { it.isNotEmpty() },
                        )
                    } catch (e: Exception) {
                        null
                    }
                }

        /** One outbox line, as the mirror and the journal hold it - the ONE serialiser of an entry. */
        private fun outboxLineJson(e: OutboxMirrorEntry): JSONObject = JSONObject().apply {
            put("id", e.id)
            put("groupId", e.groupId)
            put("proto", e.proto)
            put("sentAt", e.sentAt)
            put("silent", e.silent)
            put("durable", e.durable)
            if (e.unsendable) put("unsendable", true)
            if (e.unsendable) e.unsendableCause?.let { put("unsendableCause", it) }
            e.owner?.let { put("owner", it) }
            e.notifyUserId?.let { put("notifyUserId", it) }
        }

        /** Rewrites the outbox mirror with the remaining entries (deletes the file if empty). */
        internal fun rewriteOutboxMirror(context: Context, remaining: List<OutboxMirrorEntry>) {
            try {
                val dir = MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }
                // CRASH-SAFE, through Rust ([nativeWriteOutboxMirror]): a truncate-then-write lost the
                // whole queue to a power loss between the two.
                val body = if (remaining.isEmpty()) "" else
                    remaining.joinToString("\n", postfix = "\n") { e -> outboxLineJson(e).toString() }
                val answer = NativePushAnswer.parse(NativePushAnswer.MIRROR_WRITE, nativeWriteOutboxMirror(dir.absolutePath, body))
                if (answer != NativePushAnswer.Outcome.Ok) {
                    Log.e(TAG, "rewriteOutboxMirror: NOT written (${NativePushAnswer.describe(answer)}) - the mirror is left as it was") // log-safe: NativePushAnswer.describe names a closed contract cause or an answer token, no content or path
                }
            } catch (e: Exception) {
                // The mirror stays as it was: a delivered entry still in it is sent again by the
                // next drain, and the receiver drops it by its messageId.
                Log.e(TAG, "rewriteOutboxMirror: NOT written (${e.javaClass.simpleName}) - the mirror is left as it was")
            }
        }

        /**
         * Pushes the current FCM token to the backend via PushSecret (FCM2). Best-effort, never
         * blocking. Does NOT regenerate the pushSecret (unlike foreground /register): only the
         * token changes. Companion (not instance) so [CanariBootReceiver] can re-register the
         * token at device boot / app update without a Service instance (WP-XP-4).
         */
        internal fun refreshTokenOnBackend(ctx: PushContext, secret: String, token: String) {
            try {
                val url = URL("${ctx.baseUrl}/api/mls/push/refresh-token")
                val body = JSONObject().apply {
                    put("userId", ctx.userId)
                    put("deviceId", ctx.deviceId)
                    put("token", token)
                }.toString()
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    connectTimeout = 5_000
                    readTimeout    = 5_000
                    requestMethod  = "POST"
                    doOutput       = true
                    setRequestProperty("Authorization", "PushSecret $secret")
                    setRequestProperty("Content-Type", "application/json")
                }
                try {
                    conn.outputStream.use { it.write(body.toByteArray()) }
                    Log.d(TAG, "refreshTokenOnBackend: HTTP ${conn.responseCode}")
                } finally {
                    conn.disconnect()
                }
            } catch (e: Exception) {
                Log.w(TAG, "refreshTokenOnBackend: exception: ${e.javaClass.simpleName}")
            }
        }

        /**
         * The replies the native drains delivered and the page has not yet reconciled
         * (`outbox_sent.ndjson`): id to the server's receive time (0 when unknown), or null when the
         * file exists and could not be read (said). No file is an empty map. Read by the start-of-process
         * sweep of a quick reply whose handler died ([InFlightReplyStore.sweepAtStart]).
         */
        internal fun readDeliveredReplies(context: Context): Map<String, Long>? = try {
            val file = File(MlsContextLoader.tauriDataDir(context), OUTBOX_SENT_FILE)
            if (file.exists()) InFlightReplies.parseDelivered(file.readText()) else emptyMap()
        } catch (e: Exception) {
            Log.w(TAG, "readDeliveredReplies: ${e.javaClass.simpleName}")
            null
        }

        /** One delivered entry: its id and the server's receive time (`receivedAt`, 0 when unknown). */
        internal data class SentOutboxId(val id: String, val receivedAt: Long)

        /**
         * Appends the delivered messageIds to the reconciliation log read by the TS at login, one
         * line each: `id` alone, or `id<TAB>receivedAt` when the server answered its receive time.
         * The TS reads both shapes (`reconcileOutboxSent`, outboxMirror.ts), so a file an older
         * build wrote still reconciles.
         */
        private fun appendOutboxSent(context: Context, ids: List<SentOutboxId>) {
            try {
                val file = File(MlsContextLoader.tauriDataDir(context).also { it.mkdirs() }, OUTBOX_SENT_FILE)
                val existing = if (file.exists()) file.readText() else ""
                val lines = ids.joinToString("\n") { if (it.receivedAt > 0L) "${it.id}\t${it.receivedAt}" else it.id }
                file.writeText(existing + lines + "\n")
            } catch (e: Exception) {
                Log.w(TAG, "appendOutboxSent: ${e.javaClass.simpleName}")
            }
        }

        /**
         * Asks for the soft notification inviting the user to open the app to flush the outbox
         * (safety net of the background send). Posted only if the outbox mirror, read under
         * [OUTBOX_LOCK], still holds an entry: a drain that emptied it meanwhile has the last word,
         * and the nudge is withdrawn instead ([OutboxNudge]). On the messages channel, so the app's
         * open retires it (`retireTakenOverNotifications`).
         *
         * THE ONLY COPY. It takes an explicit [context] rather than the Service-as-Context, so
         * workers and receivers that have no Service - [OutboxRetryWorker] calls it once durable
         * state says no retry can send what is left - and the service itself both
         * reach the same body. It used to exist twice, verbatim, which is two chances to update the
         * wording and one certainty of forgetting.
         */
        internal fun showPendingSyncNotification(context: Context) {
            Log.d(TAG, "showPendingSyncNotification: nudge asked")
            synchronized(OUTBOX_LOCK) {
                settleOutboxNudgeLocked(context, asked = true, where = "showPendingSyncNotification")
            }
        }

        /**
         * Withdraws the nudge if the outbox mirror is empty, for a caller that drained nothing - the
         * [OutboxRetryWorker] finding an empty queue. Takes [OUTBOX_LOCK].
         */
        internal fun settleOutboxNudge(context: Context, where: String) {
            synchronized(OUTBOX_LOCK) { settleOutboxNudgeLocked(context, asked = false, where = where) }
        }

        /**
         * THE ONE PLACE THE NUDGE IS POSTED OR WITHDRAWN; the caller holds [OUTBOX_LOCK]. Reads the
         * mirror (durable state, never a timer) and applies [OutboxNudge.decide]. A withdrawal logs
         * only what the shade showed standing ([withdrawOutboxNudge]); every other decision logs.
         */
        private fun settleOutboxNudgeLocked(context: Context, asked: Boolean, where: String) {
            val queued = readOutboxQueuedOrNull(context)?.size
            val decision = OutboxNudge.decide(queued, asked)
            try {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                when (decision) {
                    OutboxNudge.Decision.POST -> {
                        postOutboxNudge(context, manager)
                        Log.d(TAG, "$where: outbox nudge posted (id=$OUTBOX_NUDGE_NOTIF_ID, queued=${queued ?: "unreadable"})")
                    }
                    OutboxNudge.Decision.WITHDRAW -> withdrawOutboxNudge(manager, where)
                    OutboxNudge.Decision.KEEP ->
                        Log.d(TAG, "$where: $queued send(s) still queued - nudge left as it stands")
                    OutboxNudge.Decision.UNKNOWN ->
                        Log.w(TAG, "$where: outbox mirror unreadable - nudge left as it stands, the queue unknown")
                }
            } catch (e: Exception) {
                Log.e(TAG, "$where: outbox nudge $decision failed: ${throwableSite(e)}") // log-safe: an OutboxNudge.Decision enum name and a throwable site
            }
        }

        /**
         * The mirror is empty: withdraws the nudge, reading the shade ONCE ([OutboxNudge.nudgeStood])
         * so the line says what actually stood. Every drain that empties the mirror lands here - each
         * quick reply, each read mark - so a line on each, with no nudge in the shade, would be false;
         * and a drain that withdraws a nudge that really stood (one the WebView's own flush left
         * behind) must say so. The cancel of [OUTBOX_NUDGE_NOTIF_ID] is issued whatever the read
         * shows: idempotent, and it also takes a post the read lags behind.
         */
        private fun withdrawOutboxNudge(manager: NotificationManager, where: String) {
            // The read comes first - the line must know what stood BEFORE the cancel - but its
            // failure never costs the withdrawal: it is caught here, and the cancel runs after it.
            val stood = try {
                OutboxNudge.nudgeStood(manager.activeNotifications.map { it.id })
            } catch (e: Exception) {
                Log.e(TAG, "$where: reading the shade failed - the nudge is withdrawn unread: ${throwableSite(e)}")
                false
            }
            manager.cancel(OUTBOX_NUDGE_NOTIF_ID)
            // A line only when the nudge STOOD, none when the shade held nothing of it.
            if (stood) Log.d(TAG, "$where: outbox mirror empty - nudge withdrawn (id=$OUTBOX_NUDGE_NOTIF_ID)")
        }

        /** Builds and posts the nudge; only [settleOutboxNudgeLocked] calls it. */
        private fun postOutboxNudge(context: Context, manager: NotificationManager) {
            CanariApplication.ensureChannels(context, manager)
            val res = appLocaleContext(context)
            val tapIntent = Intent(context, MainActivity::class.java).apply {
                action = Intent.ACTION_MAIN
                addCategory(Intent.CATEGORY_LAUNCHER)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val pendingIntent = PendingIntent.getActivity(
                context, OUTBOX_NUDGE_NOTIF_ID, tapIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val body = res.getString(R.string.notif_outbox_pending_body)
            val notif = NotificationCompat.Builder(context, CHANNEL_SYNC)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(res.getString(R.string.app_name))
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(pendingIntent)
                // A call holds the sound ([CallSoundHold]): shown, without its sound.
                .setSilent(callHoldsSound())
                .build()
            manager.notify(OUTBOX_NUDGE_NOTIF_ID, notif)
        }

        /**
         * "A new device was added to your account" - one notification, whatever the number of
         * devices (a second one replaces it by id). Tapping it opens the app, whose in-app alert
         * names the device and links to the device list.
         */
        internal fun showNewDeviceNotification(context: Context) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            CanariApplication.ensureChannels(context, manager)
            val res = appLocaleContext(context)
            val tapIntent = Intent(context, MainActivity::class.java).apply {
                action = Intent.ACTION_MAIN
                addCategory(Intent.CATEGORY_LAUNCHER)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val pendingIntent = PendingIntent.getActivity(
                context, NEW_DEVICE_NOTIF_ID, tapIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val body = res.getString(R.string.notif_new_device_body)
            val notif = NotificationCompat.Builder(context, CHANNEL_DEVICE)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(res.getString(R.string.notif_new_device_title))
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setContentIntent(pendingIntent)
                // A call holds the sound ([CallSoundHold]): shown, without its sound.
                .setSilent(callHoldsSound())
                .build()
            manager.notify(NEW_DEVICE_NOTIF_ID, notif)
            Log.d(TAG, "showNewDeviceNotification: shown (id=$NEW_DEVICE_NOTIF_ID)")
        }

        /**
         * The lane a WebSocket-triggered notification is built on.
         *
         * Separate from [MLS_PUSH_LANE] deliberately: this one fetches an avatar over HTTP with a
         * 5 s timeout, and queueing that behind whatever `mls.bin` work is in flight would delay a
         * banner for a message the WebView has ALREADY decrypted. Single-threaded all the same, so
         * a burst of messages builds its notifications in arrival order rather than racing for the
         * same notification id.
         */
        private val WS_NOTIF_LANE: ExecutorService =
            Executors.newSingleThreadExecutor { r -> Thread(r, "canari-ws-notif") }

        /**
         * NOTIF-10 (b): pairs the generic banner of a push MLS refused for good with the real
         * banner the WebView posts for the same message - see [GenericBannerLedger].
         */
        private val GENERIC_BANNERS = GenericBannerLedger()

        /**
         * Held across each check-and-post of the two triggers, so a real post and a generic post
         * for one group cannot both decide before either is recorded.
         */
        private val GENERIC_BANNERS_LOCK = Any()

        /**
         * How far this account read each conversation on another device, as the WebView learned it
         * ([ReadElsewhereMarks], which owns the lock the post and the dismissal share); recorded by
         * [readElsewhereFromWebSocket], asked by every post.
         */
        private val READ_ELSEWHERE =
            ReadElsewhereMarks<NotificationCompat.MessagingStyle.Message>(
                warn = { Log.w(TAG, "ReadElsewhereMarks: $it") }, // log-safe: built by ReadElsewhereMarks from notification ids only
            ) { lineOfMessage(it) }

        /**
         * Posts the SAME notification a push would, for a message that arrived over the WEBSOCKET.
         *
         * **WHY THIS EXISTS.** Until 2026-09-18 Android had TWO notification builders. A push came
         * here and produced a `MessagingStyle` notification with the sender's face, a reply action
         * and a deep link that opens the conversation. A WebSocket frame was notified by the WebView
         * through `tauri-plugin-notification`, which produces a plain line with no avatar, no
         * actions, and a tap that opens the app onto nothing (the plugin hardcodes `ACTION_MAIN` and
         * cannot carry our deep link - measured on a Mi 9T, 2026-09-07).
         *
         * They had DISJOINT suppression predicates and DISJOINT id namespaces, so a backgrounded app
         * whose ACK lost the race with `scheduleDeferredPush` got both, side by side, for one
         * message. The user reported it on 2026-09-18 with a capture of the pair, and answered the
         * design question himself: *"pourquoi a-t-on encore des plain-notifications alors que les
         * rich notifications sont super"*.
         *
         * So the WebSocket frame stopped being a second BUILDER and became a second TRIGGER. Both
         * paths now share [getStableNotifId], which is what makes a second arrival an UPDATE of the
         * first rather than a second notification - Android replaces by id, whoever posted it.
         *
         * Called from Rust (`notify_native_message`), itself called from the WebView. Returns
         * whether the work was QUEUED, which is all a caller can be told synchronously: the avatar
         * fetch is network I/O and runs on [WS_NOTIF_LANE]. `false` means no Application context was
         * available, which would mean this process has no `CanariApplication` - a fact worth a line
         * rather than a silent nothing.
         *
         * @param groupId the conversation this message belongs to - the deep link and the id both
         *   come from it.
         * @param senderId whose avatar to draw. Empty falls back to the initials disc.
         * @param senderName the name on the message line inside the conversation.
         * @param groupName the conversation title, EMPTY for a direct message - the same contract
         *   the push payload uses, so both triggers render identically.
         * @param sentAt the sender's own instant in ms, 0 when unknown. See the de-duplication in
         *   [showMessageNotification]: without it the two triggers cannot recognise one message.
         * @param covers how many inbound messages this ONE banner stands for (a catch-up flush
         *   raises a single banner for N). [GenericBannerLedger] answers up to that many refused
         *   pushes with it.
         * @param authorProven whether the WebView's open PROVED the author - a salon row under a
         *   Graine v2 session (`openChannelMessageProving`). Read for a salon only, through the same
         *   rule the push applies to its own open ([ChannelBannerAuthor.of]).
         * @param isGroup whether the conversation is a group or a salon, from the WebView's
         *   conversation type - the fact the push carries as `isGroup`, so both triggers draw an
         *   unnamed group as a group ([ConversationShape.isGroup]). Null when the row has no type:
         *   not said, and the name rule decides.
         * @param reaction whether this frame is a REACTION to one of this account's messages rather
         *   than a message (2026-11-17): [body] is then the emoji, [senderId] / [senderName] the
         *   actor, [sentAt] the reaction's own instant, and the post is [showReactionNotification] -
         *   the push's own composition: a silent line of the conversation's banner.
         * @param announced EVERY message the banner stands for, in the wire form
         *   [AlertedMessage.parseAnnounced] reads (`<at>:<serverAt>:<sender>` joined by `;`; empty for a
         *   reaction): a catch-up flush draws the last of N, and the announced set is asked for, and
         *   records, all N (review of #4340, 2026-12-01).
         */
        @JvmStatic
        fun notifyMessageFromWebSocket(
            groupId: String,
            senderId: String,
            senderName: String,
            groupName: String,
            body: String,
            mentionsMe: Boolean,
            sentAt: Long,
            serverAt: Long,
            covers: Int,
            authorProven: Boolean,
            isGroup: Boolean?,
            reaction: Boolean,
            announced: String,
        ): Boolean {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.w(TAG, "notifyMessageFromWebSocket: no Application context - nothing posted")
                return false
            }
            if (reaction) {
                // THE FRAME TRIGGER OF A REACTION: the WebView decided this conversation is off
                // screen. The push may draw the same reaction too; the shared stamp makes them one.
                Log.d(TAG, "notifyMessageFromWebSocket: reaction queued groupId=${ConversationRef.of(groupId)} actor=${senderId.take(8)}")
                WS_NOTIF_LANE.execute {
                    try {
                        context.showReactionNotification(
                            groupId, senderId, senderName, body, sentAt, suppressInForeground = false,
                            groupName = if (isGroup == true && !groupId.startsWith("channel_")) groupName else "",
                            declaredGroup = if (groupId.startsWith("channel_")) false else isGroup,
                        )
                    } catch (e: Exception) {
                        // EVERY SWALLOWED BRANCH LOGS: in the foreground this lane is the only path.
                        Log.e(TAG, "notifyMessageFromWebSocket: reaction build failed for ${ConversationRef.of(groupId)}: ${throwableSite(e)}")
                    }
                }
                return true
            }
            val alsoAnnounces = AlertedMessage.parseAnnounced(announced)
            Log.d(TAG, "notifyMessageFromWebSocket: queued groupId=${ConversationRef.of(groupId)} mentionsMe=$mentionsMe sentAt=$sentAt serverAt=$serverAt covers=$covers announced=${alsoAnnounces.size} authorProven=$authorProven isGroup=$isGroup")
            WS_NOTIF_LANE.execute {
                try {
                    // READ ON ANOTHER DEVICE ALREADY: nothing to build. Asked BEFORE the avatar fetch
                    // and the generic-banner ledger, which a refused post must not consume - the
                    // generic line it would retire stays standing otherwise. The builder asks again,
                    // and decides, under the lock ([ReadElsewhereMarks.postUnlessRead]).
                    if (READ_ELSEWHERE.covers(groupId, sentAt, serverAt)) {
                        Log.d(TAG, "notifyMessageFromWebSocket: already read on another device -> nothing built (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt serverAt=$serverAt)")
                        // A wake notice or a held wake for these rows has nothing left to stand for.
                        context.forgetWakeNotices(alsoAnnounces.map { it.queuedId })
                        HeldFrameWorker.settleWakesRead(context, alsoAnnounces.map { it.queuedId })
                        return@execute
                    }
                    // ONE ANSWER PER MESSAGE, WHICHEVER TRIGGER ARRIVES FIRST. A salon frame takes the
                    // push's rule ([ChannelBannerAuthor.of]) with the same three inputs: the message
                    // is shown, the open's proof (the WebView's v2 open, the push's native one), and
                    // the author the server named - and the same name file. So both triggers name
                    // the same speaker, or nobody, with the same Person key and the same face rule.
                    val salonAuthor = if (groupId.startsWith("channel_")) {
                        val me = MlsContextLoader.loadPushContext(context)?.userId?.lowercase()
                        ChannelBannerAuthor.of(
                            showsMessage = true,
                            authorProven = authorProven,
                            authorId = senderId,
                            nickname = nicknameLookup(context, me, salon = true, conversation = groupId, label = "[SALON_AUTHOR]"),
                        ) {
                            nameBookOf(readDisplayNames(context, me))
                        }
                    } else null
                    salonAuthor?.let { logUnnamedSalonAuthor(it, groupId.removePrefix("channel_")) }
                    // THE TITLE IS NOT THE PUSH'S. The push titles a salon `<Communaute> - #<salon>`
                    // ([buildChannelPushTitle], from its payload's workspace name); the WebView's salon
                    // row carries no community name, so this trigger titles it with the salon alone
                    // (`notificationGroupName`). The line, its speaker and its face are one answer;
                    // the title is the last trigger's wording.
                    val salonLine = salonAuthor?.let {
                        ChannelBannerAuthor.line(
                            it, groupName,
                            appLocaleContext(context).getString(R.string.notif_mention_someone).replaceFirstChar { c -> c.titlecase() },
                        )
                    }
                    // A FACE ONLY FOR A NAMED SPEAKER, as on the push: beside "Someone" it would name
                    // them by the back door.
                    val drawsFace = salonAuthor == null || ChannelBannerAuthor.drawsFace(salonAuthor)
                    val avatar = if (drawsFace && senderId.isNotEmpty()) context.fetchAvatar(senderId) else null
                    synchronized(GENERIC_BANNERS_LOCK) {
                        // THE REAL LINE REPLACES THE GENERIC ONE a refused push left for it.
                        val generics = GENERIC_BANNERS.realPosted(groupId, maxOf(covers, 1))
                        if (generics.isNotEmpty()) {
                            Log.d(TAG, "notifyMessageFromWebSocket: replacing ${generics.size} generic banner(s) a refused push posted (groupId=${ConversationRef.of(groupId)} covers=$covers)")
                        }
                        context.showMessageNotification(
                            senderName = salonLine?.personName ?: senderName,
                            groupName = salonLine?.conversationTitle ?: groupName,
                            senderKey = salonLine?.personKey,
                            senderId = senderId,
                            body = body,
                            largeIcon = avatar ?: generateInitialsBitmap(
                                salonAuthor?.let { ChannelBannerAuthor.initialsSource(it) } ?: senderName
                            ),
                            groupId = groupId,
                            channel = if (mentionsMe) CHANNEL_MENTIONS else CHANNEL_MESSAGES,
                            sentAt = sentAt,
                            serverAt = serverAt,
                            // The WebView already decided this reader cannot see the message land.
                            suppressInForeground = false,
                            supersedes = generics.firstOrNull() ?: 0L,
                            alsoSupersedes = generics.drop(1).toSet(),
                            namesEachSender = true,
                            declaredGroup = isGroup,
                            alsoAnnounces = alsoAnnounces,
                        )
                    }
                    // THE APP HAS READ THESE ROWS: a wake held for one of them has nothing left to replay.
                    // Settled by the same queue id the notice is recognised by, durable, not by a clock.
                    HeldFrameWorker.settleWakesRead(context, alsoAnnounces.map { it.queuedId })
                } catch (e: Exception) {
                    // EVERY SWALLOWED BRANCH LOGS: this lane is the only path to a banner for a
                    // message the server will never push, so a silent throw here is a message the
                    // user is never told about.
                    Log.e(TAG, "notifyMessageFromWebSocket: build failed for ${ConversationRef.of(groupId)}: ${throwableSite(e)}")
                }
            }
            return true
        }

        /**
         * Removes a conversation's notification because THIS ACCOUNT read it on another device, as
         * the WebView learned it over its socket - the second trigger of the CANCEL, exactly as
         * [notifyMessageFromWebSocket] is the second trigger of the POST.
         *
         * WHY A SECOND TRIGGER IS OWED (owner's report, 2026-11-20). The cancel had one trigger, the
         * push: a silent self frame ([handleMlsFrame]) or a `channel_read`. But a read reaches a
         * phone whose engine is alive over the SOCKET, and the server pushes only a frame the device
         * did not ACK within 10 s - so a self read receipt the WebView received and ACKed (app in
         * front, or backgrounded and not yet frozen) was never pushed, and the banner the WebView had
         * posted for that conversation stayed in the shade for good. The post had two triggers and
         * the cancel one; now both have two, under the same key ([getStableNotifId] of the
         * conversation id).
         *
         * NOTHING HERE RELIES ON ARRIVAL ORDER. The WebView's post of a message is asynchronous
         * before it reaches [notifyMessageFromWebSocket] (the sender's name is resolved and the name
         * files flushed first), so the read covering a message can reach this side BEFORE its post.
         * The mark is therefore RECORDED ([ReadElsewhereMarks]) - always - and every post checks it
         * in the critical section of its side effects ([showMessageNotification],
         * [ReadElsewhereMarks.postUnlessRead]): a post first is weighed by the cancel, a read first
         * stops the post. Queued on [WS_NOTIF_LANE] only to keep the binder calls off the IPC thread.
         *
         * THE BANNER GOES ONLY WHEN THE MARK COVERS EVERY LINE IT HOLDS, decided here against the
         * instants this side stamped on those lines ([ReadElsewhereMarks.recordThenCancel],
         * [shadeBannerOf]) - not by the WebView's row, which can lag behind the shade: a frozen
         * WebView drains an own read from before a message the push already announced, and its row,
         * not holding that message yet, counts nothing unread. A newer line keeps the banner.
         *
         * Called on every own read the socket brings, whether or not it moved the row: the decision
         * is the shade's, so a read the row already held costs one comparison and settles nothing
         * wrongly.
         *
         * @param groupId the conversation id: the MLS group id, or `channel_<uuid>` for a salon.
         * @param at the mark, in ms.
         * @param serverClock whether [at] is on the server's clock (a DM or group mark from a current
         *   build) or the stamped one (a salon, whose stamp IS its server time, or an older `at`).
         * @param reason which event said so, for the log: a socket event of another device
         *   (`read_watermark`, `channel.read`) or `read_here` (THIS device's reader opened the
         *   conversation). An ENDED conversation is not a read: [endConversationFromWebSocket].
         * @return whether the work was queued; `false` only with no Application context.
         */
        @JvmStatic
        fun readElsewhereFromWebSocket(groupId: String, at: Long, serverClock: Boolean, reason: String): Boolean {
            val context = CanariApplication.appContext()
            if (context == null) {
                Log.w(TAG, "readElsewhereFromWebSocket: no Application context - group=${ConversationRef.of(groupId)} NOT recorded ($reason)")
                return false
            }
            val where = when (reason) {
                "read_here" -> "read on this device"
                else -> "read on another device"
            }
            Log.d(TAG, "readElsewhereFromWebSocket: queued group=${ConversationRef.of(groupId)} at=$at clock=${if (serverClock) "server" else "stamped"} - $where ($reason)")
            val read = ReadElsewhereMarks.Read(at, serverClock)
            WS_NOTIF_LANE.execute {
                try {
                    cancelConversationNotification(context, groupId, read)
                } catch (e: Exception) {
                    // EVERY SWALLOWED BRANCH LOGS: the banner of a conversation already read stays.
                    Log.e(TAG, "readElsewhereFromWebSocket: failed for ${ConversationRef.of(groupId)}: ${throwableSite(e)}")
                }
            }
            return true
        }

        /**
         * Posts (or updates) a conversation's REACTION notification - the ONE composition both
         * triggers of a reaction share: the push ([handleReactionNotification], app not in front)
         * and the WebSocket frame ([notifyMessageFromWebSocket] with `reaction = true`, that
         * conversation off screen, decided in the WebView by `reactionNotification.ts`). Both may fire
         * for one reaction; the stamp below makes them one.
         *
         * A LINE OF THE CONVERSATION'S OWN BANNER (owner, 2026-12-27, "Toujours dans la
         * conversation"): same id, same bundle, SILENT - the conversation alerts for its messages and
         * never for a reaction ([ReactionBanner.alertOf]) - and created silently when no banner
         * stands. The reaction channel of 2026-09-17 is retired. A push
         * and a frame for ONE reaction land on one notification AND one line: both stamp it with the
         * reaction's own instant ([reactionAt]), which `alreadyPosted` and the alerted ledger in
         * [showMessageNotification] match on, under [REACTION_POST_LOCK]. The banner keeps its quick
         * actions, carrying the newest MESSAGE line's instants. The sentence is `notif_reaction_body`, the
         * same string for both.
         *
         * @param fallbackName the actor's name when this conversation holds no nickname for them -
         *   the push's title, or the name the WebView resolved.
         * @param reactionAt the reaction's own instant (`ReactionMsg.at`, the reactor's clock): the
         *   frame's `at`, and the push's `at` (sent since 2026-11-17). 0 from a reactor predating
         *   that field - the line is then stamped now, and a push and a frame of that one reaction
         *   cannot be recognised as one (two lines, two alerts), exactly as before.
         * @param suppressInForeground TRUE for the push, which knows only whether the app is in
         *   front; FALSE for the frame, whose trigger already asked the finer question.
         */
        internal fun Context.showReactionNotification(
            groupId: String,
            actorId: String,
            fallbackName: String,
            emoji: String,
            reactionAt: Long,
            suppressInForeground: Boolean = true,
            groupName: String = "",
            declaredGroup: Boolean? = null,
        ) {
            // The actor's nickname in that conversation first (owner, 2026-11-14), else the fallback.
            val actorName = nicknameLookup(
                this, MlsContextLoader.loadPushContext(this)?.userId, salon = false, conversation = groupId, label = "[REACTION_NAME]",
            )(actorId) ?: fallbackName
            // A NAMELESS ACTOR HAS NO INITIAL (iOS draws nothing for one): the picture is the app's own
            // mark, never an app-name "C" disc. The platform requires a large icon on this path, so
            // the launcher mark is the nearest to none. Said once, as a decision.
            val largeIcon = (if (actorId.isNotEmpty()) fetchAvatar(actorId) else null)
                ?: if (actorName.isNotEmpty()) generateInitialsBitmap(actorName) else {
                    Log.d(TAG, "showReactionNotification: nameless actor and no photo -> the app mark, no initials disc")
                    canariMarkBitmap() ?: generateInitialsBitmap(getString(R.string.app_name))
                }
            // ONE CHECK-AND-POST AT A TIME: the push (its FCM thread) and the frame (the WebSocket
            // lane) may build the SAME reaction at once now that the frame trigger no longer defers to
            // the push. Each asks the shade and the alerted ledger, then posts and records; two
            // interleaved would both find nothing and both alert. Held only around that, never the
            // avatar fetch above.
            synchronized(REACTION_POST_LOCK) {
                showMessageNotification(
                    senderName = actorName,
                    // A GROUP reaction is drawn under the group's title with the actor as speaker,
                    // like a group message ([ConversationShape]); a direct one keeps the actor's name.
                    groupName = groupName,
                    declaredGroup = declaredGroup,
                    // No emoji = a push from a reactor that predates the sealed emoji, or a salon: the server
                    // never reads it (2026-12-30), so the sentence names the reaction without it.
                    body = if (emoji.isEmpty()) {
                        appLocaleContext(this).getString(R.string.notif_reaction_body_plain)
                    } else {
                        appLocaleContext(this).getString(R.string.notif_reaction_body, emoji)
                    },
                    largeIcon = largeIcon,
                    groupId = groupId,
                    channel = CHANNEL_MESSAGES,
                    reaction = true,
                    // The shape of a conversation between people, as every message trigger draws it.
                    namesEachSender = true,
                    sentAt = reactionAt,
                    senderId = actorId,
                    suppressInForeground = suppressInForeground,
                )
            }
        }

        /**
         * The Canari mark as a notification picture: the launcher foreground on `cn-ink` (#151b2c, the
         * app's ink, as the in-app disc), in a disc, so a system-originated notice carries the same face as the app icon.
         */
        private fun Context.canariMarkBitmap(size: Int = 192): Bitmap? {
            val fg = decodeSampled(size, quiet = true) { BitmapFactory.decodeResource(resources, R.mipmap.ic_launcher_foreground, it) }
            if (fg == null) {
                Log.w(TAG, "canariMarkBitmap: launcher foreground missing, no picture")
                return null
            }
            val bmp    = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bmp)
            val paint  = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
            paint.color = android.graphics.Color.parseColor("#151B2C")
            canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
            canvas.drawBitmap(fg, null, Rect(0, 0, size, size), paint)
            return bmp
        }

        /** Serialises [showReactionNotification]'s check-and-post across its two triggers. */
        private val REACTION_POST_LOCK = Any()

        // --- The message notification, and the avatar chain it needs -------------------
        //
        // THESE LIVE IN THE COMPANION OBJECT BECAUSE THE BUILDER HAS TWO TRIGGERS AND ONLY ONE OF
        // THEM HAS A SERVICE. A push arrives at an instance of this service; a WebSocket frame
        // arrives in the WebView, which reaches Kotlin through a static JNI upcall and has no
        // instance to call. They are extensions on Context so that every call site inside the
        // class is unchanged - the service IS a Context, so `fetchAvatar(id)` still resolves.

        /** Cache file for a userId's avatar (filesystem-safe name). */
        private fun Context.avatarCacheFile(userId: String): File = AvatarIcon.cacheFile(filesDir, userId)

        /**
         * The empty file that records "the server ANSWERED that there is no picture" for [cacheFile]
         * (`avatar_<id>.absent` beside `avatar_<id>.jpg`), its mtime the instant of that answer.
         *
         * A CACHE THAT ONLY REMEMBERS SUCCESSES AMPLIFIES EVERY FAILURE (durable-rules): most bench
         * and many real accounts have no photo, and before this every notification from one of them
         * asked the network again - in the FCM process, before the post. Only a 404 writes it, the
         * one status that is an answer about the picture; a 200 deletes it. It lives on the same
         * [AVATAR_CACHE_MAX_AGE_MS] clock as the image itself, so a newly added photo reaches the
         * shade no later than a CHANGED photo already did.
         * The clock is only the fallback: a page that KNOWS the user has a photo (`avatar-presence`) makes
         * the launcher shortcuts drop this marker at once ([AvatarAbsence.yieldToPresence]).
         */
        private fun absentMarkerFile(cacheFile: File): File =
            File(cacheFile.parentFile, "${cacheFile.nameWithoutExtension}.absent")

        /**
         * Edge length Android draws a notification large icon at, on THIS screen's density.
         *
         * Read from the platform instead of guessed: `notification_large_icon_width` is the dimension
         * the framework itself scales a large icon down to, so it is the smallest decode that costs
         * nothing visible - and it is the fact that spares us decoding an avatar at its upload
         * resolution only to discover how big it was. The initials disc keeps its own 96 px, which
         * `initialsFallback.test.ts` pins against the two Apple copies; this is the avatar branch.
         */
        private fun Context.notificationIconSizePx(): Int = AvatarIcon.sizePx(this)

        /**
         * Decodes an avatar no larger than the icon it becomes.
         *
         * THE RESOLUTION ON THE WIRE IS NOT OURS TO BOUND. The bytes come from MiGallery, through
         * core-service, through `/api/mls/push/avatar` - and no hop in that chain carries a size
         * parameter, so what arrives is whatever its owner uploaded. Decoding it whole allocated
         * width*height*4 bytes here and again in [circleCrop], inside the FCM service process, where
         * running out of memory does not soften the icon: it loses the NOTIFICATION.
         *
         * Two passes. `inJustDecodeBounds` reads the header only and allocates no pixels; then
         * `inSampleSize` - which the decoder honours in powers of two ONLY - takes the decode down to
         * the smallest power of two still at or above [target]. [circleCrop] covers the remaining
         * factor of under two, so the sampling never has to land exactly.
         *
         * @param target Edge length in pixels the icon is drawn at.
         * @param decode Runs ONE decode pass under the given options. The same lambda serves a file
         *   and a byte array, which is why neither call site carries a copy of this.
         */
        private fun Context.decodeSampled(target: Int, quiet: Boolean = false, decode: (BitmapFactory.Options) -> Bitmap?): Bitmap? =
            AvatarIcon.decodeSampled(target, quiet, TAG, decode)

        /**
         * Downloads the sender's avatar, with a 24h file cache - of the picture, and of the answer
         * that there is none ([absentMarkerFile]).
         * The cache avoids the HTTP request when the app is in the background and
         * the network is slow or PushSecretKeystore.retrieve() is unstable.
         */
        private fun Context.fetchAvatar(userId: String): Bitmap? =
            cachedRemoteIcon("fetchAvatar", userId, avatarCacheFile(userId)) {
                val ctx    = MlsContextLoader.loadPushContext(this) ?: return@cachedRemoteIcon null
                val secret = retrievePushSecret(this) ?: return@cachedRemoteIcon null
                ("${ctx.baseUrl}/api/mls/push/avatar/${java.net.URLEncoder.encode(userId, "UTF-8")}" +
                    "?requesterId=${java.net.URLEncoder.encode(ctx.userId, "UTF-8")}" +
                    "&deviceId=${java.net.URLEncoder.encode(ctx.deviceId, "UTF-8")}") to "PushSecret $secret"
            }

        /** A media id as the route and the cache file name take it: a plain token. */
        private fun safeMediaId(mediaId: String): String = mediaId.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(64)

        /** Cache file of a public media icon (an association logo, a group image), by its [safeMediaId]. */
        private fun Context.mediaCacheFile(safeId: String): File = File(filesDir, "assologo_$safeId.jpg")

        /**
         * Cache file of a DECRYPTED encrypted group picture (owner, 2026-12-30), by its [safeMediaId].
         * Its OWN prefix, never `assologo_`: a sign-out KEEPS the public caches (fetched again on a
         * miss, nothing of the account) but must REMOVE these, the account's own pictures in clear
         * (`backup_exclusion.rs`: `sealedgroup_` is `AtSignOut::Removed`).
         */
        private fun Context.sealedCacheFile(safeId: String): File = File(filesDir, "sealedgroup_$safeId.jpg")

        /**
         * What the cache says about [cacheFile], WITHOUT the network and without a log line: a fresh
         * picture ([ShortcutIcons.Cached.Hit]), a fresh remembered absence ([absentMarkerFile],
         * [ShortcutIcons.Cached.Absent]) or nothing ([ShortcutIcons.Cached.Miss]). THE ONE place the
         * two freshness tests are written: [cachedRemoteIcon] asks it first, and so do the launcher
         * shortcuts, which publish with this answer and fetch the misses afterwards.
         *
         * The image is asked BEFORE the absence, so a photo that arrived since (a 200 deletes the
         * marker, but a foreground write may not have) always wins over an older "none".
         */
        private fun Context.cachedIconState(cacheFile: File, expires: Boolean = true): ShortcutIcons.Cached {
            val target = notificationIconSizePx()
            val now = System.currentTimeMillis()
            // A decrypted group picture does not age out: its bytes come from the page, which holds the
            // key, never from the network, and a sign-out removes them. A fetched icon keeps its 24 h.
            if (cacheFile.exists() && (!expires || (now - cacheFile.lastModified()) < AVATAR_CACHE_MAX_AGE_MS)) {
                decodeSampled(target, quiet = true) { BitmapFactory.decodeFile(cacheFile.absolutePath, it) }?.let { bmp ->
                    return ShortcutIcons.Cached.Hit(circleCrop(bmp, target))
                }
            }
            val absent = absentMarkerFile(cacheFile)
            if (absent.exists() && (now - absent.lastModified()) < AVATAR_CACHE_MAX_AGE_MS) return ShortcutIcons.Cached.Absent
            return ShortcutIcons.Cached.Miss
        }

        /**
         * Downloads a PUBLIC media object - an association logo - for a notification icon.
         *
         * Unauthenticated on purpose: `/api/media/public/:id` is the route an `<img>` on a signed-out
         * page already uses, so a background service has no credential to present and needs none. That
         * is also why it is a SEPARATE function from [fetchAvatar] rather than a flag on it: which of
         * the two routes to call is decided by the payload's own field, never guessed from a string.
         */
        private fun Context.fetchPublicMediaIcon(mediaId: String): Bitmap? {
            val safe = safeMediaId(mediaId)
            return cachedRemoteIcon("fetchPublicMediaIcon", safe, mediaCacheFile(safe)) {
                val ctx = MlsContextLoader.loadPushContext(this) ?: return@cachedRemoteIcon null
                "${ctx.baseUrl}${SocialPushIcon.publicMediaPath(safe)}" to null
            }
        }

        /**
         * What the launcher shortcuts draw their pictures with (`ShortcutIcons.Source`, registered by
         * `CanariApplication`): THE SAME fetch, cache and initials disc as every notification above,
         * reached through the plugin the app module depends on. [cached] never touches the network.
         */
        internal val shortcutIconSource = object : ShortcutIcons.Source {
            private fun load(context: Context, avatar: ShortcutIcons.Avatar): Bitmap? = when (avatar.kind) {
                ShortcutIcons.AVATAR_USER -> context.fetchAvatar(avatar.id)
                ShortcutIcons.AVATAR_MEDIA -> context.fetchPublicMediaIcon(avatar.id)
                else -> {
                    Log.e(TAG, "shortcutIconSource: unknown avatar kind (length ${avatar.kind.length}) - initials")
                    null
                }
            }

            override fun cached(context: Context, avatar: ShortcutIcons.Avatar): ShortcutIcons.Cached = when (avatar.kind) {
                ShortcutIcons.AVATAR_USER -> context.cachedIconState(context.avatarCacheFile(avatar.id))
                ShortcutIcons.AVATAR_MEDIA -> {
                    // The decrypted copy of an encrypted group picture first, then the public cache.
                    val sealedFile = context.sealedCacheFile(safeMediaId(avatar.id))
                    if (sealedFile.exists()) context.cachedIconState(sealedFile, expires = false)
                    else context.cachedIconState(context.mediaCacheFile(safeMediaId(avatar.id)))
                }
                else -> ShortcutIcons.Cached.Miss
            }

            // Only a person's photo has a remembered absence the page can refute (avatar-presence).
            override fun forgetAbsence(context: Context, avatar: ShortcutIcons.Avatar) {
                if (avatar.kind != ShortcutIcons.AVATAR_USER) return
                val marker = absentMarkerFile(context.avatarCacheFile(avatar.id))
                when (AvatarAbsence.yieldToPresence(marker, avatar.hasPhoto)) {
                    AvatarAbsence.Outcome.NOT_CLAIMED -> Unit
                    // Silent on purpose: the normal state of every publish, a line here would be noise.
                    AvatarAbsence.Outcome.NO_MARKER -> Unit
                    AvatarAbsence.Outcome.DROPPED -> Log.d(TAG, "forgetAbsence: photo known -> remembered absence dropped, the picture is fetched")
                    AvatarAbsence.Outcome.STILL_THERE -> Log.w(TAG, "forgetAbsence: photo known but the remembered absence could not be dropped")
                }
            }

            override fun fetch(context: Context, avatar: ShortcutIcons.Avatar): Bitmap? = load(context, avatar)

            // The page decrypted an encrypted group picture: kept under its own prefix, removed at sign-out.
            override fun store(context: Context, avatar: ShortcutIcons.Avatar, bytes: ByteArray): Boolean {
                if (avatar.kind != ShortcutIcons.AVATAR_MEDIA) {
                    Log.e(TAG, "shortcutIconSource.store: only a media picture is stored (kind length ${avatar.kind.length})")
                    return false
                }
                val file = context.sealedCacheFile(safeMediaId(avatar.id))
                return try {
                    file.writeBytes(bytes)
                    true
                } catch (e: Exception) {
                    Log.e(TAG, "shortcutIconSource.store: the picture was not written: ${e.javaClass.simpleName}")
                    false
                }
            }

            override fun discardSealed(context: Context, avatar: ShortcutIcons.Avatar) {
                val file = context.sealedCacheFile(safeMediaId(avatar.id))
                if (file.exists() && !file.delete()) {
                    Log.w(TAG, "shortcutIconSource.discardSealed: a replaced group picture was not deleted")
                }
            }

            // At the size a fetched picture has, so the disc and a photo sit alike on the icon canvas.
            override fun initials(context: Context, label: String): Bitmap =
                generateInitialsBitmap(label, context.notificationIconSizePx())
        }

        /**
         * The ONE line an unnamed salon speaker gets, from either trigger (the push and the socket
         * frame), WARN for a fault and DEBUG for an ordinary state ([ChannelBannerAuthor.accuses]);
         * nothing for a named or blind one.
         */
        internal fun logUnnamedSalonAuthor(author: ChannelBannerAuthor.Author, channelId: String) {
            if (author !is ChannelBannerAuthor.Author.Unnamed) return
            val line = "[SALON_AUTHOR] author UNNAMED reason=${author.reason} author=${author.id.take(8)} channel=$channelId -> 'someone' and a '?' disc"
            if (ChannelBannerAuthor.accuses(author.reason)) Log.w(TAG, line) else Log.d(TAG, line)
        }

        /**
         * The other party's photo for the call surfaces outside this class - the ongoing-call
         * notification (`CallForegroundService`) and the incoming call screen
         * ([IncomingCallActivity]); the ring notification calls [fetchAvatar] itself. The same
         * [fetchAvatar] every message notification uses - CACHE FIRST (the 24 h file cache and its
         * remembered absence), the push-secret route only on a miss - opened to more callers rather
         * than copied. A miss is network I/O, so every caller runs it OFF the main thread.
         */
        fun callAvatar(context: Context, userId: String): Bitmap? {
            Log.d(TAG, "callAvatar: for ${userId.take(8)}")
            return context.fetchAvatar(userId)
        }

        /**
         * The caller's photo for the incoming-call SCREEN, which draws it full-bleed (the blurred
         * backdrop) and as a 144dp face - so the notification icon, circle-cropped at
         * [notificationIconSizePx], is the wrong picture twice: a disc with transparent corners
         * behind the blur, and an upscaled face. The ORIGINAL bytes are in [avatarCacheFile];
         * [fetchAvatar] runs first only so a miss fills that cache by the one path that may
         * (push secret, remembered absence). Decoded UNCROPPED, sampled to [targetPx] by
         * [decodeSampled]; the screen crops the face itself, in drawing.
         *
         * @return null when the caller has no photo; a non-null with `uncropped = false` when only
         *   the icon could be had (the cache file unreadable) - the screen then keeps its gradient
         *   and shows the icon as the face. Network I/O on a miss: OFF the main thread.
         */
        fun callScreenPhoto(context: Context, userId: String, targetPx: Int): CallScreenPhoto? {
            val icon = context.fetchAvatar(userId) ?: return null
            val file = context.avatarCacheFile(userId)
            val full = if (file.exists()) {
                context.decodeSampled(targetPx) { BitmapFactory.decodeFile(file.absolutePath, it) }
            } else {
                null
            }
            if (full == null) {
                Log.w(TAG, "callScreenPhoto: no readable original for ${userId.take(8)} (exists=${file.exists()}) - the icon is the face, no backdrop")
                return CallScreenPhoto(icon, uncropped = false)
            }
            icon.recycle()
            Log.d(TAG, "callScreenPhoto: ${full.width}x${full.height} uncropped for ${userId.take(8)} (target=$targetPx)")
            return CallScreenPhoto(full, uncropped = true)
        }

        /**
         * ONE PATH FROM A URL TO A NOTIFICATION ICON: the 24h file cache, the bounded decode, the crop.
         *
         * Extracted from [fetchAvatar] when the association logo became a second caller. The cache
         * matters more than it looks: this runs in the FCM service process, where the app may be dead,
         * the Keystore may be slow to answer and the network may be a cell radio waking up - and an
         * icon that arrives after the notification is posted arrives never.
         *
         * @param label the caller's name, so a log line says which fetch it describes.
         * @param subject what is being fetched, truncated in logs - a user id or a media id.
         * @param request the URL to fetch and the `Authorization` header to send with it, or null for a
         *   route that takes none - sending an empty one would be a header the proxy has to reason
         *   about. It is a LAMBDA rather than two parameters so that a cache HIT pays for neither: the
         *   avatar URL needs the push context and the Keystore to be built at all, and the comment this
         *   replaced said in as many words that a fresh cache entry must cost neither.
         */
        private fun Context.cachedRemoteIcon(
            label: String,
            subject: String,
            cacheFile: File,
            request: () -> Pair<String, String?>?,
        ): Bitmap? {
            val target = notificationIconSizePx()
            // THE ABSENCE IS REMEMBERED TOO - see [absentMarkerFile], and [cachedIconState] for the order.
            val absent = absentMarkerFile(cacheFile)
            when (val state = cachedIconState(cacheFile)) {
                is ShortcutIcons.Cached.Hit -> {
                    Log.d(TAG, "$label: from cache for ${subject.take(8)}")
                    return state.picture
                }
                ShortcutIcons.Cached.Absent -> {
                    val now = System.currentTimeMillis()
                    Log.d(TAG, "$label: no picture for ${subject.take(8)} (answered ${(now - absent.lastModified()) / 1_000}s ago) -> initials, no request")
                    return null
                }
                ShortcutIcons.Cached.Miss -> Unit
            }
            val (url, authorization) = request() ?: return null
            return try {
                val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 5_000
                    readTimeout    = 5_000
                    requestMethod  = "GET"
                    authorization?.let { setRequestProperty("Authorization", it) }
                    instanceFollowRedirects = true
                }
                try {
                    val code = conn.responseCode
                    if (code == 200) {
                        val bytes = conn.inputStream.readBytes()
                        // Save to cache for the next notifications
                        try {
                            cacheFile.writeBytes(bytes)
                            if (absent.exists() && !absent.delete()) {
                                Log.w(TAG, "$label: could not delete the stale no-picture marker for ${subject.take(8)}")
                            }
                            Log.d(TAG, "$label: cached for ${subject.take(8)}")
                        } catch (e: Exception) {
                            Log.w(TAG, "$label: unable to save the cache: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                        }
                        decodeSampled(target) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it) }
                            ?.let { circleCrop(it, target) }
                    } else if (code == 404) {
                        // AN ANSWER ABOUT THE PICTURE, AND THE ONLY ONE: core-service answers 404
                        // for "this user has no photo" (and for an estate with no provider, which
                        // is the same fact for every face), and the proxy forwards it as it is.
                        // Remembered, so the next notification from this person costs no request.
                        try {
                            absent.writeBytes(ByteArray(0))
                            if (cacheFile.exists() && !cacheFile.delete()) {
                                Log.w(TAG, "$label: could not delete the withdrawn picture for ${subject.take(8)}")
                            }
                            Log.d(TAG, "$label: HTTP 404 for ${subject.take(8)} -> no picture, remembered for ${AVATAR_CACHE_MAX_AGE_MS / 3_600_000}h")
                        } catch (e: Exception) {
                            Log.w(TAG, "$label: HTTP 404 for ${subject.take(8)}, and the no-picture marker could not be saved: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                        }
                        null
                    } else {
                        // 401/403 is NOT "this user has no avatar": it is our push secret being
                        // rejected, and the same credential guards the media proxy and the
                        // ciphertext fetch that a message falls back to - so a silent 403 here is
                        // the visible tip of something that costs a MESSAGE elsewhere. It used to be
                        // logged at debug level alongside the ordinary misses, which is how it went
                        // unnoticed until a user remarked the picture was missing (WP-DIRECTBOOT-1).
                        //
                        // NOTHING HERE IS REMEMBERED: a 502 (the gallery did not answer), a 503 (core
                        // did not) or a refusal is not an answer about the picture, and caching it
                        // would turn one bad minute into a day of initials.
                        if (code == 401 || code == 403) {
                            Log.e(TAG, "$label: HTTP $code - push secret REJECTED, background auth is broken in this process")
                        } else {
                            Log.d(TAG, "$label: HTTP $code for $subject -> initials fallback, not remembered")
                        }
                        null
                    }
                } finally {
                    conn.disconnect()
                }
            } catch (e: java.io.IOException) {
                // A transport failure - the bad Wi-Fi of 2026-10-01 - is not an answer either. Said
                // at WARN: the picture is lost for this notification, and a run of these is a radio
                // or a server worth reading about.
                // A name that does not resolve while the OS reports NO active network is the phone
                // being offline (the push arrived with no network): one request per push, no retry,
                // the notification shows initials. Info. With a network present it is a resolver or
                // host problem and stays a warning.
                if (ServerFetch.hasNoNetwork(e, hasActiveNetwork())) {
                    Log.i(TAG, "$label: no network for ${subject.take(8)} (${e.javaClass.simpleName}) -> initials, not remembered")
                } else {
                    Log.w(TAG, "$label: transport failure for ${subject.take(8)} (${e.javaClass.simpleName}) -> initials, not remembered")
                }
                null
            } catch (e: Exception) {
                // Not the network: a defect in how this was called - a fetch on the main thread
                // (`NetworkOnMainThreadException`, the review of #2877), a bad URL. It ACCUSES.
                Log.e(TAG, "$label: ${e.javaClass.simpleName} fetching ${subject.take(8)} - a defect, not the network: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                null
            }
        }

        /**
         * Crops a bitmap into a circle at a FIXED edge length (for the notification icon).
         *
         * The size is a PARAMETER, where it used to be the source's own shortest edge. An avatar
         * arrives at whatever resolution its owner uploaded (see [decodeSampled]), and taking the
         * output size from the source carried that resolution into a SECOND ARGB_8888 allocation - so
         * a 3000x3000 photo cost its 36 MB twice over, for an icon drawn at
         * [notificationIconSizePx]. The centre square is scaled onto the whole target, which is the
         * framing the previous unscaled draw already produced.
         */
        private fun circleCrop(src: Bitmap, target: Int): Bitmap = AvatarIcon.circleCrop(src, target)

        /**
         * Records how one visible message push ended - or what one read-elsewhere decision did to a
         * banner - with the OS state that decides whether a post is seen, as ONE line in the in-app
         * log ([PushShowOutcome], 2026-11-20). Every return of [showMessageNotification] records
         * exactly once, and so does every earlier end of a visible message push and every decision of
         * [ReadElsewhereMarks] (`pushShowOutcome.test.ts`). A WARN only when the app posted what the
         * OS drops; an INFO line, recorded on purpose ([FcmLog.iRecorded]), for every end by design;
         * an outcome the log does not carry ([PushShowOutcome.Outcome.recorded]) stays in logcat.
         * NEVER CALLED UNDER [READ_ELSEWHERE]'s lock: the OS reads are binder calls.
         *
         * @param channel    the notification channel, null when none was chosen yet
         * @param shortcutId the conversation's shortcut, whose own channel (API 30+) is the one that
         *                   decides when the member silenced this conversation alone
         * @param detail     a system-worded reason, never message text or a name
         */
        internal fun Context.recordShowOutcome(
            outcome: PushShowOutcome.Outcome,
            groupId: String?,
            channel: String?,
            known: NotificationManager? = null,
            shortcutId: String? = null,
            detail: String? = null,
            icon: ConversationShortcutIcon.Source? = null,
        ) {
            val os = if (!PushShowOutcome.readsOs(outcome)) null else try {
                val manager = known ?: getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                val postedOn = channel?.let { id ->
                    // The guard is written on SDK_INT where the call is, which is what lint reads.
                    if (shortcutId != null && android.os.Build.VERSION.SDK_INT >= 30) {
                        manager.getNotificationChannel(id, shortcutId)
                    } else {
                        null
                    } ?: manager.getNotificationChannel(id)
                }
                PushShowOutcome.OsState(
                    notificationsEnabled = manager.areNotificationsEnabled(),
                    paused = if (android.os.Build.VERSION.SDK_INT >= 29) manager.areNotificationsPaused() else false,
                    channelImportance = postedOn?.importance,
                    interruptionFilter = manager.currentInterruptionFilter,
                    standbyBucket = (getSystemService(Context.USAGE_STATS_SERVICE) as? android.app.usage.UsageStatsManager)?.appStandbyBucket,
                    powerSave = (getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isPowerSaveMode,
                )
            } catch (e: Exception) {
                // The decision is still recorded, its OS state as unread (`?`).
                Log.w(TAG, "recordShowOutcome: OS notification state unreadable: ${e.javaClass.simpleName}")
                PushShowOutcome.OsState.UNREAD
            }
            val line = PushShowOutcome.line(outcome, groupId, channel, os, detail, icon)
            val level = PushShowOutcome.level(outcome, os)
            when {
                !outcome.recorded -> Log.d(TAG, line) // log-safe: PushShowOutcome.line - an outcome token, an 8-character id prefix, a channel id and OS constants by name
                level == 'E' -> Log.e(TAG, line) // log-safe: the same PushShowOutcome.line, system words only
                level == 'W' -> Log.w(TAG, line) // log-safe: the same PushShowOutcome.line, system words only
                else -> Log.iRecorded(TAG, line) // log-safe: the same PushShowOutcome.line, system words only
            }
        }

        /**
         * Whether the OS reports an active network right now, or `null` when it could not be read
         * (logged): the one fact [ServerFetch.hasNoNetwork] needs besides the exception.
         */
        internal fun Context.hasActiveNetwork(): Boolean? = try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
            cm.activeNetwork != null
        } catch (e: Exception) {
            Log.w(TAG, "hasActiveNetwork: unreadable: ${e.javaClass.simpleName}")
            null
        }

        /**
         * The network as the OS sees it now ([NetworkDiagnostics.line]): Data Saver's verdict on this
         * app and the active network's internet and validated capabilities - what tells a resolver
         * failure from an OS that withholds the network from a background app. Never throws: a state
         * it could not read is `?`.
         */
        internal fun Context.networkState(): String {
            val state = try {
                val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
                val network = cm.activeNetwork
                val caps = network?.let { cm.getNetworkCapabilities(it) }
                NetworkDiagnostics.State(
                    restrictBackground = cm.restrictBackgroundStatus,
                    activeNetwork = network != null,
                    internet = caps?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET),
                    validated = caps?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED),
                )
            } catch (e: Exception) {
                Log.w(TAG, "networkState: unreadable: ${e.javaClass.simpleName}")
                NetworkDiagnostics.State.UNREAD
            }
            return NetworkDiagnostics.line(state)
        }

        /** Generates a circular bitmap with the first letter of the name (fallback when no avatar). */
        private fun generateInitialsBitmap(name: String, size: Int = 96): Bitmap {
            val bmp    = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bmp)
            val paint  = Paint(Paint.ANTI_ALIAS_FLAG)
            paint.color = android.graphics.Color.parseColor("#6366f1")
            canvas.drawCircle(size / 2f, size / 2f, size / 2f, paint)
            paint.color     = android.graphics.Color.WHITE
            paint.textSize  = size * 0.4f
            paint.textAlign = Paint.Align.CENTER
            val fm = paint.fontMetrics
            canvas.drawText(
                name.firstOrNull()?.uppercaseChar()?.toString() ?: "?",
                size / 2f, size / 2f - (fm.ascent + fm.descent) / 2f, paint
            )
            return bmp
        }

        /**
         * Shows (or updates) a notification for an MLS message (DM or group).
         * A single stable ID per conversation: each new message overwrites the previous
         * notification instead of stacking a new one.
         * Suppressed if the app is in the foreground: the WebSocket already delivered the message to the UI.
         *
         * @return the MessagingStyle instant the posted line carries, which [supersedes] takes to
         *         replace it later, or 0 when nothing reached the shade at all.
         */
        internal fun Context.showMessageNotification(
            senderName: String,
            groupName: String,
            body: String,
            largeIcon: Bitmap,
            groupId: String,
            mediaUri: Uri? = null,
            mediaMime: String? = null,
            channel: String = CHANNEL_MESSAGES,
            /**
             * Offer reply and mark-as-read. False for a REACTION: both actions answer "there is a
             * message here for you", and neither means anything against a reaction - replying to one
             * is nonsense and there is nothing of it to mark read. Everything else this function does
             * is exactly what a reaction wants, which is why this is a parameter and not a second path.
             */
            quickActions: Boolean = true,
            /**
             * The SENDER's `sentAt` for the message this notification is about, in ms. Handed to the
             * quick actions so acknowledging the conversation from the shade names an instant taken
             * from the messages themselves. 0 when unknown, which the actions read as "say nothing".
             */
            sentAt: Long = 0L,
            /**
             * The SERVER's `createdAt` of the same message, in ms ([EXTRA_SERVER_AT]): handed to the
             * quick actions beside [sentAt] so the read mark they send is on the clock the
             * conversation is ordered by. 0 when unknown, and the actions then send the stamped mark.
             */
            serverAt: Long = 0L,
            /**
             * Whether a foregrounded app is on its own a reason not to post.
             *
             * TRUE for a PUSH, which knows nothing finer: the frame came from outside and the only
             * question it can ask is whether anybody is looking at the app at all.
             *
             * FALSE for a WEBSOCKET frame, because its trigger has already asked a STRICTLY FINER
             * question. `canSeeArrival` in the WebView answers whether this reader can see THIS
             * conversation land, so a foregrounded app showing a DIFFERENT conversation - or
             * sitting on the posts feed - still notifies. Re-asking the coarse question here would
             * throw that answer away and restore the silence the finer predicate exists to prevent.
             */
            suppressInForeground: Boolean = true,
            /**
             * The instant of a line already in this conversation's history that THIS post replaces,
             * dropped from the re-injected messages. 0 - the ordinary case - replaces nothing.
             *
             * It exists for the salon banner that had to be built before its key material arrived:
             * the generic "nouveau message" line is not a message the reader should keep alongside
             * the decrypted one, it is the same message written twice. The caller names the instant
             * because it is the instant THIS function handed back when it posted that line, so the
             * match is an identity rather than a guess about the text - which is what the sibling
             * `alreadyPosted` comment below already learned the hard way.
             */
            supersedes: Long = 0L,
            /**
             * Further lines this post replaces: one batched real banner can answer several generic
             * lines (see [GenericBannerLedger.realPosted]). Dropped like [supersedes].
             */
            alsoSupersedes: Set<Long> = emptySet(),
            /**
             * Whether the replacing line takes the PLACE of the first line it replaces
             * ([SupersededLines.insertionIndex]) rather than being appended. TRUE from the replay of
             * a held frame only, which posts behind every line that arrived meanwhile; the live
             * supersedes (the refused-for-good pairing, the salon seed redraw) append as they did.
             */
            keepsPlace: Boolean = false,
            /**
             * Whether this notification is a conversation between PEOPLE, so every message carries
             * its author's name - the other person's above theirs, [R.string.notif_sender_self]
             * above ours - as a group already did.
             *
             * TRUE from the MESSAGE triggers: the MLS push, the WebSocket frame, and every salon
             * banner (the salon push passes the salon as [groupName] and the speaker - or
             * "Quelqu'un" - as [senderName], blind or not, since 2026-11-01). FALSE - the old shape -
             * for a reaction only, whose line is a sentence about the actor and not a message by
             * them. A direct message drawn as a conversation is nonetheless one-to-one on API 30+,
             * where the shortcut's header already names the person ([ConversationShape], 2026-11-11).
             */
            namesEachSender: Boolean = false,
            /**
             * Whether the conversation is a GROUP, as its source knows it: the push payload's
             * `isGroup`, or the WebView's conversation type. Null when the source did not say (an
             * older server, a row it could not read, a reaction), and the name rule decides
             * ([ConversationShape.isGroup]). Load-bearing for an UNNAMED group - a third of them
             * in production - which the name rule reads as a direct message with its first speaker.
             */
            declaredGroup: Boolean? = null,
            /**
             * Whether [body] IS the message, rather than a generic "nouveau message" line standing
             * in for one this device could not open. A salon offers "Marquer comme lu" only when it
             * is: that action moves the "Lu par" receipt other members see ([ChannelReadMark.offered]).
             * TRUE everywhere a real text is handed in; the salon push says FALSE for a blind banner.
             */
            showsMessage: Boolean = true,
            /**
             * The sender Person's key, so two speakers that share a NAME never merge into one
             * ("Quelqu'un" for two unnamed salon authors, or for a blind line). Null keeps Android's
             * merge by name, which a DM or an MLS group has always had.
             */
            senderKey: String? = null,
            /**
             * The sender's user id when the trigger knows it, empty when it does not (a blind salon
             * push): part of the announced identity so two members in one millisecond are two
             * messages ([AlertedMessage]).
             */
            senderId: String = "",
            /**
             * The OTHER messages this one banner stands for - a catch-up flush draws the last of N and
             * names the N-1 before it here. Each is asked of, and recorded in, the announced set
             * beside the drawn one ([ALERTED_PREFS]). Empty for a push and a live frame: one message.
             */
            alsoAnnounces: List<AlertedMessage.Identity> = emptyList(),
            /**
             * The queue row the drawn message came from, when the trigger is a push (a wake's own
             * replay, or a held frame's): a "could not be loaded" notice that already alerted for this
             * row makes the real banner post SILENTLY ([AlertedMessage.coveredByNotice]). Empty for
             * a trigger that hands the row through [alsoAnnounces].
             */
            queuedId: String = "",
            // CALLED ONCE THE BANNER HAS REACHED THE SHADE, before the steps that follow it (ledger, summary,
            // badge): a throw after this point must never be retried as a post, it would draw a second line.
            onPosted: () -> Unit = {},
            /**
             * Whether this post is a REACTION to one of this account's messages: its [body] is the
             * reaction's sentence, and it joins the conversation's banner as a silent line
             * ([ReactionBanner]) instead of alerting. It never marks the conversation unread
             * (not in the bundle when alone, not counted by the badge) and no read mark is weighed
             * against it. Marked on its line ([ReactionBanner.LINE_REACTION]).
             */
            reaction: Boolean = false,
        ): Long {
            if (suppressInForeground && MainActivity.isInForeground) {
                Log.d(TAG, "showMessageNotification: app in foreground -> suppressed (groupId=${ConversationRef.of(groupId)})")
                recordShowOutcome(PushShowOutcome.Outcome.SUPPRESSED_FOREGROUND, groupId, channel)
                return 0L
            }
            // ALREADY READ FROM THE SHADE IS NOT NEWS - see [shadeReadWatermark], compared by
            // [coveredByShadeMark]. Only where the sender's stamp exists, the same condition the
            // de-duplication below carries, and never against a supersede, which redraws a line
            // that is already there.
            if (sentAt > 0L && supersedes == 0L) {
                val readUpTo = shadeReadWatermark(this, groupId)
                if (coveredByShadeMark(sentAt, serverAt, readUpTo)) {
                    Log.d(TAG, "showMessageNotification: read from the shade up to at=${readUpTo.at} serverAt=${readUpTo.serverAt} -> nothing posted (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt serverAt=$serverAt)")
                    recordShowOutcome(PushShowOutcome.Outcome.SUPPRESSED_SHADE_MARK, groupId, channel)
                    return 0L
                }
            }
            // ALREADY READ ON ANOTHER DEVICE IS NOT NEWS EITHER ([ReadElsewhereMarks]) - asked here,
            // before ANY side effect (an id minted, a shortcut pushed, the previous banner removed),
            // so a covered post changes nothing at all. Asked again, and decided, under the lock at
            // the post itself ([ReadElsewhereMarks.postUnlessRead]), for a read landing in between.
            if (!reaction && READ_ELSEWHERE.covers(groupId, sentAt, serverAt)) {
                Log.d(TAG, "showMessageNotification: already read on another device -> nothing posted (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt serverAt=$serverAt)")
                recordShowOutcome(PushShowOutcome.Outcome.SUPPRESSED_READ_ELSEWHERE, groupId, channel, detail = "early")
                return 0L
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            CanariApplication.ensureChannels(this, manager)
            val res = appLocaleContext(this)

            val isGroup = ConversationShape.isGroup(groupName, senderName, declaredGroup)
            // An unnamed group is titled "Conversation de groupe", never with its first speaker.
            val groupTitle = ConversationShape.groupTitle(groupName, res.getString(R.string.notif_unnamed_group))

            // Stable ID per conversation: notify() with the same ID updates the existing notification.
            // A reaction is a line of that same notification ([ReactionBanner]).
            val notifKey = groupId
            val notifId = if (groupId.isNotEmpty()) getStableNotifId(this, notifKey) else 0

            val tapIntent = Intent(this, MainActivity::class.java).apply {
                action = Intent.ACTION_VIEW
                setData(android.net.Uri.parse("fr.emse.canari://chat/$groupId"))
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                // THE TAP NAMES ITS BANNER ([forgetTappedBanner]): `setAutoCancel` removes it from the
                // shade with no delete intent, so without this the record would outlive it.
                putExtra(EXTRA_GROUP_ID, groupId)
                putExtra(EXTRA_BANNER_NOTIF_ID, notifId)
            }
            val pendingIntent = PendingIntent.getActivity(
                this, notifId, tapIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            // MessagingStyle: successive messages of the same conversation STACK instead of
            // replacing each other. We rebuild the style from the active notification (if present),
            // bounding the history to MAX_NOTIF_MESSAGES to avoid unbounded growth.
            val senderPerson = Person.Builder()
                .setName(senderName.ifEmpty { res.getString(R.string.app_name) })
                .setIcon(IconCompat.createWithBitmap(largeIcon))
                .apply { senderKey?.let { setKey(it) } }
                .build()
            // Our own Person carries our avatar too: Android attributes the inline reply to it while
            // the reply is in flight, so leaving it iconless is a blank face on the only message in
            // that thread the user actually wrote. Same 24h file cache as the sender's avatar, so this
            // costs one request a day at most, and an unresolvable avatar simply stays iconless.
            val selfAvatar = MlsContextLoader.loadUserId(this)?.let { fetchAvatar(it) }
            val selfPerson = Person.Builder()
                .setName(res.getString(R.string.notif_sender_self))
                .apply { selfAvatar?.let { setIcon(IconCompat.createWithBitmap(it)) } }
                .build()

            // THE BANNER THIS POST BUILDS ON, AND THE POST ITSELF, UNDER ONE LOCK ([ReadElsewhereMarks]).
            // What this process last posted for the conversation, not the shade's answer: `notify`
            // returns before the system enqueues the record, so the shade read right after a post can
            // still show the banner from BEFORE it, and two posts back to back would drop the first
            // one's line. The shade answers only when this process has posted nothing here (a fresh
            // process). A reaction has its own notification and no record: it reads the shade - unless
            // this process removed it since, when the shade's copy is stale (round-15 review).
            // HOW THE LOCKED SECTION ENDED, recorded once it is released (`finally`): the OS reads
            // behind the record are binder calls, never made under [READ_ELSEWHERE]'s lock.
            var ended: PushShowOutcome.Outcome? = null
            var endedDetail: String? = null
            var endedShortcut: String? = null
            var endedIcon: ConversationShortcutIcon.Source? = null
            // The channel the post went out on: a banner held after an inline answer keeps ITS channel.
            var endedChannel: String? = channel
            var noticedIdsOfPost: List<String> = emptyList()
            // Whether the banner this post leaves carries a message (so it is in the bundle and counted).
            var joinsBundle = true
            val (postedStamp, postedAlertedKeys) = try { synchronized(READ_ELSEWHERE.lock) {
                val held = READ_ELSEWHERE.bannerOf(groupId) { shadeBannerOf(manager, notifId) }

                // THE GENERIC LINE OF THIS VERY MESSAGE, still in the shade ([SupersededLines.standInFor]):
                // the push could not decrypt it and said "nouveau message"; this post is the same
                // message, spelt properly, so it REPLACES that line, silently and at its place, exactly
                // as the replay of a held frame does. Never for a post that already names its line.
                val standIn = if (supersedes != 0L || reaction) null else SupersededLines.standInFor(
                    held?.messages.orEmpty().map { line ->
                        SupersededLines.ShadeLine(
                            line.timestamp,
                            AlertedMessage.Identity(
                                line.extras.getString(LINE_SENDER_ID).orEmpty(),
                                line.extras.getLong(LINE_SENT_AT, 0L),
                                line.extras.getLong(LINE_SERVER_AT, 0L),
                            ),
                            line.extras.getBoolean(LINE_PLACEHOLDER, false),
                        )
                    },
                    AlertedMessage.Identity(senderId, sentAt, serverAt),
                    showsMessage,
                )
                if (standIn != null) {
                    Log.d(TAG, "showMessageNotification: the generic line of this message is in the shade -> replaced silently at its place (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt serverAt=$serverAt)")
                }
                // The line this post replaces, named by its caller or found above; 0 replaces nothing.
                val replaces = standIn ?: supersedes
                val takesPlace = keepsPlace || standIn != null

                // Its title and group flag are set below, once the shortcut is known: [ConversationShape].
                val style = NotificationCompat.MessagingStyle(selfPerson)
                // Re-inject the previous (bounded) messages, then add the new one.
                // THE FILTER COMES BEFORE THE BOUND, so superseding a line never costs a real one.
                held
                    ?.messages
                    ?.filter { SupersededLines.kept(it.timestamp, replaces, alsoSupersedes) }
                    ?.let { ReactionBanner.bounded(it, MAX_NOTIF_MESSAGES - 1) { m -> m.extras.getBoolean(ReactionBanner.LINE_REACTION, false) } }
                    ?.forEach { style.addMessage(it) }
                // A REPLACING LINE TAKES THE PLACE OF THE LINE IT REPLACES ([SupersededLines.insertionIndex]):
                // appended, a replayed message read as newer than the lines that came after it.
                // Asked by the replay ([keepsPlace]) and by the post of a message whose generic line
                // is still up ([standIn]); a live supersede appends like any post.
                val supersededAt = if (!takesPlace) null else held?.messages?.let { lines ->
                    SupersededLines.insertionIndex(lines.map { it.timestamp }, replaces, alsoSupersedes, MAX_NOTIF_MESSAGES - 1)
                }
                // Rich media (WP-XP-3): attach the decrypted image inline via setData so it renders as a
                // thumbnail while keeping the conversation's MessagingStyle stacking. NotificationManager
                // grants the system read access to the FileProvider content Uri carried in the notification.
                // THE SENDER'S OWN INSTANT, NOT THIS ONE. It is what the shade should show, and it is
                // also the only thing that lets the two triggers recognise the SAME message: a push and
                // a WebSocket frame reach this builder at different moments, so a wall clock read here
                // would stamp one message twice and the line below could never match.
                val stamp = if (sentAt > 0) sentAt else System.currentTimeMillis()
                // ONE MESSAGE, ONE LINE, WHICHEVER TRIGGER ARRIVES SECOND. `style.messages` holds the
                // history re-injected from the notification already in the shade, so this asks the post
                // itself - durable state, not a clock and not a flag this process would lose on a kill.
                //
                // IT NEEDS A SENT-AT TO WORK, and since 2026-09-22 the channel (salon) push carries
                // one too: `createdAt`, the same stored column the socket frame reads, so a salon
                // message that arrives BOTH ways is recognised here exactly as a DM is. It was the
                // missing field rather than a missing rule - the notification was always single,
                // because the id is shared.
                //
                // THE INSTANT ALONE, NOT THE INSTANT AND THE TEXT. This used to compare the body too,
                // which quietly required the two triggers to RENDER a message identically - and they do
                // not: see [alertedKey]. Any message that is not plain prose failed the match and was
                // added a second time.
                //
                // AND THE SENDER, since 2026-11-25: two members writing in one millisecond are two
                // lines ([AlertedMessage.sameSender]; an unknown sender matches any).
                val alreadyPosted = sentAt > 0 && style.messages.any {
                    it.timestamp == stamp && AlertedMessage.sameSender(it.extras.getString(LINE_SENDER_ID).orEmpty(), senderId)
                }
                var insertedInPlace = false
                // Whether the second trigger taught the line in the shade anything (see below).
                var learned = false
                val newMessage = NotificationCompat.MessagingStyle.Message(body, stamp, senderPerson)
                // Re-injected with the line on every later post (`extractMessagingStyleFromNotification`
                // carries a message's extras), so each line keeps its own instants for as long as it shows.
                newMessage.extras.putLong(LINE_SENT_AT, sentAt)
                newMessage.extras.putLong(LINE_SERVER_AT, serverAt)
                newMessage.extras.putString(LINE_SENDER_ID, senderId)
                newMessage.extras.putBoolean(LINE_PLACEHOLDER, !showsMessage)
                newMessage.extras.putBoolean(ReactionBanner.LINE_REACTION, reaction)
                if (mediaUri != null && mediaMime != null) {
                    newMessage.setData(mediaMime, mediaUri)
                }
                if (alreadyPosted) {
                    Log.d(TAG, "showMessageNotification: already in the shade -> refreshed without alerting (groupId=${ConversationRef.of(groupId)})")
                    // THE SECOND TRIGGER MAY KNOW MORE: a line keeps its first trigger's stamps, and the
                    // first may not have had the server's instant. The re-injected line is restamped, so
                    // a read on the server clock can cover it ([ReadElsewhereMarks.recordThenCancel]).
                    if (serverAt > 0L) {
                        style.messages
                            .filter { it.timestamp == stamp && it.extras.getLong(LINE_SERVER_AT, 0L) == 0L }
                            .forEach {
                                it.extras.putLong(LINE_SENT_AT, sentAt)
                                it.extras.putLong(LINE_SERVER_AT, serverAt)
                                learned = true
                            }
                    }
                    // A line first drawn by a trigger that did not know the sender learns it here.
                    if (senderId.isNotEmpty()) {
                        style.messages
                            .filter { it.timestamp == stamp && it.extras.getString(LINE_SENDER_ID).isNullOrEmpty() }
                            .forEach {
                                it.extras.putString(LINE_SENDER_ID, senderId)
                                learned = true
                            }
                    }
                } else if (supersededAt != null && supersededAt < style.messages.size) {
                    style.messages.add(supersededAt, newMessage)
                    insertedInPlace = true
                } else {
                    style.addMessage(newMessage)
                }

                // AND IF IT IS NOT IN THE SHADE, IT MAY STILL HAVE BEEN ANNOUNCED - see [ALERTED_PREFS].
                // The shade answers "is it still showing", which is a strictly weaker question than "has
                // the user been told": a swipe, and `MainActivity.onResume`'s cancel-all, both erase the
                // first answer while leaving the second true. Posting again is not a duplicate of
                // something visible, it is a second announcement of something the user already dismissed.
                //
                // Only where a SENDER'S stamp exists, which is the same condition `alreadyPosted` carries
                // and for the same reason: a reaction from a reactor predating `at` reaches here with
                // `sentAt = 0`, no reaction of its own can be identified, and this must never guess. A salon push carried 0 until
                // 2026-09-22 and now carries `createdAt`.
                //
                // AND NEVER AGAINST A SUPERSEDE, which is the half that would otherwise break the
                // moment the salon push gained a stamp. A post that replaces a line is by definition a
                // re-post of something already announced - the generic "nouveau message" banner whose
                // seed has just landed - so this question is already answered `true` for it, and asking
                // it would drop the decrypted redraw and leave the generic line standing for ever.
                //
                // AND A LINE THE PUSH COULD NOT DECRYPT IS AN ANNOUNCEMENT TOO (2026-12-01). It has no
                // `sentAt`, so it used to leave no key, and the drain that read its message the next
                // morning announced it again - the evening's notices posted a second time when the app
                // was opened. It is identified by the server's instant, which the drain reads off the
                // same queued row ([AlertedMessage.same]). Still never a guess: an identity with neither
                // instant (a reaction from an old reactor) asks nothing and records nothing.
                //
                // AND A CATCH-UP BANNER ASKS FOR EVERY MESSAGE IT STANDS FOR ([alsoAnnounces]), not its
                // last one only: the flush draws one line for N messages, so a last message already
                // announced said nothing about the N-1 before it (review of #4340, 2026-12-01; iOS
                // asks its ledger the same, `page_claim_in`). One of them nobody announced is enough
                // to alert, and every one is recorded with the post.
                val alertedKey = if (sentAt > 0L || serverAt > 0L) alertedKey(notifKey, senderId, sentAt, serverAt) else null
                val drawn = AlertedMessage.Identity(senderId, sentAt, serverAt, queuedId)
                // AND A WAKE'S "COULD NOT BE LOADED" NOTICE ANNOUNCED THESE TOO (2026-12-07, Mi 9T): it
                // alerted, knowing only the queue row id ([ALERTED_PREFS]'s wake set), and the page's
                // post of the same row carries that id. The messages a notice announced are no news:
                // the post still goes up - the shade shows the real text, the notice being retired by
                // the app's takeover - but it alerts nothing for them, and they are not "fresh".
                val covered = AlertedMessage.coveredByNotice(wakeNoticesStored(), drawn, alsoAnnounces)
                val otherKeys = alsoAnnounces
                    .filter { it.known && !AlertedMessage.same(it, drawn) }
                    .map { alertedKey(notifKey, it.sender, it.sentAt, it.serverAt) }
                    .distinct()
                val freshCount = unannouncedOf(
                    covered.others.map { alertedKey(notifKey, it.sender, it.sentAt, it.serverAt) }.distinct()
                ).size
                if (covered.noticedIds.isNotEmpty()) {
                    Log.d(TAG, "showMessageNotification: ${covered.noticedIds.size} message(s) of this banner were announced by a wake notice drawnNoticed=${covered.drawnNoticed} fresh=$freshCount (groupId=${ConversationRef.of(groupId)})")
                }
                if (otherKeys.isNotEmpty()) {
                    Log.d(TAG, "showMessageNotification: the banner stands for ${otherKeys.size + 1} message(s), $freshCount earlier one(s) not announced yet (groupId=${ConversationRef.of(groupId)})")
                }
                if (alertedKey != null && !alreadyPosted && replaces == 0L && freshCount == 0 && unannouncedOf(listOf(alertedKey)).isEmpty()) {
                    Log.d(TAG, "showMessageNotification: already announced -> nothing posted (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt serverAt=$serverAt placeholder=${!showsMessage})")
                    ended = PushShowOutcome.Outcome.SUPPRESSED_ALREADY_ALERTED
                    return 0L
                }

                // A LINE ALREADY IN THE SHADE THAT THIS TRIGGER TEACHES NOTHING IS NOT RE-POSTED
                // (owner's Pixel log, 1.8.3, 2026-12-01). The app's cold-start drain asked for three
                // messages its pushes had drawn 10 to 27 minutes earlier; each was recognised here
                // (no `posted` line in the in-app log), and each was still handed to `notify` as an
                // update - which re-dates the notification to now and lifts it to the top of the
                // shade: the evening's notices, "posted again". An update in place has a purpose only
                // when the line learned an instant or a sender above; otherwise the shade already
                // shows exactly this, and the post is left to the trigger that made it.
                // AND ONLY ON THE CHANNEL IT IS ON: a mention whose line sits on the plain channel
                // still has its channel switch to make, below.
                if (alreadyPosted && !learned && replaces == 0L && freshCount == 0 && held?.channelId == ReactionBanner.postChannel(reaction, held?.channelId, channel)) {
                    Log.d(TAG, "showMessageNotification: already in the shade, nothing new to draw -> not re-posted (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt)")
                    ended = PushShowOutcome.Outcome.ALREADY_IN_SHADE
                    endedDetail = "unchanged"
                    return stamp
                }

                // Channel switch (WP-XP-5): a posted notification cannot move channels in place, so when
                // a mention upgrades (or a plain message downgrades) this conversation's channel, cancel
                // the old post first - the rebuilt MessagingStyle above already carries its history.
                // The cancel itself runs WITH the post, below: a post refused as already read must not
                // have taken the previous banner down first.
                // NEVER ON A BANNER THE PLATFORM HOLDS (round-13 review): after an inline answer
                // Android 15+ drops the switch's cancel and re-enqueues the old record behind this
                // post - the new line (a mention) would vanish. So a held banner is posted on ITS
                // channel - the post ends the hold - and the switch is left to the next post.
                val heldByReply = held != null && holdsDirectReply(manager, notifId)
                // A reaction keeps the channel its banner is on (a mention stays a mention).
                val postChannel = if (heldByReply) held?.channelId ?: channel else ReactionBanner.postChannel(reaction, held?.channelId, channel)
                if (heldByReply && postChannel != channel) {
                    Log.d(TAG, "showMessageNotification: held after an inline answer -> posted on its channel, the switch left to the next post (groupId=${ConversationRef.of(groupId)})")
                }
                val switchesChannel = held != null && held.channelId != postChannel
                // The repost after that cancel is a NEW post, which `setOnlyAlertOnce` does not silence -
                // see [RepostAlert].
                // A REDRAW ALERTS NOTHING - unless the banner also stands for a message nobody announced
                // ([alsoAnnounces]), or a MENTION takes the place of the generic line a refused push left
                // on the plain channel: that line alerted on a channel Do Not Disturb may silence, and
                // the mention's own channel is the one let through (review of #4340, 2026-12-01).
                val mentionTakesPlace = standIn != null && channel == CHANNEL_MENTIONS && held?.channelId != CHANNEL_MENTIONS
                val repostMode = RepostAlert.of(
                    redraw = (alreadyPosted || replaces != 0L || covered.drawnNoticed) && freshCount == 0 && !mentionTakesPlace,
                    switchesChannel = switchesChannel,
                    hasExistingPost = held != null,
                )
                if (repostMode == RepostAlert.Mode.SILENT) {
                    Log.d(TAG, "showMessageNotification: a re-draw is a new post -> reposted silent (groupId=${ConversationRef.of(groupId)} channel=$channel existing=${held != null})")
                }
                // A CALL HOLDS THE SOUND ([CallSoundHold]): the message is shown, without its sound.
                val callHolds = callHoldsSound()
                if (callHolds && repostMode != RepostAlert.Mode.SILENT) {
                    Log.i(TAG, "showMessageNotification: a call holds the sound -> posted silent (groupId=${ConversationRef.of(groupId)} channel=$channel)")
                }
                val alertMode = ReactionBanner.alertOf(reaction, held != null, CallSoundHold.alert(repostMode, callHolds))

                // A REACTION BUILDS ON ITS BANNER'S OWN SHAPE: its title, group flag and shortcut are the
                // ones the messages gave it, so a reaction never re-draws the conversation as another kind.
                val heldPost = if (reaction) held?.posted as? android.app.Notification else null
                val heldStyle = heldPost?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }

                // NO SHORTCUT FOR A SALON. Dynamic shortcuts share one platform cap with the DMs and the
                // direct-share targets, and a busy salon posting one per message would evict them; the
                // share sheet offers conversations, not salons (`sharing.md`). A salon keeps its large
                // icon instead - the speaker's face or initials.
                var iconSource: ConversationShortcutIcon.Source = ConversationShortcutIcon.Source.LARGE_ICON
                val conversationShortcutId = if (heldPost != null) {
                    heldPost.shortcutId
                } else if (!groupId.startsWith("channel_") && (isGroup || namesEachSender)) {
                    val plan = ConversationShortcutIcon.plan(
                        isGroup = isGroup,
                        sender = largeIcon,
                        senderPerson = senderPerson,
                        groupPicture = { groupPictureFromCache(groupId) },
                        groupPlaceholder = {
                            Log.d(TAG, "showMessageNotification: no group picture cached -> initials of the title (groupId=${ConversationRef.of(groupId)})")
                            generateInitialsBitmap(groupTitle, notificationIconSizePx())
                        },
                    )
                    publishConversationShortcut(
                        this, groupId, if (isGroup) groupTitle else senderName, plan.icon, plan.person, tapIntent
                    )?.also { iconSource = plan.source }
                } else null

                // ONE NAME ON A DIRECT MESSAGE. On API 30+ SystemUI titles a shortcut-backed post with the
                // shortcut's label, so a DM in the group shape read its sender twice: in the header,
                // then above the line (owner, 2026-11-11). [ConversationShape] decides title and shape.
                val shape = ConversationShape.of(
                    isGroup = isGroup,
                    groupName = groupTitle,
                    namesEachSender = namesEachSender,
                    hasShortcut = conversationShortcutId != null,
                    sdkInt = android.os.Build.VERSION.SDK_INT,
                )
                if (heldStyle != null) {
                    heldStyle.conversationTitle?.let { style.conversationTitle = it }
                    style.isGroupConversation = heldStyle.isGroupConversation
                } else {
                    shape.title?.let { style.conversationTitle = it }
                    style.isGroupConversation = shape.groupConversation
                }
                Log.d(TAG, "showMessageNotification: shape groupConversation=${shape.groupConversation} titled=${shape.title != null} reaction=$reaction onHeldShape=${heldStyle != null} declaredGroup=$declaredGroup shortcut=${conversationShortcutId != null} (groupId=${ConversationRef.of(groupId)})")

                val notifBuilder = NotificationCompat.Builder(this, postChannel)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setStyle(style)
                    .setAutoCancel(true)
                    // Below API 26 there are no channels and this is the whole of the importance, so it
                    // has to say what the channel says.
                    .setPriority(NotificationCompat.PRIORITY_HIGH)
                    .setContentIntent(pendingIntent)
                    // ONE IDENTITY, NOT TWO. A conversation-shaped post (group shape: a group, or a DM
                    // naming each author) is drawn by the platform from its SHORTCUT: the shortcut's icon
                    // is the header circle, with the app's small icon as the corner badge. Without one the
                    // header circle was the app's bird while the sender's face sat beside the line, two
                    // round pictures one above the other (user, 2026-10-05). The large icon is therefore
                    // set only on a post with no shortcut (a reaction, a salon, or a refused shortcut).
                    .apply {
                        if (conversationShortcutId != null) {
                            setShortcutId(conversationShortcutId)
                        } else if (alreadyPosted) {
                            // NEVER A BORROWED FACE. This call's line was NOT added - the other trigger
                            // posted the same message first - so its icon describes nothing shown. The
                            // face is the one of the last line SOMEBODY ELSE wrote: the reader's own
                            // inline reply (the style's user, or a line with no Person) is never the
                            // conversation's face.
                            val shownFace = style.messages
                                .lastOrNull { it.person != null && it.person?.name != selfPerson.name }
                                ?.person?.icon?.toIcon(this@showMessageNotification)
                            if (shownFace != null) {
                                setLargeIcon(shownFace)
                            } else {
                                // No line by somebody else carries a face (an unnamed speaker's is drawn as
                                // initials into the icon, so this is a line with no icon): no large icon.
                                Log.d(TAG, "showMessageNotification: the shown line carries no face -> no large icon (groupId=${ConversationRef.of(groupId)})")
                            }
                        } else {
                            setLargeIcon(largeIcon)
                        }
                    }
                    // The second trigger for a message already in the shade re-posts the same content,
                    // so it must not sound or vibrate a second time - which is the whole of what the
                    // user saw as "the same notification twice".
                    // A SUPERSEDE IS THE SAME MESSAGE, SPELT PROPERLY. The reader was alerted when the
                    // generic line went up; buzzing again to correct its wording would be a second
                    // notification for one message, which is the defect, not the fix.
                    .setOnlyAlertOnce(alertMode != RepostAlert.Mode.ALERT)
                    // A re-draw that is a NEW post (after a channel-switch cancel, or after the reader
                    // swiped the old line away): `setSilent` - compat mutes the post itself, which
                    // `setOnlyAlertOnce` cannot do for a post that is not an update.
                    .setSilent(alertMode == RepostAlert.Mode.SILENT)

                // A BANNER OF REACTIONS ONLY DOES NOT JOIN THE MESSAGES BUNDLE. [refreshBadgeSummary] builds
                // that bundle's summary from the unread-CONVERSATION count, which a reaction is
                // deliberately not part of - so a lone reaction would be a grouped notification whose
                // summary has just been cancelled (taking it along). A banner that holds a message is
                // bundled, reactions or not.
                joinsBundle = ReactionBanner.carriesMessage(style.messages.map { it.extras.getBoolean(ReactionBanner.LINE_REACTION, false) })
                if (joinsBundle) notifBuilder.setGroup(GROUP_KEY_MESSAGES)

                // Quick actions (WP-XP-1): MLS-only (DM/group), never on a channel_ conversation - channels
                // are server-authoritative and do not go through the MLS outbox (see outbox.ts isChannelConversationId).
                // THE ACTIONS' INSTANTS ARE A MESSAGE'S, never a reaction's (the reactor's clock): a reaction
                // post names the newest MESSAGE line of the banner, 0 (say nothing) when it holds none.
                val messageLines = style.messages.filterNot { it.extras.getBoolean(ReactionBanner.LINE_REACTION, false) }
                val reactionSentAt = messageLines.maxOfOrNull { it.extras.getLong(LINE_SENT_AT, 0L) } ?: 0L
                val reactionServerAt = messageLines.maxOfOrNull { it.extras.getLong(LINE_SERVER_AT, 0L) } ?: 0L
                // A banner holding no message line (reactions only) offers neither action: nothing to answer or acknowledge.
                if (quickActions && joinsBundle && groupId.isNotEmpty() && !groupId.startsWith("channel_")) {
                    // NO SUGGESTED ANSWER TO A PLACEHOLDER: the chips would answer "Nouveau message",
                    // a sentence this device wrote ([PlaceholderReplies]). Reply and mark-read stay.
                    val replies = PlaceholderReplies.of(newestIsPlaceholder(style.messages))
                    notifBuilder.setAllowSystemGeneratedContextualActions(replies.systemContextualActions)
                    // A LINE REPLAYED AT ITS PLACE IS NOT THE NEWEST: the actions carry the newest line's
                    // instants, or "Marquer comme lu" would leave the lines below it unread.
                    val (actionSentAt, actionServerAt) = if (reaction) reactionSentAt to reactionServerAt else SupersededLines.actionInstants(
                        posted = sentAt to serverAt,
                        shown = style.messages.map {
                            (it.extras.getLong(LINE_SENT_AT, 0L)) to it.extras.getLong(LINE_SERVER_AT, 0L)
                        },
                        insertedInPlace = insertedInPlace,
                    )
                    notifBuilder.addAction(buildReplyAction(this, res, groupId, notifId, actionSentAt, actionServerAt, replies.generatedReplies))
                    notifBuilder.addAction(buildMarkReadAction(this, res, groupId, notifId, actionSentAt, actionServerAt))
                } else if (quickActions && joinsBundle && ChannelReadMark.offered(groupId, if (reaction) reactionSentAt else sentAt, showsMessage)) {
                    // A SALON offers "Mark as read" ONLY: its read state is a server row the receiver
                    // reaches with one PushSecret call. Reply stays off - the send is end-to-end
                    // encrypted under a Graine session the broadcast receiver cannot seal. And only on a
                    // banner that shows the message: the mark is the receipt the sender sees.
                    notifBuilder.addAction(buildMarkReadAction(this, res, groupId, notifId, if (reaction) reactionSentAt else sentAt, if (reaction) reactionServerAt else serverAt))
                }

                // A banner is built by [conversationBanner] (its swipe forgets the record).
                val notif = conversationBanner(this, notifBuilder, groupId, notifId)

                // EVERY SIDE EFFECT ON THE SHADE, AS ONE STEP: the channel switch's removal of the
                // previous banner, then the post. A message is decided against a read on another device
                // under the lock the dismissal takes ([ReadElsewhereMarks.postUnlessRead]): the read may
                // have landed since the early check above, and a refused post then touches nothing.
                val postToShade = {
                    if (switchesChannel) manager.cancel(notifId)
                    manager.notify(notifId, notif)
                }
                // A reaction has no mark to be weighed against (0, 0 is never covered).
                val readElsewhere = !READ_ELSEWHERE.postUnlessRead(
                    groupId, if (reaction) 0L else sentAt, if (reaction) 0L else serverAt,
                    ReadElsewhereMarks.Banner(notifId, postChannel, style.messages.toList(), notif),
                    postToShade,
                )
                if (readElsewhere) {
                    Log.d(TAG, "showMessageNotification: read on another device while building -> nothing posted (groupId=${ConversationRef.of(groupId)} sentAt=$sentAt serverAt=$serverAt)")
                    ended = PushShowOutcome.Outcome.SUPPRESSED_READ_ELSEWHERE
                    endedDetail = "at-post"
                    return 0L
                }
                Log.d(TAG, "showNotification: notifId=$notifId messages=${style.messages.size} group=$isGroup namesEachSender=$namesEachSender")
                ended = PushShowOutcome.posted(alreadyPosted, replaces != 0L, callHolds)
                endedShortcut = conversationShortcutId
                endedIcon = iconSource
                endedChannel = postChannel
                // [holdsDirectReply]'s answer for this post: the platform holds the banner after an inline answer.
                if (heldByReply) endedDetail = "heldByReply=true"
                if (covered.drawnNoticed && endedDetail == null) endedDetail = "announcedByWakeNotice=true"
                noticedIdsOfPost = covered.noticedIds
                stamp to (listOfNotNull(alertedKey) + otherKeys)
            } } finally {
                // Every return sets `ended`, so null means an exception escaped the section: it is
                // recorded too, as an ERROR (the caller logs the exception itself).
                recordShowOutcome(ended ?: PushShowOutcome.Outcome.THREW, groupId, endedChannel, manager, endedShortcut, endedDetail, endedIcon)
            }

            // WRITTEN AFTER THE POST, so a builder that threw on the way here leaves no record of an
            // announcement that never reached the shade - the record would then suppress the retry.
            // Outside the lock: its `commit()` (durable on purpose) must not hold up a read.
            onPosted()
            rememberAlerted(postedAlertedKeys)
            // THE NOTICES THIS POST ANSWERED ARE SPENT: recorded as announced messages just above.
            forgetWakeNotices(noticedIdsOfPost)

            // Rebuild the group summary and refresh the launcher badge count (WP-XP-2) now that this
            // conversation's notification is active. IT IS NAMED, not looked up: the post above has
            // not necessarily landed, and a count that missed it cancelled the summary - which took
            // this very notification with it. A banner of reactions only passes nothing: it is not in the bundle.
            refreshBadgeSummary(this, justPosted = if (joinsBundle) notifId else 0)

            // THE INSTANT THIS POST IS IDENTIFIED BY, which is the only handle a later correction
            // has on the line it must replace - see [supersedes].
            return postedStamp
        }

    }

    // ─── Key-based JNI variants (always used, PIN never stored in push_context.json) ───
    // The 32-byte device key (base64) from push_context.json replaces the PIN string
    // for all background MLS decryption. The PIN is never stored on the filesystem.

    /** Decrypts an MLS message using the pre-derived device key (base64). */
    // `senderId` is the push's own: Rust refuses the frame (`reason=sender-mismatch`) when it is not
    // the sender MLS verified, so a banner never names someone the app would refuse (WP-G2-1b).
    // `locale` is `PushContext.locale`, the app language: Rust words every sentence it composes
    // itself (a reaction, a photo, a call...) in it - WP-PUSH-I18N.
    external fun nativeDecryptMessageWithKey(
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String,
        senderId: String,
        ciphertext: ByteArray,
        locale: String
    ): String

    /** Key-based variant of [nativeGroupEpoch]. */
    external fun nativeGroupEpochWithKey(
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String
    ): Long

    /** Key-based variant of [nativeDecryptMessageWithCommits]. */
    external fun nativeDecryptMessageWithCommitsWithKey(
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String,
        senderId: String,
        commitsJson: String,
        ciphertext: ByteArray,
        locale: String
    ): String

    /**
     * Writes Graine session seeds into `graine_seeds.json`, the mirror [graineSeedHeld] asks about.
     *
     * `seedsJson` is the `seeds` array `nativeDecryptMessageWithKey` returns alongside
     * `reason=graine-key-material`: `[{channelId, sessionId, seedB64, createdAt}, ...]`. Returns
     * `{"stored": n, "leftToApp": m}` - a relayed seed for a salon this account has no mirrored
     * session of is LEFT TO THE APP, which checks it fully, and is not a seed lost - or null when
     * the payload could not be read at all or [cacheKeyB64] is empty: the mirror is sealed under
     * that key (Rust `native_cache`) and is never written in the clear.
     *
     * THE ONE FILE THIS PATH MAY WRITE. The background decrypt is read-only by construction - it
     * must never advance `mls.bin`, which the foreground owns - and this touches nothing else: the
     * mirror is a cache of key material the device is already entitled to, bounded per channel,
     * and rebuilt from the group's log whenever the app next runs.
     */
    external fun nativeStoreGraineSeeds(dataDir: String, cacheKeyB64: String, seedsJson: String): String?

    /**
     * Whether the sealed mirror under [dataDir] holds a session: 1 yes, 0 no, -1 unreadable. The
     * question every channel path asks; the seed itself never enters the JVM.
     */
    external fun nativeGraineSeedHeld(dataDir: String, cacheKeyB64: String, channelId: String, sessionId: String): Int

    /**
     * Claims the `ownDeviceAdded` keys (a JSON array) in the device-notice ledger under [dataDir],
     * the one the app's own claim uses, and returns the keys nobody announced before as a JSON
     * array - `mobile/device_notice.rs`.
     */
    external fun nativeClaimDeviceNotices(dataDir: String, keysJson: String): String

    /**
     * The title of a push for an UNNAMED group: its other members' first names, the app's rule, in
     * the one native copy both platforms call (`mobile/unnamed_group_label.rs`). [membersJson] is the
     * decrypt answer's `treeMembers` array; the names are read from `display_names.json` and
     * `conversation_nicknames.json` under [dataDir], and the group's own name first from the sealed
     * `group_names.json`, opened with [cacheKeyB64] (the install's native cache key; empty: not
     * read). [nameStatementJson] is the decrypt answer's `nameStatement` (empty: none) and [serverAtMs]
     * the push's server time: Rust teaches the sealed copy that name FIRST, by the app's own order
     * (`commands/group_names.rs`, `learn_group_name`), and answers `nameLesson`; [declaredKind] is the
     * kind the push DECLARED (1 group, 0 a DM - never learned, -1 nothing). Answers
     * `{"label": ...}` or `{"label": null, "reason": ...}` - see [groupTitle].
     */
    external fun nativeUnnamedGroupTitle(
        dataDir: String,
        userId: String,
        groupId: String,
        membersJson: String,
        locale: String,
        cacheKeyB64: String,
        nameStatementJson: String,
        serverAtMs: Long,
        declaredKind: Int
    ): String

    /**
     * The community and salon names this phone holds for a salon (`channel_names.json`, sealed,
     * written by the WebView), for a salon push that names its channel by id only (sealed community
     * state, E2c: `commands/channel_names.rs`). [cacheKeyB64] is the install's native cache key.
     * Answers `{"title","workspace","channel"}`, or `{"title": null, "reason": "<token>"}` when the
     * phone holds none - see [heldChannelNames].
     */
    external fun nativeChannelNames(
        dataDir: String,
        userId: String,
        channelId: String,
        cacheKeyB64: String
    ): String

    // Opens a community-channel push sealed under a Graine session (AES-256-GCM, not MLS) against
    // the seed mirror in `dataDir`, sealed under `cacheKeyB64`. Rust reads the session itself and
    // applies every rule the app applies to a row - the floor, and under a v2 session the author,
    // the signature and the AAD (channel-encryption section 21.5) - in the one implementation all
    // platforms share. `signatureB64` is empty when the push carried none. Returns the same JSON
    // shape as nativeDecryptMessage, or {"ok":false,"reason":...}.
    external fun nativeOpenGrainePush(
        dataDir: String,
        cacheKeyB64: String,
        channelId: String,
        sessionId: String,
        messageIndex: Int,
        senderId: String,
        nonceB64: String,
        ciphertextB64: String,
        signatureB64: String,
        locale: String
    ): String

    // Decrypts an end-to-end-encrypted media blob (AES-256-GCM) for a notification thumbnail
    // (WP-XP-3). keyB64/ivB64 are the base64 CEK (32B) + IV (12B) from the decrypted MediaMsg;
    // `ciphertext` is the downloaded ciphertext||tag. Returns the plaintext image bytes, or an EMPTY
    // array on any failure (caller then shows the text-only notification).
    external fun nativeDecryptMedia(
        keyB64: String,
        ivB64: String,
        ciphertext: ByteArray
    ): ByteArray

    /**
     * Builds an MLS Welcome for [keyPackageB64] in group [groupId] and writes mls.bin with the Add
     * STAGED, its submission recorded beside it - settled by [nativeSettleBackgroundWelcome] on a
     * definitive answer, or by the foreground's next load otherwise.
     * [requester] (`userId:deviceId`) is the device the request was made for: a package whose
     * credential names another device, or that device under an unpinned key, is refused
     * (`identity-mismatch`, `signature-key-changed`) and nothing is staged.
     * Returns JSON: {"ok":true,"welcome","ratchetTree","commit","baseEpoch"} or
     * {"ok":false,"reason":"<token>"} (`mobile/background.rs`, `prepare_welcome_background_with_key`).
     */
    external fun nativePrepareWelcomeBackground(
        filesDir: String,
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String,
        requester: String,
        keyPackageB64: String,
        commitsJson: String,
        queuedEpochsJson: String,
    ): String

    // --- A key group joined from a salon push (channel-encryption section 26) ------------------
    // The ledger, the crypto and the compare-and-swap install live in `mobile/key_group_join.rs`;
    // what each answer means is [KeyGroupPushJoin]; the orchestration is [joinKeyGroupFromPush].

    /**
     * Claims one attempt at [groupId] for [userId], the push's account: `granted`, `attempted:<state>`,
     * `full`, `not-the-accounts-slot` (the app's MLS state slot holds another account's state, so
     * nothing is written), or `error`. The ledger is sealed under [cacheKeyB64]; an empty key answers
     * `error` and nothing is written.
     */
    external fun nativeKeyGroupJoinClaim(filesDir: String, cacheKeyB64: String, userId: String, groupId: String): String

    /**
     * Settles an attempt: [state] is `joined` ([a] = scope kind, [b] = scope id), `refused`, `lost`
     * or `retryable` ([a] = the reason token). Sealed under [cacheKeyB64], as for the claim.
     * Answers a [NativePushAnswer] token: `ok` when the ledger was written, `declined:slot-moved` when
     * the slot is no longer that account's, else `failed:<cause>`.
     */
    external fun nativeKeyGroupJoinSettle(
        filesDir: String,
        cacheKeyB64: String,
        userId: String,
        groupId: String,
        state: String,
        a: String,
        b: String,
    ): String?

    /**
     * Checks the push against the base, builds the external commit and STAGES the post-join state
     * (nothing is installed). Returns JSON: `{"ok":true,"commit":"<b64>","nextBase":"<b64>"}` or
     * `{"ok":false,"reason":"<token>","terminal":<bool>}`.
     */
    external fun nativePrepareKeyGroupJoin(
        filesDir: String,
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String,
        groupInfoB64: String,
        baseEpoch: Long,
        seedFrameB64: String,
        senderId: String,
    ): String

    /**
     * Installs [userId]'s staged state, refused if `mls.bin` changed since it was read or the slot is
     * no longer that account's. Answers a [NativePushAnswer] token: anything but `ok` = lost, and the
     * cause says why.
     */
    external fun nativeFinishKeyGroupJoin(filesDir: String, userId: String): String?

    /** Deletes [userId]'s staged state of a commit the server did not accept - only from that account's slot. */
    external fun nativeAbandonKeyGroupJoin(filesDir: String, userId: String)

    /**
     * Settles the Add staged in [stateBytes] (the mls.bin just loaded) for [groupId] on a DEFINITIVE
     * answer: [accepted] merges it, otherwise it is cleared - [staleBase] and [serverEpoch] both >= 0
     * for an `epoch_mismatch` (recorded for the group), -1 otherwise; [refusedTarget]
     * (`userId:deviceId`) non-null for a refused target (recorded for that target alone). Written by
     * compare-and-swap over [stateBytes]. Returns {"ok":true,"settled"} or {"ok":false,"reason"}
     * (`mobile/background.rs`, `settle_background_welcome`).
     */
    external fun nativeSettleBackgroundWelcome(
        filesDir: String,
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String,
        commitB64: String,
        baseEpoch: Long,
        accepted: Boolean,
        staleBase: Long,
        serverEpoch: Long,
        refusedTarget: String?,
    ): String

    /**
     * Why a Welcome for [target] (`userId:deviceId`) in [groupId], built from [stateBytes], would be
     * refused again - `stale-epoch-known` or `target-refused-known` - or "" when not known.
     */
    external fun nativeWelcomeRequestKnownRefused(
        filesDir: String,
        stateBytes: ByteArray,
        groupId: String,
        target: String,
    ): String

    /**
     * [nativeWelcomeRequestKnownRefused], and then the tree's own verdict: `newcomer` when
     * [target]'s user holds no leaf in [groupId] as [stateBytes] hold it (recorded, so the next ask
     * from the same bytes is `newcomer-known`), or "" when the prepare must decide.
     */
    external fun nativeWelcomeRequestRefusedBeforeTheLock(
        filesDir: String,
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        groupId: String,
        target: String,
        reachedEpoch: Long,
    ): String

    /**
     * Applies a received MLS Welcome (RECEIVER side): joins the group and writes
     * {filesDir}/mls.bin. Lets a device join a new group while the app is closed, so the
     * 1st message of a conversation is decryptable by FCM without opening the app.
     * Returns the typed answer [fr.emse.canari.push.BackgroundJoinAnswer] reads: `joined`, or
     * `failed:<cause>:<prospect>`.
     */
    external fun nativeProcessWelcomeBackground(
        filesDir: String,
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        welcomeB64: String,
        ratchetTreeB64: String,
    ): String?

    /**
     * Encrypts a BATCH of pending outgoing messages (text/reply) against the live epoch, loading
     * {filesDir}/mls.bin once and persisting it once - see encryptQueuedMessages for why the drain
     * is a batch (WP-ANR-1).
     *
     * `entriesJson` is `[{"id":"..","groupId":"..","proto":"<b64>"}, ..]`, each `proto` being the
     * cleartext AppMessage proto built on the TS side at compose time. At most `maxAttempts` entries
     * are encrypted; an entry of a group holding an unsettled staged commit is answered `ok:false`
     * without taking one of them, and an entry past the cap gets no result. Returns JSON:
     * {"ok":true,"results":[{"id":..,"ok":true,"ciphertext":"<b64>"}|{"id":..,"ok":false,"error":..}]}
     * or {"ok":false,...} when the whole batch failed (state absent, save failed).
     */
    external fun nativeSendMessagesBackground(
        filesDir: String,
        stateBytes: ByteArray,
        keyB64: String,
        userId: String,
        deviceId: String,
        entriesJson: String,
        maxAttempts: Int,
    ): String

    /**
     * Builds a plaintext `AppMessage` text proto (base64) for a notification quick-reply, without
     * touching MLS state - see [CanariNotificationActionReceiver]. Returns "" on failure.
     */
    external fun nativeBuildTextMessageProto(messageId: String, sentAt: Long, content: String): String

    /**
     * Builds a plaintext `AppMessage` read-receipt (system) proto (base64) for the "mark as read"
     * quick action and for a quick reply, which means the same thing. `at` is the SENDER's
     * `sentAt` for the message the notification is about, never this device's clock: watermarks
     * merge by `max` across devices, so a fast clock would mark future messages read permanently
     * and unfixably. Returns "" only if the JVM could not allocate the string.
     */
    external fun nativeBuildReadWatermarkProto(at: Long, serverAt: Long): String

    /**
     * Builds the plaintext call hangup (base64) the native ring's Decline sends - the same
     * `CallMsg { hangup, end_reason }` the in-app Decline sends. [endReason] is the wire value of
     * `CallEndReason` ([CALL_END_REASON_DECLINED]). Returns "" on failure.
     */
    external fun nativeBuildCallHangupProto(
        messageId: String,
        sentAt: Long,
        callId: String,
        deviceId: String,
        endReason: Int,
    ): String

    /**
     * A refused push frame: the worker sweeps the pending DB (`background.rs` `cleanup_pending_db`).
     * It does NOT fetch, decrypt or re-post the frame - the app's drain reads it when it next opens.
     * One implementation for the two branches that owe it - a frame drawn as the fallback banner,
     * and a frame withheld by the conversation's `mentions` level. A frame the server could not be
     * reached for is held instead ([HeldFrameWorker]).
     */
    private fun enqueueRefusedFrameWorker() {
        val workRequest = OneTimeWorkRequestBuilder<MlsBackgroundWorker>()
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, WorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
            .build()
        enqueueWorkerIfHealthy(workRequest)
        // WHAT THE WORKER DOES, NOT WHAT IT DOES NOT: it sweeps the pending DB and never retries this
        // frame, so "Decryption failed -> ... enqueued" promised a recovery that does not exist.
        Log.w(TAG, "MLS refused the frame -> MlsBackgroundWorker enqueued to sweep the pending DB (it does not retry this frame; the app's drain reads it)")
    }

    /** Structured result of the MLS decryption, extracted from the JSON returned by Rust. */
    data class DecryptedMessage(
        val text: String,
        val messageId: String,
        val sentAt: Long,
        val type: String,                 // "text" | "reply" | "media" | "call_invite" | "call_control" | ...
        val replyTo: JSONObject?,
        // "image" | "video" | "audio" | "file" | "reel" | null. "reel" is a CanaReel sent in a
        // conversation (WP-RC-7): Rust words its line ("CanaReel") and never hands over its key, so
        // `fetchAndDecryptMedia` has nothing to fetch - no thumbnail, ever.
        val mediaKind: String?,
        // Media reference + CEK (WP-XP-3), populated only for `type == "media"`. Used to download and
        // AES-256-GCM-decrypt the blob for a notification thumbnail. Empty for non-media messages.
        val mediaId: String? = null,
        val mediaKey: String? = null,     // base64 32-byte CEK
        val mediaIv: String? = null,      // base64 12-byte GCM IV
        val mimeType: String? = null,
        // Call signaling (WP-XP-5), populated only for `type == "call_invite" | "call_control"`.
        val callId: String? = null,
        val callEnded: Boolean = false,
        val hasVideo: Boolean = false,
        // Every user id the WHOLE plaintext mentions, read before `text` is cut to its preview, so a
        // mention past character 200 still counts (`NotificationLevelGate`).
        val mentionedUserIds: Set<String> = emptySet(),
        // The people in the group's current tree after the push catch-up, as Rust read them after its
        // commit catch-up (`treeMembers`, a JSON array of user ids) - what an UNNAMED group's banner
        // is titled by ([groupTitle]). Null when the answer carried none, with the reason Rust
        // gave in [treeMembersError] when it could not read the tree.
        val treeMembersJson: String? = null,
        val treeMembersError: String? = null,
        // The name statement the plaintext carried (`groupRenamed` or `groupNamed`), as Rust read it
        // (`proto_fields::name_statement_of`), or null: the push teaches the names copy ([groupTitle]).
        val nameStatementJson: String? = null,
        // A REACTION (`type == "reaction"`), as Rust read it from the frame (`proto_fields.rs`): drawn through
        // the reaction path, never as a message. `reactionAt` is the reactor's own instant, the stamp the
        // WebView trigger uses too; `reactionTargetAuthor` is the author the reactor claims (empty from a
        // reactor predating the field).
        val reactionEmoji: String = "",
        val reactionAt: Long = 0L,
        val reactionTargetAuthor: String = "",
    )

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        Log.i(TAG, "onNewToken: new FCM token received")
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit().putString(KEY_FCM_TOKEN, token).apply()
        try {
            val dataDir = MlsContextLoader.tauriDataDir(this).also { it.mkdirs() }
            File(dataDir, "fcm_token.txt").writeText(token)
        } catch (e: Exception) {
            Log.w(TAG, "onNewToken: unable to write fcm_token.txt: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
        // FCM2: push the new token to the backend WITHOUT waiting for the next foreground open.
        // A token rotated while the app is killed would stay stale server-side (push to a dead
        // token) until reopen. Best-effort via PushSecret; if the context/secret is missing (device
        // not enrolled yet), the foreground will register the token at the next startup.
        runWithWakeLock("fcm_token_refresh", 15_000L) {
            // The context first: after a sign-out there is none (the deletion that minted this
            // token is the sign-out's), and the secret's absence is then expected, not a fault.
            val ctx = MlsContextLoader.loadPushContext(this)
            val secret = ctx?.let { retrievePushSecret(this) }
            if (ctx == null || secret == null) {
                Log.d(TAG, "onNewToken: context/secret absent -> backend refresh deferred to foreground")
                return@runWithWakeLock
            }
            refreshTokenOnBackend(ctx, secret, token)
        }
    }

    override fun onMessageReceived(remoteMessage: RemoteMessage) {
        super.onMessageReceived(remoteMessage)
        val data = remoteMessage.data
        val pushGroupId = data["groupId"]
        Log.d(TAG, "onMessageReceived: type=${data["type"]} action=${data["action"]} groupId=${ConversationRef.of(pushGroupId)} queuedMessageId=${data["queuedMessageId"]} hasInlineProto=${!data["proto"].isNullOrEmpty()}")

        // HELD WAKES GO FIRST. A push reaching the device is an EVENT that says the network may be
        // back; the wakes held for it arrived BEFORE this push, so each is re-arrived here - its
        // ticket taken ahead of this push's own - and keeps its place in front of it (a held Welcome
        // still joins before the salon push sealed on it). No timer drives this.
        if (!MainActivity.isInForeground) {
            try {
                if (HeldFrameWorker.holdsWakes(this)) rearriveHeldWakes("push")
            } catch (e: Throwable) {
                Log.e(TAG, "[PUSH_WAKE] the held wakes could not be re-arrived: ${throwableSite(e)}")
            }
        }

        // A CONTENT-FREE WAKE-UP PUSH (`push_mode = wake`): Google carried only an opaque id. The
        // frame is fetched from our server and then goes through EXACTLY the path below - one
        // dispatcher, never a second handler that could drift from it.
        if (data["type"] == WakeAnswer.WAKE_TYPE) {
            onWakePush(data)
            return
        }
        dispatchPush(data)
    }

    /**
     * Everything a push's data map can ask of this service, whether it arrived in the push itself
     * or was fetched for a wake-up push ([onWakePush]). The map is the same in both cases - the
     * server builds both from one description (`describeQueuedFrame`).
     *
     * For a wake-up push it runs under [WAKE_ORDER]'s monitor ([onWakeFetched]): it must stay quick
     * and must never wait - its MLS work goes to the lane, as it does from FCM's own thread.
     */
    private fun dispatchPush(data: Map<String, String>) {
        val liveWake = data[HeldFrames.LIVE_WAKE_KEY]
        if (liveWake == null) {
            routePush(data, toLane = null)
            return
        }
        // A LIVE WAKE'S CLAIM IS GIVEN BACK WHEREVER ITS FRAME STOPS BEFORE THE LANE (a guard: the
        // app in front, a signed-out device): only the lane's run records or releases it after that.
        val toLane = AtomicBoolean(false)
        try {
            routePush(data, toLane)
        } finally {
            if (!toLane.get()) giveBackLiveWake(liveWake, "stopped before the lane")
        }
    }

    /**
     * [dispatchPush]'s routing. [toLane] is set when an MLS frame is handed to the lane, where
     * [handleMlsFrame] ends a live wake's claim.
     */
    private fun routePush(data: Map<String, String>, toLane: AtomicBoolean?) {
        val msgType = data["type"]

        // A REACTION RIDES ON `social` WITHOUT BEING ONE. Its wire type stays `social` on purpose:
        // minClientVersion is 0.13.0 and the store rollout has not reached devices, so an unknown
        // `type` would fall through this whole chain into the MLS decrypt ladder on every phone that
        // predates this change - noise, for a push carrying no ciphertext. The discriminator is a
        // separate field, and everything below asks THIS rather than msgType.
        // See notify-reaction in chat-delivery-service, and docs/wiki/legacy-compatibility.md.
        val isReaction = msgType == "social" && data["reaction"] == "true"

        // Ring-end (WP-XP-5), handled BEFORE the foreground guard: a stale ringing notification
        // must be cleared even when the app is foreground (the user may have opened the app by
        // hand while the ring notification was still up).
        if (msgType == "call_ring_end") {
            Log.d(TAG, "call_ring_end: call=${data["callId"]} reason=${data["reason"]}")
            cancelIncomingCallNotification(this, data["callId"] ?: "")
            return
        }

        // A SIGNED-OUT DEVICE SHOWS NOTHING. No account owns this install's pushes until the next
        // registration is answered (`push_registration.rs`); a push still reaching it was sent
        // before the server ended the session's registration and FCM forgot the deleted token,
        // and showing it would show the account that left.
        if (PushRegistrationEnd.isSignedOut(this)) {
            Log.w(TAG, "onMessageReceived: dropped type=$msgType - this device is signed out, no account owns its pushes")
            return
        }

        // --- Foreground guard: a single MLS engine writes mls.bin at a time --------------
        // When the app is in the foreground, the Tauri MLS engine (WebView/Rust, in-memory state)
        // already handles everything via WebSocket and persists mls.bin. Letting the background JNI
        // path (FCM/Worker) process in parallel would clobber mls.bin: these are TWO distinct engines
        // sharing the same file with no common lock (MlsStateLock only covers FCM<->Worker).
        // Observed result: lost KeyPackages (n_secrets drops back to 1), epoch gaps, UseAfterEviction.
        // So we let the foreground handle it; the background only acts when the app is closed/backgrounded.
        // Pure notifications (social/form_reminder) do not touch mls.bin -> not concerned.
        //
        // A REACTION IS EXCLUDED FROM THAT EXEMPTION, deliberately. It touches no mls.bin either, so
        // the reason above does not cover it - but it is drawn INTO the conversation's own
        // notification, and posting one over a conversation you are reading is noise: the bubble on
        // screen already carries the reaction, delivered by the WebSocket. It is therefore suppressed
        // exactly like a message, which is what `showNotification` would do on its own anyway.
        //
        // A CALL RING TOUCHES NO mls.bin EITHER, and whether it shows in front is not this guard's
        // question but `showIncomingCallNotification`'s: the page rings a call only while it holds
        // the gateway socket, which a page at the PIN gate does not (`foregroundPageRings`).
        //
        // A SALON READ ELSEWHERE (`channel_read`) IS A PURE CANCELLATION and acts in front too: a
        // phone showing another conversation holds a banner for that salon. The list is ONE pure
        // function, [ForegroundGuard], pinned on the JVM.
        if (MainActivity.isInForeground && !ForegroundGuard.actsInForeground(msgType, isReaction)) {
            Log.d(TAG, "App in foreground -> MLS handled by the foreground (WS), skip background processing")
            if (PushShowOutcome.guardedAnnouncement(msgType, isReaction, data["silent"] == "true", data["isWelcome"] == "true")) {
                val conversation = data["groupId"] ?: data["channelId"]?.let { "channel_$it" }
                recordShowOutcome(PushShowOutcome.Outcome.SUPPRESSED_FOREGROUND_GUARD, conversation, null, detail = "type=$msgType reaction=$isReaction")
            }
            return
        }

        // Incoming-call ring (WP-XP-5): cleartext fan-out from POST /api/calls/ring. No MLS
        // involved - instant CallStyle ring, no Argon2/decrypt latency. An app in front whose page
        // holds the socket rings in-app; `showIncomingCallNotification` stands back for it.
        if (msgType == "call_ring") {
            val groupId = data["groupId"] ?: ""
            val callId = data["callId"] ?: ""
            // Ids only: the caller is named from this phone's own copy (decision 6).
            val callerId = data["callerId"] ?: ""
            if (groupId.isEmpty() || callId.isEmpty()) {
                Log.e(TAG, "call_ring: missing groupId/callId -> abort")
                return
            }
            showIncomingCallNotification(this, groupId, callId, callerId, data["hasVideo"] == "true")
            return
        }
        // Pending welcome request: an offline peer needs to be added to a group.
        // We handle it directly in the background (JNI + HTTP PushSecret) without opening the WebView.
        if (msgType == "welcome_request_pending") {
            val groupId       = data["groupId"] ?: ""
            val requesterUser = data["requesterUserId"] ?: ""
            val requesterDev  = data["requesterDeviceId"] ?: ""
            Log.d(TAG, "welcome_request_pending -> groupId=$groupId requester=$requesterUser:$requesterDev - full background processing")
            if (groupId.isEmpty() || requesterUser.isEmpty() || requesterDev.isEmpty()) {
                Log.e(TAG, "welcome_request_pending: missing fields -> abort")
                return
            }
            // The envelope id rides with the map ([WakeAnswer.carriesEnvelopeId]): the run's own end settles
            // or keeps that wake ([AdmissionHold]). Null for a full push, which has no replay to keep.
            val envelopeId = data[HeldFrames.ENVELOPE_KEY]
            val askOrder = data[AdmissionHold.ASK_ORDER_KEY]?.toLongOrNull() ?: 0L
            // THE HERD GUARD: a copy a run already holds on the lane is not queued again. Every push
            // starts a pass that finds the held copies still held; without the claim each would queue
            // another run of each. Released in the run's own `finally`.
            if (envelopeId != null && !ADMISSIONS_IN_FLIGHT.claim(envelopeId)) {
                Log.d(TAG, "welcome_request_pending: envelope=${envelopeId.take(8)} already on the lane in this process -> not queued again") // log-safe: the first 8 characters of an opaque envelope id
                return
            }
            // `onRefused`: the lane's executor rejected the task, so the run never starts and its `finally`
            // never releases - the claim is given back there, through the same release as a run's end.
            runSerializedWithWakeLock("welcome_bg", 90_000L, onRefused = { if (envelopeId != null) releaseAdmission(envelopeId) }) {
                try {
                    processWelcomeRequestBackground(groupId, requesterUser, requesterDev, envelopeId, askOrder)
                } finally {
                    if (envelopeId != null) releaseAdmission(envelopeId)
                }
            }
            return
        }

        // MLS Welcome package received: we JOIN the group in the background (JNI) so that the
        // 1st message of a conversation started while the app was closed is decryptable by FCM,
        // without waiting for the app to open. The ratchet tree is never in the FCM payload ->
        // it is fetched via fetch-proto.
        if (data["isWelcome"] == "true") {
            val groupId = data["groupId"] ?: ""
            val queuedMessageId = data["queuedMessageId"]
            val inlineProto = data["proto"]?.takeIf { it.isNotEmpty() }
            Log.d(TAG, "isWelcome=true -> groupId=$groupId qId=$queuedMessageId - background join")
            if (groupId.isEmpty()) {
                Log.e(TAG, "isWelcome: missing groupId -> abort")
                return
            }
            runSerializedWithWakeLock(
                "welcome_join", 90_000L,
                onLane = { WELCOMES_ON_LANE.merge(groupId, 1, Int::plus) },
            ) {
                try {
                    processReceivedWelcomeBackground(groupId, queuedMessageId, inlineProto)
                } finally {
                    WELCOMES_ON_LANE.computeIfPresent(groupId) { _, n -> (n - 1).takeIf { it > 0 } }
                }
            }
            return
        }

        // A reaction to one of MY messages. It arrives typed `social` for the reason given at the
        // top, and leaves through the MESSAGE path, which is where everything it needs already is.
        if (isReaction) {
            // A reaction is ledgered like the rest of `social` ([WakeAnswer.ledgered]): a redelivered
            // envelope would otherwise draw it twice. The claim is taken INSIDE the thread, so a thread
            // that never starts leaves none; recorded when the draw ended, given back when it threw.
            runWithWakeLock("fcm_reaction") {
                if (!claimEnvelopeDraw(data)) return@runWithWakeLock
                var ended = false
                try {
                    handleReactionNotification(data)
                    ended = true
                } finally {
                    settleEnvelopeDraw(data, ended)
                }
            }
            return
        }

        // Social notifications and form reminders: no MLS decryption
        if (msgType == "social" || msgType == "form_reminder") {
            // A CAMPUS TREND FOR A POST THIS DEVICE ALREADY DISPLAYED SHOWS NOTHING (owner,
            // 2026-11-24): classified on the `contentKey`, never the wording. NEVER SILENT: the
            // withholding is a RECORDED info line (the exported log keeps it), with no post id.
            if (isSeenTrend(this, data)) return
            val composed = composeServerNotification(data)
            // No server wording to fall back on (floor 1.12.4, docs/wiki/legacy-compatibility.md): the
            // server sends the neutral title and an empty body, so a payload that composed nothing
            // (logged by composeServerNotification) shows the app name alone.
            val title    = composed?.first  ?: getString(R.string.app_name)
            val body     = composed?.second ?: ""
            // explicit deepLink (message reactions) > deepLink built from postId/formId
            val postId   = data["postId"] ?: ""
            val formId   = data["formId"] ?: ""
            val deepLink = when {
                data["deepLink"]?.isNotEmpty() == true -> data["deepLink"]!!
                postId.isNotEmpty()                    -> "fr.emse.canari://post/$postId"
                formId.isNotEmpty()                    -> "fr.emse.canari://form/$formId"
                else                                   -> "fr.emse.canari://posts"
            }
            // The sound is the CHANNEL's: a comment (the push carries its `commentId`) and a form
            // reminder have a house sound, everything else social stays silent (owner, 2026-12-09).
            val channel = socialChannelFor(msgType, data["commentId"], data["contentKey"])
            // ONE LIVE NOTIFICATION PER POST (owner, 2026-11-14): the comments and reactions on MY
            // post carry the server's `collapseId`, so each one REPLACES the post's notification
            // (the stable-id mechanism of a conversation), and `quiet` - the post still has an unread
            // bell row, the server decided - updates it without sound or heads-up. The server's
            // unread state is the one decider; the shade's is not asked.
            val collapseId = data["collapseId"].orEmpty()
            val stableId = if (collapseId.isNotEmpty()) getStableNotifId(this, collapsedNotifKey(collapseId)) else null
            val quiet = collapseId.isNotEmpty() && data["quiet"] == "true"
            Log.d(TAG, "showSimpleNotification: type=$msgType channel=$channel titleChars=${title.length} deepLink=$deepLink collapsed=${stableId != null} quiet=$quiet")
            // A THREAD, because this branch now fetches a picture. Everything above is a map lookup
            // and stays here; [socialLargeIcon] may touch the disk cache, the Keystore and the
            // network, and `onMessageReceived` must return promptly or Android stops delivering to
            // this process. The WakeLock is what [handleReactionNotification] already takes for the
            // same reason, one line below.
            // A copy of an ENVELOPE already drawn is not drawn again; the id is recorded once the banner is posted.
            runWithWakeLock("fcm_social") {
                // The claim is taken INSIDE the thread: one that never starts leaves none.
                if (!claimEnvelopeDraw(data)) return@runWithWakeLock
                var ended = false
                try {
                    if (!androidx.core.app.NotificationManagerCompat.from(this).areNotificationsEnabled()) {
                        // A FINAL decision: the OS drops every post of this app, a redelivery could not change it.
                        Log.w(TAG, "showSimpleNotification: notifications are off for this app -> nothing posted type=$msgType")
                    } else {
                        showSimpleNotification(title, body, deepLink, channel, socialLargeIcon(data), stableId, quiet)
                    }
                    ended = true
                } finally {
                    // A throw above is NOT a decision: the claim is given back and a redelivery draws.
                    settleEnvelopeDraw(data, ended)
                }
            }
            return
        }

        // Community (channel) encrypted message: AES-256-GCM under a Graine message key, derived
        // from the seed mirrored in graine_seeds.json - or opened from the seed frame the message
        // carries (channel-encryption section 19), which IS an MLS decrypt.
        //
        // ON THE MLS LANE, BECAUSE THE SEED PUSH IS THERE. Both pushes consume the same key
        // material: the seed push absorbs it, this one either finds it or opens the frame. On two
        // lanes they overlapped - this one missed the mirror while the other was mid-Argon2 under
        // the state lock, and a frame decrypt waiting 5 s on a lock held for ~10 s gave up and fell
        // back to the hold and the redraw section 19 exists to remove. Serialised, FCM's own
        // delivery order decides: seed first and this reads the mirror, message first and this
        // opens the frame. Both draw the plaintext the first time, and neither waits on a lock.
        if (msgType == "channel") {
            val salonId = data["channelId"]?.let { "channel_$it" }
            Log.d(TAG, "type=channel → groupId=${ConversationRef.of(salonId)} - background channel notification")
            runSerializedWithWakeLock("fcm_channel") {
                // The claim is taken INSIDE the lane task: a task that never starts leaves none, and the
                // lane is serial, so two copies never claim at once in this process.
                if (!claimEnvelopeDraw(data)) return@runSerializedWithWakeLock
                var end = ChannelEnd.NOT_ENDED
                try {
                    end = handleChannelMessage(data)
                } finally {
                    settleChannelEnd(data, end)
                }
            }
            return
        }

        // Channel read on another of my devices: clear this device's notification for that channel
        // (cross-device read-state sync, channel counterpart of the MLS silent-receipt path below).
        // Reached in the foreground too since 2026-11-20 ([ForegroundGuard]): the app in front may
        // be showing another conversation while this salon's banner sits in the shade. No
        // decryption, no state - pure notification cancellation, on [WS_NOTIF_LANE] behind any
        // WebSocket post already queued for the salon. SINCE 2026-12-06 IT MAY CARRY A MARK (`readAt`,
        // [ChannelReadFrame]): a read is then recorded, so a post still being built when the frame lands
        // is refused (a salon message read on arrival: the frame beat the banner by ~35 ms and the
        // banner stayed), and a banner holding a newer line keeps it. Without one it is a plain
        // withdrawal, as before.
        if (msgType == "channel_read") {
            val channelId = data["channelId"] ?: ""
            if (channelId.isNotEmpty()) {
                val salonId = "channel_$channelId"
                val read = ChannelReadFrame.readOf(data)
                Log.d(TAG, "type=channel_read → clearing notification for channel=${ConversationRef.of(salonId)} readAt=${read?.at ?: "none"}")
                val context = applicationContext
                WS_NOTIF_LANE.execute {
                    try {
                        ChannelReadFrame.dispatch(data) { conversationId, frameRead ->
                            cancelConversationNotification(context, conversationId, frameRead)
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "channel_read: cancel failed for ${ConversationRef.of(salonId)}: ${throwableSite(e)}")
                    }
                }
            }
            return
        }

        // Background MLS sync: decrypts and updates the state without a visible notification
        if (data["action"] == "process_queue") {
            Log.d(TAG, "action=process_queue → enqueue MlsBackgroundWorker")
            val workRequest = OneTimeWorkRequestBuilder<MlsBackgroundWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(
                    BackoffPolicy.EXPONENTIAL,
                    WorkRequest.MIN_BACKOFF_MILLIS,
                    TimeUnit.MILLISECONDS
                )
                .build()
            enqueueWorkerIfHealthy(workRequest)
            if (!data.containsKey("groupId")) {
                Log.d(TAG, "process_queue without groupId -> silent sync, no notification")
                return
            }
        }

        // Encrypted MLS message: decrypted on the serialized MLS lane (max 60s per push).
        // Non-blocking for FCM: onMessageReceived returns immediately.
        val silent = data["silent"] == "true"
        // COUNTED FROM RECEIPT, NOT FROM WHEN THE LANE RUNS IT: a burst queues behind the lane, and
        // the WebView's real post can land while a refused push is still waiting its turn
        // ([GenericBannerLedger]).
        val bannerGroup = data["groupId"]?.takeIf { !silent && it.isNotEmpty() }
        bannerGroup?.let { GENERIC_BANNERS.pushQueued(it) }
        toLane?.set(true)
        runSerializedWithWakeLock("fcm_decrypt") {
            try {
                handleMlsFrame(data, silent)
            } finally {
                bannerGroup?.let { GENERIC_BANNERS.pushFinished(it) }
            }
        }
    }

    /**
     * One encrypted MLS push frame, on [MLS_PUSH_LANE]: decrypt, recover, then notify or absorb.
     *
     * A FUNCTION RATHER THAN THE LAMBDA IT WAS, so a frame can be queued again behind a Welcome
     * for its group - see [WELCOMES_ON_LANE].
     */
    private fun handleMlsFrame(data: Map<String, String>, silent: Boolean) {
        val frame           = MlsFrameFields.of(data)
        val groupId         = frame.groupId
        // Whether this conversation is a Graine KEY-DISTRIBUTION group. Same three states as
        // `isGroup` ([MlsFrameFields]), same reason: an absent key says the server did not know,
        // which is not the same sentence as "no". See `PushMessageInput.isKeyDistribution`.
        val isKeyDistribution: Boolean? = data["isKeyDistribution"]?.let { it == "true" }
        val senderName      = frame.senderName
        val senderId        = frame.senderId
        val queuedMessageId = frame.queuedMessageId
        val inlineProto     = frame.inlineProto

        Log.d(TAG, "thread: groupId=${ConversationRef.of(groupId)} named=${senderName.isNotEmpty()} silent=$silent inlineProto=${inlineProto != null}")

        // CROSS-DEVICE DISMISSAL, BEFORE ANY DECRYPTION.
        //
        // A silent push whose senderId is my own userId means I just read (or sent in) this
        // conversation from ANOTHER device, so this device's notification for it must go. That
        // decision needs `groupId`, `senderId` and `silent` - three CLEARTEXT data fields - and
        // nothing from the plaintext. It used to sit after the decrypt ladder, behind
        // `if (decrypted == null && silent) return`, so the dismissal was silently conditional
        // on being able to decrypt the receipt: exactly the case where the app has been killed
        // and is behind. Measured on device 2026-08-06 (NOTIF-4): the receipt arrived at
        // 23:33:31 tagged `senderName=<owner> silent=true`, the decrypt gave up 16 s later
        // with "Silent push decryption failed -> returning silently", and the notification
        // stayed on screen. Doing it here also spares those 16 s.
        //
        // The decrypt still runs afterwards - it is what advances the MLS state - it just no
        // longer gates the dismissal.
        //
        // IT CANNOT ASK WHETHER A NEWER LINE STAYS UNREAD, unlike the WebView's trigger
        // ([readElsewhereFromWebSocket], which weighs the mark against every line of the shade):
        // the mark is in the ciphertext, which this deliberately does not wait for. A killed app's
        // banner is redrawn by the next message.
        if (silent && groupId.isNotEmpty() && senderId.isNotEmpty()) {
            val myUserId = MlsContextLoader.loadPushContext(this)?.userId
            if (senderId.equals(myUserId, ignoreCase = true)) {
                Log.d(TAG, "FCM silent from self -> cancelling notification for group=${ConversationRef.of(groupId)}")
                // A banner holding a reply this device has not sent yet stays: it is the only place
                // saying "not sent yet", and a read elsewhere says nothing about it.
                cancelConversationNotification(this, groupId, keepPendingReply = true)
            }
        }

        // ALMOST NOTHING A SILENT FRAME'S PLAINTEXT IS READ FOR, SO IT IS ALMOST NEVER READ.
        // The self-read dismissal above runs on the CLEARTEXT fields.
        //
        // CALLS DO NOT REOPEN THIS LANE, AND THE GUARD NO LONGER NAMES THEM (2026-10-18). It used
        // to skip a silent frame only while the calls switch was off, so the calls revival would have put a decrypt
        // (10.7 s of Argon2 on a Mi 9T, NOTIF-11) behind EVERY read receipt again, to find the
        // rare silent `call_invite` among them. A ring does not need it: every current caller
        // rings through the cleartext `call_ring` push FIRST (POST /api/calls/ring is awaited
        // before the MLS invite leaves, and a refused ring ends the call), and stops it with
        // `call_ring_end`. A decrypted MLS `call_invite` never rings (see below).
        //
        // THE EXCEPTION IS KEY MATERIAL, AND THE SERVER NAMES IT RATHER THAN THIS DECRYPTING
        // TO FIND OUT. A Graine seed arrives as a silent frame like any other; dropped, the
        // session it opens has no seed on this device and every one of its salon messages
        // shows the generic body until the app is next opened. Reading them all instead would
        // put an MLS load and the state lock behind every read receipt and every self-read
        // dismissal, for frames with nothing in them - roughly 3-5 s each, serialised on the
        // one push lane. So the discriminator travels from where it is KNOWN: a distribution
        // group's log carries seeds and nothing else, and `dm_groups` says which groups those
        // are. `isKeyDistribution` is that column, in cleartext.
        //
        // A `null` - an older server, or a group row it could not read - keeps the old
        // behaviour. That is not a fallback path: it is the third state saying "not told",
        // and the seed is still recovered when the app next runs.
        if (silent && isKeyDistribution != true) {
            if (silentSkipExplained.compareAndSet(false, true)) {
                Log.d(TAG, "FCM silent -> its plaintext has no consumer; not decrypting (said once per process)")
            }
            return
        }

        // A LIVE WAKE'S CLAIM ENDS HERE, whatever happens below ([DrawnWakes.afterLiveFrame]):
        // recorded only once the message was POSTED, carried along when the frame is re-queued, and
        // given back otherwise - a throw, a message yielded to the app in front or read meanwhile.
        var posted = false
        var requeued = false
        try {
            var outcome = tryDecrypt(queuedMessageId, groupId, inlineProto, senderId)

            // ITS WELCOME IS BEHIND IT ON THIS LANE, SO IT GOES BEHIND ITS WELCOME. Nothing about this
            // frame is wrong: the group it belongs to is joined by a task already queued, and on one
            // thread no amount of waiting HERE lets that task run. Queued again, it runs after the
            // join - no retry, no clock, and no fallback banner for a message about to be readable.
            if (outcome is PushDecrypt.Refused && (WELCOMES_ON_LANE[groupId] ?: 0) > 0) {
                Log.d(TAG, "tryDecrypt refused group=${ConversationRef.of(groupId)}: its Welcome is queued behind this frame -> re-queued after it")
                requeued = true
                runSerializedWithWakeLock("fcm_decrypt", requeueOfThisFrame = true) { handleMlsFrame(data, silent) }
                return
            }

            outcome = recoverRefused(outcome, frame)

            val shown = presentLive(data, silent, outcome, queuedMessageId, groupId)
            posted = shown.stamp != 0L
            // A RETRY IS THE FRAME TRAVELLING: its live-wake claim goes with it to the replay, whose
            // own onLiveWakePresented records it. Releasing it here would let a held wake copy race the replay.
            requeued = shown.heldForReplay
        } finally {
            endLiveWakeClaim(data, posted, requeued)
        }
    }

    /**
     * THE FIRST LIVE POST, WITH THE RETRY THE REPLAY ALREADY HAS (owner, 2026-12-28). A decrypted message
     * whose notification the system server refused keeps its line IN MEMORY ([postRetention], never on
     * disk) and its frame's CLEARTEXT fields are held for the replay job, which posts again from memory
     * (no new timer, no second decrypt; [replayDecryptOnLane]). The decision is [PostRetry.attempt]; this
     * is the thin wiring around it, which does not run on the JVM. Only a decrypted message is kept: any
     * other outcome posts as before.
     */
    private fun presentLive(
        data: Map<String, String>,
        silent: Boolean,
        outcome: PushDecrypt,
        queuedMessageId: String?,
        groupId: String,
    ): LiveShown {
        if (outcome !is PushDecrypt.Message || silent || queuedMessageId.isNullOrEmpty()) {
            return LiveShown(presentFrame(data, silent, outcome), heldForReplay = false)
        }
        val note: (PostRetry.Level, String) -> Unit = { level, what ->
            val line = "presentLive: group=${ConversationRef.of(groupId)} $what"
            when (level) {
                PostRetry.Level.DEBUG -> Log.d(TAG, line)
                PostRetry.Level.WARN -> Log.w(TAG, line)
                PostRetry.Level.ERROR -> Log.e(TAG, line)
            }
        }
        val result = PostRetry.attempt(
            key = queuedMessageId, line = outcome, retention = postRetention,
            isFault = { isSystemServerFault(it) },
            post = { guardedPost { made -> presentFrame(data, silent, it, postMade = made) } },
            note = note,
        )
        return when (result) {
            is PostRetry.Outcome.Posted -> LiveShown(result.stamp, heldForReplay = false)
            is PostRetry.Outcome.Retry -> {
                // No generic line was drawn: an empty stamp set, and `HeldFrames.before(retained = true)`
                // keeps the replay from reading that as "gone". A frame not held is released at once.
                val held = PostRetry.holdOrRelease(
                    queuedMessageId, postRetention,
                    hold = { HeldFrameWorker.hold(this, HeldFrame(groupId, queuedMessageId, emptySet(), data)) },
                    note = note,
                )
                LiveShown(0L, heldForReplay = held)
            }
            is PostRetry.Outcome.GiveUp -> throw result.error
        }
    }

    /**
     * Runs one post attempt; a throw AFTER the banner reached the shade (the `postMade` flag the
     * post sets) leaves as [PostRetry.PostMade], so the retry decision never draws a second line.
     */
    private fun guardedPost(post: (java.util.concurrent.atomic.AtomicBoolean) -> Long): Long {
        val made = java.util.concurrent.atomic.AtomicBoolean(false)
        return try {
            post(made)
        } catch (e: RuntimeException) {
            if (made.get()) throw PostRetry.PostMade(e) else throw e
        }
    }

    /** [presentLive]'s answer: the instant posted (0 for none) and whether the frame travels to the replay. */
    private data class LiveShown(val stamp: Long, val heldForReplay: Boolean)

    /** Ends a live wake's claim as [DrawnWakes.afterLiveFrame] decides; nothing for any other frame. */
    private fun endLiveWakeClaim(data: Map<String, String>, posted: Boolean, requeued: Boolean) {
        val queuedMessageId = data[HeldFrames.LIVE_WAKE_KEY] ?: return
        when (DrawnWakes.afterLiveFrame(posted, requeued)) {
            DrawnWakes.LiveEnd.RECORD -> onLiveWakePresented(data)
            DrawnWakes.LiveEnd.TRAVELS -> Unit
            DrawnWakes.LiveEnd.RELEASE -> giveBackLiveWake(queuedMessageId, "not posted")
        }
    }

    /** Gives back a live wake's claim whose message was not posted: its held copy, if any, may draw it. */
    private fun giveBackLiveWake(queuedMessageId: String, why: String) {
        try {
            HeldFrameWorker.releaseDraw(this, queuedMessageId)
            Log.d(TAG, "[PUSH_WAKE] queued=$queuedMessageId $why -> its draw claim is given back") // log-safe: a queued id and a fixed reason literal
        } catch (e: Throwable) {
            Log.e(TAG, "[PUSH_WAKE] queued=$queuedMessageId: the draw claim could not be given back: ${throwableSite(e)}")
        }
    }

    /**
     * A LIVE wake's frame was POSTED ([HeldFrames.LIVE_WAKE_KEY] marks it): its draw is recorded
     * ([HeldFrameWorker.markDrawn]) and its held copy, if any, settled with its line - both only NOW,
     * once posted, so a process that dies before leaves the held copy and a claim the next run re-takes.
     */
    private fun onLiveWakePresented(data: Map<String, String>) {
        val queuedMessageId = data[HeldFrames.LIVE_WAKE_KEY] ?: return
        HeldFrameWorker.markDrawn(this, queuedMessageId)
        supersedeHeldWake(queuedMessageId)
    }

    /**
     * The cleartext fields of an MLS push frame, read once - by the push itself and by the replay of a
     * frame held for the network ([replayHeldFrame]), which reads the same map.
     */
    private data class MlsFrameFields(
        val groupId: String,
        val groupName: String,
        /**
         * THE CONVERSATION'S KIND, WHICH `groupName` COULD NOT CARRY. Empty meant a DM, a group
         * nobody named, and a group row the server could not read - three states as one, and
         * production says the middle one is a third of all groups. Null here means the push did
         * not say (an older server, or one that logged a failed read), and the consumer must
         * then fall back to what it did before rather than invent an answer.
         */
        val isGroup: Boolean?,
        val senderName: String,
        val senderId: String,
        val queuedMessageId: String?,
        val inlineProto: String?,
        /**
         * The server's acceptance of this message (`queued_message.createdAt`, ISO 8601): the key the
         * conversation is ordered and read on (readState.ts, owner 2026-10-31). Carried to the cache
         * row and to the shade's actions. 0 when absent or unreadable, which is said.
         */
        val pushServerAt: Long,
    ) {
        companion object {
            fun of(data: Map<String, String>) = MlsFrameFields(
                groupId         = data["groupId"] ?: "",
                groupName       = data["groupName"]?.takeIf { it.isNotEmpty() } ?: "",
                isGroup         = data["isGroup"]?.let { it == "true" },
                senderName      = data["senderName"]?.takeIf { it.isNotEmpty() } ?: "",
                senderId        = data["senderId"] ?: "",
                queuedMessageId = data["queuedMessageId"],
                inlineProto     = data["proto"]?.takeIf { it.isNotEmpty() },
                pushServerAt    = serverInstantOf(data["createdAt"]),
            )
        }
    }

    /**
     * The recovery ladder over a refused first decrypt - the push's, and the replay's of a frame held
     * for the network.
     *
     * THE LADDER ITSELF LIVES IN `fr.emse.canari.push`, AND IT IS NOT A STYLE CHOICE: that package is
     * compiled by the standalone JVM test project too, so `PushDecryptLadderTest` runs THIS branching
     * rather than a copy of it. Everything the ladder cannot have without Android - the JNI decrypt,
     * the state lock, the logger - is handed in from here.
     */
    private fun recoverRefused(outcome: PushDecrypt, frame: MlsFrameFields): PushDecrypt {
        // ONLY `Refused` CARRIES THE DIAGNOSIS THIS LADDER ANSWERS. It used to run on any empty
        // result, and the comment on its LOCAL branch states the premise it was resting on -
        // "the only plausible reason for a direct failure is an epoch gap". A frame that
        // decrypted and had nothing to render has no epoch gap, and a frame the foreground took
        // is not this thread's business at all. See `PushDecrypt` for what that cost.
        if (outcome !is PushDecrypt.Refused || frame.queuedMessageId.isNullOrEmpty()) return outcome
        return PushRecoveryLadder.run(
            initial = outcome,
            groupTag = frame.groupId.take(8),
            isRefused = { it is PushDecrypt.Refused },
            locality = { groupLocality(frame.groupId) },
            catchUp = {
                tryDecryptWithCommitCatchup(frame.queuedMessageId, frame.groupId, frame.inlineProto, frame.senderId)
            },
            log = { Log.d(TAG, it) },
            busy = PushDecrypt.StateBusy,
        )
    }

    /**
     * Draws a woken REACTION frame through the reaction path ([showReactionNotification]: the
     * conversation's own banner, a line stamped with the reaction's instant so the WebView trigger's copy
     * of the same reaction is one line), and nothing else: no cache row, no unread, no reply action.
     *
     * WHEN THE FRAME COULD NOT BE DECRYPTED (the fetch said `reactionNotice`) the plain sentence is drawn,
     * with no emoji: the author learns somebody reacted (the essential is never lost), where the generic
     * "new message" line would say a message arrived, which is false; the app's drain reads the frame and
     * its live trigger then draws the real one, as a second line (the plain one carries the server time). A foreground yield draws nothing: the
     * foreground holds the frame.
     *
     * @return the instant of the reaction, 0 when nothing was drawn
     */
    private fun presentReactionFrame(
        data: Map<String, String>,
        silent: Boolean,
        outcome: PushDecrypt,
        decrypted: DecryptedMessage?,
    ): Long {
        val frame = MlsFrameFields.of(data)
        val groupId = frame.groupId
        val yielded = outcome is PushDecrypt.Yielded
        if (silent || yielded) {
            Log.d(TAG, "presentReactionFrame: nothing drawn (silent=$silent yielded=$yielded) group=${ConversationRef.of(groupId)}") // log-safe: two booleans and a hashed conversation reference
            return 0L
        }
        if (groupId.isEmpty()) {
            Log.w(TAG, "presentReactionFrame: no groupId - nothing to attach it to, dropped")
            return 0L
        }
        val pushCtx = MlsContextLoader.loadPushContext(this)
        val myUserId = pushCtx?.userId
        val target = decrypted?.reactionTargetAuthor.orEmpty()
        if (target.isNotEmpty() && myUserId == null) {
            // NOT "another author": the push context could not be read, so the frame's claim cannot be
            // compared. The server named this account, so it is drawn; the cause is said.
            Log.w(TAG, "presentReactionFrame: no push context - the target author is not checked, drawn group=${ConversationRef.of(groupId)}")
        } else if (target.isNotEmpty() && !target.equals(myUserId, ignoreCase = true)) {
            // The hint is a clear claim of the sender; the frame's own claim is the one that decides, so a
            // reaction to somebody else's message never draws on this phone.
            Log.w(TAG, "presentReactionFrame: the reaction targets another author -> nothing drawn group=${ConversationRef.of(groupId)}")
            return 0L
        }
        // A frame that could not be decrypted keeps what presentFrame owes it: a refusal enqueues the
        // pending-DB sweep (the app's drain reads the frame), exactly as for a message.
        if (decrypted == null && outcome is PushDecrypt.Refused && !frame.queuedMessageId.isNullOrEmpty()) {
            enqueueRefusedFrameWorker()
        }
        // THE LINE'S INSTANT: the reaction's own when decrypted, else the frame's server time (never 0, which
        // would stamp every undecryptable frame as one). TWO LINES CAN APPEAR: the plain line carries the
        // server time and the real one (the app's drain, then the WebView trigger) the reaction's own
        // instant, so they do not merge. A frame stopped by the network or the lock is NOT held for a
        // replay as a message is: the plain line already tells the author, and the app's drain reads it.
        val at = decrypted?.reactionAt ?: frame.pushServerAt
        val groupName = if (frame.isGroup == true) heldGroupName(groupId, "[REACTION_GROUP]") ?: "" else ""
        Log.d(TAG, "presentReactionFrame: group=${ConversationRef.of(groupId)} decrypted=${decrypted != null} actor=${frame.senderId.take(8)}")
        showReactionNotification(
            groupId, frame.senderId, frame.senderName, decrypted?.reactionEmoji.orEmpty(),
            at, groupName = groupName, declaredGroup = frame.isGroup,
        )
        // Woken by this incoming frame: send the pending outgoing messages, as every drawn push does.
        pushCtx?.let { drainCtx ->
            maybeNotifyPendingSync(drainOutboxBackground(this, this, drainCtx))
        }
        return at
    }

    /**
     * Everything an MLS frame owes once its outcome is known: key material absorbed, the banner
     * posted - the real text or the generic line - the cache row written, and a frame the network
     * refused held for its replay ([HeldFrameWorker]).
     *
     * @param replacing the generic lines this post replaces: empty for a push, the held frame's
     *   placeholders for its replay ([replayHeldFrame]), the only caller that passes any
     * @return the instant of the line posted, 0 when nothing was posted
     */
    private fun presentFrame(
        data: Map<String, String>,
        silent: Boolean,
        outcome: PushDecrypt,
        replacing: Set<Long> = emptySet(),
        postMade: java.util.concurrent.atomic.AtomicBoolean? = null,
    ): Long {
        val frame           = MlsFrameFields.of(data)
        val groupId         = frame.groupId
        val groupName       = frame.groupName
        val isGroup         = frame.isGroup
        val senderName      = frame.senderName
        val senderId        = frame.senderId
        val queuedMessageId = frame.queuedMessageId
        val pushServerAt    = frame.pushServerAt

        // KEY MATERIAL IS ABSORBED HERE, NOT IN THE PARSER. `decryptProto` carries it out as a
        // string so that reading a frame stays reading a frame; this is the handler, and the
        // only place in this file that may write to the Tauri data directory.
        (outcome as? PushDecrypt.KeyMaterial)?.let { keyMaterial ->
            absorbGraineSeeds(NativeCacheKey.retrieve(this), keyMaterial.seedsJson, groupId)
            return 0L
        }
        // A SILENT NAME FRAME IS LEARNED, THEN TREATED LIKE ANY OTHER NOTHING-TO-RENDER (it shows
        // nothing): the names copy is the only thing it owes.
        (outcome as? PushDecrypt.NothingToRender)?.let {
            learnSilentGroupName(groupId, it.nameStatementJson, pushServerAt, isGroup)
        }

        // Everything below asks for the MESSAGE, and there is exactly one outcome that has one.
        val decrypted: DecryptedMessage? = (outcome as? PushDecrypt.Message)?.msg

        // Call signaling over MLS (WP-XP-5): never a message notification, and NEVER A RING.
        // THE ONE NATIVE RING IS THE SERVER'S `call_ring`, because only the server applies what
        // decides whether a phone may ring: `calls_mode`, the per-conversation call permission,
        // the video rule and blocks. An invite decrypted here carries none of that, so ringing
        // on it would ring past every one of them (the pre-WP-XP-5 "fallback" did; review of
        // #2727). Control (answer/ICE/hangup/answered): hangup/answered stops an active ring.
        if (decrypted?.type == "call_invite") {
            Log.d(TAG, "call_invite over MLS: not a ring - the server's call_ring is the only one")
            return 0L
        }
        if (decrypted?.type == "call_control") {
            if (decrypted.callEnded) cancelIncomingCallNotification(this, decrypted.callId ?: "")
            Log.d(TAG, "call_control: suppressed (ended=${decrypted.callEnded})")
            return 0L
        }

        // A REACTION FRAME IS NOT A MESSAGE (owner, 2026-12-30). The server wakes the author's devices on a
        // reaction frame it cannot read, naming the account in a clear hint, so this lands here as a visible
        // wake: it is drawn as a REACTION line of the conversation's banner, never as an alerting message
        // line, never cached (`writeFcmCache` is for messages: a reaction has no row to cache) and never
        // counted unread. The server's fetch says `reactionNotice` so that a frame that FAILED to decrypt
        // is still known for what it is.
        if (decrypted?.type == "reaction") {
            return presentReactionFrame(data, silent, outcome, decrypted)
        }
        if (data["reactionNotice"] == "true") {
            // THE HINT IS A SENDER'S CLEAR CLAIM, NEVER WHAT DRAWS: only a frame that REALLY failed to
            // decrypt takes the plain line (nothing else says what it was). A frame that decrypted into
            // anything but a reaction - a text, or one with nothing to render - draws NOTHING here, or a
            // member could make this phone draw a fake "X reacted" or a text past the Messages switch.
            val failedToDecrypt = decrypted == null &&
                outcome !is PushDecrypt.NothingToRender && outcome !is PushDecrypt.Yielded
            if (failedToDecrypt) return presentReactionFrame(data, silent, outcome, null)
            Log.w(TAG, "reactionNotice hint on a frame that is not a reaction (decrypted=${decrypted != null}) -> nothing drawn group=${ConversationRef.of(groupId)}") // log-safe: a boolean and a hashed conversation reference
            return 0L
        }

        if (decrypted == null && silent) {
            // Silent push: no notification must be shown. Do not log the misleading worker/fallback
            // messages that are only meaningful for visible pushes.
            //
            // AND IT SAYS WHICH OF THE THREE IT WAS. "decryption failed" was printed over a
            // frame that had decrypted perfectly well, which is how the campaign carried this
            // as unattributable dirt on five push rows for two days.
            val why = when (outcome) {
                is PushDecrypt.NothingToRender -> "nothing to render in it"
                is PushDecrypt.Yielded -> "the foreground holds it"
                is PushDecrypt.RefusedForGood -> "MLS refused it at an epoch this device holds"
                is PushDecrypt.Unreachable -> "the server could not be reached"
                is PushDecrypt.StateBusy -> "the MLS state lock was held"
                else -> "it could not be decrypted"
            }
            Log.d(TAG, "Silent push group=${ConversationRef.of(groupId)} shows nothing - $why")
            return 0L
        }

        // A YIELD IS NOT A FAILURE, AND EVERYTHING BELOW TREATS `decrypted == null` AS ONE.
        //
        // `tryDecrypt` returns null both when the crypto refused and when it stepped aside for a
        // foreground engine that has this frame already. The fallback path below cannot tell
        // them apart, so a yield produced `W/CanariFCM: Decryption failed -> MlsBackgroundWorker
        // enqueued` and `Fallback notification: Nouveau message de ...` - measured on NOTIF-10,
        // 2026-09-07 03:11.
        //
        // TWO THINGS ARE WRONG WITH THAT, AND THE SECOND IS THE SERIOUS ONE. The line accuses
        // correct work. And the Worker it enqueues is a THIRD MLS engine reaching for the same
        // `mls.bin` - re-creating, one step later, exactly the overlap the yield just avoided.
        //
        // The notification is not owed either: the premise of yielding is that the foreground
        // holds the frame, and it notifies for what it received. That is measured on the same
        // row - `notifiedInMs: 6568`, `undecryptedInShade: []`, so the shade got the real text
        // and never the fallback. `showNotification` would have suppressed the fallback anyway;
        // returning here is what stops the work and the accusation, not just the display.
        // READ FROM THE OUTCOME, NOT RE-DERIVED. This asked `MainActivity.isInForeground` again,
        // which answers a question about NOW over a decision the decrypt took up to ten seconds
        // earlier - so an app that had gone back to the background in between would have been
        // sent down the fallback path for a frame it had already handed over.
        if (outcome is PushDecrypt.Yielded) {
            Log.d(TAG, "push yielded to the foreground, which holds this frame - no fallback, no worker")
            recordShowOutcome(PushShowOutcome.Outcome.YIELDED, groupId, null)
            return 0L
        }

        // Read once and used twice below: to render the mention tokens the decrypted body
        // carries, and to decide whether one of them names ME (which chooses the channel).
        val myUserId = MlsContextLoader.loadPushContext(this)?.userId
        // THE INSTALL'S CACHE KEY, READ ONCE FOR THIS PUSH: it seals the cache row and opens the
        // group's sealed name, so a missing key is said once, not once per reader.
        val cacheKey = NativeCacheKey.retrieve(this)
        // THE KIND, WHEN THE PUSH DID NOT SAY (a group row the server could not read): the device's own
        // copy answers, since it lists groups only. A server that knows no group name sends an empty
        // `groupName`, which on an undeclared kind read as a direct message and titled a renamed group
        // with its sender (backlog p2). Neither declared nor held: said at WARN, the banner then
        // keeps the sender's title because nothing says it is a group.
        val heldName: String? = if (isGroup == null) heldGroupName(groupId, "[GROUP_KIND]", cacheKey) else null
        val kindIsGroup: Boolean? = ConversationShape.resolveDeclared(isGroup, heldName != null)
        if (isGroup == null && kindIsGroup == null) {
            Log.w(TAG, "[GROUP_KIND] group=${ConversationRef.of(groupId)} the push declared no kind and the device holds no group name - titled as a direct message")
        }
        // THE MEMBER'S LEVEL FOR THIS CONVERSATION, DECIDED ONCE, HERE. `none` never arrives as a
        // visible frame (the server sends it silent); `mentions` arrives as `notifLevel=mentions`
        // because only this device can read who the message names. Decided BEFORE the fallback
        // text below, which would otherwise announce a banner this never raises. A withheld
        // message is still cached, so it is in the conversation, unread, when the app opens.
        // A REFUSED frame at `mentions` is withheld too (the stated rule); its worker is still
        // enqueued, as for a drawn one - it sweeps the pending DB, and the app's drain reads the frame.
        val gate = NotificationLevelGate.decide(data["notifLevel"], decrypted?.mentionedUserIds, myUserId)
        if (gate is NotificationLevelGate.Decision.Withhold) {
            Log.d(TAG, "[NOTIF] group=${ConversationRef.of(groupId)} withheld: ${gate.reason}")
            if (decrypted != null) {
                writeFcmCache(groupId, senderId, senderName, groupName, isGroup, decrypted, pushServerAt, cacheKey)
            }
            if (outcome is PushDecrypt.Refused && !queuedMessageId.isNullOrEmpty()) {
                enqueueRefusedFrameWorker()
            }
            // Nothing was drawn, so nothing is held for the network: the app's drain reads it.
            if (outcome is PushDecrypt.Unreachable || outcome is PushDecrypt.StateBusy) {
                Log.d(TAG, "[NOTIF] group=${ConversationRef.of(groupId)} withheld while ${outcome.javaClass.simpleName} -> nothing held, the app's drain reads it")
            }
            MlsContextLoader.loadPushContext(this)?.let { drainCtx ->
                maybeNotifyPendingSync(drainOutboxBackground(this, this, drainCtx))
            }
            recordShowOutcome(PushShowOutcome.Outcome.WITHHELD_LEVEL, groupId, null, detail = "cached=${decrypted != null} ${gate.reason}")
            return 0L
        }

        // THE NAME THE BANNER GIVES THE SENDER: their nickname in THIS conversation, from the phone's
        // copy (owner, 2026-11-14), else the push's profile name. The cache row keeps the profile
        // name - the app resolves its own labels, scope and all.
        val shownName = nicknameLookup(this, myUserId, salon = false, conversation = groupId, label = "[NOTIF_NAME]")(senderId)
            ?: senderName
        val body: String = decrypted?.text?.let {
            renderMentions(it, myUserId, appLocaleContext(this))
        }
            ?: run {
                // THE GENERIC LINE, AND WHAT EACH FAILURE OWES BESIDES IT.
                //
                // A REFUSAL (no commit, below the floor, group not joined yet) enqueues
                // `MlsBackgroundWorker`, which sweeps the pending DB. IT DOES NOT RETRY THIS FRAME:
                // it never fetches, decrypts or re-posts, so the generic line stays until the app's
                // drain reads the message. Its log line says exactly that.
                //
                // A SERVER THE CATCH-UP COULD NOT REACH owes more, and gets it: the frame is held
                // for a replay once a network is back ([HeldFrameWorker]), whose real line REPLACES
                // this one - see the post below. No `MlsBackgroundWorker`: a sweep answers nothing.
                //
                // A visible push whose plaintext held nothing renderable still owes the generic
                // line - there IS a message - but no retry can help it: the frame decrypted.
                if (outcome is PushDecrypt.Refused && !queuedMessageId.isNullOrEmpty()) {
                    enqueueRefusedFrameWorker()
                }
                buildFallbackText(appLocaleContext(this), shownName, groupName, kindIsGroup)
                    .also { Log.w(TAG, "Fallback notification: shown chars=${it.length} named=${shownName.isNotEmpty()} group=${ConversationRef.of(groupId)}") }
            }

        if (silent) {
            // The self-read dismissal already happened above, on the cleartext fields, whether
            // or not this frame decrypted. All that is left here is to state that a silent push
            // shows nothing.
            //
            // IT SAID "MLS state updated", WHICH IS NOT TRUE AND NEVER WAS: `background.rs`
            // states in its own header that the read-only push paths never persist `mls.bin`,
            // and `decryptProto` discards commits. A log line asserting a write that does not
            // happen is worse than no line - it is the one somebody reads while looking for why
            // the state is behind. Reachable only when calls are on, since the skip above
            // returns first.
            Log.d(TAG, "FCM silent -> nothing to show for a silent frame, and no state was written")
            return 0L
        }

        if (decrypted != null) {
            writeFcmCache(groupId, senderId, senderName, groupName, isGroup, decrypted, pushServerAt, cacheKey)
        }

        // A GROUP IS TITLED BY THE NAME THE DEVICE HOLDS (sealed names, slice B): the server is never
        // told a group's name, so for EVERY group push - never only when `groupName` is empty, which
        // no longer means "unnamed" - the one Rust rule reads the WebView's copy, else a name the push
        // still carries (a server before slice C), else the members' first names (owner, 2026-11-17).
        // The cache row above keeps the push's name: the app resolves its own label.
        // A name statement in the plaintext is learned into the device's copy by the title call
        // (2026-12-09), and the held-name shortcut would skip it, so it yields to the call whenever
        // a statement rides this push - BUT NEVER FOR A PUSH THE SERVER DECLARED A DM (`isGroup ==
        // false`): a DM peer holds the same MLS keys and can send a rename frame, and a DM's title
        // is its peer's. Undeclared (null) is a server fault (the row could not be read), rare, and healed at the next
        // WebView restatement, which drops any id it no longer lists.
        val learnsName = NameLesson.owed(decrypted?.nameStatementJson, isGroup) != null
        val titleName = if (kindIsGroup == true || learnsName) {
            (if (learnsName) null else heldName)
                ?: groupTitle(groupId, decrypted, groupName, cacheKey, pushServerAt, isGroup) ?: groupName
        } else {
            groupName
        }

        val avatarBitmap = if (senderId.isNotEmpty()) fetchAvatar(senderId) else null
        val largeIcon    = avatarBitmap ?: generateInitialsBitmap(shownName)
        // Rich media thumbnail (WP-XP-3): for an image/GIF message, download + decrypt the blob and
        // attach it inline. null for text/video/audio -> plain text notification.
        val media = decrypted?.let { fetchAndDecryptMedia(it) }
        // @-mention of me (WP-XP-5): decrypted text carries inline `@[uuid]` tokens; when one
        // targets my own userId the notification is posted on the higher-tier mentions channel
        // (bypass-DND request) instead of the regular messages channel.
        val mentionsMe = (gate as NotificationLevelGate.Decision.Alert).mentionsMe
        val channel = if (mentionsMe) CHANNEL_MENTIONS else CHANNEL_MESSAGES
        Log.d(TAG, "showNotification: groupId=${ConversationRef.of(groupId)} bodyChars=${body.length} hasAvatar=${avatarBitmap != null} hasMedia=${media != null} mentionsMe=$mentionsMe")
        // NOTIF-10 (b). A push refused for good means another engine consumed this generation, so
        // it holds the message and posts the real banner itself. The generic line stays as the
        // floor (nobody else is proven to post), but it is REPLACED when the real one comes, or
        // not added at all if that already came - see [GenericBannerLedger].
        val refusedForGood = outcome is PushDecrypt.RefusedForGood
        var posted = 0L
        synchronized(GENERIC_BANNERS_LOCK) {
            if (refusedForGood && GENERIC_BANNERS.refusedCoveredByRealPost(groupId)) {
                Log.d(TAG, "refused for good, and the real banner is already up -> no generic banner (groupId=${ConversationRef.of(groupId)})")
                recordShowOutcome(PushShowOutcome.Outcome.REFUSED_COVERED, groupId, channel)
            } else {
                val stamp = showMessageNotification(
                    shownName, titleName, body, largeIcon, groupId, media?.first, media?.second,
                    channel, sentAt = decrypted?.sentAt ?: 0L, serverAt = pushServerAt,
                    senderId = senderId,
                    // A replay names the generic lines it stands for, by the instants their posts
                    // handed back ([SupersededLines]); a push replaces nothing.
                    supersedes = replacing.firstOrNull() ?: 0L,
                    alsoSupersedes = replacing.drop(1).toSet(),
                    // ...and takes their place: it runs behind every line that arrived meanwhile.
                    keepsPlace = replacing.isNotEmpty(),
                    namesEachSender = true,
                    // The payload's own discriminator, else what the device holds: an unnamed group is still a group.
                    declaredGroup = kindIsGroup,
                    // A generic line is not the message: no smart replies to it ([PlaceholderReplies]).
                    showsMessage = decrypted?.text != null,
                    // EVERY DRAWN PUSH FRAME NAMES ITS ROW, not only a held wake's replay: harmless, since the
                    // wake set holds only rows a "could not be loaded" notice alerted for. Queue row ids are
                    // uuids (`QueuedMessage.id`), so the device-wide set cannot match another account's row.
                    queuedId = queuedMessageId.orEmpty(),
                    onPosted = { postMade?.set(true) },
                )
                posted = stamp
                if (refusedForGood && stamp != 0L) {
                    GENERIC_BANNERS.genericPosted(groupId, stamp)
                    Log.d(TAG, "refused for good -> generic banner kept until the real one replaces it (groupId=${ConversationRef.of(groupId)} stamp=$stamp)")
                }
            }
        }

        // A FRAME STOPPED BY THE NETWORK OR THE LOCK IS HELD, WITH THE INSTANT OF ITS GENERIC LINE -
        // that instant is the identity its replay supersedes. Only when a line was posted: a
        // suppressed one (the app in front, already read) has nothing to upgrade.
        val holdable = outcome is PushDecrypt.Unreachable || outcome is PushDecrypt.StateBusy
        if (holdable && replacing.isEmpty() && !queuedMessageId.isNullOrEmpty()) {
            if (posted != 0L) {
                HeldFrameWorker.hold(this, HeldFrame(groupId, queuedMessageId, setOf(posted), data))
            } else {
                Log.d(TAG, "${outcome.javaClass.simpleName} and no generic line was posted -> nothing held (groupId=${ConversationRef.of(groupId)})")
            }
        }

        // Woken by this incoming message: try to send our own pending outgoing messages
        // (text/reply/control), without waiting for a Welcome push or a reopen. Since the
        // foreground guard (C1) is inactive in the background, writing mls.bin is allowed.
        // No-op if the outbox is empty. Notify if any remain (safety net).
        MlsContextLoader.loadPushContext(this)?.let { drainCtx ->
            val remaining = drainOutboxBackground(this, this, drainCtx)
            maybeNotifyPendingSync(remaining)
        }
        return posted
    }

    /**
     * Gives this instance [context] as its own, for a job that runs the push path outside a delivery
     * ([HeldFrameWorker]). The bare instances elsewhere back JNI only; the replay also reads files,
     * posts notifications and takes wake locks through `this`, which is a `ContextWrapper` whose base
     * the system sets only for a service it starts. The application context is the same base the
     * system would give it: the files, the preferences and the system services are the app's.
     */
    internal fun attachedTo(context: Context): CanariFirebaseMessagingService =
        apply { attachBaseContext(context.applicationContext) }

    /**
     * Runs [block] on [MLS_PUSH_LANE], in arrival order with the pushes, under the lane's wake lock - for
     * [HeldFrameWorker], whose every step is one lane task. The lane is where every touch of `mls.bin`
     * from outside the app is serialised; a replay is one more task on it, never a second engine
     * beside it, and no thread of WorkManager's pool waits on it.
     */
    internal fun onPushLane(name: String, block: () -> Unit) = runSerializedWithWakeLock(name, block = block)

    /**
     * The replay of one held frame - CALLED ON THE LANE ([onPushLane]): the same foreground yield, the
     * same decrypt and ladder, and the same presentation as the push, only the post REPLACES the
     * generic line(s) the push left.
     *
     * Asked first, before any MLS work, and from durable state: whether the app is in front (its
     * engine owns the state; the frame stays held for its move to the background) and whether a
     * generic line of this frame is still in the shade. Neither is a clock.
     */
    internal fun replayHeldFrameOnLane(frame: HeldFrame): HeldFrames.Replay {
        val fields = MlsFrameFields.of(frame.fields)
        val shown = conversationLineStamps(fields.groupId)
        HeldFrames.before(frame, MainActivity.isInForeground, shown, retained = (fields.queuedMessageId?.let { postRetention.take(it) } != null))?.let { verdict ->
            // No post is owed or possible now: a kept plaintext is dropped, not held for a later pass.
            val key = fields.queuedMessageId.orEmpty()
            if (key.isNotEmpty() && postRetention.take(key) != null) {
                postRetention.release(key)
                Log.d(TAG, "replayHeldFrameOnLane: ${verdict.name} -> the retained line is dropped (kept=${postRetention.size()})") // log-safe: an enum constant's name (HeldFrames.Replay) and a count, no content
            }
            return verdict
        }
        return replayDecryptOnLane(frame.fields, HeldFrames.stillShown(frame, shown), shownAs = HeldFrames.Replay.UPGRADED)
    }

    /**
     * THE REPLAY'S DECRYPT, ONE COPY FOR A HELD FRAME AND A HELD WAKE - on the lane. The same
     * foreground yield, decrypt, ladder and presentation as the push, with one difference that is
     * the point of a replay: A FRAME ALREADY READ POSTS NOTHING. The push's refused-for-good branch
     * draws the generic line and counts on the in-memory pairing ([GENERIC_BANNERS]) to cover it - a
     * pairing a replay's process does not have - so here a refusal for good ends at
     * [HeldFrames.Replay.CONSUMED] before [presentFrame] is reached, as does every verdict that is not
     * a message to show.
     *
     * @param replacing the generic lines the real one replaces: the held frame's, none for a wake
     * @param shownAs what a message drawn comes to ([HeldFrames.ofWakeShown] for a wake)
     */
    private fun replayDecryptOnLane(
        data: Map<String, String>,
        replacing: Set<Long>,
        shownAs: HeldFrames.Replay,
    ): HeldFrames.Replay {
        val fields = MlsFrameFields.of(data)
        val retryKey = fields.queuedMessageId.orEmpty()
        // A POST THE SYSTEM REFUSED LAST TIME: the line is already decrypted and MLS has consumed the
        // frame, so it is posted again from memory and never decrypted a second time.
        val retained = if (retryKey.isEmpty()) null else postRetention.take(retryKey)
        if (retained != null) Log.d(TAG, "replayDecryptOnLane: retrying the post of a retained line, no decrypt (kept=${postRetention.size()})")
        val outcome = retained ?: recoverRefused(
            tryDecrypt(fields.queuedMessageId, fields.groupId, fields.inlineProto, fields.senderId),
            fields,
        )
        return when (outcome) {
            is PushDecrypt.Message -> {
                val posted = when (val result = PostRetry.attempt(
                    key = retryKey, line = outcome, retention = postRetention,
                    isFault = { isSystemServerFault(it) },
                    post = { guardedPost { made -> presentFrame(data, silent = false, outcome = it, replacing = replacing, postMade = made) } },
                    note = { level, what ->
                        val line = "replayDecryptOnLane: $what"
                        when (level) {
                            PostRetry.Level.DEBUG -> Log.d(TAG, line)
                            PostRetry.Level.WARN -> Log.w(TAG, line)
                            PostRetry.Level.ERROR -> Log.e(TAG, line)
                        }
                    },
                )) {
                    is PostRetry.Outcome.Posted -> result.stamp
                    is PostRetry.Outcome.Retry -> return HeldFrames.Replay.STATE_BUSY
                    is PostRetry.Outcome.GiveUp -> throw result.error
                }
                // A live wake's frame held for the network and replayed here: its draw is recorded too.
                if (posted != 0L) onLiveWakePresented(data)
                if (posted != 0L) {
                    shownAs
                } else {
                    // `presentFrame` said why at its own level: the app came in front, or the message
                    // was read meanwhile. Either way nothing is owed here any more.
                    HeldFrames.Replay.GONE
                }
            }
            is PushDecrypt.Unreachable -> HeldFrames.Replay.STILL_UNREACHABLE
            is PushDecrypt.StateBusy -> HeldFrames.Replay.STATE_BUSY
            is PushDecrypt.Yielded -> HeldFrames.Replay.FOREGROUND
            // DECRYPTED, WITH NO MESSAGE IN IT: the generic line stood for nothing, so it is replaced
            // by nothing. Key material is still owed its write, exactly as on the push.
            is PushDecrypt.KeyMaterial -> {
                presentFrame(data, silent = false, outcome = outcome)
                dropLines(this, fields.groupId, replacing)
                HeldFrames.Replay.EMPTY
            }
            // DECRYPTED, AND ONLY A CONTROL FRAME HOLDS NO MESSAGE. An unknown kind, a sender MLS did
            // not verify, a seed request: each is a real message the live push keeps the generic
            // line for, and so does the replay ([UnshownReason]).
            is PushDecrypt.NothingToRender -> {
                // A held silent name frame teaches the copy exactly as the live push does.
                learnSilentGroupName(fields.groupId, outcome.nameStatementJson, fields.pushServerAt, fields.isGroup)
                val replay = HeldFrames.ofUnshown(outcome.reason)
                if (replay == HeldFrames.Replay.EMPTY) dropLines(this, fields.groupId, replacing)
                replay
            }
            is PushDecrypt.RefusedForGood -> HeldFrames.Replay.CONSUMED
            is PushDecrypt.Refused -> HeldFrames.Replay.NOT_READABLE
        }
    }

    /**
     * The instants of the lines the conversation's notification holds now - this process's own record
     * of its last post, else the shade's ([ReadElsewhereMarks.bannerOf]). Empty when none is posted.
     */
    private fun conversationLineStamps(groupId: String): Set<Long> {
        if (groupId.isEmpty()) return emptySet()
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val notifId = getStableNotifId(this, groupId)
        return READ_ELSEWHERE.bannerOf(groupId) { shadeBannerOf(manager, notifId) }
            ?.messages
            ?.mapTo(HashSet()) { it.timestamp }
            ?: emptySet()
    }

    // --- Helpers ---------------------------------------------------------------

    /**
     * Enqueues a [MlsBackgroundWorker] only if the persistent failure flag is not set.
     * If the flag is set, the worker will not be enqueued until the user opens the app
     * (which calls [MlsBackgroundWorker.resetFailureFlag] from [MainActivity.onResume]).
     */
    private fun enqueueWorkerIfHealthy(workRequest: androidx.work.WorkRequest) {
        val failed = getSharedPreferences(MlsBackgroundWorker.PREFS_WORKER, Context.MODE_PRIVATE)
            .getBoolean(MlsBackgroundWorker.KEY_FAILED, false)
        if (failed) {
            Log.w(TAG, "enqueueWorkerIfHealthy: worker in persistent failure state -> ignored")
            return
        }
        WorkManager.getInstance(this).enqueue(workRequest)
    }

    /**
     * Starts a new named thread holding a partial WakeLock for at most [timeoutMs] ms.
     * WakeLock tag: `"canari:<name>"`. Thread name: `"canari-<name>"` (visible in crash logs).
     *
     * ONLY FOR WORK THAT DOES NOT TOUCH mls.bin. Anything that does must go through
     * [runSerializedWithWakeLock] - see the herd it caused.
     */
    private fun runWithWakeLock(name: String, timeoutMs: Long = 60_000L, block: () -> Unit) {
        Thread(null, {
            val wl = (getSystemService(Context.POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "canari:$name")
            wl.acquire(timeoutMs)
            try {
                block()
            } finally {
                if (wl.isHeld) wl.release()
            }
        }, "canari-$name").start()
    }

    /**
     * The same, but QUEUED behind every other push that touches the MLS state.
     *
     * A push used to get a thread of its own, which is fine for one push and pathological for a
     * backlog: they all reach for the single [MlsStateLock], each waits its 5 s, each that wins
     * reads the whole 1.6 MB `mls.bin`, and each that loses retries. Measured on device with a
     * backlog behind it (2026-08-11): 97 lock timeouts, 60 retries and 11 full state loads from a
     * handful of messages - roughly 485 thread-seconds spent WAITING - after which Android ended
     * the argument itself:
     *
     *     ActivityManager: Killing 22636:fr.emse.canari (adj 905):
     *       excessive cpu 10090 during 300076 dur=1263194 limit=2
     *
     * A killed process delivers no notifications and drains no outbox, so the cost of the herd is
     * not the CPU, it is the app going silent.
     *
     * Serialising is not a throttle and there is no delay in it: the work was already serial,
     * because the lock made it serial. All this removes is the contention around it - one thread
     * does the same work in the same order, and `onMessageReceived` still returns immediately.
     * The WakeLock is taken when the task STARTS rather than when it is queued, so a task waiting
     * its turn does not hold the CPU awake for the ones ahead of it.
     */
    private fun runSerializedWithWakeLock(
        name: String,
        timeoutMs: Long = 60_000L,
        requeueOfThisFrame: Boolean = false,
        onLane: () -> Unit = {},
        onRefused: () -> Unit = {},
        block: () -> Unit,
    ) {
        // IN ARRIVAL ORDER WITH THE WAKE-UPS. Work entering the lane takes a [WAKE_ORDER] ticket, so
        // it cannot overtake a wake-up that arrived before it and is still fetching (a key-group
        // Welcome sent as a wake, then the salon push sealed on it) - NEW work a lane task spawns
        // (a key-group join queued behind its banner) included: from the lane it takes a ticket
        // like an arrival, and the lane never waits on it, since a ticket that cannot run yet is
        // stored and run later by whichever settlement releases it.
        //
        // Two kinds go straight to the lane. A RE-QUEUE OF THE SAME FRAME behind its Welcome
        // ([requeueOfThisFrame], on the lane): its place was already taken on arrival, and it must
        // land right behind the Welcome that is ON the lane. And work queued from inside a release
        // (the fetched frame's own dispatch): [WakeOrder.inOrder] sees it is already in its turn.
        if (requeueOfThisFrame && Thread.currentThread() === mlsLaneThread) {
            executeOnLane(name, timeoutMs, onLane, onRefused, block)
            return
        }
        val now = WAKE_ORDER.inOrder { executeOnLane(name, timeoutMs, onLane, onRefused, block) }
        if (!now) Log.d(TAG, "$name: waits for ${WAKE_ORDER.waiting() - 1} earlier ticket(s), a wake-up still fetching ahead of them")
    }

    /**
     * Queues [block] on [MLS_PUSH_LANE] under its own wake lock - the only place work enters it.
     * [onLane] runs first, on the calling thread, right before the task is handed to the lane: what
     * must count "this task is ON the lane" ([WELCOMES_ON_LANE]) counts from here, never earlier.
     */
    private fun executeOnLane(name: String, timeoutMs: Long, onLane: () -> Unit, onRefused: () -> Unit, block: () -> Unit) {
        onLane()
        // Through [WakeOrder.handOff]: inside a release batch, the lane is handed this task only once
        // every action of the batch has run - so every [onLane] of the batch has counted before the
        // lane can start any of its tasks.
        WAKE_ORDER.handOff {
            // ONLY the executor's rejection is caught here: it is the one case where [block] never runs and
            // its own `finally` cannot release what the caller claimed ([onRefused] does).
            try {
              MLS_PUSH_LANE.execute {
                var wl: PowerManager.WakeLock? = null
                try {
                    // INSIDE the try: a wake lock that cannot be taken must not skip [block], whose own
                    // `finally` releases what [onLane] counted ([WELCOMES_ON_LANE]) - a count left
                    // stranded would re-queue its group's frames for ever.
                    wl = (getSystemService(Context.POWER_SERVICE) as PowerManager)
                        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "canari:$name")
                    wl.acquire(timeoutMs)
                } catch (e: Throwable) {
                    Log.e(TAG, "$name: wake lock NOT taken, running without it: ${e.javaClass.simpleName}", e) // log-safe: message of a system or native call (Throwable); this try parses and names no user input
                }
                try {
                    block()
                } catch (e: Throwable) {
                    // A task that dies must not take the lane with it: the executor would keep running,
                    // but this is the only place the failure is visible at all.
                    Log.e(TAG, "$name: uncaught in the MLS push lane: ${throwableSite(e)}")
                } finally {
                    if (wl?.isHeld == true) wl.release()
                }
              }
            } catch (e: RejectedExecutionException) {
                Log.e(TAG, "$name: the MLS push lane REFUSED the task: ${e.javaClass.simpleName}") // log-safe: an exception class name
                onRefused()
            }
        }
    }

    /**
     * Promotes this device's membership to 'active' server-side via PushSecret (FCM1).
     * Called after a successful background Welcome join: without it, the device stays 'pending'
     * and the recipient resolution (status='active') excludes it from message routing.
     * Best-effort, never blocking.
     */
    private fun markMembershipActive(ctx: PushContext, secret: String, groupId: String): String? {
        return try {
            val url = URL("${ctx.baseUrl}/api/mls/push/membership-active")
            val body = JSONObject().apply {
                put("userId", ctx.userId)
                put("deviceId", ctx.deviceId)
                put("groupId", groupId)
            }.toString()
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "POST"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(body.toByteArray()) }
                val code = conn.responseCode
                Log.d(TAG, "markMembershipActive: HTTP $code group=${ConversationRef.of(groupId)}")
                if (code == 200 || code == 201) {
                    // THE GROUP'S PICTURE RIDES THE ANSWER ([GroupPictureAnswer]); a body that cannot be
                    // read costs the picture only, said once here.
                    try {
                        val answer = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                        if (answer.isNull("imageMediaId")) null else answer.optString("imageMediaId", "")
                    } catch (e: Exception) {
                        Log.w(TAG, "markMembershipActive: the answer's picture id was unreadable: ${e.javaClass.simpleName}")
                        null
                    }
                } else {
                    null
                }
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Log.w(TAG, "markMembershipActive: exception: ${e.javaClass.simpleName}")
            null
        }
    }

    /**
     * Keeps the picture the server stated for a group this service has just joined, and fetches its
     * bytes, so the group's FIRST banner after this carries its picture instead of the title's
     * initials ([GroupPictureAnswer]). Adds to the set the page states (it replaces the whole set
     * whenever it runs); never throws - a picture is cosmetic, and the join already succeeded.
     */
    private fun keepJoinedGroupPicture(groupId: String, raw: String) {
        when (val verdict = GroupPictureAnswer.read(raw)) {
            is GroupPictureAnswer.Verdict.None ->
                Log.d(TAG, "keepJoinedGroupPicture: the group states no picture (group=${ConversationRef.of(groupId)})")
            is GroupPictureAnswer.Verdict.Refused ->
                Log.w(TAG, "keepJoinedGroupPicture: an id of the wrong shape was refused (${verdict.shape}, group=${ConversationRef.of(groupId)})")
            is GroupPictureAnswer.Verdict.Picture -> try {
                if (GroupPictures.put(this, groupId, verdict.mediaId)) {
                    Log.i(TAG, "keepJoinedGroupPicture: picture stated for the group joined in the background (group=${ConversationRef.of(groupId)}) - fetching")
                    GroupPictures.prefetch(this, mapOf(groupId to verdict.mediaId))
                } else {
                    Log.w(TAG, "keepJoinedGroupPicture: the picture was not written (group=${ConversationRef.of(groupId)})")
                }
            } catch (e: Exception) {
                Log.w(TAG, "keepJoinedGroupPicture: failed: ${e.javaClass.simpleName} (group=${ConversationRef.of(groupId)})")
            }
        }
    }

    // --- Background Welcome request processing ---------------------------------

    /**
     * Handles a `welcome_request_pending` received via FCM when the app is killed.
     * Sequence: known-stale check -> acquire the Redis lock -> fetch the key package -> STAGE the
     * Add in mls.bin via JNI, its submission recorded beside it -> send Welcome+commit to the
     * backend -> merge or clear the stage by the answer's TYPE ([BackgroundWelcomeAnswer]) ->
     * release the lock.
     *
     * **THE ADD IS MERGED ONLY ONCE THE SERVER ACCEPTS, AND IT IS STAGED IN mls.bin BEFORE IT LEAVES.**
     * Merged before the answer, a refused add left mls.bin on an epoch of its own (Mi 9T,
     * 2026-10-22). Staged in mls.bin, an answer this engine cannot apply - none was read, the lock
     * was busy, the foreground started - is settled by the foreground's next load, which resubmits
     * the recorded commit and merges or clears it on the gate's answer. Nothing here waits for that,
     * and NOTHING HERE DISCARDS A STAGE WHOSE OUTCOME IS UNKNOWN: only a definitive refusal of the
     * commit clears it (a typed `rejected` body, or an untyped 400 or 413 -
     * [BackgroundWelcomeAnswer.BYTES_REFUSALS]); any other 4xx leaves it, like no answer at all.
     *
     * Nothing here retries on a clock. A refusal about the REQUEST leaves it to the foreground (which
     * replays the group's commits at its next start) or to another member; an `epoch_mismatch` is
     * recorded so the same mls.bin bytes are not offered again on the newcomer's next ask. A fact about
     * THIS PHONE (a warm process, the app in front, a server never reached, the state lock busy, a run
     * that threw) KEEPS the request as a held envelope wake, replayed by an event ([AdmissionHold]).
     * A request that came without an envelope (a full push), or that was killed mid-run before any hold,
     * has no copy to replay: "never lost" covers replays, not a live run the process dies in.
     *
     * [MlsStateLock] is held ONLY during the JNI calls, never across HTTP, so as not to block the FCM
     * decrypt threads; each write is a compare-and-swap against the bytes loaded under that lock.
     */
    private fun processWelcomeRequestBackground(
        groupId: String,
        requesterUserId: String,
        requesterDeviceId: String,
        envelopeId: String? = null,
        askOrder: Long = 0L,
    ) {
        // The line the reading counts: one per run that STARTED on the lane, after the claim.
        Log.d(TAG, "processWelcomeRequestBackground: run start group=${ConversationRef.of(groupId)}") // log-safe: a conversation reference
        // THE RUN'S END DECIDES THE WAKE'S, here and nowhere else: a request that could not run for a
        // fact about THIS phone (a warm process, a server never reached) is KEPT for a replay by an
        // event ([AdmissionHold]); every other end settles the held copy, if the wake was replayed.
        // A throw is COUNTED on the copy ([AdmissionHold.FAILURES_KEY]) and kept, so a run that throws
        // every time stops being replayed after [AdmissionHold.MAX_FAILURES].
        val end = try {
            admitWelcomeRequest(groupId, requesterUserId, requesterDeviceId)
        } catch (e: Throwable) {
            Log.e(TAG, "processWelcomeRequestBackground: the run threw at ${throwableSite(e)} for group=${ConversationRef.of(groupId)}") // log-safe: a throw site (class and line) and a conversation reference
            holdAfterThrow(envelopeId, groupId, requesterUserId, requesterDeviceId, askOrder)
            return
        }
        when (end) {
            AdmissionHold.End.Done -> envelopeId?.let { supersedeHeldWake(it) }
            is AdmissionHold.End.Hold -> holdAdmission(envelopeId, groupId, requesterUserId, requesterDeviceId, askOrder, end)
        }
    }

    /**
     * A run THREW: the copy is held with one more failure on it, or - with no envelope or no account to
     * hold it for - the loss is said. At [AdmissionHold.MAX_FAILURES] the copy stays held but is no
     * longer replayed ([HeldFrames.Replay.EXHAUSTED]), said once at ERROR: the app's open admits it.
     */
    private fun holdAfterThrow(envelopeId: String?, groupId: String, requesterUserId: String, requesterDeviceId: String, askOrder: Long) {
        val userId = try { MlsContextLoader.loadUserId(this) } catch (e: Throwable) { null }
        if (envelopeId == null || userId == null) {
            Log.e(TAG, "processWelcomeRequestBackground: the throw could not be kept (envelope=${envelopeId != null} account=${userId != null}) - left to the foreground") // log-safe: two booleans
            return
        }
        val previous = HeldFrames.wakesHeld(HeldFrameWorker.heldNow(this)).firstOrNull { it.frameKey == envelopeId }
        val failures = (previous?.let { AdmissionHold.failures(it) } ?: 0) + 1
        val key = AdmissionHold.admissionKey(groupId, requesterUserId, requesterDeviceId)
        HeldFrameWorker.hold(
            this,
            HeldFrames.wake(AdmissionHold.heldFields(envelopeId, key, AdmissionHold.Why.FAILED, HeldFrameWorker.processRun(), maxOf(askOrder, previous?.let { AdmissionHold.askOrder(it) } ?: 0L), failures), null, userId),
        )
        if (failures >= AdmissionHold.MAX_FAILURES) {
            Log.e(TAG, "processWelcomeRequestBackground: the run threw $failures times for group=${ConversationRef.of(groupId)} -> no longer replayed, left to the app's open") // log-safe: a count and a conversation reference
        }
    }

    /**
     * Ends an admission run's claim. A pass that skipped the copy while this run held it
     * (a skip noted by [AdmissionHold.InFlight.skipIfClaimed]) used up its event on it (a network recovery, a push): one
     * more pass starts now, on the pass thread, so that event is not lost - the copy is replayed by the
     * pass itself if the run kept it, and skipped as settled if it did not.
     */
    private fun releaseAdmission(envelopeId: String) {
        if (ADMISSIONS_IN_FLIGHT.release(envelopeId)) {
            Log.d(TAG, "welcome_request_pending: a pass skipped envelope=${envelopeId.take(8)} while it ran -> one more pass") // log-safe: the first 8 characters of an opaque envelope id
            onPassThread("in-flight-release") { if (HeldFrameWorker.holdsWakes(applicationContext)) rearriveHeldWakes(AdmissionHold.EXTRA_PASS_SOURCE) }
        }
    }

    /**
     * KEEPS a background admission that could not run, as an envelope wake that an event replays
     * ([AdmissionHold], [HeldFrames.Admission.HELD_FOR_EVENT]). An unreachable server also arms the
     * network's recovery watch: the event that changes it. A request that arrived without an envelope
     * (a full push) has no replay to keep and is said.
     */
    private fun holdAdmission(
        envelopeId: String?,
        groupId: String,
        requesterUserId: String,
        requesterDeviceId: String,
        askOrder: Long,
        hold: AdmissionHold.End.Hold,
    ) {
        if (envelopeId == null) {
            // A full push (push_mode=full) has no envelope to fetch again: the ordinary case there, said quietly.
            Log.d(TAG, "processWelcomeRequestBackground: ${hold.why} for group=${ConversationRef.of(groupId)} but the request came with no envelope - nothing to keep, left to the foreground") // log-safe: an enum constant's name and a conversation reference
            return
        }
        val key = AdmissionHold.admissionKey(groupId, requesterUserId, requesterDeviceId)
        HeldFrameWorker.hold(
            this,
            HeldFrames.wake(AdmissionHold.heldFields(envelopeId, key, hold.why, HeldFrameWorker.processRun(), askOrder), null, hold.userId),
        )
        Log.iRecorded(TAG, "processWelcomeRequestBackground: ${hold.why} for group=${ConversationRef.of(groupId)} -> kept for a replay by the next event") // log-safe: an enum constant's name and a conversation reference
        if (hold.why == AdmissionHold.Why.UNREACHABLE) watchRecovery()
    }

    private fun admitWelcomeRequest(
        groupId: String,
        requesterUserId: String,
        requesterDeviceId: String,
    ): AdmissionHold.End {
        // File loads (read-only, outside the lock)
        val ctxRead = MlsContextLoader.readPushContext(this)
        val ctx = ctxRead.context
        if (ctx == null) {
            Log.e(TAG, "processWelcomeRequestBackground: push_context.json ${ctxRead.verdict.describe()} -> abort")
            return AdmissionHold.End.Done
        }
        val secret = retrievePushSecret(this)
        if (secret == null) {
            Log.e(TAG, "processWelcomeRequestBackground: pushSecret absent -> abort")
            return AdmissionHold.End.Done
        }
        val filesDir = MlsContextLoader.tauriDataDir(this).also { it.mkdirs() }.absolutePath

        // 0. The state is someone else's right now (`foreground-active`, `warm-process`), a Welcome
        //    built from these very bytes was already refused - as stale, or for this target - or the
        //    target is a NEW PERSON, whose user holds no leaf in this tree and whom
        //    only a member's gesture admits (`newcomer`, recorded so the next ask is a file read).
        //    Either way answering could only be refused again, so no lock and no fetch are spent.
        //    mls.bin is replaced by rename, so this read is whole.
        val current = MlsContextLoader.loadMlsState(this)
        // THE CATCH-UP PLAN, read at most once per run: this phone's epoch for the group and the group's
        // commits since it, with the epochs of the frames still queued for this device ([AdmissionCatchUp]).
        // HTTP, outside every lock. Asked for by the stale memo below (which holds only while the
        // known commits do not reach the epoch it recorded) and by the prepare.
        var planned: AdmissionCatchUp.Plan? = null
        fun catchUpPlan(): AdmissionCatchUp.Plan {
            planned?.let { return it }
            val epoch = withMlsStateLock(5) {
                val stateBytes = MlsContextLoader.loadMlsState(this) ?: return@withMlsStateLock -1L
                nativeGroupEpochWithKey(stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId)
            }
            val plan = when {
                epoch == null -> AdmissionCatchUp.Plan.Stop(AdmissionHold.afterStateLockBusy(ctx.userId), "the MLS state lock was not acquired for the epoch read")
                epoch < 0 -> AdmissionCatchUp.plan(ServerFetch.Answered(0), epoch, ctx.userId)
                else -> AdmissionCatchUp.plan(postPushCommits(groupId, epoch, ctx, secret), epoch, ctx.userId)
            }
            planned = plan
            when (plan) {
                is AdmissionCatchUp.Plan.Stop -> Log.w(TAG, "processWelcomeRequestBackground: catch-up plan for group=${ConversationRef.of(groupId)}: ${plan.why} -> ${plan.end}") // log-safe: a conversation reference, a fixed phrase with an exception class name or an epoch number
                is AdmissionCatchUp.Plan.Proceed -> Log.d(TAG, "processWelcomeRequestBackground: epoch=$epoch group=${ConversationRef.of(groupId)} reaches ${plan.reached} with the commits fetched") // log-safe: epoch numbers and a conversation reference
            }
            return plan
        }
        var known = current?.let {
            nativeWelcomeRequestRefusedBeforeTheLock(
                filesDir, it, ctx.deviceKeyB64, ctx.userId, ctx.deviceId,
                groupId, "$requesterUserId:$requesterDeviceId", -1L,
            )
        }.orEmpty()
        if (known == "stale-epoch-known") {
            // A MEMO OF A STALE BASE IS MOOT WHEN THE COMMITS WE CAN FETCH REACH THE EPOCH IT RECORDED.
            when (val plan = catchUpPlan()) {
                is AdmissionCatchUp.Plan.Stop -> return plan.end
                is AdmissionCatchUp.Plan.Proceed -> known = nativeWelcomeRequestRefusedBeforeTheLock(
                    filesDir, current!!, ctx.deviceKeyB64, ctx.userId, ctx.deviceId,
                    groupId, "$requesterUserId:$requesterDeviceId", plan.reached,
                )
            }
        }
        if (known.isNotEmpty()) {
            val line = "processWelcomeRequestBackground: group=$groupId target=$requesterUserId:$requesterDeviceId refused before the lock ($known) from this mls.bin -> not answered"
            // A new person, or a state that is someone else's now, is the ordinary case: said quietly.
            if (BackgroundWelcomeAnswer.preLockRefusalIsOrdinary(known)) Log.d(TAG, line) else Log.i(TAG, line)
            // A state the app owns right now (warm process, app in front) is no verdict on the request: kept.
            return AdmissionHold.afterPreLockRefusal(known, ctx.userId)
        }

        // 1. Acquire the Redis add-lock (HTTP, ONE request, no retry) - outside MlsStateLock
        // The answer is typed (AddLockAnswer). A refusal is logged and leaves the welcome_request to
        // the foreground's next load or to another member: no sleep, no clock.
        val hold: AddLockHold = when (val step = BackgroundWelcomeAnswer.acquireLockOnce { acquireAddLock(ctx, secret, groupId) }) {
            is BackgroundWelcomeAnswer.LockStep.Held -> AddLockHold(step.token)
            is BackgroundWelcomeAnswer.LockStep.NotHeld -> {
                val end = AdmissionHold.afterLockStep(step, ctx.userId)
                val next = when {
                    end is AdmissionHold.End.Hold -> "kept for a replay by the next event"
                    // A HELD LOCK IS ANOTHER MEMBER'S ADD IN FLIGHT (every member's phone is woken for one request, one wins the lock): it answers the request, or its release re-wakes the group for a refused one. Said so, since "left to the foreground" read as a request nobody answers.
                    step.answer is AddLockAnswer.Held -> "not retried, another holder is adding (the winner answers; a refusal by a shut phone re-wakes the group on release)"
                    else -> "not retried, left to the foreground"
                }
                Log.w(TAG, "processWelcomeRequestBackground: add-lock not acquired for group=${ConversationRef.of(groupId)} (${step.answer}) -> $next") // log-safe: AddLockAnswer holds an HTTP status or an exception class name, never content
                return end
            }
        }
        Log.d(TAG, "processWelcomeRequestBackground: Redis lock acquired for group=$groupId")

        var refusalToReport: String? = null
        try {
            // 2. Fetch the requester's key package (HTTP) - outside MlsStateLock
            val fetched = fetchKeyPackage(ctx, secret, requesterUserId, requesterDeviceId)
            if (fetched !is ServerFetch.Got) {
                val end = AdmissionHold.afterKeyPackageFetch(fetched, ctx.userId)
                // A server never reached is no verdict on the target: kept. An answer without a package is.
                if (end is AdmissionHold.End.Hold) Log.w(TAG, "processWelcomeRequestBackground: keyPackage fetch for $requesterUserId:$requesterDeviceId could not reach the server ($fetched) -> kept for a replay") // log-safe: opaque device ids and a ServerFetch (an HTTP status or an exception class name), never content
                else Log.e(TAG, "processWelcomeRequestBackground: keyPackage not found for $requesterUserId:$requesterDeviceId ($fetched) -> abort") // log-safe: opaque device ids and a ServerFetch (an HTTP status or an exception class name), never content
                return end
            }
            val keyPackage = fetched.body
            Log.d(TAG, "processWelcomeRequestBackground: keyPackage fetched (${keyPackage.length} chars)")

            // 2b. THE STALE BASE: a phone behind its group would build the Add on an epoch the gate
            //     refuses (`epoch_mismatch`). The plan (read once, above) names the commits to apply in
            //     memory and the epochs of the frames still queued for this device; the prepare applies
            //     them only where no queued frame would be stranded (`catch-up-too-far` otherwise).
            val plan = when (val p = catchUpPlan()) {
                is AdmissionCatchUp.Plan.Stop -> return p.end
                is AdmissionCatchUp.Plan.Proceed -> p
            }

            // 3. Stage the Add in mls.bin via Rust JNI (compare-and-swap) - MlsStateLock only here.
            // tryLock may throw InterruptedException if the FCM thread is interrupted by Android.
            val result = withMlsStateLock(10) {
                val stateBytes = MlsContextLoader.loadMlsState(this)
                    ?: return@withMlsStateLock JSONObject().put("ok", false).put("reason", BackgroundWelcomeAnswer.STATE_ABSENT)
                JSONObject(nativePrepareWelcomeBackground(
                    filesDir, stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId,
                    groupId, "$requesterUserId:$requesterDeviceId", keyPackage, plan.commitsJson, plan.queuedEpochsJson,
                ))
            }
            if (result == null) {
                // The lock is the only thing that answers null now: a fact about this phone, kept.
                Log.w(TAG, "processWelcomeRequestBackground: MlsStateLock not acquired -> kept for a replay")
                return AdmissionHold.afterStateLockBusy(ctx.userId)
            }
            if (!result.optBoolean("ok", false)) {
                // A TOKEN, never prose: `stale-epoch-known`, `already-member`, `foreground-active`, ...
                // The ordinary ones are said quietly, only an unexpected one accuses
                // ([BackgroundWelcomeAnswer.prepareRefusalLevel]).
                val reason = result.optString("reason", "unspecified")
                val line = "processWelcomeRequestBackground: not prepared reason=$reason group=$groupId -> nothing sent"
                when (BackgroundWelcomeAnswer.prepareRefusalLevel(reason)) {
                    BackgroundWelcomeAnswer.Level.DEBUG -> Log.d(TAG, line)
                    BackgroundWelcomeAnswer.Level.WARN -> Log.w(TAG, line)
                    BackgroundWelcomeAnswer.Level.ERROR -> Log.e(TAG, line)
                }
                // A phone behind its group refused before any commit: the server saw nothing, so it must
                // be told - but only AFTER this phone releases the add-lock (the `finally` below): a device
                // woken while it is still held reads `acquired=false` and drops the request.
                refusalToReport = reason
                // The app may have opened since the pre-lock read: the same two tokens keep the request.
                return AdmissionHold.afterPrepareRefusal(reason, ctx.userId)
            }
            val welcomePayload  = result.getString("welcome")
            val ratchetTree     = result.optString("ratchetTree").takeIf { it.isNotEmpty() && it != "null" }
            val commitPayload   = result.getString("commit")
            val baseEpoch       = result.getLong("baseEpoch")
            // The external-join base of the epoch this commit creates: published by the server in
            // the advance's own transaction, as the foreground's commit carries it (COMM-22).
            val groupInfo       = result.optString("groupInfo").takeIf { it.isNotEmpty() }
            Log.d(TAG, "processWelcomeRequestBackground: Welcome staged, commit=${commitPayload.take(16)}… baseEpoch=$baseEpoch")

            // 4. Send Welcome + commit to the backend (HTTP) - outside MlsStateLock
            val outcome = sendWelcomeAndCommit(
                ctx, secret, groupId,
                requesterUserId, requesterDeviceId,
                welcomePayload, ratchetTree, commitPayload, baseEpoch, groupInfo,
            )
            // A commit the gate refused because this phone is behind (`epoch_mismatch`, a strand) is reported
            // like a prepare refusal, after the release: the server no longer wakes on its own.
            BackgroundWelcomeAnswer.commitRefusalToReport(outcome)?.let { refusalToReport = it }
            val line = "processWelcomeRequestBackground: group=$groupId target=$requesterUserId:$requesterDeviceId " +
                BackgroundWelcomeAnswer.describe(outcome, baseEpoch)

            // 5. Merge or clear the stage, by the answer's TYPE. The decision - including leaving the
            //    stage to the foreground when no answer was read or the lock is busy - is
            //    [BackgroundWelcomeAnswer.apply], tested on the JVM; this only wires the JNI to it.
            //    The state is loaded under the lock at THIS moment, so a foreground that ran inside
            //    the round trip (and loaded the stage) is settled from what it wrote.
            fun settleNative(accepted: Boolean, staleBase: Long?, serverEpoch: Long?, targetRefused: Boolean) =
                withMlsStateLock(10) {
                    val stateBytes = MlsContextLoader.loadMlsState(this)
                        ?: return@withMlsStateLock BackgroundWelcomeAnswer.SettleReport(false, BackgroundWelcomeAnswer.STATE_ABSENT)
                    val json = JSONObject(nativeSettleBackgroundWelcome(
                        filesDir, stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId,
                        groupId, commitPayload, baseEpoch, accepted,
                        staleBase ?: -1L, serverEpoch ?: -1L,
                        if (targetRefused) "$requesterUserId:$requesterDeviceId" else null,
                    ))
                    BackgroundWelcomeAnswer.SettleReport(
                        ok = json.optBoolean("ok", false),
                        reason = json.optString("reason").takeIf { it.isNotEmpty() },
                    )
                }
            val staged = object : BackgroundWelcomeAnswer.StagedWelcome {
                override fun merge() = settleNative(true, null, null, false)

                override fun clear(staleBase: Long?, serverEpoch: Long?, targetRefused: Boolean) =
                    settleNative(false, staleBase, serverEpoch, targetRefused)
            }
            val applied = BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(outcome, baseEpoch), staged)
            val (level, suffix) = BackgroundWelcomeAnswer.report(applied)
            when (level) {
                BackgroundWelcomeAnswer.Level.DEBUG -> Log.d(TAG, "$line - $suffix")
                BackgroundWelcomeAnswer.Level.WARN -> Log.w(TAG, "$line - $suffix")
                BackgroundWelcomeAnswer.Level.ERROR -> Log.e(TAG, "$line - $suffix")
            }
            // The device this phone just admitted may be a new device of its OWN account: the local
            // notification is raised only once the server ACCEPTED the commit - it admitted the
            // device, whether or not this phone could install its own copy. A refused Add's events
            // lived only in the discarded staged state, so nobody announces them.
            if (outcome is BackgroundWelcomeAnswer.Outcome.Accepted) {
                announceOwnDevicesAdded(result, "processWelcomeRequestBackground")
            }
            return AdmissionHold.End.Done
        } finally {
            // 6. Release the Redis lock in all cases
            BackgroundWelcomeAnswer.releaseThenReport(
                release = {
                    val released = releaseAddLock(ctx, secret, groupId, hold.token)
                    if (released) Log.d(TAG, "processWelcomeRequestBackground: Redis lock released for group=$groupId")
                    released
                },
                reason = refusalToReport,
                report = { reportAdmissionRefused(ctx, secret, groupId, requesterUserId, requesterDeviceId, it) },
                onNotReleased = {
                    Log.e(TAG, "processWelcomeRequestBackground: add-lock NOT released for group=$groupId, so the refusal ($it) is NOT reported - the request waits for this phone's app") // log-safe: a group id and a refusal token
                },
            )
            // 7. Opportunistic: this device may also have pending messages - try to send them
            //    now that the app is awake, and notify if any remain.
            val remaining = drainOutboxBackground(this, this, ctx)
            maybeNotifyPendingSync(remaining)
        }
    }

    /**
     * Tells the server this phone refused a welcome request on its own ([reason], one of
     * [BackgroundWelcomeAnswer.REPORTED_REFUSALS]), so it wakes the group's other current devices
     * (`POST mls/push/admission-refused`, PushSecret). Best effort and never retried here: the server
     * answers once per epoch, and a lost report leaves the request to this phone's app as before.
     */
    private fun reportAdmissionRefused(
        ctx: PushContext,
        secret: String,
        groupId: String,
        requesterUserId: String,
        requesterDeviceId: String,
        reason: String,
    ) {
        Log.d(TAG, "reportAdmissionRefused: group=$groupId reason=$reason")
        val body = JSONObject()
            .put("userId", ctx.userId)
            .put("deviceId", ctx.deviceId)
            .put("groupId", groupId)
            .put("requesterUserId", requesterUserId)
            .put("requesterDeviceId", requesterDeviceId)
            .put("refusal", reason)
        val (status, json) = postPushSecretJson(ctx, secret, "admission-refused", body)
        if (status == null) {
            Log.w(TAG, "reportAdmissionRefused: no answer for group=$groupId reason=$reason - the request waits for this phone's app")
        } else if (status !in 200..299) {
            Log.w(TAG, "reportAdmissionRefused: HTTP $status for group=$groupId reason=$reason - nobody re-notified")
        } else {
            Log.d(TAG, "reportAdmissionRefused: group=$groupId reported, the wake runs on the server")
        }
    }

    /**
     * An add lock this service holds. [token] names THIS acquisition, so its release can never free
     * another one of the same device (the foreground's); `null` only from a server that predates it.
     */
    private class AddLockHold(val token: String?)

    /** Acquires the Redis add-lock via the PushSecret endpoint. The answer is classified where it is thrown ([AddLockAnswer]). */
    private fun acquireAddLock(ctx: PushContext, secret: String, groupId: String): AddLockAnswer {
        Log.d(TAG, "acquireAddLock: asking group=${ConversationRef.of(groupId)}")
        return try {
            val url = URL("${ctx.baseUrl}/api/mls/push/acquire-add-lock")
            val body = JSONObject().apply {
                put("userId", ctx.userId)
                put("deviceId", ctx.deviceId)
                put("groupId", groupId)
            }.toString()
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "POST"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(body.toByteArray()) }
                val code = conn.responseCode
                Log.d(TAG, "acquireAddLock: HTTP $code group=${ConversationRef.of(groupId)}")
                // The body is read only from a 201: a 4xx/5xx has no readable inputStream, and its
                // IOException must not be taken for a network failure.
                if (code != 201) {
                    AddLockAnswer.ofResponse(code, false, null)
                } else {
                    val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
                    AddLockAnswer.ofResponse(code, json.optBoolean("acquired", false), json.optString("token"))
                }
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            val answer = AddLockAnswer.ofThrowable(e)
            Log.e(TAG, "acquireAddLock: exception: ${e.javaClass.simpleName} -> $answer") // log-safe: AddLockAnswer holds an HTTP status or an exception class name, never content
            answer
        }
    }

    /**
     * Releases the Redis add-lock via the PushSecret endpoint: the acquisition [token] names, or - with
     * no token, from a server that predates it - any lock of this device (the legacy release).
     */
    private fun releaseAddLock(ctx: PushContext, secret: String, groupId: String, token: String?): Boolean {
        return try {
            val url  = URL("${ctx.baseUrl}/api/mls/push/release-add-lock")
            val body = JSONObject().apply {
                put("userId", ctx.userId)
                put("deviceId", ctx.deviceId)
                put("groupId", groupId)
                if (token != null) put("token", token)
            }.toString()
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "DELETE"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(body.toByteArray()) }
                val code = conn.responseCode
                Log.d(TAG, "releaseAddLock: HTTP $code group=$groupId by=${if (token != null) "token" else "owner-legacy"}")
                // THE ANSWER IS THE BODY, NOT THE STATUS: the server answers 200 `{released:false}` when the
                // token no longer matches (the hold lapsed after its expiry and another device may hold the
                // lock now). Only `released === true` is a lock that is really free.
                val ok = code in 200..299 && BackgroundWelcomeAnswer.releaseTookEffect(
                    conn.inputStream.bufferedReader().use { it.readText() },
                )
                if (code !in 200..299) {
                    Log.w(TAG, "releaseAddLock: HTTP $code group=$groupId - the add-lock was NOT released")
                } else if (!ok) {
                    Log.w(TAG, "releaseAddLock: group=$groupId - the hold had already lapsed (released=false), nothing reported")
                }
                ok
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Log.e(TAG, "releaseAddLock: exception: ${e.javaClass.simpleName}")
            false
        }
    }

    /**
     * Fetches the MLS KeyPackage (base64) of a target device via the PushSecret endpoint: [ServerFetch.Got]
     * with the package, or WHY not ([ServerFetch.Unreachable] is a server never reached, which keeps the request).
     */
    private fun fetchKeyPackage(
        ctx: PushContext,
        secret: String,
        targetUserId: String,
        targetDeviceId: String,
    ): ServerFetch {
        return try {
            val url = URL(
                "${ctx.baseUrl}/api/mls/push/key-package" +
                "?requesterId=${java.net.URLEncoder.encode(ctx.userId, "UTF-8")}" +
                "&deviceId=${java.net.URLEncoder.encode(ctx.deviceId, "UTF-8")}" +
                "&targetUserId=${java.net.URLEncoder.encode(targetUserId, "UTF-8")}" +
                "&targetDeviceId=${java.net.URLEncoder.encode(targetDeviceId, "UTF-8")}"
            )
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "GET"
                setRequestProperty("Authorization", "PushSecret $secret")
            }
            try {
                val code = conn.responseCode
                if (code != 200) {
                    Log.e(TAG, "fetchKeyPackage: HTTP $code target=$targetUserId:$targetDeviceId")
                    ServerFetch.Answered(code)
                } else {
                    val text = conn.inputStream.bufferedReader().use { it.readText() }
                    val keyPackage = JSONObject(text).optString("keyPackage").takeIf { it.isNotEmpty() }
                    if (keyPackage != null) ServerFetch.Got(keyPackage) else ServerFetch.Answered(code)
                }
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            // Classified at the throw: a transport failure is no answer about the target, a malformed body is.
            Log.e(TAG, "fetchKeyPackage: exception: ${e.javaClass.simpleName}")
            ServerFetch.ofThrowable(e)
        }
    }

    /**
     * Sends the Welcome and its commit to the backend, and answers WHAT HAPPENED, classified by the
     * body's `status` token ([BackgroundWelcomeAnswer.classify]) - never by the status code alone,
     * which said 201 for a refusal on the server of 2026-10-22.
     */
    private fun sendWelcomeAndCommit(
        ctx: PushContext,
        secret: String,
        groupId: String,
        targetUserId: String,
        targetDeviceId: String,
        welcomePayload: String,
        ratchetTree: String?,
        commitPayload: String,
        baseEpoch: Long,
        groupInfo: String?,
    ): BackgroundWelcomeAnswer.Outcome {
        return try {
            val url = URL("${ctx.baseUrl}/api/mls/push/send-welcome-and-commit")
            val body = JSONObject().apply {
                put("userId", ctx.userId)
                put("deviceId", ctx.deviceId)
                put("groupId", groupId)
                put("targetUserId", targetUserId)
                put("targetDeviceId", targetDeviceId)
                put("welcomePayload", welcomePayload)
                put("ratchetTreePayload", if (ratchetTree != null) ratchetTree else JSONObject.NULL)
                put("commitPayload", commitPayload)
                put("baseEpoch", baseEpoch)
                if (groupInfo != null) put("groupInfo", groupInfo)
            }.toString()
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 10_000
                readTimeout    = 10_000
                requestMethod  = "POST"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(body.toByteArray()) }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader()?.use { it.readText() }
                val json = try { text?.let { JSONObject(it) } } catch (e: Exception) { null }
                Log.d(TAG, "sendWelcomeAndCommit: HTTP $code status=${json?.optString("status")} group=$groupId target=$targetUserId:$targetDeviceId")
                BackgroundWelcomeAnswer.classify(
                    code,
                    json?.optString("status")?.takeIf { it.isNotEmpty() },
                    json?.optString("reason")?.takeIf { it.isNotEmpty() },
                    json?.takeIf { it.has("currentEpoch") && !it.isNull("currentEpoch") }?.optLong("currentEpoch"),
                )
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Log.e(TAG, "sendWelcomeAndCommit: exception: ${e.javaClass.simpleName}")
            BackgroundWelcomeAnswer.classify(null, null, null, null)
        }
    }

    // --- MLS decryption --------------------------------------------------------

    /**
     * Attempts to decrypt an MLS message in exclusive mode (MLS_LOCK).
     * The lock is acquired ONLY for mls.bin access and the JNI Argon2 - never
     * during the HTTP calls (fetchProtoFromBackend), so as not to block the other
     * FCM threads for the 5-11s a slow network fetch can take.
     */
    /**
     * Has the foreground MLS engine taken over since this push was accepted for processing?
     *
     * THE GUARD IN `onMessageReceived` IS EVALUATED ONCE, AND THE WORK IT GUARDS RUNS FOR MINUTES.
     * That is the whole defect. Five pushes land in the same second when the radios come back; they
     * are processed one at a time behind [MlsStateLock], and each costs an Argon2 round trip - on a
     * Mi 9T, roughly thirty seconds each. The user opens the app somewhere inside that queue, the
     * WebView engine reconnects its WebSocket and drains the same frames, and every remaining push
     * in the backlog then decrypts against a ratchet the foreground has already advanced.
     *
     * MEASURED, NOT REASONED (NOTIF-10, 2026-09-07 02:09-02:10). All five pushes arrive at
     * 02:09:28. At 02:10:07 the service logs `showNotification: app in foreground -> notification
     * suppressed`, so the foreground had arrived - and the very next push still went into the JNI
     * and came back `SecretReuseError` at 02:10:13. The guard had said yes forty seconds earlier.
     *
     * SO IT IS RE-ASKED HERE, WHICH IS WHERE THE DECISION ACTUALLY IS: under the lock, immediately
     * before the state is read and rewritten, and after every wait that could have let the world
     * change (the proto fetch is up to 11 s, the lock up to 5 s). Two engines with no shared lock
     * writing one `mls.bin` is what the guard exists to prevent, and its own comment lists the
     * price: lost KeyPackages, epoch gaps, `UseAfterEviction`.
     *
     * RETURNING null IS NOT A LOSS. The foreground engine has the frame - that is the premise of
     * this check - and the WorkManager fallback is where work with no deadline belongs.
     */
    private fun foregroundTookOver(where: String): Boolean {
        if (!MainActivity.isInForeground) return false
        Log.d(TAG, "$where: foreground took over while this push waited -> yielding the MLS state to it")
        return true
    }

    /**
     * WHAT A PUSH DECRYPT ACTUALLY ANSWERS - four outcomes that a nullable message collapsed into one.
     *
     * `tryDecrypt` returned `DecryptedMessage?`, so FIVE different answers arrived at the caller as
     * the same `null`: the crypto refused, the frame decrypted and carries nothing to render, the
     * foreground engine took the frame, the state was unreadable, the proto could not be fetched.
     * The recovery ladder below reads that null and states its premise out loud - *"the group exists
     * locally: the only plausible reason for a direct failure is an epoch gap"* - which is true of
     * exactly one of them.
     *
     * MEASURED ON NOTIF-11, 2026-09-07, AND IT IS WHAT MAKES THAT ROW FAIL. Every message to this
     * device arrives twice: a visible push and a silent companion frame. The silent one DECRYPTS
     * (`reason=plaintext-not-renderable`, which `background.rs` returns only after
     * `process_incoming_message` has succeeded), carries nothing to show, and was then run through
     * the whole epoch-gap ladder: `groupLocality` loads the 8 MB `mls.bin` to read an epoch, the
     * catch-up loads it AGAIN to ask the backend for commits, the backend answers **0 commits since
     * epoch 139** - which `mls_group_info` had said all along - and the frame is finally dropped with
     * `Silent push decryption failed`. **Thirty-two seconds of MLS work per message, on a frame that
     * had nothing wrong with it**, all of it serialised on the one push lane. Message 1 notified at
     * 09:14:26 and message 2 at 09:16:26; the row's window closed long before message 3.
     *
     * So the distinction is carried from where it is KNOWN. `background.rs` already names each
     * refusal; this is the type that keeps the name until the decision is made.
     */
    private sealed interface PushDecrypt {
        /** An application message, ready to notify with. */
        class Message(val msg: DecryptedMessage) : PushDecrypt

        /**
         * The frame decrypted and there is nothing to render - a commit or proposal applied, or a
         * plaintext with no renderable body.
         *
         * **NO CATCH-UP CAN HELP THIS AND NEITHER CAN THE WORKER.** The read-only push path never
         * persists `mls.bin` (`background.rs` says so in its own header), so the on-disk state is
         * untouched, there is no epoch gap to close, and retrying will produce the same
         * unrenderable plaintext. A visible push still owes the user a generic notification; a
         * silent one owes nothing at all.
         *
         * [reason] is the producer's token, carried rather than collapsed: a control frame holds no
         * message, the other reasons hold one this path cannot draw - and a replay must not remove
         * the generic line of a real message ([UnshownReason]).
         */
        class NothingToRender(
            val reason: UnshownReason,
            /**
             * The `nameStatement` a SILENT name frame (`groupNamed`) carried, as Rust read it: the
             * frame draws nothing but still names its group, so the names copy learns it
             * ([learnSilentGroupName], [NameLesson]). Null for every other reason.
             */
            val nameStatementJson: String? = null,
        ) : PushDecrypt

        /**
         * The foreground engine holds this frame - see `foregroundTookOver`.
         *
         * Read from the FACT rather than re-derived: the caller used to re-read
         * `MainActivity.isInForeground` after the fact, which answers a question about NOW over a
         * decision taken up to ten seconds earlier.
         */
        object Yielded : PushDecrypt

        /**
         * The frame carried Graine key material - one rotation seed, or a catch-up bundle of them.
         *
         * **A SILENT FRAME IS NOT A WORTHLESS ONE, AND THIS IS THE ONE THAT PROVED IT.** A seed
         * minted while this device was shut arrives here and nowhere else: dropped, every message
         * of that session shows the generic salon body for ever, because [graineSeedHeld] has
         * nothing to find and the app only rebuilds the mirror when it is next opened.
         *
         * It renders nothing - there is no message in it - so it is NOT [NothingToRender]: that
         * one says "done, nothing owed", and this one owes a write. `seedsJson` is carried rather
         * than acted on here so the parse stays a parse; the handler absorbs it.
         */
        class KeyMaterial(val seedsJson: String) : PushDecrypt

        /**
         * Nothing could be decrypted - the crypto refused, the state was unreadable, the proto could
         * not be fetched, or the lock was held. **The only outcome the recovery ladder can help**,
         * and the only one `MlsBackgroundWorker` is enqueued for - which sweeps the pending DB and
         * does NOT retry the frame; the app's drain reads it.
         */
        object Refused : PushDecrypt

        /**
         * The server could not be reached ([ServerFetch.Unreachable]) - for the frame's ciphertext, or
         * for the commits that would close an epoch gap. Nothing is wrong with the frame or the state.
         *
         * **NOT [Refused], BECAUSE NOTHING IS WRONG WITH THE FRAME OR THE STATE.** It was `Refused`
         * until 2026-11-25, so a DNS failure enqueued `MlsBackgroundWorker` - a DB sweep that never
         * fetches, decrypts or re-posts - under the line `Decryption failed`, and the generic banner
         * stayed until the app was opened. A visible push still posts that banner; the frame is then
         * held ([HeldFrames]) and replayed by [HeldFrameWorker] once a network is back, and the real
         * line replaces the generic one.
         */
        object Unreachable : PushDecrypt

        /**
         * The MLS state lock was held by another thread for the whole wait (`tryDecrypt`'s tryLock,
         * the catch-up's `withMlsStateLock`, or `groupLocality`'s - [GroupLocality.BUSY]).
         *
         * **NOT [Refused]: IT IS A FACT ABOUT THE LOCK, NOT THE FRAME** (2026-11-25). Read as a
         * refusal, a replay of a held frame dropped the frame and accused it at WARN. A visible push
         * holds it like [Unreachable], and the replay keeps it and retries.
         */
        object StateBusy : PushDecrypt

        /**
         * MLS refused the frame at an epoch this device already holds - a spent generation, a
         * same-epoch refusal, a past epoch, our own frame, an eviction (`background.rs`
         * `refused_by_mls`, reason `mls-refused-for-good`).
         *
         * **NOT [Refused], BECAUSE NOTHING THE LADDER DOES CAN READ IT.** A catch-up applies
         * commits, which build the NEXT epoch and leave this one's secrets as they were, and the
         * worker loads the same `mls.bin`. Both used to run on it anyway - `catchup: no commit to
         * catch up -> fallback`, then an enqueue that did nothing - once per such message. A
         * visible push still owes the generic banner: there IS a message, only not for this state.
         */
        object RefusedForGood : PushDecrypt
    }

    private fun tryDecrypt(
        queuedMessageId: String?,
        groupId: String,
        inlineProto: String?,
        senderId: String,
    ): PushDecrypt {
        // The id is only what FETCHES a proto that did not travel inline. A seed frame riding on a
        // salon push (channel-encryption §19) has no queued row of its own and needs none.
        if (queuedMessageId == null && inlineProto == null) {
            Log.w(TAG, "tryDecrypt: neither a queuedMessageId nor an inline proto -> abort")
            return PushDecrypt.Refused
        }

        // Load the push context (file read) before the lock - read-only, thread-safe.
        val read = MlsContextLoader.readPushContext(this)
        val ctx = read.context
        if (ctx == null) {
            Log.e(TAG, "tryDecrypt: push_context.json ${read.verdict.describe()} -> abort")
            return PushDecrypt.Refused
        }

        // Fetch the proto BEFORE acquiring MlsStateLock: fetchProtoFromBackend can take
        // up to ~11s (2 attempts x 5s timeout + 1s sleep). Holding the lock during that
        // time would block tryDecrypt on the other threads for the whole duration.
        val protoB64: String = inlineProto
            ?: when (val fetched = fetchProtoFromBackend(queuedMessageId!!, ctx)) {
                is ServerFetch.Got -> fetched.body
                // A server that could not be reached says nothing about the frame: held, not refused.
                is ServerFetch.Unreachable -> return PushDecrypt.Unreachable
                is ServerFetch.Answered, is ServerFetch.Unreadable -> {
                    Log.e(TAG, "tryDecrypt: fetchProtoFromBackend failed ($fetched)") // log-safe: a ServerFetch carrying an HTTP status or an exception class name
                    return PushDecrypt.Refused
                }
            }

        // Acquire the lock only for mls.bin + Argon2/JNI (~3-5s max).
        // tryLock may throw InterruptedException if the thread is interrupted by Android
        // under memory pressure. We restore the interrupt flag so as not to swallow it.
        val lockAcquired = try {
            MlsStateLock.LOCK.tryLock(5, java.util.concurrent.TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            Log.e(TAG, "tryDecrypt: thread interrupted during tryLock MlsStateLock: ${e.message}") // log-safe: message of a system or native call (InterruptedException); this try parses and names no user input
            return PushDecrypt.StateBusy
        }
        if (!lockAcquired) {
            Log.w(TAG, "tryDecrypt: MlsStateLock not acquired after 5s -> StateBusy (another thread is decrypting)")
            return PushDecrypt.StateBusy
        }
        try {
            if (foregroundTookOver("tryDecrypt")) return PushDecrypt.Yielded
            val stateBytes = MlsContextLoader.loadMlsState(this)
            if (stateBytes == null) {
                Log.e(TAG, "tryDecrypt: mls.bin absent -> abort")
                return PushDecrypt.Refused
            }
            Log.d(TAG, "tryDecrypt: MLS state loaded (${stateBytes.size} bytes), userId=${ctx.userId} deviceId=${ctx.deviceId}")
            return decryptProto(
                stateBytes, ctx.userId, ctx.deviceId, groupId, protoB64,
                senderId = senderId,
                deviceKeyB64 = ctx.deviceKeyB64,
                locale = ctx.locale,
            )
        } finally {
            MlsStateLock.LOCK.unlock()
        }
    }

    /**
     * A CONTENT-FREE WAKE-UP PUSH: fetch what the server kept, then dispatch it as the full push
     * (owner, 2026-11-02; docs/wiki/backlog.d/push-payloads-content-free-push.md).
     *
     * THE FETCH IS OFF THE MLS LANE, THE DISPATCH ON IT, IN ARRIVAL ORDER - WITH EVERY OTHER PUSH. A
     * ticket is taken here, on FCM's thread; every full push bound for the lane takes one too
     * ([runSerializedWithWakeLock]). The fetch runs on [WAKE_FETCH_POOL], and [WAKE_ORDER] releases
     * the results in ticket order - so a Welcome sent as a wake is still joined before the salon push
     * that arrived after it, and the lane is never held by a round trip.
     *
     * THE DEADLINE COUNTS FROM ARRIVAL. [WakeOrder.arrive] schedules it here, [WAKE_FETCH_DEADLINE_MS]
     * from now, so the ticket is settled within that bound whatever the fetch is doing - waiting for a
     * thread, running, stuck - and a push behind it waits at most that long. One request, no retry:
     * the fetch gets [WAKE_FETCH_BUDGET_MS] from the same arrival, strictly less, so it normally
     * settles its own ticket first; the ticket is also settled here if the fetch cannot be scheduled,
     * and at once if the deadline cannot. Both are counted in awake time (`System.nanoTime`).
     *
     * A FAILED FETCH IS NEVER DRAWN AS THE GENERIC TEXT. It is logged at ERROR with its stage, and a
     * visible frame gets a notification that SAYS the message could not be loaded; a silent one gets
     * the line only. A fetch the server never answered ([WakeAnswer.Outcome.Failed.unanswered])
     * is HELD and replayed once a network is back ([HeldFrameWorker]); any other failure leaves the
     * row queued for the next open.
     *
     * A WAKE NAMES ONE OF TWO IDS ([WakeAnswer.refOf]): `queuedMessageId` (an MLS row, the path
     * above) or `envelopeId` (WP-W4, `wakeVersion` 2: a `sendPushToUser` push or a welcome request the
     * server stored). An envelope is fetched even with the app in front, its answer - the full push's
     * data map - goes through [dispatchPush] in this wake's [WAKE_ORDER] turn, and a held one is
     * replayed the same way ([HeldFrames.WakeStep.Dispatch]). Its counts are the server's, never the
     * device report's (G6 measures the visible MLS wakes).
     */
    private fun onWakePush(data: Map<String, String>) {
        val ref = WakeAnswer.refOf(data)
        // AN ENVELOPE WAKE (`wakeVersion` 2): the push is a `sendPushToUser` one or a welcome request,
        // whose answer is dispatched as the full push. It is counted by the SERVER under its own code
        // (`envelope`) and never by the device report, which measures the visible MLS wakes (G6).
        val envelope = ref?.source == WakeAnswer.Source.ENVELOPE
        val wakeId = ref?.tag ?: "none"
        val silent = data["silent"] == "true"
        // The conversation is kept at "mentions": a failure cannot know whether this frame mentions
        // the user, so it must not ring for it (the bit Apple reads as `passive`).
        val mentionsOnly = data["notifLevel"] == "mentions"
        // Counted before anything can stop it, so every later event is what became of one of these.
        if (!envelope) countWake(silent, WakeReport.Event.RECEIVED)
        if (PushRegistrationEnd.isSignedOut(this)) {
            Log.w(TAG, "[PUSH_WAKE] dropped $wakeId - this device is signed out, no account owns its pushes")
            return
        }
        // The foreground engine drains the queue over its WebSocket; fetching here would only race it.
        // An ENVELOPE is fetched in front too: it names no kind, and some kinds act in front (a post,
        // a form reminder, a salon read - [ForegroundGuard]), which only the fetched type can tell.
        if (MainActivity.isInForeground && !envelope) {
            Log.d(TAG, "[PUSH_WAKE] app in foreground -> the WebSocket delivers $wakeId, nothing fetched")
            countWake(silent, WakeReport.Event.FOREGROUND)
            // A wake names no conversation (its payload carries nothing); a silent one announces nothing.
            if (!silent) recordShowOutcome(PushShowOutcome.Outcome.SUPPRESSED_FOREGROUND_WAKE, null, null)
            return
        }
        if (ref == null) {
            Log.e(TAG, "[PUSH_WAKE] a wake push naming no single id (neither or both of queuedMessageId and envelopeId) - nothing to fetch (server defect) silent=$silent")
            if (!silent) runWithWakeLock("fcm_wake_unavailable") { wakeLineShade(mentionsOnly).post() }
            return
        }
        // A WAKE NAMES NO ACCOUNT: an envelope is bound to the one `push_context.json` names AT ARRIVAL,
        // and its dispatch asks that it still does ([WakeAnswer.sameAccount]).
        val arrivedFor = if (envelope) MlsContextLoader.loadUserId(this) else null
        if (envelope) Log.d(TAG, "[PUSH_WAKE] envelope wake $wakeId silent=$silent foreground=${MainActivity.isInForeground} - fetched, then routed by its type")
        arriveWake(ref, silent, replay = false) { outcome ->
            onWakeFetched(data, ref, silent, mentionsOnly, outcome, arrivedFor)
        }.fetch()
    }

    /**
     * ONE WAKE TAKES ITS PLACE: a [WAKE_ORDER] ticket now, the fetch on [WAKE_FETCH_POOL] - off the
     * lane - and [onSettled] run in ticket order, by the fetch or by the ticket's deadline, whichever
     * comes first. The live push's arrival ([onWakePush]) and a held wake's re-arrival
     * ([rearriveHeldWakes]) are both this, so a replay waits on the network exactly as a push does
     * and never holds the lane for a round trip.
     *
     * @param replay a held wake's re-arrival: its fetch's own failure lines are debug, its replay's one
     *   line being the one that speaks ([finishHeldWake])
     */
    private fun arriveWake(
        ref: WakeAnswer.Ref,
        silent: Boolean,
        replay: Boolean,
        onSettled: (WakeAnswer.Outcome) -> Unit,
    ): WakeTicket {
        val wakeId = ref.tag
        // ONE CLOCK: the deadline's executor counts in `System.nanoTime`, so the fetch's budget does
        // too - both stop in deep sleep, and neither can run out while the other has not.
        val arrivedAtNs = System.nanoTime()
        // THE TICKET IS BOUNDED FROM ARRIVAL: unless its fetch settles it first, its deadline does,
        // [WAKE_FETCH_DEADLINE_MS] from now - whether the fetch is queued behind stuck ones, running,
        // not started yet (a held wake later in its pass) or never scheduled at all.
        val ticket = WAKE_ORDER.arrive(
            onScheduleFailed = { e ->
                Log.e(TAG, "[PUSH_WAKE] deadline NOT scheduled $wakeId (${e.javaClass.simpleName}) - settled as not loaded at once")
            },
        ) {
            onSettled(WakeAnswer.window("deadline"))
        }
        val settle: (WakeAnswer.Outcome) -> Unit = { outcome ->
            try {
                val released = WAKE_ORDER.settle(ticket) { onSettled(outcome) }
                when {
                    // A held wake's settlements are counted by its pass's one line.
                    replay -> Unit
                    released != null ->
                        Log.d(TAG, "[PUSH_WAKE] settled $wakeId ticket=$ticket released=$released waiting=${WAKE_ORDER.waiting()}")
                    // Its deadline already accused it; a failure arriving after says nothing new.
                    outcome is WakeAnswer.Outcome.Failed ->
                        Log.d(TAG, "[PUSH_WAKE] late failure ignored $wakeId ticket=$ticket stage=${outcome.stage}")
                    // A real answer lost to the deadline: the deadline's line said "not loaded", this
                    // says the server had in fact answered - the frame stays queued for the next open.
                    else ->
                        Log.w(TAG, "[PUSH_WAKE] late result DROPPED $wakeId ticket=$ticket outcome=${outcome.javaClass.simpleName} " +
                            "- its deadline settled it first; the frame stays queued for the next open")
                }
            } catch (e: Throwable) {
                Log.e(TAG, "[PUSH_WAKE] a released action threw $wakeId: ${throwableSite(e)}")
            }
        }
        val started = AtomicBoolean(false)
        val fetch = fetch@{
            if (!started.compareAndSet(false, true)) return@fetch
            try {
                WAKE_FETCH_POOL.execute {
                    var outcome: WakeAnswer.Outcome = WakeAnswer.fault("uncaught")
                    var wl: PowerManager.WakeLock? = null
                    try {
                        // What is left of the fetch's budget: a fetch that waited its turn here gets the
                        // remainder, and one whose budget already ran out is not started (its window
                        // closed - no second line here).
                        val remainingMs = WAKE_FETCH_BUDGET_MS - (System.nanoTime() - arrivedAtNs) / 1_000_000L
                        if (remainingMs <= 0) {
                            outcome = WakeAnswer.deadline("queued")
                        } else {
                            wl = (getSystemService(Context.POWER_SERVICE) as PowerManager)
                                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "canari:fcm_wake_fetch")
                            wl.acquire(remainingMs + WAKE_FETCH_WAKELOCK_MARGIN_MS)
                            outcome = fetchWakeFrameWithinDeadline(ref, silent, remainingMs, replay)
                        }
                    } catch (e: Throwable) {
                        Log.e(TAG, "[PUSH_WAKE] fetch threw $wakeId: ${throwableSite(e)}")
                    } finally {
                        settle(outcome)
                        if (wl?.isHeld == true) wl.release()
                    }
                }
            } catch (e: RejectedExecutionException) {
                // Never expected (the pool is never shut down) - and if it ever is, the ticket is settled
                // HERE, so no later push waits even for the deadline.
                Log.e(TAG, "[PUSH_WAKE] fetch NOT scheduled $wakeId: ${e.message}") // log-safe: message of a system or native call (RejectedExecutionException); this try parses and names no user input
                settle(WakeAnswer.fault("not-scheduled"))
            }
        }
        return WakeTicket(fetch, settle)
    }

    /**
     * One wake's place, taken on arrival ([arriveWake]): [fetch] starts its fetch (once), [settle]
     * settles the ticket without one - a held wake its pass leaves untried.
     */
    private class WakeTicket(val fetch: () -> Unit, val settle: (WakeAnswer.Outcome) -> Unit)

    /**
     * [fetchWakeFrame] held to [budgetMs] - what is left of [WAKE_FETCH_BUDGET_MS], itself short of
     * the ticket's deadline - as a whole. Past it the connection is disconnected, the call abandoned
     * on [WAKE_HTTP_POOL], and the fetch is `Failed("deadline-<phase>")`, accused once by
     * [onWakeFetched] - the frame stays queued for the next open.
     */
    private fun fetchWakeFrameWithinDeadline(ref: WakeAnswer.Ref, silent: Boolean, budgetMs: Long, replay: Boolean): WakeAnswer.Outcome {
        val wakeId = ref.tag
        val connection = AtomicReference<HttpURLConnection?>(null)
        // Where the call was when the budget ran out: `connecting` covers the DNS lookup and the TCP
        // and TLS handshakes, `awaiting-response` the request and the status line, `reading-body` the rest.
        val phase = AtomicReference("queued")
        val call = WAKE_HTTP_POOL.submit<WakeAnswer.Outcome> { fetchWakeFrame(ref, silent, connection, phase, replay) }
        return try {
            call.get(budgetMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            // No line here: the outcome carries the phase, and [onWakeFetched] says it once, at ERROR.
            connection.get()?.disconnect()
            call.cancel(true)
            WakeAnswer.deadline(phase.get())
        } catch (e: java.util.concurrent.ExecutionException) {
            Log.e(TAG, "[PUSH_WAKE] fetch threw $wakeId: ${throwableSite(e.cause ?: e)}")
            WakeAnswer.fault("uncaught")
        }
    }

    /**
     * What one wake fetch became, acted on IN ITS TURN: run inside [WAKE_ORDER]'s release, so the
     * frame's own lane work ([dispatchPush] -> [runSerializedWithWakeLock]) enters the lane at the
     * place this push ARRIVED, before anything that arrived after it.
     *
     * IT RUNS UNDER [WAKE_ORDER]'S MONITOR, on whichever thread settled the ticket (a fetch thread,
     * the deadline thread). That is why [dispatchPush] must stay what `onMessageReceived` already
     * needs it to be - quick and non-blocking, its MLS work queued on the lane, never done inline:
     * anything slow here holds every other settlement, and anything that WAITED on the order here
     * would wait on itself.
     */
    private fun onWakeFetched(
        data: Map<String, String>,
        ref: WakeAnswer.Ref,
        silent: Boolean,
        mentionsOnly: Boolean,
        outcome: WakeAnswer.Outcome,
        arrivedFor: String? = null,
    ) {
        val wakeId = ref.tag
        val envelope = ref.source == WakeAnswer.Source.ENVELOPE
        // Only a queued row's id is remembered as announced by a "not loaded" line ([rememberWakeNotice]).
        val queuedId = if (envelope) "" else ref.id
        when (outcome) {
            is WakeAnswer.Outcome.Frame -> {
                // AN ENVELOPE'S ANSWER IS THE FULL PUSH'S DATA MAP, whatever its type (social, form
                // reminder, salon message or read, welcome request): [dispatchPush] routes it, in this
                // wake's [WAKE_ORDER] turn, so a welcome request admits in arrival order like a frame.
                // No claim, no held copy to supersede: those belong to a queued row's draw.
                if (envelope) {
                    // AN ACCOUNT SWITCH BETWEEN ARRIVAL AND DISPATCH drops the map: a welcome request
                    // would be admitted against the other account's state, a post drawn on its phone.
                    if (!WakeAnswer.sameAccount(arrivedFor, MlsContextLoader.loadUserId(this))) {
                        Log.w(TAG, "[PUSH_WAKE] account-switched $wakeId type=${outcome.fields["type"]} - the account that owned this wake is not the one signed in now, nothing drawn")
                        return
                    }
                    Log.d(TAG, "[PUSH_WAKE] fetched $wakeId type=${outcome.fields["type"]} silent=$silent -> dispatching as the full push")
                    when (dispatchEnvelope(wakeId, ref.id, outcome.fields)) {
                        // Handed to the router: a held copy of the same envelope is settled, so its
                        // replay cannot dispatch it a second time (the ledger refuses a second draw).
                        EnvelopeRun.DRAWN_NOW, EnvelopeRun.HANDLED_NOW -> supersedeHeldWake(ref.id)
                        else -> Unit
                    }
                    return
                }
                // THE SAME WAKE IS NEVER DRAWN TWICE. A push path never persists `mls.bin`, so the
                // same frame decrypts again: a held copy's replay, a redelivered live copy. A visible
                // message CLAIMS its queued id in the durable ledger ([DrawnWakes]) and the draw is
                // recorded where it is POSTED ([onLiveWakePresented]) - not here, since the frame may
                // be re-queued behind its Welcome. A silent frame draws nothing, and claims nothing.
                val draws = outcome.fields["silent"] != "true" && outcome.fields["type"] == HeldFrames.WAKE_FRAME_TYPE
                if (!draws) {
                    supersedeHeldWake(ref.id)
                    Log.d(TAG, "[PUSH_WAKE] fetched $wakeId type=${outcome.fields["type"]} silent=$silent -> dispatched as the full push")
                    dispatchPush(outcome.fields)
                    return
                }
                when (HeldFrameWorker.claimDraw(this, ref.id)) {
                    DrawnWakes.Claim.DRAWN ->
                        Log.d(TAG, "[PUSH_WAKE] fetched $wakeId - already drawn on this device, not dispatched again")
                    DrawnWakes.Claim.DRAWING ->
                        Log.d(TAG, "[PUSH_WAKE] fetched $wakeId - another copy is drawing it now, not dispatched")
                    else -> {
                        Log.d(TAG, "[PUSH_WAKE] fetched $wakeId type=${outcome.fields["type"]} silent=$silent -> dispatched as the full push")
                        dispatchPush(outcome.fields + (HeldFrames.LIVE_WAKE_KEY to ref.id))
                    }
                }
            }
            WakeAnswer.Outcome.Gone ->
                Log.i(TAG, "[PUSH_WAKE] gone $wakeId - drained or acknowledged since the push, nothing to draw")
            is WakeAnswer.Outcome.Failed -> {
                Log.e(TAG, "[PUSH_WAKE] fetch FAILED $wakeId stage=${outcome.stage} silent=$silent mentionsOnly=$mentionsOnly - " +
                    when {
                        outcome.held && silent -> "nothing drawn, held for a replay once a network is back"
                        outcome.held -> "drawn as not loaded, held for a replay once a network is back"
                        silent -> "nothing drawn, the frame stays queued for the next open"
                        else -> "drawn as not loaded, the frame stays queued for the next open"
                    })
                // The device report counts the visible MLS wakes only (G6); an envelope wake's sends and
                // fetches are the server's own `envelope` count.
                if (!envelope) countWake(silent, if (outcome.held) WakeReport.Event.HELD else WakeReport.Event.FAILED)
                // THE LINE IS DECIDED FROM WHAT IS TRUE NOW ([WakeAnswer.failureLine]): none in front for an
                // envelope, and the silent channel for an envelope, which carries no notification level.
                val line = WakeAnswer.failureLine(envelope, silent, MainActivity.isInForeground, mentionsOnly)
                val quiet = line == WakeAnswer.FailureLine.QUIET
                if (!outcome.held) {
                    if (line != WakeAnswer.FailureLine.NONE) wakeLineShade(quiet, queuedId).post()
                    return
                }
                // THE SERVER WAS NEVER REACHED: the row is intact and the same fetch on a working
                // network answers. The line is posted and the wake held IN ONE STEP under the store's
                // lock ([WakeLineShade.postAndHold]) - a replay withdrawing an earlier wake's line
                // cannot take this one down. The line's identity is what the replay withdraws; a
                // silent wake drew none. The account is kept with it ([HeldFrames.belongsTo]).
                val userId = MlsContextLoader.loadUserId(this)
                wakeLineShade(quiet, queuedId).postAndHold(drawn = line != WakeAnswer.FailureLine.NONE) { lineId ->
                    HeldFrameWorker.hold(this, HeldFrames.wake(data, lineId, userId))
                }
            }
        }
    }

    /**
     * Counts one event of a VISIBLE wake for the device's next report ([WakeReport]); a silent wake
     * (a Welcome, a receipt) is not what G6 measures. Never fatal to the wake path.
     */
    private fun countWake(silent: Boolean, event: WakeReport.Event) {
        if (silent) return
        val kind = event.token
        try {
            WakeReportStore.bump(this, event)
        } catch (e: Throwable) {
            Log.e(TAG, "[PUSH_WAKE] the $kind count could not be kept: ${throwableSite(e)}")
        }
    }

    /**
     * `GET /api/mls/push/wake` for one queued row, with the device's own ids and PushSecret - the
     * auth `fetch-proto` uses. The decision on what came back is [WakeAnswer.classify]'s.
     */
    private fun fetchWakeFrame(
        ref: WakeAnswer.Ref,
        silent: Boolean,
        connection: AtomicReference<HttpURLConnection?>,
        phase: AtomicReference<String>,
        replay: Boolean,
    ): WakeAnswer.Outcome {
        // THE DEVICE'S COUNTS ARE CLAIMED for this request (moved into an in-flight slot under the
        // store's lock), so a concurrent fetch sends nothing of them: a count rides ONE request. They
        // leave the store for good only when the server ANSWERED 200; anything else restores them.
        val claim = try { WakeReportStore.claim(this) } catch (e: Throwable) {
            Log.e(TAG, "[PUSH_WAKE] the owed report could not be claimed: ${throwableSite(e)}")
            null
        }
        val answered = AtomicBoolean(false)
        try {
            return fetchWakeFrameRequest(ref, silent, connection, phase, replay, claim?.header, answered)
        } finally {
            if (claim != null) {
                try { WakeReportStore.finish(this, claim.requestId, answered.get()) } catch (e: Throwable) {
                    Log.e(TAG, "[PUSH_WAKE] the claimed report could not be settled: ${throwableSite(e)}")
                }
            }
        }
    }

    /** One request of [fetchWakeFrame]; sets [answered] once the server answered 200, carrying [owed]. */
    private fun fetchWakeFrameRequest(
        ref: WakeAnswer.Ref,
        silent: Boolean,
        connection: AtomicReference<HttpURLConnection?>,
        phase: AtomicReference<String>,
        replay: Boolean,
        owed: String?,
        answered: AtomicBoolean,
    ): WakeAnswer.Outcome {
        val ctx = MlsContextLoader.loadPushContext(this) ?: return WakeAnswer.fault("no-push-context")
        val secret = retrievePushSecret(this) ?: return WakeAnswer.fault("no-push-secret")
        val url = URL("${ctx.baseUrl}/api/mls/push/wake?${WakeAnswer.query(ref, ctx.userId, ctx.deviceId, silent)}")
        val conn = try {
            (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "GET"
                useCaches      = false
                setRequestProperty("Authorization", "PushSecret $secret")
                owed?.let { setRequestProperty(WakeReport.HEADER, it) }
            }.also { connection.set(it) }
        } catch (e: Exception) {
            if (replay) Log.d(TAG, "[PUSH_WAKE] cannot open the connection: ${e.javaClass.simpleName}")
            else Log.e(TAG, "[PUSH_WAKE] cannot open the connection: ${e.javaClass.simpleName}")
            return WakeAnswer.classify(null, null, null)
        }
        try {
            val code = try {
                phase.set(WakeAnswer.PHASE_CONNECTING)
                conn.connect()
                phase.set("awaiting-response")
                conn.responseCode
            } catch (e: Exception) {
                // WHICH NETWORK REFUSED (2026-12-03): a DNS failure on a validated network and a
                // background-data restriction both throw `UnknownHostException`; the state says which.
                // A replay's is debug: its one line is the replay's verdict ([finishHeldWake]).
                if (replay) Log.d(TAG, "[PUSH_WAKE] no response (phase=${phase.get()}): ${e.javaClass.simpleName}")
                else Log.e(TAG, "[PUSH_WAKE] no response (phase=${phase.get()}): ${e.javaClass.simpleName} ${networkState()}") // log-safe: an exception class name and NetworkDiagnostics.line - system constants by name, booleans
                return WakeAnswer.classify(null, null, null)
            }
            if (code != 200) return WakeAnswer.classify(code, null, null)
            answered.set(true)
            phase.set("reading-body")
            val json = try {
                JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            } catch (e: Exception) {
                // A defect, accused once: here for a live wake, by the replay's own line for a held one.
                if (replay) Log.d(TAG, "[PUSH_WAKE] unreadable body: ${e.javaClass.simpleName}")
                else Log.e(TAG, "[PUSH_WAKE] unreadable body: ${e.javaClass.simpleName}")
                return WakeAnswer.fault("unreadable-body")
            }
            val fields = json.optJSONObject("fields")?.let { obj ->
                buildMap { obj.keys().forEach { key -> (obj.opt(key) as? String)?.let { put(key, it) } } }
            }
            return WakeAnswer.classify(code, json.optString("status").takeIf { it.isNotEmpty() }, fields, ref.source)
        } finally {
            conn.disconnect()
        }
    }

    /**
     * The notification a visible wake-up gets when its message could not be fetched: it says so and
     * asks to open Canari, which drains the queue. In the app's chosen language ([appLocaleContext]);
     * the tap opens the app, since nothing here knows which conversation the message belongs to.
     *
     * ONE id for all of them ([WAKE_UNAVAILABLE_NOTIF_ID]): a burst of failures replaces one
     * notification instead of stacking identical ones. SILENT for a mentions-only conversation
     * ([mentionsOnly]): the frame may not mention the user, and a level they chose must not ring.
     *
     * It carries [lineId] in its extras ([EXTRA_WAKE_LINE_ID]): the identity a held wake's replay reads
     * back from the shade to know the line showing now is one a held wake drew. Posted only through
     * [wakeLineShade], under the store's lock.
     */
    private fun showWakeUnavailableNotification(mentionsOnly: Boolean, lineId: Long, queuedId: String = "") {
        val res = appLocaleContext(this)
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        ensureNotificationChannels(manager)
        val notifId = WAKE_UNAVAILABLE_NOTIF_ID
        val tapIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this, notifId, tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val body = res.getString(R.string.notif_wake_unavailable)
        val notification = NotificationCompat.Builder(this, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(res.getString(R.string.app_name))
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .setOnlyAlertOnce(true)
            .setSilent(mentionsOnly || callHoldsSound())
            .addExtras(android.os.Bundle().apply { putLong(EXTRA_WAKE_LINE_ID, lineId) })
            .build()
        val silent = mentionsOnly || callHoldsSound()
        Log.d(TAG, "[PUSH_WAKE] not-loaded notification posted notifId=$notifId silent=$silent queued=$queuedId")
        manager.notify(notifId, notification)
        // A NOTICE THAT ALERTED IS AN ANNOUNCEMENT OF THE MESSAGE IT STANDS FOR (2026-12-07): the later
        // post of that row must not ring again. Recorded AFTER the post - a kill between the two costs a
        // second alert, never a message nobody was told of. A silent notice told nobody.
        if (!silent && queuedId.isNotEmpty()) {
            applicationContext.rememberWakeNotice(queuedId)
        } else {
            Log.d(TAG, "[PUSH_WAKE] the notice announced nothing (silent=$silent queued=${queuedId.isNotEmpty()}) -> nothing remembered")
        }
    }

    /**
     * The "could not be loaded" line as [WakeLineShade] needs it: posted with its identity, read back
     * from the shade (never remembered, so a line swiped or retired by the app's takeover is seen
     * gone), and removed. Every post and withdrawal goes through it, under [HeldStore.LOCK].
     */
    private fun wakeLineShade(mentionsOnly: Boolean, queuedId: String = ""): WakeLineShade = WakeLineShade(object : WakeLineShade.Shade {
        private val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        override fun post(lineId: Long) = showWakeUnavailableNotification(mentionsOnly, lineId, queuedId)

        override fun shownLineId(): Long? = try {
            manager.activeNotifications.firstOrNull { it.id == WAKE_UNAVAILABLE_NOTIF_ID }
                ?.notification?.extras
                ?.takeIf { it.containsKey(EXTRA_WAKE_LINE_ID) }
                ?.getLong(EXTRA_WAKE_LINE_ID)
        } catch (e: Exception) {
            Log.w(TAG, "[PUSH_WAKE] the shade could not be read -> the not-loaded line is left as it is: ${e.javaClass.simpleName}")
            null
        }

        override fun cancel() = manager.cancel(WAKE_UNAVAILABLE_NOTIF_ID)
    })

    /**
     * THE HELD WAKES TAKE THEIR PLACE AGAIN, IN A PASS ([WakeReplayPasses]) - for the replay job
     * ([HeldFrameWorker]), for a push arriving ([onMessageReceived], before its own ticket) and for
     * the network's recovery ([watchRecovery]). One pass at a time: a trigger while one runs joins it.
     * The first held wake re-arrives here, on this thread, so its ticket is taken before the caller's
     * push takes its own; the rest follow two at a time; the pass stops at the first wake that meets a
     * fact about the device (a server that does not answer, a held lock, the app in front), and the
     * ones after it stay held, untried. The pass is said in ONE line when it ends ([sayPass]).
     *
     * @param source what triggered it, for the pass's line
     */
    internal fun rearriveHeldWakes(source: String): CompletableFuture<WakeReplayPasses.Report> {
        // The account signed in now, read once per pass - not once per held wake.
        val userId by lazy { if (PushRegistrationEnd.isSignedOut(this)) null else MlsContextLoader.loadUserId(this) }
        return WAKE_PASSES.trigger(
            heldWakes = { HeldFrames.wakesHeld(HeldFrameWorker.heldNow(this)) },
            // An EXTRA pass (started by a claim's release) never notes a skip: that is what ends the chain
            // ([AdmissionHold.EXTRA_PASS_SOURCE]).
            arrive = { held -> arriveHeldWake(held, userId, noteSkips = source != AdmissionHold.EXTRA_PASS_SOURCE) },
            onEnd = { report ->
                // Said once every verdict is in - the lane's included - on the pass thread, which
                // nothing here blocks: a pass's line never waits on the lane's thread.
                report.decided().whenCompleteAsync({ replays, _ -> sayPass(source, report, replays ?: report.replays) }, WAKE_PASS_THREAD)
            },
        )
    }

    /**
     * ONE held wake's place in a pass ([WakeReplayPasses.Arrival]): its ticket NOW, its fetch when the
     * pass reaches it. Ended at once, with no ticket, when it cannot be fetched now: the app in front
     * keeps it (its engine owns the state); a wake that names no account signed in now - another
     * account's, or one held with none - answers nothing and is dropped, said.
     */
    private fun arriveHeldWake(held: HeldFrame, userId: String?, noteSkips: Boolean = true): WakeReplayPasses.Arrival {
        val settled = CompletableFuture<HeldFrames.Replay?>()
        val verdict = CompletableFuture<HeldFrames.Replay>()
        val now = when {
            MainActivity.isInForeground -> HeldFrames.Replay.FOREGROUND
            !HeldFrames.belongsTo(held, userId) -> HeldFrames.Replay.GONE
            // A kept admission a run already holds, one that threw too often, or one a warm process refused
            // and is still warm: not fetched, not queued ([AdmissionHold.skipAtArrival]).
            else -> AdmissionHold.skipAtArrival(held, HeldFrameWorker.processRun(), ADMISSIONS_IN_FLIGHT, noteSkips)
        }
        if (now != null) {
            val detail = when (now) {
                HeldFrames.Replay.GONE -> "it names no account signed in now - dropped"
                HeldFrames.Replay.COLD_ONLY -> "a warm process refused it - kept for a process that is not warm"
                HeldFrames.Replay.IN_FLIGHT -> "a run holds it on the lane - not queued again"
                HeldFrames.Replay.EXHAUSTED -> "its runs threw too often - no longer replayed, left to the app's open"
                else -> "the app is in front"
            }
            finishHeldWake(held, now, detail, verdict)
            settled.complete(now)
            return HeldArrival(settled, verdict, fetch = {}, leave = {})
        }
        // A held wake is replayed under the SAME identity it arrived with: its queued row or its envelope.
        val ref = WakeAnswer.refOf(held.fields) ?: WakeAnswer.Ref(WakeAnswer.Source.QUEUED, held.frameKey)
        val ticket = arriveWake(ref, held.fields["silent"] == "true", replay = true) { outcome ->
            onHeldWakeFetched(held, outcome, settled, verdict)
        }
        return HeldArrival(settled, verdict, fetch = ticket.fetch, leave = { ticket.settle(WakeAnswer.window("untried")) })
    }

    /** [WakeReplayPasses.Arrival] over a [WakeTicket]. */
    private class HeldArrival(
        override val settled: CompletableFuture<HeldFrames.Replay?>,
        override val verdict: CompletableFuture<HeldFrames.Replay>,
        private val fetch: () -> Unit,
        private val leave: () -> Unit,
    ) : WakeReplayPasses.Arrival {
        override fun fetch() = fetch.invoke()
        override fun leaveUntried() = leave.invoke()
    }

    /**
     * A pass ended and every verdict is in: its ONE line, with its counts. Then, by what stopped it:
     * - a server that did not answer (or a window that closed with nothing answered): the network's
     *   recovery is watched ([watchRecovery]);
     * - a window that closed after progress: the next pass starts now. It terminates: a pass with
     *   progress settled at least one wake out of the bounded store, and one without starts none.
     */
    private fun sayPass(source: String, report: WakeReplayPasses.Report, replays: List<HeldFrames.Replay>) {
        val stopped = report.stoppedAt
        if (replays.isEmpty() && report.untried == 0) {
            Log.d(TAG, "[PUSH_WAKE] replay pass source=$source - no wake held")
            return
        }
        val upgradedCount = replays.count { it == HeldFrames.Replay.UPGRADED }
        val replayedCount = replays.count { it == HeldFrames.Replay.REPLAYED }
        val drainedCount = replays.count { it == HeldFrames.Replay.DRAINED }
        val failedCount = replays.count { it == HeldFrames.Replay.FAILED || it == HeldFrames.Replay.NOT_READABLE }
        val untriedCount = replays.count { it == HeldFrames.Replay.UNTRIED } + report.untried
        val keptCount = replays.count { HeldFrames.keeps(it) && it != HeldFrames.Replay.UNTRIED }
        val progressCount = replays.count { !HeldFrames.keeps(it) }
        val endedCount = progressCount - upgradedCount - replayedCount - drainedCount - failedCount
        val verdict = stopped?.name ?: "none"
        val silentNetwork = stopped == HeldFrames.Replay.STILL_UNREACHABLE ||
            (stopped == HeldFrames.Replay.UNTRIED && progressCount == 0)
        val net = if (silentNetwork) networkState() else ""
        val line = "[PUSH_WAKE] replay pass source=$source upgraded=$upgradedCount replayed=$replayedCount drained=$drainedCount " +
            "ended=$endedCount failed=$failedCount kept=$keptCount untried=$untriedCount stoppedAt=$verdict $net" // log-safe: a source label, counts, an enum constant's name and NetworkDiagnostics.line
        when (HeldFrames.passLevel(replays, stopped)) {
            HeldFrames.Level.DEBUG -> Log.d(TAG, line)
            HeldFrames.Level.INFO -> Log.iRecorded(TAG, line)
            HeldFrames.Level.WARN -> Log.w(TAG, line)
            HeldFrames.Level.ERROR -> Log.e(TAG, line)
        }
        if (silentNetwork) {
            watchRecovery()
        } else if (stopped == HeldFrames.Replay.UNTRIED) {
            // On the pass thread, after this task: the slot is free (the pass ended before its line).
            onPassThread("continue") { rearriveHeldWakes("continue") }
        }
    }

    /** Whether Data Saver withholds the metered network from this app in the background now. */
    internal fun backgroundRestricted(): Boolean = try {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
        NetworkDiagnostics.restricted(cm.restrictBackgroundStatus)
    } catch (e: Exception) {
        Log.w(TAG, "backgroundRestricted: unreadable: ${e.javaClass.simpleName}")
        false
    }

    /**
     * THE REAL EVENT A HELD WAKE WAITS FOR, WATCHED WHILE THIS PROCESS LIVES (2026-12-03, review of
     * #4398). A pass that met a server not answering on a network the system validated ends; what
     * changes that is the network changing - a new default network passing validation
     * ([NetworkDiagnostics.recovery]) or Data Saver letting the app back on the network
     * (`ACTION_RESTRICT_BACKGROUND_CHANGED`, delivered only to a receiver registered at run time).
     * Either starts a pass - ON THE PASS THREAD, never on the main thread both are delivered on.
     * Registered once per process, on the application context; a process that dies takes the watch
     * with it, and a FROZEN process (cached, in the background) hears both late, when it is thawed:
     * the events that outlive either are the job's - its `CONNECTED` constraint, the `UNMETERED` one
     * under Data Saver ([HeldFrameWorker]) - a push, and the next start.
     */
    private fun watchRecovery() {
        if (!RECOVERY_WATCHED.compareAndSet(false, true)) return
        val app = applicationContext
        try {
            val cm = app.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
            // The network the failed pass ran on is not a recovery: only one validated AFTER it is.
            val current = cm.activeNetwork
            val currentValidated = current?.let { cm.getNetworkCapabilities(it) }
                ?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
            val lastValidated = java.util.concurrent.atomic.AtomicReference<Long?>(
                if (currentValidated) current?.networkHandle else null
            )
            cm.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: android.net.Network, caps: android.net.NetworkCapabilities) {
                    val validated = caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                    if (!NetworkDiagnostics.recovery(lastValidated.get(), network.networkHandle, validated)) return
                    lastValidated.set(network.networkHandle)
                    onPassThread("network") { replayOnRecovery(app, "network") }
                }

                override fun onLost(network: android.net.Network) {
                    lastValidated.compareAndSet(network.networkHandle, null)
                }
            })
            androidx.core.content.ContextCompat.registerReceiver(
                app,
                object : android.content.BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        onPassThread("data-saver") {
                            if (!NetworkDiagnostics.restricted(cm.restrictBackgroundStatus)) replayOnRecovery(app, "data-saver")
                        }
                    }
                },
                android.content.IntentFilter(android.net.ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED),
                androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            Log.d(TAG, "[PUSH_WAKE] watching for the network's recovery while this process lives")
        } catch (e: Exception) {
            RECOVERY_WATCHED.set(false)
            Log.e(TAG, "[PUSH_WAKE] the network's recovery cannot be watched - the job, a push or the next start replays the held wakes: ${throwableSite(e)}")
        }
    }

    /**
     * Once the store holds no wake, the job waiting for an unmetered network has nothing to wait for.
     * Asked from under [HeldStore.LOCK] and [WAKE_ORDER]'s monitor, so WorkManager is called from the
     * pass thread, under neither.
     */
    private fun cancelUnmeteredWhenIdle() {
        val app = applicationContext
        onPassThread("unmetered") { HeldFrameWorker.cancelUnmeteredWhenIdle(app) }
    }

    /** Runs [work] on the pass thread ([WAKE_PASS_THREAD]); a refusal is said, never thrown at the caller. */
    private fun onPassThread(source: String, work: () -> Unit) {
        try {
            WAKE_PASS_THREAD.execute {
                try {
                    work()
                } catch (e: Throwable) {
                    Log.e(TAG, "[PUSH_WAKE] pass-thread work source=$source threw: ${throwableSite(e)}")
                }
            }
        } catch (e: RejectedExecutionException) {
            Log.e(TAG, "[PUSH_WAKE] pass-thread work source=$source NOT scheduled: ${e.javaClass.simpleName}")
        }
    }

    /** A recovery event: a pass, unless the app is in front (its engine drains) or nothing is held. */
    private fun replayOnRecovery(app: Context, source: String) {
        if (MainActivity.isInForeground || !HeldFrameWorker.holdsWakes(app)) return
        CanariFirebaseMessagingService().attachedTo(app).rearriveHeldWakes(source)
    }

    /**
     * A held wake's ticket was released, IN ITS TURN (under [WAKE_ORDER]'s monitor, so quick): ended
     * here, or its frame handed to the lane at this place ([runSerializedWithWakeLock] inside a release
     * goes straight in) and decrypted in the replay's mode ([replayWakeFrameOnLane]). [settled] is
     * completed whatever happens here - it is what its pass waits on ([WakeReplayPasses]).
     */
    private fun onHeldWakeFetched(
        held: HeldFrame,
        outcome: WakeAnswer.Outcome,
        settled: CompletableFuture<HeldFrames.Replay?>,
        verdict: CompletableFuture<HeldFrames.Replay>,
    ) {
        var atRelease: HeldFrames.Replay? = HeldFrames.Replay.FAILED
        try {
            val stage = (outcome as? WakeAnswer.Outcome.Failed)?.stage
            when (val step = HeldFrames.afterWakeFetch(outcome, MainActivity.isInForeground, envelope = HeldFrames.isEnvelopeWake(held))) {
                is HeldFrames.WakeStep.Dispatch -> {
                    // AN ENVELOPE'S REPLAY, in its turn: dispatched as the full push it stands for (quick
                    // and non-blocking: its work goes to the lane or a notification thread). Still held?
                    // A live copy that dispatched the same envelope settled it: nothing to run twice.
                    val stillHeld = HeldFrames.wakesHeld(HeldFrameWorker.heldNow(this)).any { it.frameKey == held.frameKey }
                    val sameAccount = HeldFrames.belongsTo(held, MlsContextLoader.loadUserId(this))
                    if (stillHeld && !sameAccount) {
                        val wakeId = WakeAnswer.refOf(held.fields)?.tag ?: "none"
                        Log.w(TAG, "[PUSH_WAKE] account-switched $wakeId - the held envelope's account is not the one signed in now, nothing drawn")
                    }
                    // WHAT HAPPENED, not what was hoped: drawn, handled with nothing drawn, drawn already by
                    // another copy, being drawn now, or kept for the app in front. A line is withdrawn for
                    // every verdict that made it false ([HeldFrames.withdrawsWakeLine]).
                    val replay = if (!stillHeld || !sameAccount) HeldFrames.Replay.GONE else {
                        when (dispatchEnvelope(WakeAnswer.refOf(held.fields)?.tag ?: "none", held.frameKey, step.fields, AdmissionHold.askOrder(held).takeIf { it > 0L })) {
                            EnvelopeRun.DRAWN_NOW -> HeldFrames.Replay.UPGRADED
                            EnvelopeRun.HANDLED_NOW -> HeldFrames.Replay.HANDLED
                            EnvelopeRun.HANDED_TO_LANE -> HeldFrames.Replay.ON_LANE
                            EnvelopeRun.DROPPED -> HeldFrames.Replay.GONE
                            EnvelopeRun.KEPT -> HeldFrames.Replay.FOREGROUND
                        }
                    }
                    atRelease = replay
                    finishHeldWake(held, replay, "envelope type=${step.fields["type"]}", verdict)
                }
                is HeldFrames.WakeStep.Done -> {
                    atRelease = step.replay
                    // Untried: kept as it is, counted by the pass - no line of its own.
                    if (step.replay == HeldFrames.Replay.UNTRIED) verdict.complete(step.replay)
                    else finishHeldWake(held, step.replay, stage?.let { "stage=$it" }, verdict)
                }
                is HeldFrames.WakeStep.Decrypt -> {
                    runSerializedWithWakeLock("held_wake_replay") {
                        var failure: String? = null
                        val replay = try {
                            replayWakeFrameOnLane(held, step.fields)
                        } catch (e: Throwable) {
                            failure = "threw at ${throwableSite(e)}"
                            HeldFrames.Replay.FAILED
                        }
                        finishHeldWake(held, replay, failure, verdict)
                    }
                    atRelease = null
                }
            }
        } catch (e: Throwable) {
            atRelease = HeldFrames.Replay.FAILED
            if (!verdict.isDone) finishHeldWake(held, HeldFrames.Replay.FAILED, "release threw at ${throwableSite(e)}", verdict)
        } finally {
            settled.complete(atRelease)
        }
    }

    /**
     * A held wake's fetched frame, ON THE LANE, in the replay's mode. Still held? A live copy that
     * DREW the same wake took it out of the store ([onLiveWakePresented]): nothing here. A silent frame
     * runs as the silent push it is ([handleMlsFrame] never draws for one). A visible one CLAIMS its
     * draw ([HeldFrameWorker.claimDraw]): refused for good when a draw is RECORDED (its line is then
     * false: [HeldFrames.Replay.GONE]); refused while another copy in this process draws it - kept,
     * its line untouched ([HeldFrames.Replay.DRAWING]); a claim a dead process left is re-taken. Its
     * draw is recorded once posted ([HeldFrameWorker.markDrawn]); a claim whose draw did not happen -
     * or threw - is given back.
     */
    private fun replayWakeFrameOnLane(held: HeldFrame, fields: Map<String, String>): HeldFrames.Replay {
        val stillHeld = HeldFrames.wakesHeld(HeldFrameWorker.heldNow(this)).any { it.frameKey == held.frameKey }
        if (!stillHeld) {
            postRetention.release(held.frameKey)
            return HeldFrames.Replay.GONE
        }
        if (fields["silent"] == "true") {
            handleMlsFrame(fields, silent = true)
            return HeldFrames.Replay.REPLAYED
        }
        when (HeldFrameWorker.claimDraw(this, held.frameKey)) {
            // No post is owed here now: a retained line is dropped, never left holding a slot.
            DrawnWakes.Claim.DRAWN -> { postRetention.release(held.frameKey); return HeldFrames.Replay.GONE }
            DrawnWakes.Claim.DRAWING -> { postRetention.release(held.frameKey); return HeldFrames.Replay.DRAWING }
            DrawnWakes.Claim.TAKEN, DrawnWakes.Claim.RETAKEN -> Unit
        }
        var replay = HeldFrames.Replay.FAILED
        try {
            replay = replayDecryptOnLane(fields, replacing = emptySet(), shownAs = HeldFrames.ofWakeShown(held.placeholderStamps.isNotEmpty()))
        } finally {
            if (replay == HeldFrames.Replay.UPGRADED || replay == HeldFrames.Replay.REPLAYED) HeldFrameWorker.markDrawn(this, held.frameKey)
            else HeldFrameWorker.releaseDraw(this, held.frameKey)
        }
        return replay
    }

    /**
     * WHERE A HELD WAKE'S REPLAY ENDS. A verdict on the wake settles it and - once the line is false
     * and stands for no other held wake - withdraws the "could not be loaded" line, both in one step
     * under [HeldStore.LOCK]. Its own line is debug unless it accuses something of its own
     * ([HeldFrames.wakeLevel]); the pass says the counts. [verdict] is completed whatever happened here.
     */
    private fun finishHeldWake(
        held: HeldFrame,
        replay: HeldFrames.Replay,
        detail: String?,
        verdict: CompletableFuture<HeldFrames.Replay>,
    ) {
        val wakeId = WakeAnswer.refOf(held.fields)?.tag ?: "queued=${held.frameKey}"
        try {
            if (WakeReport.recovers(replay) && !HeldFrames.isEnvelopeWake(held)) countWake(held.fields["silent"] == "true", WakeReport.Event.RECOVERED)
            val withdrawn = if (HeldFrames.keeps(replay)) false else synchronized(HeldStore.LOCK) {
                wakeLineShade(mentionsOnly = true).withdrawIf(replay, { HeldFrameWorker.heldNow(this) }, held)
                    .also { HeldFrameWorker.settleWake(this, held) }
                    .also { cancelUnmeteredWhenIdle() }
            }
            val line = "[PUSH_WAKE] replay ${replay.name} $wakeId lineWithdrawn=$withdrawn ${detail.orEmpty()}" // log-safe: an enum constant's name, a queued id, a boolean, a stage token or a throw site
            when (HeldFrames.wakeLevel(replay)) {
                HeldFrames.Level.DEBUG -> Log.d(TAG, line)
                HeldFrames.Level.INFO -> Log.iRecorded(TAG, line)
                HeldFrames.Level.WARN -> Log.w(TAG, line)
                HeldFrames.Level.ERROR -> Log.e(TAG, line)
            }
        } catch (e: Throwable) {
            Log.e(TAG, "[PUSH_WAKE] replay of $wakeId could not be settled: ${throwableSite(e)}")
        } finally {
            verdict.complete(replay)
        }
    }

    /**
     * How one channel push's lane task ended, which decides the envelope claim ([settleChannelEnd]).
     * Everything that reached a decision is [ENDED]: a banner (the real one, or the generic one a
     * late seed redraws in place), or a deliberate non-draw (foreground, read elsewhere, already
     * alerted, nothing to announce, malformed). A throw, a refused re-queue or a task that never
     * ended is [NOT_ENDED].
     */
    private enum class ChannelEnd {
        /** Drawn, or finally decided not to be: recorded. */
        ENDED,

        /** The re-queued run owns the claim and settles it itself. */
        HANDED_ON,

        /** Did not end: the claim is given back, a redelivery draws. */
        NOT_ENDED,
    }

    /** Ends a channel task's claim by how it [end]ed: exactly one settlement per claim on every exit. */
    private fun settleChannelEnd(data: Map<String, String>, end: ChannelEnd) {
        if (end == ChannelEnd.HANDED_ON) return
        settleEnvelopeDraw(data, end == ChannelEnd.ENDED)
    }

    /** What [dispatchEnvelope] came to. */
    private enum class EnvelopeRun {
        /** Handed to the router, and it draws a notification. */
        DRAWN_NOW,

        /** Handed to the router, handled with nothing drawn (an admission, a salon read, a silent push). */
        HANDLED_NOW,

        /**
         * Handed to the lane, whose own run ENDS the wake ([AdmissionHold]): settled when it is done,
         * kept when it could not run. The dispatch settles nothing - a lane that dies leaves it held.
         */
        HANDED_TO_LANE,

        /** The app is in front and this type does not act there: kept held for the hand-back. */
        KEPT,

        /** No account owns the pushes: dropped. */
        DROPPED,
    }

    /**
     * HANDS ONE ENVELOPE'S MAP TO THE ROUTER. A push that DRAWS ([WakeAnswer.ledgered]) carries its
     * envelope id ([HeldFrames.ENVELOPE_KEY]) so the branch that posts it claims the id in the envelope
     * book of the durable ledger ([DrawnWakes.Book.ENVELOPES]) and records it when the draw ENDED -
     * not here: `dispatchPush` only QUEUES the work, and a death or a failure after that must leave
     * the redelivery and the held replay free to run it again. The welcome request and a salon read
     * are not ledgered at all ([WakeAnswer.ledgered]).
     */
    private fun dispatchEnvelope(wakeId: String, envelopeId: String, fields: Map<String, String>, askOrder: Long? = null): EnvelopeRun {
        val verdict = WakeAnswer.dispatchVerdict(PushRegistrationEnd.isSignedOut(this), MainActivity.isInForeground, fields)
        when (verdict) {
            WakeAnswer.Dispatch.DROPPED_SIGNED_OUT -> {
                Log.w(TAG, "[PUSH_WAKE] $wakeId not dispatched - this device is signed out, no account owns its pushes")
                return EnvelopeRun.DROPPED
            }
            WakeAnswer.Dispatch.HELD_FOR_FRONT -> {
                Log.d(TAG, "[PUSH_WAKE] $wakeId not dispatched - the app is in front and this type does not act there")
                return EnvelopeRun.KEPT
            }
            else -> Unit
        }
        // A kept admission is ordered by the moment its ask ARRIVED (a replay keeps its copy's order):
        // the newer ask of one newcomer wins, whatever order the runs end in ([AdmissionHold.ASK_ORDER_KEY]).
        val order = if (AdmissionHold.endsOnLane(fields["type"])) mapOf(AdmissionHold.ASK_ORDER_KEY to (askOrder ?: HeldFrameWorker.nextAskOrder(this)).toString()) else emptyMap()
        dispatchPush(if (WakeAnswer.carriesEnvelopeId(fields["type"])) fields + (HeldFrames.ENVELOPE_KEY to envelopeId) + order else fields)
        return when {
            AdmissionHold.endsOnLane(fields["type"]) -> EnvelopeRun.HANDED_TO_LANE
            verdict == WakeAnswer.Dispatch.DRAWS -> EnvelopeRun.DRAWN_NOW
            else -> EnvelopeRun.HANDLED_NOW
        }
    }

    /**
     * The claim a ledgered envelope's drawing branch takes before it draws: true when this copy
     * proceeds. A map without an envelope id (a full push, a queued row) always proceeds. A copy
     * already drawn, or being drawn by another in this process, is refused and said.
     */
    private fun claimEnvelopeDraw(data: Map<String, String>): Boolean {
        val id = data[HeldFrames.ENVELOPE_KEY] ?: return true
        return when (HeldFrameWorker.claimDraw(this, id, DrawnWakes.Book.ENVELOPES)) {
            DrawnWakes.Claim.DRAWN -> {
                Log.d(TAG, "[PUSH_WAKE] envelope=${id.take(8)} already drawn on this device, not drawn again")
                false
            }
            DrawnWakes.Claim.DRAWING -> {
                Log.d(TAG, "[PUSH_WAKE] envelope=${id.take(8)} another copy is drawing it now, not drawn")
                false
            }
            else -> true
        }
    }

    /** Ends [claimEnvelopeDraw]'s claim: recorded when the draw [done], given back when it did not happen. */
    private fun settleEnvelopeDraw(data: Map<String, String>, done: Boolean) {
        val id = data[HeldFrames.ENVELOPE_KEY] ?: return
        if (done) HeldFrameWorker.markDrawn(this, id, DrawnWakes.Book.ENVELOPES)
        else HeldFrameWorker.releaseDraw(this, id, DrawnWakes.Book.ENVELOPES)
    }

    /**
     * A live copy of a held wake was dispatched - and, for a visible one, DRAWN ([onLiveWakePresented]),
     * or, for an admission, DONE ([processWelcomeRequestBackground]'s end): the held copy is taken out
     * of the store - its line withdrawn as a drawn one's is - so its replay cannot draw the same message
     * twice ([replayWakeFrameOnLane] finds it gone), nor admit the same request again.
     */
    private fun supersedeHeldWake(queuedMessageId: String) {
        synchronized(HeldStore.LOCK) {
            val held = HeldFrames.wakesHeld(HeldFrameWorker.heldNow(this)).firstOrNull { it.frameKey == queuedMessageId }
                ?: return
            wakeLineShade(mentionsOnly = true).withdrawIf(HeldFrames.Replay.UPGRADED, { HeldFrameWorker.heldNow(this) }, held)
            HeldFrameWorker.settleWake(this, held)
            cancelUnmeteredWhenIdle()
            Log.d(TAG, "[PUSH_WAKE] queued=$queuedMessageId dispatched live -> its held copy is settled")
        }
    }

    /**
     * The frame's ciphertext from the server ([ServerFetch.Got]), or WHY not - classified at the throw:
     * a server that could not be reached ([ServerFetch.Unreachable]) is not one that refused.
     */
    private fun fetchProtoFromBackend(queuedMessageId: String, ctx: PushContext): ServerFetch {
        val secret = retrievePushSecret(this)
        if (secret == null) {
            Log.e(TAG, "fetchProtoFromBackend: pushSecret absent")
            return ServerFetch.Answered(0)
        }
        var lastException: Exception? = null
        repeat(2) { attempt ->
            try {
                return doFetchProto(queuedMessageId, ctx, secret)
            } catch (e: Exception) {
                lastException = e
                if (attempt == 0) Thread.sleep(1_000)
            }
        }
        return ServerFetch.ofThrowable(lastException!!).also {
            Log.e(TAG, "fetchProtoFromBackend: failed after 2 attempts: ${it.javaClass.simpleName} (${lastException?.javaClass?.simpleName})")
        }
    }

    /** One fetch of the ciphertext: [ServerFetch.Got] or the server's answer; a transport failure throws. */
    private fun doFetchProto(queuedMessageId: String, ctx: PushContext, secret: String): ServerFetch {
        val url = URL(
            "${ctx.baseUrl}/api/mls/push/fetch-proto" +
                "?messageId=${java.net.URLEncoder.encode(queuedMessageId, "UTF-8")}" +
                "&userId=${java.net.URLEncoder.encode(ctx.userId, "UTF-8")}" +
                "&deviceId=${java.net.URLEncoder.encode(ctx.deviceId, "UTF-8")}"
        )
        Log.d(TAG, "doFetchProto: GET $url")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 5_000
            readTimeout    = 5_000
            requestMethod  = "GET"
            setRequestProperty("Authorization", "PushSecret $secret")
        }
        try {
            val code = conn.responseCode
            if (code != 200) {
                Log.e(TAG, "doFetchProto: HTTP $code")
                return ServerFetch.Answered(code)
            }
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            val proto = try {
                JSONObject(text).optString("proto").takeIf { it.isNotEmpty() }
            } catch (e: JSONException) {
                return ServerFetch.Unreadable(e.javaClass.simpleName)
            }
            Log.d(TAG, "doFetchProto: proto received=${proto != null} (${proto?.length ?: 0} chars)")
            return proto?.let { ServerFetch.Got(it) } ?: ServerFetch.Answered(code)
        } finally {
            conn.disconnect()
        }
    }

    // --- Background processing of a received Welcome (receiver side) -----------

    /**
     * Joins a group via a Welcome received in the background, then enqueues the worker to
     * drain any already-queued messages. MlsStateLock is held only during the JNI
     * (mls.bin read + Argon2 + mls.bin write), never during the HTTP calls.
     */
    private fun processReceivedWelcomeBackground(
        groupId: String,
        queuedMessageId: String?,
        inlineProto: String?,
    ) {
        val ctxRead = MlsContextLoader.readPushContext(this)
        val ctx = ctxRead.context
        if (ctx == null) {
            Log.e(TAG, "processReceivedWelcomeBackground: push_context.json ${ctxRead.verdict.describe()} -> abort")
            return
        }

        // Welcome + ratchet tree: the ratchet tree is never included in the FCM push,
        // so we always fetch it via fetch-proto (which also returns the proto).
        var welcomeB64 = inlineProto
        var ratchetTreeB64 = ""
        if (queuedMessageId != null) {
            val secret = retrievePushSecret(this)
            if (secret != null) {
                val bundle = fetchWelcomeBundle(queuedMessageId, ctx, secret)
                if (bundle != null) {
                    if (welcomeB64.isNullOrEmpty()) welcomeB64 = bundle.first
                    ratchetTreeB64 = bundle.second
                }
            }
        }
        if (welcomeB64.isNullOrEmpty()) {
            Log.e(TAG, "processReceivedWelcomeBackground: Welcome bytes not found -> abort")
            return
        }

        val jniLockAcquired = try {
            MlsStateLock.LOCK.tryLock(10, java.util.concurrent.TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            Log.e(TAG, "processReceivedWelcomeBackground: interrupted during tryLock: ${e.message}") // log-safe: message of a system or native call (InterruptedException); this try parses and names no user input
            return
        }
        if (!jniLockAcquired) {
            Log.w(TAG, "processReceivedWelcomeBackground: MlsStateLock not acquired -> abort")
            return
        }
        val joinAnswer: BackgroundJoinAnswer.Outcome
        try {
            val stateBytes = MlsContextLoader.loadMlsState(this)
            if (stateBytes == null) {
                Log.e(TAG, "processReceivedWelcomeBackground: mls.bin absent -> abort")
                return
            }
            val filesDir = MlsContextLoader.tauriDataDir(this).also { it.mkdirs() }.absolutePath
            joinAnswer = BackgroundJoinAnswer.parse(
                nativeProcessWelcomeBackground(
                    filesDir, stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId, welcomeB64!!, ratchetTreeB64,
                ),
            )
        } finally {
            MlsStateLock.LOCK.unlock()
        }

        if (joinAnswer is BackgroundJoinAnswer.Outcome.Joined) {
            Log.d(TAG, "processReceivedWelcomeBackground: ✓ group joined group=$groupId")
            // FCM1: promote the membership to 'active' server-side. The JNI join does not go through
            // the foreground path (updateInvitationStatus), so without this call the device stays
            // 'pending' and is never routed as a recipient of subsequent messages (neither real-time
            // nor push). PushSecret because the app may be killed (no JWT). Best-effort.
            retrievePushSecret(this)?.let { markMembershipActive(ctx, it, groupId) }?.let { keepJoinedGroupPicture(groupId, it) }
            // The group now exists: drain the queue to process the pending messages.
            val workRequest = OneTimeWorkRequestBuilder<MlsBackgroundWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, WorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
                .build()
            enqueueWorkerIfHealthy(workRequest)
        } else if (joinAnswer is BackgroundJoinAnswer.Outcome.Failed) {
            // The cause is CLASSIFIED WHERE IT WAS THROWN, from the typed MlsError (Rust
            // `BackgroundJoinError`). SAME LEVELS AS THE SEND PATH: NOT_YET is warn (the app's own
            // load takes the join, the entries stay queued), anything that never installs is error.
            val line = "processReceivedWelcomeBackground: join failed group=${ConversationRef.of(groupId)} " +
                "cause=${joinAnswer.cause} prospect=${joinAnswer.prospect}"
            if (joinAnswer.prospect == OutboxRetry.Prospect.NOT_YET) Log.w(TAG, line) else Log.e(TAG, line)
        } else if (joinAnswer is BackgroundJoinAnswer.Outcome.Unreadable) {
            // An answer outside the contract (a newer native build, a null): never guessed at.
            Log.e(TAG, "processReceivedWelcomeBackground: join answer unreadable group=${ConversationRef.of(groupId)} raw=${joinAnswer.raw?.take(60)}")
        }

        // The group may have just been joined: try to send the pending outgoing messages,
        // and notify the user if any remain (safety net of the background send).
        val remaining = drainOutboxBackground(this, this, ctx)
        maybeNotifyPendingSync(remaining)
    }

    /** Fetches the (proto, ratchetTree) pair of a queued Welcome via the PushSecret endpoint. */
    private fun fetchWelcomeBundle(
        queuedMessageId: String,
        ctx: PushContext,
        secret: String,
    ): Pair<String, String>? {
        return try {
            val url = URL(
                "${ctx.baseUrl}/api/mls/push/fetch-proto" +
                    "?messageId=${java.net.URLEncoder.encode(queuedMessageId, "UTF-8")}" +
                    "&userId=${java.net.URLEncoder.encode(ctx.userId, "UTF-8")}" +
                    "&deviceId=${java.net.URLEncoder.encode(ctx.deviceId, "UTF-8")}"
            )
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "GET"
                setRequestProperty("Authorization", "PushSecret $secret")
            }
            try {
                val code = conn.responseCode
                if (code != 200) {
                    Log.e(TAG, "fetchWelcomeBundle: HTTP $code")
                    null
                } else {
                    val text = conn.inputStream.bufferedReader().use { it.readText() }
                    val json = JSONObject(text)
                    Pair(json.optString("proto"), json.optString("ratchetTree"))
                }
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Log.e(TAG, "fetchWelcomeBundle: exception: ${e.javaClass.simpleName}")
            null
        }
    }

    // --- Background outbox send (outgoing messages, app killed) ----------------
    //
    // Relocated to top-level `internal` functions below the class (see OutboxMirrorEntry /
    // drainOutboxBackground / readOutboxMirror / etc. near the end of this file): they take an
    // explicit `context: Context` instead of the implicit Service-as-Context, so
    // CanariNotificationActionReceiver (quick reply / mark as read) can reuse them without
    // duplicating the outbox-drain logic.

    /**
     * "A new device was added to your account" (user decision 2026-10-22), from a commit this
     * service merged - never from a server message.
     *
     * [answer] is a native answer (a push decrypt, an accepted background Add); its `ownDeviceAdded`
     * array holds the keys Rust found to be this account's owner alerts (`mobile/device_notice.rs`).
     * They are claimed in the ledger the app shares (`nativeClaimDeviceNotices`), so a push replaying
     * the same commit, or the app having already shown it, announces nothing; nor does a key of an
     * account the app has not pre-claimed since the update (counted `held` in the answer). In the FOREGROUND
     * nothing is claimed or posted: the app takes the same event and shows its in-app alert, which is
     * the only alert a user looking at the app gets.
     */
    private fun announceOwnDevicesAdded(answer: JSONObject, where: String) {
        val keys = answer.optJSONArray("ownDeviceAdded") ?: return
        if (keys.length() == 0) return
        if (MainActivity.isInForeground) {
            Log.d(TAG, "$where: ${keys.length()} device(s) added to this account - foreground, the app alerts")
            return
        }
        val claim = try {
            JSONObject(nativeClaimDeviceNotices(MlsContextLoader.tauriDataDir(this).also { it.mkdirs() }.absolutePath, keys.toString()))
        } catch (e: UnsatisfiedLinkError) {
            Log.e(TAG, "$where: native library not loaded - new-device notice not raised: ${e.javaClass.simpleName}")
            return
        } catch (e: Exception) {
            Log.e(TAG, "$where: new-device claim failed - notice not raised: ${throwableSite(e)}")
            return
        }
        val claimed = claim.optJSONArray("claimed") ?: JSONArray()
        val held = claim.optInt("held", 0)
        if (held > 0) {
            Log.i(TAG, "$where: $held new-device key(s) held - the app has not pre-claimed this account since the update, its own pass decides")
        }
        if (claimed.length() == 0) {
            if (held == 0) Log.d(TAG, "$where: device(s) added to this account were already announced")
            return
        }
        Log.i(TAG, "$where: ${claimed.length()} new device(s) on this account - local notification")
        showNewDeviceNotification(this)
    }

    /** Shows the "messages pending" nudge if sends remain queued and the app is closed. */
    private fun maybeNotifyPendingSync(remaining: Int) {
        if (remaining <= 0) return
        if (MainActivity.isInForeground) return
        showPendingSyncNotification(this)
        // WP-XP-8: schedule automatic background retry via WorkManager
        OutboxRetryWorker.enqueueIfHealthy(this)
    }

    /**
     * Reads the JSON a native push decrypt answered - direct or after a commit catch-up, the two
     * return the same shape (`classify_plaintext` in `mobile/background.rs`) - into a [PushDecrypt].
     *
     * ONE READER FOR BOTH, because two was how seeds were lost: the catch-up had its own that kept
     * only a text, so a seed sealed one commit ahead of this device was decrypted after the catch-up
     * and dropped (NOTIF-19, 2026-09-27). [where] names the caller in each line.
     */
    private fun parseNativeDecrypt(jsonStr: String, where: String): PushDecrypt {
        val json = JSONObject(jsonStr)
        // Whatever the answer says, the commits it merged may have added a device to this account.
        announceOwnDevicesAdded(json, where)
        if (!json.optBoolean("ok", false)) {
            // THE REASON IS THE POINT. `{"ok": false}` came back from ELEVEN distinct places -
            // six JNI marshalling faults, an unreadable state, a control frame, an MLS refusal,
            // an unrenderable plaintext - and all eleven printed this one sentence. It sat in
            // the cross-client campaign's dirt on NOTIF-4 and NOTIF-10 as an unattributable
            // line for days. `refused()` in `mobile/background.rs` now names each.
            //
            // A CONTROL FRAME IS NOT A FAILURE. A commit or a proposal is applied and yields no
            // application message: the MLS state ADVANCED and there is simply nothing to show.
            // Calling that `decryption failed` at warn level is a line that accuses correct
            // work, and teaches its reader to skip the ones that do not.
            //
            // Branching on a TOKEN the producer chose, never on prose - the distinction is made
            // where it is known, and a sentence is a distinction exactly one call site makes.
            //
            // AND THE TOKEN DECIDES THE OUTCOME, NOT JUST THE LOG LEVEL. `control-frame` and
            // `plaintext-not-renderable` are both returned by `background.rs` only AFTER
            // `process_incoming_message` succeeded, so neither is an epoch gap and neither can
            // be helped by a commit catch-up or a worker retry - which is what they were both
            // put through, at 32 seconds of MLS work each. See `PushDecrypt.NothingToRender`.
            return when (val reason = json.optString("reason", "unspecified")) {
                "control-frame" -> {
                    Log.d(TAG, "$where: control frame applied - state advanced, nothing to render")
                    PushDecrypt.NothingToRender(UnshownReason.CONTROL_FRAME)
                }
                "plaintext-not-renderable" -> {
                    Log.d(TAG, "$where: decrypted, nothing renderable in it - no catch-up is owed")
                    // A SILENT NAME FRAME rides this refusal with its statement (`classify_plaintext`):
                    // dropping it here is what left a group created while the app was closed unnamed.
                    PushDecrypt.NothingToRender(
                        UnshownReason.NOT_RENDERABLE,
                        json.optJSONObject("nameStatement")?.toString(),
                    )
                }
                "graine-key-material" -> {
                    // The seeds ride ON the refusal, because `ok: false` is what the
                    // notification path reads and this frame must still ring nobody.
                    val seeds = json.optJSONArray("seeds")?.toString() ?: "[]"
                    Log.d(TAG, "$where: graine key material, ${json.optJSONArray("seeds")?.length() ?: 0} seed(s)")
                    // Rust refused these v1 seeds (channel-encryption 21.7); its own line goes
                    // nowhere in a killed app, so the reason is said here.
                    json.optJSONArray("v1Refused")?.let {
                        Log.w(TAG, "$where: REFUSED ${it.length()} v1 seed(s) - a v1 seed is no longer accepted")
                    }
                    PushDecrypt.KeyMaterial(seeds)
                }
                "sender-mismatch" -> {
                    // REFUSED, AND NOTHING RETRIES IT (WP-G2-1b): the frame decrypted, and its push
                    // names somebody MLS did not verify. The app refuses the same frame; a catch-up
                    // would decrypt it into the same disagreement. Said here because the Rust line
                    // goes nowhere in a killed app.
                    Log.e(TAG, "$where: SENDER MISMATCH - REFUSED, the push names a sender MLS did not verify")
                    PushDecrypt.NothingToRender(UnshownReason.SENDER_MISMATCH)
                }
                "graine-request" -> {
                    // A PEER ASKING, NOT A PEER GIVING. Only the foreground can answer one -
                    // it needs the group's history and a send - so the background states what
                    // it saw and stops, rather than retrying a frame no ladder can help.
                    Log.d(TAG, "$where: a peer asks for a seed - the foreground answers those")
                    PushDecrypt.NothingToRender(UnshownReason.GRAINE_REQUEST)
                }
                "mls-refused-for-good" -> {
                    // Told by the layer that KNOWS (`DecryptErrorKind`), never re-derived from the
                    // error text here: no catch-up, no worker - see `PushDecrypt.RefusedForGood`.
                    //
                    // A SPENT GENERATION IS A DUPLICATE, NOT A LOSS (DUP-2): `SecretReuse` means this
                    // frame's ratchet generation was already consumed - by the app's own drain, or by
                    // an earlier push of the same frame - so the message was READ, and "no catch-up or
                    // retry can read it" over-stated it as an unreadable one. Every other kind keeps
                    // the accusing line: it is a frame that could not be read and never will be.
                    val refusedKind = json.optString("kind")
                    if (refusedKind == "SecretReuse") {
                        Log.i(TAG, "$where: this frame's generation is already spent (duplicate of a frame this device has read) - nothing left to read, no retry owed")
                    } else {
                        Log.w(TAG, "$where: MLS refused it at an epoch this device holds kind=$refusedKind - no catch-up or retry can read it") // log-safe: a DecryptErrorKind variant name set by Rust (an enum constant), no content
                    }
                    PushDecrypt.RefusedForGood
                }
                "mls-refused" -> {
                    // `kind: EpochAhead` is READ FROM THE FRAME'S HEADER by Rust, never learnt from
                    // a refusal: this path never writes mls.bin, so after any commit every push of
                    // the group is ahead of it until the app drains, and the catch-up below is the
                    // designed answer - not a failure (`epoch_ahead_of_held_state`, 2026-11-05).
                    // `kind: EpochGap` (MLS's refusal of a frame ahead of the state it was given) is NOT that: it falls to
                    // the warning below on purpose - a gap that survived the replay is a defect.
                    if (json.optString("kind") == "EpochAhead") {
                        Log.d(TAG, "$where: frame ahead of the stored state - the commit catch-up reads it")
                    } else {
                        Log.w(TAG, "$where: no message to show, reason=$reason kind=${json.optString("kind")}")
                    }
                    PushDecrypt.Refused
                }
                else -> {
                    Log.w(TAG, "$where: no message to show, reason=$reason")
                    PushDecrypt.Refused
                }
            }
        }
        val type = json.optString("type", "text")
        // Call signaling (WP-XP-5) legitimately has an empty text ("call_control"); every
        // other type without text is unrenderable -> null (generic fallback path).
        val isCall = type == "call_invite" || type == "call_control"
        // `ok` with no text is the same fact as `plaintext-not-renderable`: it decrypted and
        // there is nothing to draw. It was a `null` too, and inherited the same wasted ladder.
        val text = json.optString("text").takeIf { it.isNotEmpty() || isCall }
            ?: return PushDecrypt.NothingToRender(UnshownReason.NOT_RENDERABLE)
        Log.d(TAG, "$where: success type=$type chars=${text.length}")
        return PushDecrypt.Message(DecryptedMessage(
            text      = text.take(200),
            messageId = json.optString("messageId"),
            sentAt    = json.optLong("sentAt", System.currentTimeMillis()),
            type      = type,
            replyTo   = json.optJSONObject("replyTo"),
            mediaKind = json.optString("mediaKind").takeIf { it.isNotEmpty() },
            mediaId   = json.optString("mediaId").takeIf { it.isNotEmpty() },
            mediaKey  = json.optString("mediaKey").takeIf { it.isNotEmpty() },
            mediaIv   = json.optString("mediaIv").takeIf { it.isNotEmpty() },
            mimeType  = json.optString("mimeType").takeIf { it.isNotEmpty() },
            callId    = json.optString("callId").takeIf { it.isNotEmpty() },
            callEnded = json.optBoolean("callEnded", false),
            hasVideo  = json.optBoolean("hasVideo", false),
            mentionedUserIds = NotificationLevelGate.mentionedUserIds(text),
            treeMembersJson = json.optJSONArray("treeMembers")?.toString(),
            treeMembersError = json.optString("treeMembersError").takeIf { it.isNotEmpty() },
            nameStatementJson = json.optJSONObject("nameStatement")?.toString(),
            reactionEmoji = json.optString("reactionEmoji"),
            reactionAt = json.optLong("reactionAt", 0L),
            reactionTargetAuthor = json.optString("reactionTargetAuthor"),
        ))
    }

    /** Parses the JSON returned by nativeDecryptMessageWithKey and returns a structured DecryptedMessage. */
    private fun decryptProto(
        stateBytes: ByteArray,
        userId: String,
        deviceId: String,
        groupId: String,
        protoB64: String,
        deviceKeyB64: String? = null,
        senderId: String,
        locale: String,
    ): PushDecrypt {
        return try {
            val cipherBytes = Base64.decode(protoB64, Base64.DEFAULT)
            val keyB64 = deviceKeyB64?.takeIf { it.isNotEmpty() } ?: return PushDecrypt.Refused
            val jsonStr = nativeDecryptMessageWithKey(stateBytes, keyB64, userId, deviceId, groupId, senderId, cipherBytes, locale)
            parseNativeDecrypt(jsonStr, "decryptProto")
        } catch (e: UnsatisfiedLinkError) {
            Log.e(TAG, "decryptProto: native library not loaded: ${e.javaClass.simpleName}")
            PushDecrypt.Refused
        } catch (e: Exception) {
            Log.e(TAG, "decryptProto: exception: ${e.javaClass.simpleName}")
            PushDecrypt.Refused
        }
    }

    /**
     * Read-only in-memory commit catch-up for a push whose epoch is AHEAD of the persisted mls.bin.
     *
     * A device added to the group advanced the epoch via a commit; a never-opened mobile only ran the
     * read-only [decryptProto] (which discards commits), so it stays behind and the newcomer's first
     * message fails as an epoch gap. Here we read the current epoch, fetch the missing ordered commits
     * (PushSecret), and apply them in memory to decrypt this message - producing a real notification
     * instead of a generic fallback. NEVER persists mls.bin; the foreground commit-log replay catches
     * the durable state up on next open. Answers the same [PushDecrypt] as [tryDecrypt] - a Graine
     * seed sealed one commit ahead comes back as [PushDecrypt.KeyMaterial], a foreground that took
     * over as [PushDecrypt.Yielded], a server that could not be reached as [PushDecrypt.Unreachable]
     * - and null only when no outcome was reached (no commit to apply, lock not acquired, proto
     * unreadable, the server answered without commits).
     */
    private fun tryDecryptWithCommitCatchup(
        queuedMessageId: String?,
        groupId: String,
        inlineProto: String?,
        senderId: String,
    ): PushDecrypt? {
        if (groupId.isEmpty() || (queuedMessageId.isNullOrEmpty() && inlineProto == null)) return null
        val ctx = MlsContextLoader.loadPushContext(this) ?: return null
        val secret = retrievePushSecret(this) ?: return null

        // Fetch the ciphertext (outside the lock, as tryDecrypt does) - unless it travelled inline,
        // which a seed frame always does and which is why it may come with no queued id at all.
        val protoB64: String = inlineProto ?: when (val fetched = fetchProtoFromBackend(queuedMessageId!!, ctx)) {
            is ServerFetch.Got -> fetched.body
            is ServerFetch.Unreachable -> return PushDecrypt.Unreachable
            is ServerFetch.Answered, is ServerFetch.Unreadable -> return null
        }
        val cipherBytes = try {
            Base64.decode(protoB64, Base64.DEFAULT)
        } catch (e: Exception) {
            Log.e(TAG, "catchup: proto base64 invalid: ${e.javaClass.simpleName}"); return null
        }

        // 1) Read the current epoch (brief lock: mls.bin + Argon2 via JNI).
        val epoch = withMlsStateLock(5) {
            val stateBytes = MlsContextLoader.loadMlsState(this) ?: return@withMlsStateLock -1L
            if (ctx.deviceKeyB64.isNotEmpty()) {
                nativeGroupEpochWithKey(stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId)
            } else {
                return@withMlsStateLock -1L
            }
        } ?: return PushDecrypt.StateBusy.also {
            Log.w(TAG, "catchup: MlsStateLock not acquired for the epoch read group=${ConversationRef.of(groupId)} -> StateBusy")
        }
        if (epoch < 0) {
            Log.w(TAG, "catchup: epoch unknown for group=${ConversationRef.of(groupId)} -> abort")
            return null
        }

        // 2) Fetch the ordered commits since our epoch (outside the lock: HTTP).
        //
        // A SERVER THAT COULD NOT BE REACHED IS ITS OWN ANSWER ([PushDecrypt.Unreachable]): the gap
        // is one fetch from closed, so the caller holds the frame for a replay once a network is
        // back. Every other failure is an answer about the frame or the server, and stays `null`.
        val commitsJson = when (val fetched = fetchCommitsFromBackend(groupId, epoch, ctx, secret)) {
            is ServerFetch.Unreachable -> {
                Log.i(TAG, "catchup: the server could not be reached (${fetched.cause}) epoch=$epoch group=${ConversationRef.of(groupId)} -> Unreachable") // log-safe: an exception class name (ServerFetch.ofThrowable), no input
                return PushDecrypt.Unreachable
            }
            is ServerFetch.Got -> fetched.body.takeIf { it != "[]" } ?: run {
                Log.d(TAG, "catchup: no commit to catch up (epoch=$epoch) -> fallback")
                return null
            }
            is ServerFetch.Answered, is ServerFetch.Unreadable -> {
                Log.d(TAG, "catchup: the commit fetch gave no commits ($fetched) epoch=$epoch -> fallback") // log-safe: a ServerFetch carrying an HTTP status or an exception class name
                return null
            }
        }

        // 3) Apply the commits in memory and decrypt (brief lock: mls.bin + Argon2 via JNI).
        //
        // RE-ASKED HERE FOR THE REASON `foregroundTookOver` GIVES, and this path waits longer than
        // the plain one before it gets here: an epoch read under the lock, then an HTTP fetch of
        // every commit since. It is also the path that APPLIES commits, so it moves the state
        // furthest - which makes it the worst one to run beside a live foreground engine.
        return withMlsStateLock<PushDecrypt>(5) {
            // A YIELD, NOT A MISSING ANSWER: `null` here read as `Refused` to the caller, which then
            // enqueued a worker and posted the accusing fallback while the app was in front - the
            // very overlap the yield exists to avoid (see `PushDecrypt.Yielded`).
            if (foregroundTookOver("catchup")) return@withMlsStateLock PushDecrypt.Yielded
            val stateBytes = MlsContextLoader.loadMlsState(this) ?: return@withMlsStateLock PushDecrypt.Refused
            // WHAT THE CATCH-UP COST, said on every one: nothing persists it, so every salon push of
            // a shut phone pays it again, and its size grows with the key group and the days the
            // app stayed shut (channel-encryption section 28). Read on the rig from logcat.
            val startedAt = android.os.SystemClock.elapsedRealtime()
            val outcome = decryptProtoWithCommits(
                stateBytes, ctx.userId, ctx.deviceId, groupId, commitsJson, cipherBytes,
                senderId = senderId,
                deviceKeyB64 = ctx.deviceKeyB64,
                locale = ctx.locale,
            )
            val elapsedMs = android.os.SystemClock.elapsedRealtime() - startedAt
            Log.i(TAG, "catchup: replay since epoch=$epoch took $elapsedMs ms (state ${stateBytes.size} B, commits ${commitsJson.length} ch) outcome=${outcome.javaClass.simpleName} group=${ConversationRef.of(groupId)}")
            outcome
        } ?: PushDecrypt.StateBusy.also {
            Log.w(TAG, "catchup: MlsStateLock not acquired for the replay group=${ConversationRef.of(groupId)} -> StateBusy")
        }
    }

    /** Runs [block] holding [MlsStateLock] for up to [timeoutSec]s; returns null if not acquired. */
    private fun <T> withMlsStateLock(timeoutSec: Long, block: () -> T): T? {
        val acquired = try {
            MlsStateLock.LOCK.tryLock(timeoutSec, java.util.concurrent.TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            Log.e(TAG, "withMlsStateLock: interrupted: ${e.message}") // log-safe: message of a system or native call (InterruptedException); this try parses and names no user input
            return null
        }
        if (!acquired) {
            Log.w(TAG, "withMlsStateLock: lock not acquired after ${timeoutSec}s")
            return null
        }
        return try {
            block()
        } finally {
            MlsStateLock.LOCK.unlock()
        }
    }

    /**
     * Loads push_context + mls.bin, acquires MlsStateLock for up to 5 s and asks
     * nativeGroupEpochWithKey; an epoch >= 0 means the group is joined locally. Every path that did
     * not get as far as an epoch answers [GroupLocality.UNKNOWN].
     */
    private fun groupLocality(groupId: String): GroupLocality {
        if (groupId.isEmpty()) return GroupLocality.ABSENT
        val read = MlsContextLoader.readPushContext(this)
        val ctx = read.context
        if (ctx == null) {
            Log.w(TAG, "groupLocality: push context ${read.verdict.describe()} group=${ConversationRef.of(groupId)} -> UNKNOWN")
            return GroupLocality.UNKNOWN
        }
        val locality = withMlsStateLock(5) {
            val stateBytes = MlsContextLoader.loadMlsState(this)
            if (stateBytes == null) {
                Log.w(TAG, "groupLocality: mls.bin unreadable group=${ConversationRef.of(groupId)} -> UNKNOWN")
                return@withMlsStateLock GroupLocality.UNKNOWN
            }
            if (ctx.deviceKeyB64.isEmpty()) {
                Log.w(TAG, "groupLocality: device key absent group=${ConversationRef.of(groupId)} -> UNKNOWN")
                return@withMlsStateLock GroupLocality.UNKNOWN
            }
            try {
                val epoch = nativeGroupEpochWithKey(stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId, groupId)
                Log.d(TAG, "groupLocality: epoch=$epoch group=${ConversationRef.of(groupId)}")
                if (epoch >= 0) GroupLocality.LOCAL else GroupLocality.ABSENT
            } catch (e: UnsatisfiedLinkError) {
                Log.e(TAG, "groupLocality: native library not loaded: ${e.message}") // log-safe: message of a system or native call (UnsatisfiedLinkError); this try parses and names no user input
                GroupLocality.UNKNOWN
            } catch (e: Exception) {
                Log.e(TAG, "groupLocality: exception: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                GroupLocality.UNKNOWN
            }
        }
        // `withMlsStateLock` returns null on a timeout, and that is the case this whole enum exists
        // for: it says nothing about the group, only about the lock.
        if (locality == null) {
            Log.w(TAG, "groupLocality: MlsStateLock not acquired group=${ConversationRef.of(groupId)} -> BUSY")
            return GroupLocality.BUSY
        }
        return locality
    }

    /**
     * Decrypts after applying [commitsJson] in memory, read through [parseNativeDecrypt] - so key
     * material that needed a catch-up is absorbed like any other, rather than dropped for lack of
     * a text.
     */
    private fun decryptProtoWithCommits(
        stateBytes: ByteArray,
        userId: String,
        deviceId: String,
        groupId: String,
        commitsJson: String,
        cipherBytes: ByteArray,
        deviceKeyB64: String? = null,
        senderId: String,
        locale: String,
    ): PushDecrypt {
        return try {
            val keyB64 = deviceKeyB64?.takeIf { it.isNotEmpty() } ?: return PushDecrypt.Refused
            val jsonStr = nativeDecryptMessageWithCommitsWithKey(stateBytes, keyB64, userId, deviceId, groupId, senderId, commitsJson, cipherBytes, locale)
            parseNativeDecrypt(jsonStr, "decryptProtoWithCommits")
        } catch (e: UnsatisfiedLinkError) {
            Log.e(TAG, "decryptProtoWithCommits: native library not loaded: ${e.javaClass.simpleName}"); PushDecrypt.Refused
        } catch (e: Exception) {
            Log.e(TAG, "decryptProtoWithCommits: exception: ${e.javaClass.simpleName}"); PushDecrypt.Refused
        }
    }

    /**
     * Fetches the ordered replayable commits for [groupId] with baseEpoch >= [sinceEpoch] via the
     * PushSecret endpoint, as a JSON array of base64 commit strings (`["b64",...]`, the shape
     * nativeDecryptMessageWithCommits expects) - or WHY not, classified at the throw ([ServerFetch]):
     * a server that could not be reached is not a server that refused.
     */
    private fun fetchCommitsFromBackend(
        groupId: String,
        sinceEpoch: Long,
        ctx: PushContext,
        secret: String,
    ): ServerFetch {
        return when (val raw = postPushCommits(groupId, sinceEpoch, ctx, secret)) {
            is ServerFetch.Got -> try {
                val protos = AdmissionCatchUp.read(raw.body).commitsJson
                Log.d(TAG, "fetchCommitsFromBackend: commits since epoch=$sinceEpoch")
                ServerFetch.Got(protos)
            } catch (e: Exception) {
                ServerFetch.ofThrowable(e)
            }
            else -> raw
        }
    }

    /**
     * `POST mls/push/commits` (PushSecret): the answer's RAW body, as [ServerFetch.Got] - the commits
     * with `activeEpoch`, `belowFloor`, `gapAt` and `queuedFrames`, which [AdmissionCatchUp] reads in
     * full and [fetchCommitsFromBackend] reads for the commits alone.
     */
    private fun postPushCommits(
        groupId: String,
        sinceEpoch: Long,
        ctx: PushContext,
        secret: String,
    ): ServerFetch {
        return try {
            val url = URL("${ctx.baseUrl}/api/mls/push/commits")
            val payload = JSONObject().apply {
                put("userId", ctx.userId)
                put("deviceId", ctx.deviceId)
                put("groupId", groupId)
                put("sinceEpoch", sinceEpoch)
            }.toString()
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "POST"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
                val code = conn.responseCode
                if (code != 200 && code != 201) {
                    Log.d(TAG, "postPushCommits: HTTP $code") // said once, classified, by the caller
                    return ServerFetch.Answered(code)
                }
                ServerFetch.Got(conn.inputStream.bufferedReader().use { it.readText() })
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            ServerFetch.ofThrowable(e).also {
                // WHICH NETWORK REFUSED (2026-12-03): see [networkState].
                Log.w(TAG, "postPushCommits: ${it.javaClass.simpleName} (${e.javaClass.simpleName}) ${networkState()}") // log-safe: class names and NetworkDiagnostics.line - system constants by name, booleans
            }
        }
    }

    /**
     * Writes an entry to fcm_message_cache.ndjson so the app can
     * pre-inject the message into IndexedDB at boot (before the MLS sync).
     * Carries [groupName] as well as [senderName]: the web consumer builds a conversation row from
     * this entry, and the sender is not who the conversation is with. iOS twin:
     * `NotificationService.writeFcmCache`.
     * The file is bounded to [MAX_FCM_CACHE_ENTRIES] lines to avoid unbounded
     * growth when the app stays closed for a long time and receives many notifications.
     */
    private fun writeFcmCache(
        groupId: String,
        senderId: String,
        senderName: String,
        groupName: String,
        isGroup: Boolean?,
        msg: DecryptedMessage,
        /** The push's `createdAt` in ms, 0 when unknown: the row's `serverTimestamp` (fcmCache.ts). */
        serverAt: Long,
        /** The install's cache key, read ONCE for this push ([presentFrame]). */
        cacheKey: String,
    ) {
        if (msg.messageId.isEmpty()) {
            Log.w(TAG, "writeFcmCache: messageId empty -> entry ignored")
            return
        }
        val entry = JSONObject().apply {
            put("groupId",    groupId)
            put("messageId",  msg.messageId)
            put("senderId",   senderId)
            put("senderName", senderName)
            // THE GROUP'S OWN NAME, CARRIED BECAUSE THE APP CANNOT INVENT IT. The web side writes a
            // placeholder conversation row from this entry, and with no group name it labelled the
            // row with the SENDER - so a two-person group sat in the sidebar under the other
            // member's name, beside the real DM with that same person. It is a LABEL and nothing
            // more since 2026-09-21: `isGroup` below is the discriminator it used to double as.
            put("groupName",  groupName)
            // OMITTED WHEN THE PUSH DID NOT SAY. An absent key means "no information", which is a
            // different sentence from `false`, and the consumer reads the two differently.
            isGroup?.let { put("isGroup", it) }
            put("content",    msg.text)
            put("timestamp",  msg.sentAt)
            if (serverAt > 0L) put("serverTimestamp", serverAt)
            put("type",       msg.type)
            msg.replyTo?.let { put("replyTo", it) }
            msg.mediaKind?.let { put("mediaKind", it) }
        }
        appendFcmCacheEntry(this, entry, msg.messageId, groupId, cacheKey)
    }

    // --- Avatar ----------------------------------------------------------------





    /**
     * The picture on a SOCIAL push: an association's logo, or a person's photo.
     *
     * A social notification used to carry no image at all - `showSimpleNotification` built a small
     * icon and a line of text, so a post from an association arrived grey while a MESSAGE from one
     * of its officers arrived with their face on it. Reported by the user on 2026-09-17.
     *
     * **THE PAYLOAD CARRIES AN ID AND NEVER A LOCATION.** `iconMediaId` is concatenated into the one
     * public-media route this app already knows, and `iconUserId` goes through the authenticated
     * avatar proxy - so a push can point this service at exactly two routes on its own origin and
     * nowhere else. The server enforces the same thing at the other end (`publicMediaIconId`), and
     * both halves are needed: this one is what holds if a payload is ever composed somewhere else.
     *
     * The CANARI MARK is drawn ONLY for `iconSystem` = "1" (the system actor; [SocialPushIcon]). A
     * push naming no picture at all - an association with no logo, an anonymous actor - stays
     * pictureless (null): "no picture" must never look written by Canari. The actor's name never
     * decides it, and no initials are built from the word "Canari"
     * (docs/wiki/frontend/system-actor-avatar.md).
     */
    private fun socialLargeIcon(data: Map<String, String>): Bitmap? {
        val mediaId = data["iconMediaId"] ?: ""
        val userId  = data["iconUserId"] ?: ""
        return when (SocialPushIcon.decide(mediaId, userId, data["iconSystem"] ?: "")) {
            SocialPushIcon.Kind.CANARI_MARK -> canariMarkBitmap()
            SocialPushIcon.Kind.NONE -> null
            // A named picture that could not be fetched still falls back to initials, exactly as the
            // message path does: the push said whose it was, so the notification can say so too.
            SocialPushIcon.Kind.PUBLIC_MEDIA, SocialPushIcon.Kind.USER_AVATAR -> {
                val fetched = if (mediaId.isNotEmpty()) fetchPublicMediaIcon(mediaId) else fetchAvatar(userId)
                fetched ?: generateInitialsBitmap(data["actorName"].orEmpty().ifEmpty { getString(R.string.app_name) })
            }
        }
    }



    /**
     * Downloads and decrypts an image/GIF message blob for a rich notification thumbnail (WP-XP-3).
     *
     * The media service only stores opaque AES-256-GCM ciphertext; the CEK/IV live in the
     * MLS-decrypted [DecryptedMessage] (never on the server). We fetch the ciphertext by mediaId via
     * the PushSecret-authed proxy (the app may be killed -> no user JWT), decrypt it natively so the
     * plaintext never transits Kotlin as a decryptable payload, and expose it as a FileProvider
     * content Uri for `MessagingStyle.Message.setData`. Returns (contentUri, mimeType) or null on any
     * failure (caller then shows the text-only notification). Only images/GIF are handled - the 2 MB
     * proxy cap keeps videos out.
     */
    private fun fetchAndDecryptMedia(decrypted: DecryptedMessage): Pair<Uri, String>? {
        if (decrypted.mediaKind != "image") return null
        val mediaId = decrypted.mediaId ?: return null
        val keyB64 = decrypted.mediaKey ?: return null
        val ivB64 = decrypted.mediaIv ?: return null
        val ctx = MlsContextLoader.loadPushContext(this) ?: return null
        val secret = retrievePushSecret(this) ?: return null

        return try {
            val url = URL(
                "${ctx.baseUrl}/api/mls/push/media/${java.net.URLEncoder.encode(mediaId, "UTF-8")}" +
                    "?requesterId=${java.net.URLEncoder.encode(ctx.userId, "UTF-8")}" +
                    "&deviceId=${java.net.URLEncoder.encode(ctx.deviceId, "UTF-8")}"
            )
            val conn = (url.openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout = 5_000
                requestMethod = "GET"
                setRequestProperty("Authorization", "PushSecret $secret")
                instanceFollowRedirects = true
            }
            val ciphertext = try {
                val code = conn.responseCode
                if (code != 200) {
                    Log.d(TAG, "fetchAndDecryptMedia: HTTP $code for ${mediaId.take(8)} -> text only")
                    return null
                }
                conn.inputStream.readBytes()
            } finally {
                conn.disconnect()
            }

            val plaintext = nativeDecryptMedia(keyB64, ivB64, ciphertext)
            if (plaintext.isEmpty()) {
                Log.w(TAG, "fetchAndDecryptMedia: native decrypt returned empty -> text only")
                return null
            }

            // Persist the decrypted image under the FileProvider-mapped cache dir (cache-path "tauri/")
            // and hand back a content Uri. Keyed by messageId so re-posts of the same conversation's
            // stacked notification reuse a stable file. A best-effort sweep bounds disk growth.
            val mediaDir = File(cacheDir, "tauri/notif_media").also { it.mkdirs() }
            pruneNotifMediaCache(mediaDir)
            val ext = mimeToExtension(decrypted.mimeType)
            val safeName = (decrypted.messageId.ifEmpty { mediaId }).replace(Regex("[^A-Za-z0-9_-]"), "_")
            val file = File(mediaDir, "$safeName.$ext")
            file.writeBytes(plaintext)
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            Log.d(TAG, "fetchAndDecryptMedia: thumbnail ready ${mediaId.take(8)} (${plaintext.size}B)")
            Pair(uri, decrypted.mimeType ?: "image/jpeg")
        } catch (e: Exception) {
            Log.d(TAG, "fetchAndDecryptMedia: ${e.javaClass.simpleName} -> text only")
            null
        }
    }

    /** Maps a media MIME type to a file extension for the decrypted-thumbnail cache file. */
    private fun mimeToExtension(mime: String?): String = when (mime) {
        "image/png" -> "png"
        "image/gif" -> "gif"
        "image/webp" -> "webp"
        else -> "jpg"
    }

    /** Deletes notification-thumbnail cache files older than 24h to bound disk usage. */
    private fun pruneNotifMediaCache(dir: File) {
        val cutoff = System.currentTimeMillis() - AVATAR_CACHE_MAX_AGE_MS
        dir.listFiles()?.forEach { f ->
            if (f.lastModified() < cutoff) runCatching { f.delete() }
        }
    }



    // --- Notification display --------------------------------------------------
    //
    // WHAT IS LEFT HERE IS WHAT ONLY A PUSH RAISES. getStableNotifId, cancelConversationNotification
    // and the MESSAGE builder itself live in the companion object above: the first two are shared
    // with CanariNotificationActionReceiver, and the third has a second trigger with no service
    // behind it - see showMessageNotification and notifyMessageFromWebSocket.

    /**
     * Shows a simple notification (social or form) without MLS decryption.
     * The channel is chosen according to the notification type.
     *
     * @param largeIcon the association's logo or the actor's photo, already cropped to a circle by
     *   [cachedRemoteIcon]. Null leaves the notification as it always was - a small icon and a line
     *   of text - which is what a form reminder, having no actor, should stay.
     */
    private fun showSimpleNotification(
        title: String,
        body: String,
        deepLink: String,
        channel: String,
        largeIcon: Bitmap? = null,
        /** A stable id makes this notification UPDATE in place; null is a fresh one each time. */
        stableId: Int? = null,
        /** An update the server decided must not alert: no sound, no vibration, no heads-up. */
        quiet: Boolean = false,
    ) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        ensureNotificationChannels(manager)
        val notifId     = stableId ?: notificationIdCounter.incrementAndGet()
        val tapIntent   = Intent(this, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            setData(android.net.Uri.parse(deepLink))
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this, notifId, tapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val callHolds = callHoldsSound()
        val notification = NotificationCompat.Builder(this, channel)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setContentIntent(pendingIntent)
            .apply { largeIcon?.let { setLargeIcon(it) } }
            // A call holds the sound ([CallSoundHold]): shown, without its sound. A quiet update of a
            // post's notification (owner, 2026-11-14) is shown the same way.
            .setSilent(callHolds || quiet)
            .build()
        Log.d(TAG, "showSimpleNotification: notifId=$notifId channel=$channel largeIcon=${largeIcon != null} silentForCall=$callHolds quiet=$quiet")
        // FILED UNDER ITS DEEP LINK (owner, 2026-11-30): the page that sees the notice takes the banner
        // down by asking the shade what it holds (`noticeShade.ts`), and the tag is how a banner says
        // where it leads. Same link = same tag, so a post's collapsed update still replaces in place.
        manager.notify(NoticeBannerTag.of(deepLink), notifId, notification)
    }

    // --- Reaction push -----------------------------------------------------------

    /**
     * Draws a reaction to one of MY messages into that conversation's own notification.
     *
     * THE PUSH CARRIES NO MESSAGE TEXT, and cannot: the recipient is the message's author, so this
     * device already holds it. It used to carry 80 characters of the decrypted message, composed by
     * the reacting client into a sentence by the server - which put conversation plaintext through
     * our server, Google and Apple on every reaction. What arrives now is an id, an emoji and who
     * reacted.
     *
     * The sentence is therefore built HERE, from `strings.xml`. A server cannot: it has no locale
     * for the recipient, so any sentence it composes is French for everyone.
     *
     * AND IT IS RESOLVED AGAINST THE APP'S LANGUAGE, NOT THE PHONE'S. A plain `getString` reads
     * `values-en/` or `values/` according to the OS locale, which is a different setting from the
     * Français/English choice made inside Canari - an app set to English on a French phone wrote
     * French notifications. The choice is mirrored into `push_context.json` while the app is open
     * (see `set_push_context_locale`), and read back here through a configured Context so the
     * translations stay in the one place translators look at.
     *
     * It goes out through `showNotification` rather than `showSimpleNotification`, and that single
     * choice is the whole fix. The message path already has the stable per-conversation id (so a
     * reaction updates the conversation's notification instead of stacking a new one for ever), the
     * avatar, the MessagingStyle bundling, the badge, the clear-on-open sweep and the cross-device
     * dismissal. The `social` path has none of them, which is why reactions could never be dismissed.
     * Only the two quick actions are dropped - see `quickActions`.
     *
     * The conversation NAME is not available and is not guessed: it is end-to-end encrypted, so the
     * server cannot send it. `groupName` is left empty, which renders the reaction as a message from
     * its author - correct in a DM, and in a group it costs the conversation title on that one
     * notification until the next real message rebuilds it.
     */
    /**
     * Writes a server-sent notification's sentence HERE, in the language chosen inside Canari.
     *
     * The services are the only layer that cannot know the reader's language - no header carries it
     * and no column stores it - so since 2026-08-19 they send a `contentKey` from a closed set plus
     * the two pieces that are not translatable: who acted, and one fragment whose meaning is fixed
     * per key. This is what the message-reaction push always did; it is now the rule.
     *
     * Returns null for a payload with no `contentKey`, which only a server predating that change
     * can no longer send (floor 1.12.4) - so the caller shows the app name alone, and this LOGS it:
     * reaching that branch means the payload lost a field.
     *
     * An unknown key returns null too. Inventing a sentence for a key this build does not know
     * would be worse than showing the app name alone, which at least says something true.
     */
    private fun composeServerNotification(data: Map<String, String>): Pair<String, String>? {
        val key = data["contentKey"]
        if (key.isNullOrEmpty()) {
            Log.w(TAG, "server push with no contentKey - showing the app name alone")
            return null
        }
        val res = appLocaleContext(this).resources
        val actor = data["actorName"] ?: ""
        val arg = data["contentArg"] ?: ""
        // A campus trend's body (owner, 2026-11-10): the followed account who liked the post, named
        // in `actorName`, and how many others reacted in `contentCount` - one sentence per count
        // form, so the plural is exact; the fixed sentence when the server names nobody.
        fun trendBody(fallback: Int): String {
            if (actor.isEmpty()) return res.getString(fallback)
            val others = (data["contentCount"]?.toIntOrNull() ?: 0).coerceAtLeast(0)
            return when (others) {
                0 -> res.getString(R.string.notif_social_campus_trend_liked_by, actor)
                1 -> res.getString(R.string.notif_social_campus_trend_liked_by_one, actor)
                else -> res.getString(R.string.notif_social_campus_trend_liked_by_many, actor, others)
            }
        }
        return when (key) {
            "social_mention" -> Pair(
                res.getString(R.string.notif_social_mention_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_mention_body) }
            )
            "social_reply" -> Pair(
                res.getString(R.string.notif_social_reply_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_reply_body) }
            )
            // A comment or a reaction on MY post (owner, 2026-11-14): `contentCount` is how many OTHER
            // people did the same while the post's notification stayed unread - one sentence per
            // count form, mirroring the bell's "et 1 autre" / "et N autres".
            "social_comment" -> Pair(
                when (val others = (data["contentCount"]?.toIntOrNull() ?: 0).coerceAtLeast(0)) {
                    0 -> res.getString(R.string.notif_social_comment_title, actor)
                    1 -> res.getString(R.string.notif_social_comment_title_others_one, actor)
                    else -> res.getString(R.string.notif_social_comment_title_others_many, actor, others)
                },
                arg.ifEmpty { res.getString(R.string.notif_social_comment_body) }
            )
            "social_reaction" -> when (val others = (data["contentCount"]?.toIntOrNull() ?: 0).coerceAtLeast(0)) {
                0 -> Pair(
                    res.getString(R.string.notif_social_reaction_title),
                    res.getString(R.string.notif_social_reaction_body, actor, arg)
                )
                1 -> Pair(
                    res.getString(R.string.notif_social_reaction_title_count, others + 1),
                    res.getString(R.string.notif_social_reaction_body_others_one, actor)
                )
                else -> Pair(
                    res.getString(R.string.notif_social_reaction_title_count, others + 1),
                    res.getString(R.string.notif_social_reaction_body_others_many, actor, others)
                )
            }
            // The two publication notices. `actor` is the ASSOCIATION's name for the first and
            // the author's for the second; `arg` is the opening of the post, empty when the post
            // is images only, which is why the body falls back to a fixed sentence.
            "social_association_post" -> Pair(
                res.getString(R.string.notif_social_association_post_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_association_post_body) }
            )
            "social_followed_post" -> Pair(
                res.getString(R.string.notif_social_followed_post_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_followed_post_body) }
            )
            // Republication (D38). `actor` is the republishing, then the proposing, association.
            "social_association_repost" -> Pair(
                res.getString(R.string.notif_social_association_repost_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_association_repost_body) }
            )
            // WP-F6: `actor` is the person who reposted.
            "social_member_repost" -> Pair(
                res.getString(R.string.notif_social_member_repost_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_member_repost_body) }
            )
            "social_friend_reaction" -> Pair(
                res.getString(R.string.notif_social_friend_reaction_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_friend_reaction_body) }
            )
            "social_friend_comment" -> Pair(
                res.getString(R.string.notif_social_friend_comment_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_friend_comment_body) }
            )
            "social_repost_proposed" -> Pair(
                res.getString(R.string.notif_social_repost_proposed_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_repost_proposed_body) }
            )
            // D38b: an association asks the AUTHOR to republish their personal post. `actor` is the
            // asking association, `arg` the post's opening.
            "social_repost_personal_requested" -> Pair(
                res.getString(R.string.notif_social_repost_personal_requested_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_repost_personal_requested_body) }
            )
            // Co-organisation (D39): the organising association, then the event title.
            "social_coorganise_proposed" -> Pair(
                res.getString(R.string.notif_social_coorganise_proposed_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_coorganise_proposed_body) }
            )
            // A live started (WP-L7): the broadcaster, a person or an association, then a fixed
            // sentence - the server sends no fragment for this key.
            "social_live_started" -> Pair(
                res.getString(R.string.notif_social_live_started_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_live_started_body) }
            )
            // Someone mentioned the recipient in a live's chat: the writer names the title, the body is
            // the live's title, or a fixed sentence when it has none.
            "social_live_mention" -> Pair(
                res.getString(R.string.notif_social_live_mention_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_live_mention_body) }
            )
            // A follow request and its acceptance (WP-F2): the person names the title, the body is
            // a fixed sentence - the server sends no fragment for these keys.
            "social_follow_request" -> Pair(
                res.getString(R.string.notif_social_follow_request_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_follow_request_body) }
            )
            // A new person asks to join a conversation the reader is in: the person names the
            // title, the conversation's name is the body (a fixed phrase when it has none).
            // With no name to show (the lookup failed server-side) the title says "someone": an id
            // never reaches a lock screen. THE DEVICE NAMES THE CONVERSATION (sealed names, slice
            // C): the server knows no group's name, so the body is the name this phone holds for
            // `groupId`; a name the push still carries (a server before slice C) comes next.
            "chat_join_ask" -> Pair(
                if (actor.isEmpty()) res.getString(R.string.notif_chat_join_ask_anon_title)
                else res.getString(R.string.notif_chat_join_ask_title, actor),
                heldGroupName(data["groupId"].orEmpty())
                    ?: arg.ifEmpty { res.getString(R.string.notif_chat_join_ask_body) }
            )
            "social_follow_accepted" -> Pair(
                res.getString(R.string.notif_social_follow_accepted_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_follow_accepted_body) }
            )
            // A followed person's birthday: the person names the title, the body is the fixed
            // sentence - the server sends no fragment for this key.
            "social_birthday" -> Pair(
                res.getString(R.string.notif_social_birthday_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_birthday_body) }
            )
            // The strike ladder's three notices to a broadcaster (WP-L8b): fixed sentences - no
            // actor (which moderator acted is not theirs to read) and no fragment.
            "social_live_cut" -> Pair(
                res.getString(R.string.notif_social_live_cut_title),
                res.getString(R.string.notif_social_live_cut_body)
            )
            // The neutral "new activity" (owner, 2026-12-19): a fixed title and body, no actor and
            // no fragment - nothing on a lock screen says what the activity is.
            "social_quiet_activity" -> Pair(
                res.getString(R.string.notif_social_quiet_activity_title),
                res.getString(R.string.notif_social_quiet_activity_body)
            )
            // MiGallery has new photos of the reader (N1, opt-in): a fixed sentence, no actor, no count
            // and no fragment - a lock screen names nothing of the photos.
            "social_gallery_new_photos" -> Pair(
                res.getString(R.string.notif_social_gallery_new_photos_title),
                res.getString(R.string.notif_social_gallery_new_photos_body)
            )
            "social_live_suspended" -> Pair(
                res.getString(R.string.notif_social_live_suspended_title),
                res.getString(R.string.notif_social_live_suspended_body)
            )
            "social_live_withdrawn" -> Pair(
                res.getString(R.string.notif_social_live_withdrawn_title),
                res.getString(R.string.notif_social_live_withdrawn_body)
            )
            "social_live_reinstated" -> Pair(
                res.getString(R.string.notif_social_live_reinstated_title),
                res.getString(R.string.notif_social_live_reinstated_body)
            )
            // A new item in a global admin's queue (owner, 2026-11-18): fixed sentences - who asked
            // or what was reported stays in the queue (the content-free rule).
            "social_admin_profile_correction" -> Pair(
                res.getString(R.string.notif_social_admin_profile_correction_title),
                res.getString(R.string.notif_social_admin_profile_correction_body)
            )
            "social_admin_report" -> Pair(
                res.getString(R.string.notif_social_admin_report_title),
                res.getString(R.string.notif_social_admin_report_body)
            )
            "social_admin_alumni_duplicate" -> Pair(
                res.getString(R.string.notif_social_admin_alumni_duplicate_title),
                res.getString(R.string.notif_social_admin_alumni_duplicate_body)
            )
            // An admin's merge of the reader's old account completed (2026-12-26): fixed sentences.
            "social_alumni_merge_done" -> Pair(
                res.getString(R.string.notif_social_alumni_merge_done_title),
                res.getString(R.string.notif_social_alumni_merge_done_body)
            )
            "social_community_nickname_report" -> Pair(
                res.getString(R.string.notif_social_community_nickname_report_title),
                res.getString(R.string.notif_social_community_nickname_report_body)
            )
            // The bookings' notices (WP-N): who acted names the title - a person, or the
            // association of the space - and the body is the place, the organiser's word for a
            // cancellation, or a fixed sentence when the space is reached by its link only (Q-R5).
            "social_booking_cancelled" -> Pair(
                res.getString(R.string.notif_social_booking_cancelled_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_cancelled_body) }
            )
            "social_booking_withdrawn" -> Pair(
                res.getString(R.string.notif_social_booking_withdrawn_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_withdrawn_body) }
            )
            "social_booking_added" -> Pair(
                res.getString(R.string.notif_social_booking_added_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_added_body) }
            )
            // The openings told to an association's followers (engagement WP-4): the association
            // names the title, the space's name or the event's title is the body - a fixed sentence
            // when the server sends none.
            "social_booking_open" -> Pair(
                res.getString(R.string.notif_social_booking_open_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_open_body) }
            )
            "social_event_open" -> Pair(
                res.getString(R.string.notif_social_event_open_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_event_open_body) }
            )
            // An edit (owner, 2026-11-02): the booking was moved, or the reader taken off it.
            "social_booking_changed" -> Pair(
                res.getString(R.string.notif_social_booking_changed_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_changed_body) }
            )
            "social_booking_removed" -> Pair(
                res.getString(R.string.notif_social_booking_removed_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_removed_body) }
            )
            // A booking made on a space the reader manages (opt-in, decision 2026-12-13): the
            // booker names the title, "place · slot" is the body.
            "social_booking_new" -> Pair(
                res.getString(R.string.notif_social_booking_new_title, actor),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_new_body) }
            )
            // A campus trend, told as a SUGGESTION (engagement WP-10, owner 2026-11-10): the title
            // is "Suggestion : " and the post's opening - "une publication" when the server sends
            // none - and the body names a followed account who liked it ("Aimée par Léa et 9
            // autres"), or a fixed sentence when there is none. A post with no text but a picture
            // or a video has its own key, so a colon is never followed by nothing.
            "social_campus_trend" -> Pair(
                if (arg.isEmpty()) res.getString(R.string.notif_social_campus_trend_untitled)
                else res.getString(R.string.notif_social_campus_trend_title, arg),
                trendBody(R.string.notif_social_campus_trend_body)
            )
            "social_campus_trend_photo" -> Pair(
                res.getString(R.string.notif_social_campus_trend_photo_title),
                trendBody(R.string.notif_social_campus_trend_photo_body)
            )
            "social_campus_trend_video" -> Pair(
                res.getString(R.string.notif_social_campus_trend_video_title),
                trendBody(R.string.notif_social_campus_trend_video_body)
            )
            // The reminder: nobody acted, a fixed title; the body is the place and the time.
            "social_booking_reminder" -> Pair(
                res.getString(R.string.notif_social_booking_reminder_title),
                arg.ifEmpty { res.getString(R.string.notif_social_booking_reminder_body) }
            )
            // The reminder before an event the reader joined (owner, 2026-12-24): nobody acted, a fixed
            // title; the body is the event's title and its start.
            "social_event_reminder" -> Pair(
                res.getString(R.string.notif_social_event_reminder_title),
                arg.ifEmpty { res.getString(R.string.notif_social_event_reminder_body) }
            )
            // A watched form (owner, 2026-11-17; read on a phone 2026-11-23): `actor` is the association
            // that runs it and `arg` the form's title, the same facts as the bell row. Each is used
            // when the server sends it, and the fixed sentence stands for a form that has neither.
            "form_opening_soon" -> Pair(
                if (actor.isEmpty()) res.getString(R.string.notif_form_opening_soon_title)
                else res.getString(R.string.notif_form_opening_soon_title_named, actor),
                if (arg.isEmpty()) res.getString(R.string.notif_form_opening_soon_body)
                else res.getString(R.string.notif_form_opening_soon_body_named, arg)
            )
            "form_open" -> Pair(
                if (actor.isEmpty()) res.getString(R.string.notif_form_open_title)
                else res.getString(R.string.notif_form_open_title_named, actor),
                if (arg.isEmpty()) res.getString(R.string.notif_form_open_body)
                else res.getString(R.string.notif_form_open_body_named, arg)
            )
            // A waiting answer became a registration (owner, 2026-11-23): `actor` is the association
            // that runs the form and `arg` its title, as for the form reminders; each is used when
            // the server sends it, and the fixed sentence stands for a form that has neither.
            "form_waitlist_promoted" -> Pair(
                if (actor.isEmpty()) res.getString(R.string.notif_form_waitlist_promoted_title)
                else res.getString(R.string.notif_form_waitlist_promoted_title_named, actor),
                if (arg.isEmpty()) res.getString(R.string.notif_form_waitlist_promoted_body)
                else res.getString(R.string.notif_form_waitlist_promoted_body_named, arg)
            )
            "form_waitlist_promoted_payment_due" -> Pair(
                if (actor.isEmpty()) res.getString(R.string.notif_form_waitlist_promoted_payment_due_title)
                else res.getString(R.string.notif_form_waitlist_promoted_payment_due_title_named, actor),
                if (arg.isEmpty()) res.getString(R.string.notif_form_waitlist_promoted_payment_due_body)
                else res.getString(R.string.notif_form_waitlist_promoted_payment_due_body_named, arg)
            )
            // A payment landed on a full form, to the form's managers: `arg` is the form's title,
            // the only data the server sends (no payer, no amount on a lock screen).
            "form_paid_over_capacity" -> Pair(
                res.getString(R.string.notif_form_paid_over_capacity_title),
                res.getString(R.string.notif_form_paid_over_capacity_body, arg)
            )
            // The same, paid by a person on the form's waiting list: their place is kept, and the
            // refund is owed only if they are never registered. `arg` is the form's title only.
            "form_paid_over_capacity_waitlisted" -> Pair(
                res.getString(R.string.notif_form_paid_over_capacity_waitlisted_title),
                res.getString(R.string.notif_form_paid_over_capacity_waitlisted_body, arg)
            )
            // An association's Lydia payments became active / were paused, to its payout managers:
            // `arg` is the association's name, the only data the server sends.
            "lydia_payments_active" -> Pair(
                res.getString(R.string.notif_lydia_payments_active_title),
                res.getString(R.string.notif_lydia_payments_active_body, arg)
            )
            "lydia_payments_paused" -> Pair(
                res.getString(R.string.notif_lydia_payments_paused_title),
                res.getString(R.string.notif_lydia_payments_paused_body, arg)
            )
            // A payer refunded by an association: `arg` is the association's name, the only data
            // the server sends (no amount on a lock screen).
            "lydia_refund_issued" -> Pair(
                res.getString(R.string.notif_lydia_refund_issued_title),
                res.getString(R.string.notif_lydia_refund_issued_body, arg)
            )
            // A delegate (a list) paused or resumed by its receiver: `arg` is its name only.
            "delegation_revoked" -> Pair(
                res.getString(R.string.notif_delegation_revoked_title),
                res.getString(R.string.notif_delegation_revoked_body, arg)
            )
            "delegation_receiver_not_ready" -> Pair(
                res.getString(R.string.notif_delegation_receiver_not_ready_title),
                res.getString(R.string.notif_delegation_receiver_not_ready_body, arg)
            )
            "delegation_resumed" -> Pair(
                res.getString(R.string.notif_delegation_resumed_title),
                res.getString(R.string.notif_delegation_resumed_body, arg)
            )
            // The agenda's five. `arg` is the event's title for all of them; only `event_proposed`
            // also uses the actor, because it is the only one where WHO acted is the useful half.
            "event_proposed" -> Pair(
                res.getString(R.string.notif_event_proposed_title),
                res.getString(R.string.notif_event_proposed_body, actor, arg)
            )
            "event_validated" -> Pair(
                res.getString(R.string.notif_event_validated_title),
                res.getString(R.string.notif_event_validated_body, arg)
            )
            "event_rejected" -> Pair(
                res.getString(R.string.notif_event_rejected_title),
                res.getString(R.string.notif_event_rejected_body, arg)
            )
            "event_updated" -> Pair(
                res.getString(R.string.notif_event_updated_title),
                res.getString(R.string.notif_event_updated_body, arg)
            )
            "event_deleted" -> Pair(
                res.getString(R.string.notif_event_deleted_title),
                res.getString(R.string.notif_event_deleted_body, arg)
            )
            "event_pending" -> Pair(
                res.getString(R.string.notif_event_pending_title),
                res.getString(R.string.notif_event_pending_body, arg)
            )
            "event_pending_coorganiser" -> Pair(
                res.getString(R.string.notif_event_pending_coorganiser_title),
                res.getString(R.string.notif_event_pending_coorganiser_body, arg)
            )
            "event_pending_spaces" -> Pair(
                res.getString(R.string.notif_event_pending_spaces_title),
                res.getString(R.string.notif_event_pending_spaces_body, arg)
            )
            "event_coorganiser_accepted" -> Pair(
                res.getString(R.string.notif_event_coorganiser_accepted_title),
                res.getString(R.string.notif_event_coorganiser_accepted_body, arg)
            )
            else -> {
                Log.w(TAG, "unknown contentKey=$key - showing the app name alone")
                null
            }
        }
    }

    private fun handleReactionNotification(data: Map<String, String>) {
        val groupId = data["groupId"] ?: ""
        val emoji = data["emoji"] ?: ""
        val actorId = data["senderId"] ?: ""

        if (groupId.isEmpty()) {
            // Without it there is no conversation to attach to and no stable id to reuse, so the
            // notification would be exactly the unremovable stray this change removes.
            Log.w(TAG, "reaction push without groupId - dropped, nothing to attach it to")
            return
        }

        Log.d(TAG, "reaction: group=${ConversationRef.of(groupId)} actor=${actorId.take(8)}")
        // The reaction's own instant, the stamp the frame trigger uses too; absent from an older reactor.
        val reactionAt = data["at"]?.toLongOrNull() ?: 0L
        // The push's title is the server's name for the actor - the fallback behind their nickname.
        // THE KIND, as a message push declares it (`isGroup`); a group's name is the one this phone
        // holds, never the push's (the server knows none). Not declared (a salon, an older server):
        // drawn as before, the actor's name.
        val declaredGroup = data["isGroup"]?.let { it == "true" }
        val groupName = if (declaredGroup == true) heldGroupName(groupId, "[REACTION_GROUP]") ?: "" else ""
        Log.d(TAG, "reaction: declaredGroup=$declaredGroup groupNamed=${groupName.isNotEmpty()}")
        showReactionNotification(
            groupId, actorId, data["title"].orEmpty(), emoji, reactionAt,
            groupName = groupName, declaredGroup = declaredGroup,
        )
    }

    // --- Channel (community) message push --------------------------------------

    /**
     * Decrypts a channel-message push and shows a notification. The Graine seed named by
     * `senderSessionId` is read from the app-private `graine_seeds.json` mirror (written by the
     * foreground); the message key is derived from it at `messageIndex` and the inline ciphertext is
     * AES-256-GCM-decrypted natively, so the plaintext never transits FCM. Falls back to a generic
     * body when the seed is missing (session never mirrored, or older than the mirror's bound) or
     * the ciphertext was too large to inline (omitted server-side).
     *
     * An `@` OF ME IS TOLD, NOT INFERRED. The MLS path scans the decrypted text for `@[<myUserId>]`
     * because the server cannot read it; a channel message carries a cleartext `mentionedUserIds`
     * from the sender, so the server computes `mentioned` per recipient - the same fact it already
     * uses to honour the `mentions` notification level. Reading it here is what puts a salon mention
     * on [CHANNEL_MENTIONS] (IMPORTANCE_HIGH, bypass-DND) instead of the ordinary messages channel,
     * and it is the only answer that still works when the ciphertext was too large to inline and
     * there is no text to scan.
     */
    private fun handleChannelMessage(data: Map<String, String>): ChannelEnd {
        val channelId = data["channelId"] ?: ""
        // The salon as its log lines name it ([ConversationRef]).
        val salonId = "channel_$channelId"
        if (channelId.isEmpty()) {
            Log.e(TAG, "handleChannelMessage: channelId missing -> abort")
            return ChannelEnd.ENDED // a final decision: a redelivery of the same push is the same push
        }
        val sessionId = data["senderSessionId"] ?: ""
        // UNWRAPPED ONCE FOR THE WHOLE PUSH: every mirror question below, the frame's seeds and the
        // decrypt take this one copy rather than asking the Keystore again (empty = no key).
        val cacheKey = NativeCacheKey.retrieve(this)
        val messageIndex = data["messageIndex"]?.toIntOrNull()
        // A message index of 0 is the first message of every session, so the guard is on `null`
        // (absent or unparsable) and never on falsiness.
        val openable = data["ciphertext"]?.isNotEmpty() == true &&
            data["nonce"]?.isNotEmpty() == true && messageIndex != null
        // ONE ENTRY PER MESSAGE, NOT PER SESSION. Two messages of the same session can both arrive
        // before its seed - the first and second line of a salon nobody has spoken in - and each
        // owns a different generic line to replace, so keying on the session alone would lose one.
        val pendingKey = "$channelId:$sessionId:$messageIndex"

        // THE KEY GROUP'S WELCOME IS BEHIND THIS PUSH ON THE LANE, SO THE PUSH GOES BEHIND IT. The
        // same overlap as an MLS frame's (see [WELCOMES_ON_LANE]): a newcomer's first salon push
        // can arrive before the Welcome into the group its seed frame is sealed on, and opening the
        // frame now is a refusal followed by a generic banner and a redraw - measured on NOTIF-21,
        // 2026-09-28. After the join the frame opens and the first banner carries the plaintext.
        val seedGroupId = data["seedGroupId"]?.takeIf { it.isNotEmpty() }
        if (openable && seedGroupId != null && (WELCOMES_ON_LANE[seedGroupId] ?: 0) > 0 &&
            !graineSeedHeld(cacheKey, channelId, sessionId)
        ) {
            Log.d(TAG, "handleChannelMessage: the Welcome into key group ${seedGroupId.take(8)} is queued behind this push -> re-queued after it channel=${ConversationRef.of(salonId)} index=$messageIndex")
            // OWNERSHIP OF THE CLAIM MOVES TO THE RE-QUEUED RUN, and only once the lane took it: a submit
            // that threw leaves the claim here, given back by the caller (NOT_ENDED), so exactly one
            // settlement happens on every exit.
            try {
                runSerializedWithWakeLock("fcm_channel", requeueOfThisFrame = true) {
                    var end = ChannelEnd.NOT_ENDED
                    try {
                        end = handleChannelMessage(data.toMap())
                    } finally {
                        settleChannelEnd(data, end)
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "handleChannelMessage: the re-queue was refused (${e.javaClass.simpleName}) -> the claim is given back channel=${ConversationRef.of(salonId)}")
                return ChannelEnd.NOT_ENDED
            }
            return ChannelEnd.HANDED_ON
        }

        // THE MIRROR FIRST, THEN THE FRAME THE MESSAGE CARRIES (channel-encryption §19). A seed the
        // mirror already holds costs a file read; the frame costs an MLS load under the state lock,
        // so it is opened only for a session this device has not seen - the first message of it.
        // Set when the frame's key group is not on this device at all: the push joins it once the
        // banner below is up (channel-encryption section 26), never before - a join is seconds.
        var keyGroupAbsent = false
        val framed = openable && !graineSeedHeld(cacheKey, channelId, sessionId) &&
            openSeedFrame(cacheKey, data, channelId, sessionId, onAbsent = { keyGroupAbsent = true })

        val seedHeld = openable && (framed || synchronized(PENDING_CHANNEL_LOCK) {
            val held = graineSeedHeld(cacheKey, channelId, sessionId)
            // A COPY: the frame outlives the delivery, and FCM's map is backed by the Bundle the
            // service was handed. Eight of these at most, a few kB each.
            if (!held) PENDING_CHANNEL_FRAMES[pendingKey] = PendingChannelFrame(data.toMap())
            held
        })
        if (seedHeld) {
            Log.i(TAG, "handleChannelMessage: seed source=${if (framed) "frame" else "mirror"} channel=${ConversationRef.of(salonId)} session=$sessionId index=$messageIndex")
        }
        if (openable && !seedHeld) {
            // A FALLBACK IS A SIGNAL. It says the key frame lost a race it was never ordered to
            // win, and the line below is how a run tells that apart from a seed that never comes.
            Log.w(TAG, "handleChannelMessage: seed absent -> generic banner, frame HELD for its key material channel=${ConversationRef.of(salonId)} session=$sessionId index=$messageIndex")
        }

        // A blind banner that reaches the shade is REPORTED by the post itself, whichever of its
        // three callers drew it - see `postChannelNotification` and [BlindBannerReport].
        val stamp = postChannelNotification(cacheKey, data, seedHeld)
        if (keyGroupAbsent) {
            // ON THE LANE, BEHIND THIS PUSH: the banner and its redraw claim below are not delayed
            // by the join's two round trips, and the join is serial with every other MLS write this
            // process makes - the lane is the push service's single writer.
            Log.i(TAG, "handleChannelMessage: key group ${seedGroupId?.take(8)} absent -> join from the push queued channel=${ConversationRef.of(salonId)}")
            val copy = data.toMap()
            try {
                runSerializedWithWakeLock("key_group_join", 90_000L) { joinKeyGroupFromPush(cacheKey, copy) }
            } catch (e: Exception) {
                // The banner is up: this push ENDED. The app joins at its next foreground.
                Log.e(TAG, "handleChannelMessage: the key-group join could not be queued (${e.javaClass.simpleName}) channel=${ConversationRef.of(salonId)}")
            }
        }
        if (!openable || seedHeld) return ChannelEnd.ENDED

        if (stamp == 0L) {
            // Nothing reached the shade, so there is no line for a seed to correct and the entry
            // would never be claimed. TWO causes since this push gained a `createdAt`, and the
            // disposition is the same for both: a foregrounded app, which the WebSocket already
            // served, or a message the socket already announced and the reader has since dismissed.
            synchronized(PENDING_CHANNEL_LOCK) { PENDING_CHANNEL_FRAMES.remove(pendingKey) }
            return ChannelEnd.ENDED
        }

        // THE OTHER HALF OF THE OVERLAP, and the reason the entry was registered with a 0 stamp:
        // the absorber may have stored the seed while the banner above was being built. It skips a
        // 0-stamped entry precisely so this path can claim it here, with the instant it now knows.
        val arrivedMeanwhile = synchronized(PENDING_CHANNEL_LOCK) {
            PENDING_CHANNEL_FRAMES[pendingKey]?.let { frame ->
                frame.genericStamp = stamp
                graineSeedHeld(cacheKey, channelId, sessionId)
                    .also { if (it) PENDING_CHANNEL_FRAMES.remove(pendingKey) }
            } == true
        }
        if (arrivedMeanwhile) {
            Log.i(TAG, "handleChannelMessage: seed landed while the generic banner was going up -> redrawing channel=${ConversationRef.of(salonId)} index=$messageIndex")
            postChannelNotification(cacheKey, data, seedHeld = true, supersedes = stamp)
        }
        // A GENERIC BANNER POSTED WHILE THE SEED IS LATE IS A DRAW: the held frame ([PENDING_CHANNEL_FRAMES])
        // redraws it IN PLACE (`supersedes = stamp`, the line's own instant), so this push ENDED and a
        // refused redelivery adds no second banner, where a released claim would post a second generic one.
        return ChannelEnd.ENDED
    }

    /**
     * Opens the seed frame a salon push carries and returns whether the mirror now holds THIS
     * message's session; false, and the caller then holds the message for the seed push, as it did
     * before §19.
     *
     * The frame is the very MLS message the sender distributed the seed with on the salon's key
     * group, so it is decrypted exactly as that push would be - read-only, nothing persisted - and
     * what it yields goes through the one writer, [absorbGraineSeeds], which also redraws any other
     * banner waiting on the same key material. The answer is then read back from the MIRROR, the
     * state that actually exists, never from the payload: a frame for another session opens
     * nothing for this message, and saying so is the difference between a sender bug and a race.
     *
     * False with no frame at all is a sender older than §19, the one population the hold is for.
     */
    private fun openSeedFrame(
        cacheKey: String,
        data: Map<String, String>,
        channelId: String,
        sessionId: String,
        onAbsent: () -> Unit,
    ): Boolean {
        val frame = data["seedFrame"]?.takeIf { it.isNotEmpty() }
        val groupId = data["seedGroupId"]?.takeIf { it.isNotEmpty() }
        if (frame == null || groupId == null) {
            Log.d(TAG, "openSeedFrame: no frame on this push (a sender older than section 19, or not inlined) channel=$channelId session=$sessionId")
            return false
        }
        val outcome = SeedFrameLadder.open(
            initial = tryDecrypt(null, groupId, frame, data["senderId"] ?: ""),
            groupTag = groupId.take(8),
            isRefused = { it is PushDecrypt.Refused },
            locality = { groupLocality(groupId) },
            catchUp = { tryDecryptWithCommitCatchup(null, groupId, frame, data["senderId"] ?: "") },
            log = { Log.w(TAG, "openSeedFrame: $it") },
            onAbsent = onAbsent,
        )
        val keyMaterial = outcome as? PushDecrypt.KeyMaterial
        if (keyMaterial == null) {
            // Yielded is the foreground holding the state, which the WebSocket serves. A held lock and
            // an unreachable server are facts about the device, not the frame, and the ladder is
            // skipped for them ON PURPOSE (`isRefused` is false): its locality read and catch-up meet
            // the same lock or the same network, and the message is held for the seed push, whose
            // redraw replaces the generic line. Everything else is a frame that should have opened
            // and did not, which is why that is a warning.
            val level = when (outcome) {
                is PushDecrypt.Yielded -> Log.DEBUG
                is PushDecrypt.StateBusy, is PushDecrypt.Unreachable -> Log.INFO
                else -> Log.WARN
            }
            Log.println(level, TAG, "openSeedFrame: frame did not yield key material outcome=${outcome.javaClass.simpleName} group=${ConversationRef.of(groupId)} channel=${ConversationRef.ofSalon(channelId)} session=$sessionId")
            return false
        }
        absorbGraineSeeds(cacheKey, keyMaterial.seedsJson, groupId)
        val held = graineSeedHeld(cacheKey, channelId, sessionId)
        if (!held) {
            Log.e(TAG, "openSeedFrame: the frame opened and holds no seed for this message's session group=${ConversationRef.of(groupId)} channel=${ConversationRef.ofSalon(channelId)} session=$sessionId")
        }
        return held
    }

    /**
     * Joins the salon key group a push named and this device holds no seat in (channel-encryption
     * section 26, decided by the user 2026-10-22: "Oui, rejoindre au push").
     *
     * The same external commit the app makes when it loads the community, through the same server
     * gate - the entitlement is asked of social-service on BOTH round trips, and an unanswered ask is
     * a 503 that claims nothing. Five steps, each settled by [KeyGroupPushJoin]:
     *
     * 1. claim the group in the durable ledger - ONE attempt per group until the app starts, so a
     *    burst of salon pushes is one join and a crash mid-join is never retried from a push;
     * 2. read the base (`mls/push/key-group-base`), which also says when a Welcome is on its way;
     * 3. under [MlsStateLock], check the push against the base and stage the post-join state
     *    (`nativePrepareKeyGroupJoin`) - nothing is installed yet;
     * 4. submit the commit (`mls/push/key-group-join`), outside the lock;
     * 5. under the lock again, install the staged state only if `mls.bin` is unchanged since step 3,
     *    or delete it.
     *
     * The push that triggered this stays the generic banner already posted: its frame was sealed
     * before this device's join epoch, which a joiner cannot open. The senders' sessions rotate on
     * the epoch change, so the NEXT salon push carries a frame this device can open.
     */
    private fun joinKeyGroupFromPush(cacheKey: String, data: Map<String, String>) {
        val groupId = data["seedGroupId"]?.takeIf { it.isNotEmpty() } ?: return
        val frame = data["seedFrame"]?.takeIf { it.isNotEmpty() } ?: return
        val senderId = data["senderId"] ?: ""
        val tag = groupId.take(8)
        // The ledger is sealed under the install's cache key: without it, no claim is written in
        // the clear - so no join is attempted, and the app joins at its next foreground.
        if (cacheKey.isEmpty()) {
            Log.w(TAG, "joinKeyGroupFromPush: native cache key absent -> no join group=$tag")
            return
        }
        // The foreground app owns `mls.bin` and joins every key group at load; a second writer is
        // the lost update the single-writer rule forbids. The native install re-checks this.
        if (MainActivity.isInForeground) {
            Log.d(TAG, "joinKeyGroupFromPush: app in foreground -> its own load joins group=$tag")
            return
        }
        val ctx = MlsContextLoader.loadPushContext(this)
        val secret = retrievePushSecret(this)
        if (ctx == null || secret == null || ctx.deviceKeyB64.isEmpty()) {
            Log.w(TAG, "joinKeyGroupFromPush: push context, secret or device key absent -> no join group=$tag")
            return
        }
        val filesDir = MlsContextLoader.tauriDataDir(this).also { it.mkdirs() }.absolutePath

        val claim = try {
            KeyGroupPushJoin.readClaim(nativeKeyGroupJoinClaim(filesDir, cacheKey, ctx.userId, groupId))
        } catch (e: UnsatisfiedLinkError) {
            Log.e(TAG, "joinKeyGroupFromPush: native library not loaded: ${e.message}") // log-safe: message of a system or native call (UnsatisfiedLinkError); this try parses and names no user input
            return
        }
        val skipBaseAt = when (claim) {
            is KeyGroupPushJoin.ClaimAnswer.NotGranted -> {
                Log.i(TAG, "joinKeyGroupFromPush: not attempted (${claim.why}) group=$tag")
                return
            }
            is KeyGroupPushJoin.ClaimAnswer.Granted -> claim.skipBaseAt
        }
        Log.i(TAG, "joinKeyGroupFromPush: claimed group=$tag skipBaseAt=${skipBaseAt ?: "none"} -> reading its base")

        val settlement = try {
            runKeyGroupJoin(ctx, secret, filesDir, groupId, frame, senderId, data["channelId"] ?: "", skipBaseAt)
        } catch (e: Exception) {
            // Anything thrown before the install is a join that did not happen; the staged state,
            // if any, is deleted so it can never be installed later by mistake.
            Log.e(TAG, "joinKeyGroupFromPush: exception group=$tag: ${e.javaClass.simpleName}")
            nativeAbandonKeyGroupJoin(filesDir, ctx.userId)
            KeyGroupPushJoin.Settlement.Retryable("exception")
        }
        if (settlement == null) {
            // The install never ran (the state lock was not taken): not an answer, so not settled.
            // The claim stays `attempting`, which no push repeats; the app's start discards the stage.
            Log.e(TAG, "joinKeyGroupFromPush: ACCEPTED and not installed - MlsStateLock not taken; left unsettled for the app group=$tag")
            return
        }
        val (a, b) = when (settlement) {
            is KeyGroupPushJoin.Settlement.Joined -> settlement.scopeKind to settlement.scopeId
            is KeyGroupPushJoin.Settlement.Refused -> settlement.reason to ""
            is KeyGroupPushJoin.Settlement.Lost -> settlement.reason to ""
            is KeyGroupPushJoin.Settlement.Retryable -> settlement.reason to ""
            is KeyGroupPushJoin.Settlement.Deferred -> settlement.reason to settlement.baseEpoch.toString()
        }
        val answer = NativePushAnswer.parse(
            NativePushAnswer.SETTLE,
            nativeKeyGroupJoinSettle(filesDir, cacheKey, ctx.userId, groupId, settlement.token, a, b),
        )
        // A declined settle (the slot moved) is a fact; a failed or unreadable one accuses.
        val level = when {
            answer is NativePushAnswer.Outcome.Failed || answer is NativePushAnswer.Outcome.Unreadable -> Log.ERROR
            settlement is KeyGroupPushJoin.Settlement.Joined -> Log.INFO
            settlement is KeyGroupPushJoin.Settlement.Retryable -> Log.INFO
            settlement is KeyGroupPushJoin.Settlement.Deferred -> Log.INFO
            else -> Log.WARN
        }
        val ledger = if (answer == NativePushAnswer.Outcome.Ok) "written" else "NOT written: ${NativePushAnswer.describe(answer)}" // log-safe: NativePushAnswer.describe names a closed contract cause or an answer token, no content or path
        Log.println(level, TAG, "joinKeyGroupFromPush: settled ${settlement.token} ($a) group=$tag ledger=$ledger") // log-safe: settlement.token is a closed token, $a a reason or scope kind, $ledger a describe() cause; no content or path
    }

    /**
     * Steps 2 to 5 of [joinKeyGroupFromPush]; returns how the attempt ended, or null when an
     * ACCEPTED commit's install never ran because the state lock was not taken.
     */
    private fun runKeyGroupJoin(
        ctx: PushContext,
        secret: String,
        filesDir: String,
        groupId: String,
        frame: String,
        senderId: String,
        pushChannelId: String,
        skipBaseAt: Long?,
    ): KeyGroupPushJoin.Settlement? {
        val tag = groupId.take(8)
        val baseRequest = JSONObject().apply {
            put("userId", ctx.userId)
            put("deviceId", ctx.deviceId)
            put("groupId", groupId)
        }
        val (baseStatus, baseJson) = postPushSecretJson(ctx, secret, "key-group-base", baseRequest)
        val baseBody = baseJson?.let { json ->
            val scope = json.optJSONObject("scope")
            val base = json.optJSONObject("base")
            KeyGroupPushJoin.BaseBody(
                welcomeOwed = json.optBoolean("welcomeOwed", false),
                scopeKind = scope?.optString("kind")?.takeIf { it.isNotEmpty() },
                scopeId = scope?.optString("id")?.takeIf { it.isNotEmpty() },
                groupInfo = base?.optString("groupInfo")?.takeIf { it.isNotEmpty() },
                baseEpoch = base?.takeIf { it.has("baseEpoch") }?.optLong("baseEpoch"),
                activeEpoch = base?.takeIf { it.has("activeEpoch") }?.optLong("activeEpoch"),
            )
        }
        val base = when (val after = KeyGroupPushJoin.afterBase(baseStatus, baseBody)) {
            is KeyGroupPushJoin.AfterBase.Stop -> return after.settlement
            is KeyGroupPushJoin.AfterBase.Proceed -> after.base
        }
        KeyGroupPushJoin.beforePrepare(base, skipBaseAt, pushChannelId)?.let { stop ->
            Log.i(TAG, "runKeyGroupJoin: not prepared (${stop.token}) base epoch=${base.baseEpoch} scope=${base.scopeKind} group=$tag")
            return stop
        }
        Log.d(TAG, "runKeyGroupJoin: base epoch=${base.baseEpoch} scope=${base.scopeKind} group=$tag -> preparing")

        val prepared = withMlsStateLock(10) {
            val stateBytes = MlsContextLoader.loadMlsState(this)
                ?: return@withMlsStateLock null
            JSONObject(
                nativePrepareKeyGroupJoin(
                    filesDir, stateBytes, ctx.deviceKeyB64, ctx.userId, ctx.deviceId,
                    groupId, base.groupInfo, base.baseEpoch, frame, senderId,
                ),
            )
        } ?: return KeyGroupPushJoin.Settlement.Retryable("state-lock-or-mls-bin")
        if (!prepared.optBoolean("ok", false)) {
            return KeyGroupPushJoin.afterPrepareRefusal(
                prepared.optString("reason", "unspecified"),
                prepared.optBoolean("terminal", false),
                prepared.optBoolean("deferrable", false),
                base.baseEpoch,
            )
        }
        Log.d(TAG, "runKeyGroupJoin: commit staged group=$tag -> submitting")

        val commitRequest = JSONObject().apply {
            put("userId", ctx.userId)
            put("deviceId", ctx.deviceId)
            put("groupId", groupId)
            put("baseEpoch", base.baseEpoch)
            put("proto", prepared.getString("commit"))
            put("groupInfo", prepared.getString("nextBase"))
        }
        val (commitStatus, commitJson) = postPushSecretJson(ctx, secret, "key-group-join", commitRequest)
        val (step, refusal) = KeyGroupPushJoin.afterCommit(
            commitStatus,
            commitJson?.takeIf { it.has("accepted") }?.optBoolean("accepted"),
            commitJson?.optString("reason")?.takeIf { it.isNotEmpty() },
            base.baseEpoch,
        )
        if (step == KeyGroupPushJoin.AfterCommit.ABANDON) {
            nativeAbandonKeyGroupJoin(filesDir, ctx.userId)
            return refusal ?: KeyGroupPushJoin.Settlement.Retryable("commit-unsettled")
        }
        // ACCEPTED: the server now holds this device's leaf. The install is the one step whose
        // failure leaves a leaf with no secrets behind it - LOST, and the app's join replaces it.
        // A lock not taken is NOT a refusal: null, and the attempt is left unsettled.
        val installed = withMlsStateLock(60) {
            val answer = NativePushAnswer.parse(NativePushAnswer.FINISH, nativeFinishKeyGroupJoin(filesDir, ctx.userId))
            if (answer != NativePushAnswer.Outcome.Ok) {
                Log.e(TAG, "joinKeyGroupFromPush: install LOST group=${groupId.take(8)} - ${NativePushAnswer.describe(answer)}") // log-safe: NativePushAnswer.describe names a closed contract cause or an answer token, no content or path
            }
            answer == NativePushAnswer.Outcome.Ok
        }
        if (installed == false) nativeAbandonKeyGroupJoin(filesDir, ctx.userId)
        return KeyGroupPushJoin.afterInstall(installed, base)
    }

    /**
     * POSTs [body] to `/api/mls/push/<route>` under the PushSecret, and returns the status (null when
     * no answer came back) and the parsed body of a 2xx.
     */
    private fun postPushSecretJson(
        ctx: PushContext,
        secret: String,
        route: String,
        body: JSONObject,
    ): Pair<Int?, JSONObject?> {
        return try {
            val conn = (URL("${ctx.baseUrl}/api/mls/push/$route").openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 10_000
                requestMethod  = "POST"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
                val status = conn.responseCode
                // A 2xx whose body is not JSON is still an ANSWER: the status is kept, the body is
                // null, and [KeyGroupPushJoin] names it - never "no answer came back".
                val json = if (status in 200..299) {
                    val text = conn.inputStream.bufferedReader().use { it.readText() }
                    try {
                        JSONObject(text)
                    } catch (e: org.json.JSONException) {
                        Log.w(TAG, "postPushSecretJson: $route HTTP $status with a body that is not JSON (${text.length} chars)")
                        null
                    }
                } else {
                    null
                }
                Log.d(TAG, "postPushSecretJson: $route HTTP $status")
                status to json
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Log.w(TAG, "postPushSecretJson: $route no answer: ${e.javaClass.simpleName}")
            null to null
        }
    }

    /**
     * Builds and posts the banner for ONE channel push, opening its ciphertext when [seedHeld].
     *
     * Split out of [handleChannelMessage] because the seed can arrive AFTER the message it unlocks,
     * and the redraw that follows asks the frame exactly the same questions - the same title, the
     * same avatar, the same mention routing - with a seed in hand.
     *
     * @param seedHeld   whether the mirror holds this session's seed; false posts the generic body.
     * @param supersedes the instant of the line this post replaces; see `showMessageNotification`.
     * @return the instant of the line it posted, or 0 when nothing reached the shade.
     *
     * A BLIND BANNER THAT REACHES THE SHADE IS REPORTED HERE, ONCE PER POST, whichever caller drew
     * it - the first post, the redraw that found the seed meanwhile, or the drain - with what the
     * open lacked or why it refused ([BlindBannerReport]). A fallback is a signal, and one that
     * reached a person's phone is the one the fleet must be able to count.
     */
    private fun postChannelNotification(
        cacheKey: String,
        data: Map<String, String>,
        seedHeld: Boolean,
        supersedes: Long = 0L,
    ): Long {
        val res         = appLocaleContext(this)
        val channelId   = data["channelId"] ?: ""
        // THE NAMES COME FROM THE PAYLOAD WHEN IT CARRIES THEM (a server that still composes), and
        // ONLY WHEN IT CARRIES NONE from this phone's own sealed copy (sealed community state, E2c:
        // the server names the channel by id only to a build that composes the title itself). The
        // payload's absence is the signal, so there is no lookup (and no line) for a push that has
        // its names; a miss in the copy is the accused case, said in [heldChannelNames].
        val payloadChannel = data["channelName"]?.takeIf { it.isNotEmpty() }
        val payloadWorkspace = data["workspaceName"]?.takeIf { it.isNotEmpty() }
        val held = if (payloadChannel == null && payloadWorkspace == null) {
            heldChannelNames(channelId, cacheKey)
        } else null
        val channelName = payloadChannel ?: held?.second
            ?: res.getString(R.string.notif_channel_unnamed)
        val workspaceName = payloadWorkspace ?: held?.first ?: ""
        val sessionId   = data["senderSessionId"] ?: ""
        val messageIndex = data["messageIndex"]?.toIntOrNull()
        val ciphertext  = data["ciphertext"]?.takeIf { it.isNotEmpty() }
        val nonce       = data["nonce"]?.takeIf { it.isNotEmpty() }
        val senderId    = data["senderId"] ?: ""
        val serverSaysMentioned = data["mentioned"] == "true"
        // THE MESSAGE'S OWN INSTANT, AND IT IS WHAT LETS THE TWO TRIGGERS RECOGNISE ONE MESSAGE.
        // Both this push and the socket frame carry `channel_messages.createdAt` - the same stored
        // column, to the millisecond - so `showMessageNotification` compares exactly. 0 when the
        // field is absent or unparsable, which is a push from a server older than 2026-09-22 and
        // reads exactly as it did before: no de-duplication rather than a wrong one.
        val createdAt   = data["createdAt"]?.toLongOrNull()?.takeIf { it > 0 } ?: 0L
        // The app addresses channels as `channel_<uuid>`; use it for the deep link + stable notif id.
        val conversationId = "channel_$channelId"

        // Read once: the only id this device can name in a mention token is its own, and the app
        // language Rust words its own sentences in (empty when none was mirrored: the base locale).
        val pushCtx  = MlsContextLoader.loadPushContext(this)
        val myUserId = pushCtx?.userId
        // The phone's names, read at most once for this banner: the speaker and the tokens share it.
        // The read keeps its reason, said ONCE by whichever reader reads it first - see below.
        val namesRead = lazy { readDisplayNames(this, myUserId?.lowercase()) }
        // Set only where the banner's body IS the decrypted text: every other branch below posts the
        // generic line, on which "Marquer comme lu" would move a receipt for an unseen message.
        var showsMessage = false
        // Whether the open PROVED the author (`authorProven`: a v2 session's minter and signature
        // checked). A v1 row opens for whoever the push names, so its author is never named.
        var authorProven = false
        // WHY AN OPEN THAT RAN DID NOT SHOW THE MESSAGE - the `refused=` term of the report. Null
        // while the open never ran: `missing` says that case.
        var refusal: String? = null
        val body: String = if (seedHeld && ciphertext != null && nonce != null && messageIndex != null) {
            try {
                val json = JSONObject(
                    nativeOpenGrainePush(
                        MlsContextLoader.tauriDataDir(this).absolutePath,
                        cacheKey,
                        channelId, sessionId, messageIndex, senderId, nonce, ciphertext,
                        data["signature"] ?: "",
                        pushCtx?.locale ?: "",
                    )
                )
                if (json.optBoolean("ok", false)) {
                    // RENDERED, NOT PRINTED. The decrypted text carries `@[<64 hex>]` tokens; taking
                    // it raw put a hex blob in the banner - see `renderMentions`. The truncation is
                    // applied AFTER, so a token near the 200-character edge cannot be cut in half.
                    val text = json.optString("text").takeIf { it.isNotEmpty() }
                    if (text != null) {
                        showsMessage = true
                        authorProven = ChannelBannerAuthor.authorProvenOf(json.opt("authorProven"))
                        // Rendered BELOW, once the speaker has read (or not) the names: the reader that
                        // reads the file first is the one that says why it names nobody.
                        text
                    } else {
                        // OPENED, AND NOTHING TO DRAW - which said nothing at all until 2026-11-04,
                        // so this generic line was the one fallback no log could explain.
                        Log.w(TAG, "handleChannelMessage: opened ok with no text type=${json.optString("type")} channel=${ConversationRef.of(conversationId)} session=$sessionId -> generic banner")
                        refusal = BlindBannerReport.EMPTY_TEXT
                        buildChannelFallbackText(res, channelName)
                    }
                } else {
                    val reason = json.optString("reason").ifEmpty { BlindBannerReport.UNSTATED }
                    // NOTHING TO ANNOUNCE IS NOT A FAILURE TO READ (a withdrawn reaction, an event
                    // silenced by name): no banner. A redraw leaves the generic line it would have
                    // replaced - the one case a held frame's line is not corrected, said here.
                    if (BlindBannerReport.postsNothing(reason)) {
                        Log.i(TAG, "handleChannelMessage: $reason - nothing to announce, no banner channel=${ConversationRef.of(conversationId)} session=$sessionId redraw=${supersedes != 0L}")
                        return 0L
                    }
                    // A v2 refusal ACCUSES the server or a member (channel-encryption 21.5), so it
                    // is said at ERROR; the rest are a missing or unreadable seed. The Rust line
                    // naming the check goes nowhere in a killed app, so this token is the witness.
                    if (reason in GRAINE_V2_REFUSALS) {
                        Log.e(TAG, "handleChannelMessage: REFUSED reason=$reason channel=${ConversationRef.of(conversationId)} session=$sessionId")
                    } else {
                        Log.w(TAG, "handleChannelMessage: decrypt ok=false reason=$reason channel=${ConversationRef.of(conversationId)}")
                    }
                    refusal = reason
                    buildChannelFallbackText(res, channelName)
                }
            } catch (e: Exception) {
                Log.e(TAG, "handleChannelMessage: decrypt exception: ${e.javaClass.simpleName}")
                refusal = BlindBannerReport.EXCEPTION
                buildChannelFallbackText(res, channelName)
            }
        } else {
            // NO CIPHERTEXT IS NOT NO SEED, and only this branch can tell them apart. A frame the
            // server could not inline is generic for ever and nothing retries it; a frame whose
            // seed is merely late was logged as HELD by the caller and will be redrawn.
            //
            // AND IT TOLD THEM APART ONLY IN THIS COMMENT UNTIL 2026-09-24: the condition has FOUR
            // terms and the line named none of them, so a seed that was never mirrored (a mirroring
            // bound - the sender opened a Graine session while this device was away) and a
            // ciphertext the server declined to inline (a 4 KB FCM budget) printed the same
            // sentence. They are opposite problems wanting opposite fixes, and the user's report
            // becomes a diagnosis only once the report names which one it is - a correct mechanism
            // with no report is found by hand, a day late.
            //
            // The terms are APPENDED, never woven in: `watch.mjs`'s `fcm-channel-generic` rule is
            // anchored at both ends and `notif18.mjs` locates this frame by the same prefix, so a
            // suffix is the one shape that adds the discriminator without unclassifying the line.
            val missing = blindBannerMissing(data, seedHeld).joinToString(",")
            Log.d(TAG, "handleChannelMessage: no seed/ciphertext -> generic notification channel=${ConversationRef.of(conversationId)} session=$sessionId missing=$missing")
            buildChannelFallbackText(res, channelName)
        }

        // THE AUTHOR AND THE MENTION ARE THE SERVER'S WORDS until the open proves them, so a blind
        // banner draws neither - see `ChannelBannerAttribution`.
        val attribution = ChannelBannerAttribution.of(showsMessage, senderId, serverSaysMentioned)
        val mentionsMe = attribution.mentionsMe
        if (!showsMessage && (senderId.isNotEmpty() || serverSaysMentioned)) {
            Log.d(TAG, "handleChannelMessage: blind banner -> no author, no mention (server named sender=${senderId.take(8)} mentioned=$serverSaysMentioned) channel=${ConversationRef.of(conversationId)}")
        }
        // THE SPEAKER, NAMED FROM THE PHONE'S OWN COPY ONCE THE OPEN PROVED WHO IT IS - see
        // `ChannelBannerAuthor`. Until 2026-11-01 the salon's title stood in as the "sender", so the
        // banner named nobody and drew the SALON's letter as a face (owner, `v1.6.0`).
        // Their nickname in the salon's community first (owner, 2026-11-14), for a proven author only.
        val author = ChannelBannerAuthor.of(
            showsMessage,
            authorProven,
            attribution.authorId,
            nickname = nicknameLookup(this, myUserId, salon = true, conversation = channelId, label = "[SALON_AUTHOR]"),
        ) {
            nameBookOf(namesRead.value)
        }
        logUnnamedSalonAuthor(author, channelId)
        // THE NAMES' REASON IS SAID ONCE PER BANNER. When the speaker rule read the file, its line
        // above already carries the reason; when it did not (a v1 row, a push naming nobody), the
        // tokens are the first reader, and a broken or foreign file is said here - never twice.
        val speakerReadNames = namesRead.isInitialized()
        val nameBook = lazy {
            namesRead.value.also { read ->
                if (!speakerReadNames) logSalonNamesUnusable(read, channelId)
            }.names
        }
        // RENDERED, NOT PRINTED. The decrypted text carries `@[<64 hex>]` tokens; taking it raw put a
        // hex blob in the banner - see `renderMentions`. Truncated AFTER, so a token near the
        // 200-character edge cannot be cut in half. A generic line has no tokens to render.
        val shown = if (showsMessage) renderMentions(body, myUserId, res, nameBook).take(200) else body
        val someone = res.getString(R.string.notif_mention_someone).replaceFirstChar { it.titlecase() }
        val title = buildChannelPushTitle(workspaceName, channelName)
        val line = ChannelBannerAuthor.line(author, title, someone)
        // A FACE ONLY FOR A NAMED SPEAKER: a photo beside "Someone" would name them by the back door.
        val avatarBitmap = attribution.authorId?.takeIf { ChannelBannerAuthor.drawsFace(author) }?.let { fetchAvatar(it) }
        val largeIcon    = avatarBitmap ?: generateInitialsBitmap(ChannelBannerAuthor.initialsSource(author))
        Log.d(TAG, "handleChannelMessage: notification posted showsMessage=$showsMessage bodyChars=${shown.length} mentionsMe=$mentionsMe speaker=${author.javaClass.simpleName} hasAvatar=${avatarBitmap != null}")
        val stamp = showMessageNotification(
            // ALWAYS THE GROUP SHAPE: the salon is the conversation and every line has a speaker with
            // its own key, so a notification mixing named, unnamed and blind lines keeps each line's
            // name - see `ChannelBannerAuthor.line`. The speaker is above the line, so a mention of
            // this reader needs no "<name> mentioned you" prefix: the body says "@vous" itself.
            senderName = line.personName,
            groupName  = line.conversationTitle,
            senderKey  = line.personKey,
            senderId   = attribution.authorId.orEmpty(),
            body       = shown,
            largeIcon  = largeIcon,
            groupId    = conversationId,
            channel    = if (mentionsMe) CHANNEL_MENTIONS else CHANNEL_MESSAGES,
            sentAt     = createdAt,
            supersedes = supersedes,
            showsMessage = showsMessage,
            // The group shape even for a speaker whose name happens to equal the salon's title, which
            // `isGroup` alone (`groupName != senderName`) would read as a one-to-one thread.
            namesEachSender = true,
            // And titled with the salon in that case too: a salon is a group by definition.
            declaredGroup = true,
        )
        // COUNTED, NOT ONLY LOGGED, and only once it is up: a foregrounded app or a line already
        // read posts nothing (0) and is no fallback anybody saw.
        if (stamp != 0L && !showsMessage) {
            val openable = ciphertext != null && nonce != null && messageIndex != null
            reportBlindBanner(channelId, BlindBannerReport.of(seedHeld, openable, blindBannerMissing(data, seedHeld), refusal))
        }
        return stamp
    }

    /**
     * Why `display_names.json` names nobody, for a salon banner whose speaker rule did not read it -
     * the tokens were its first reader. Same levels as `logUnnamedSalonAuthor`; nothing when it names.
     */
    private fun logSalonNamesUnusable(read: DisplayNamesRead, channelId: String) {
        val reason = read.unusable ?: return
        val line = "[SALON_AUTHOR] display_names.json names nobody reason=$reason channel=$channelId"
        if (ChannelBannerAuthor.accuses(reason)) Log.w(TAG, line) else Log.d(TAG, line)
    }

    /**
     * Which of the four things a salon banner needs to show its plaintext this push lacks - the
     * terms of the generic-body log line and of the `[PUSH_BLIND]` report, from one place.
     */
    private fun blindBannerMissing(data: Map<String, String>, seedHeld: Boolean): List<String> =
        listOfNotNull(
            "seed".takeIf { !seedHeld },
            "ciphertext".takeIf { data["ciphertext"].isNullOrEmpty() },
            "nonce".takeIf { data["nonce"].isNullOrEmpty() },
            "messageIndex".takeIf { data["messageIndex"]?.toIntOrNull() == null },
        )

    /**
     * Tells the server a blind salon banner went up, and why (`POST /api/mls/push/blind-banner`,
     * PushSecret - a shut app has no session). Best-effort: a failure is logged and nothing retries,
     * because the banner is already up and the count is a rate, not a ledger. `refused` travels only
     * when the open ran: a server older than 2026-11-04 ignores the field.
     */
    private fun reportBlindBanner(channelId: String, report: BlindBannerReport.Report) {
        val missing = report.missing
        val held = report.held
        val ctx = MlsContextLoader.loadPushContext(this)
        val secret = retrievePushSecret(this)
        if (ctx == null || secret == null) {
            Log.w(TAG, "reportBlindBanner: no push context or secret - the blind banner goes uncounted channel=${ConversationRef.ofSalon(channelId)}")
            return
        }
        try {
            val body = JSONObject().apply {
                put("userId", ctx.userId)
                put("deviceId", ctx.deviceId)
                put("channelId", channelId)
                put("platform", "android")
                put("missing", org.json.JSONArray(missing))
                put("held", held)
                report.refused?.let { put("refused", it) }
            }.toString()
            val conn = (URL("${ctx.baseUrl}/api/mls/push/blind-banner").openConnection() as HttpURLConnection).apply {
                connectTimeout = 5_000
                readTimeout    = 5_000
                requestMethod  = "POST"
                doOutput       = true
                setRequestProperty("Authorization", "PushSecret $secret")
                setRequestProperty("Content-Type", "application/json")
            }
            try {
                conn.outputStream.use { it.write(body.toByteArray()) }
                Log.d(TAG, "reportBlindBanner: HTTP ${conn.responseCode} channel=$channelId missing=${missing.joinToString(",").ifEmpty { "none" }} held=$held refused=${report.refused ?: "none"}")
            } finally {
                conn.disconnect()
            }
        } catch (e: Exception) {
            Log.w(TAG, "reportBlindBanner: exception: ${e.javaClass.simpleName}")
        }
    }

    /**
     * Writes the seeds a silent key-material frame carried into the mirror [graineSeedHeld] reads.
     *
     * BEST EFFORT, AND IT SAYS SO WHEN IT LOSES. Nothing downstream breaks when the write fails -
     * the app rebuilds the mirror from the distribution group's log the next time it runs - but
     * the symptom in between is a salon whose notifications all read "nouveau message", which is
     * indistinguishable from the defect this whole path exists to remove. So every branch logs.
     *
     * @param seedsJson The `seeds` array from the decrypt, already a JSON string.
     * @param groupId   The distribution group the frame came on, for the log only.
     */
    private fun absorbGraineSeeds(cacheKey: String, seedsJson: String, groupId: String) {
        try {
            val outcome = nativeStoreGraineSeeds(
                MlsContextLoader.tauriDataDir(this).absolutePath,
                cacheKey,
                seedsJson,
            )
            // HOW MANY WERE HANDED OVER, so a writer that kept fewer ACCUSES. The native side logs
            // why per seed, and in a killed app that log goes nowhere (no logger is installed
            // outside Tauri), so this count is the only witness left: NOTIF-20's first run read
            // `stored 0 seed(s)` at debug level on every frame while the lock under the writer
            // failed on Android, and nothing else said a word.
            val offered = try { JSONArray(seedsJson).length() } catch (e: Exception) { -1 }
            val parsed = outcome?.let { try { JSONObject(it) } catch (e: Exception) { null } }
            val stored = parsed?.optInt("stored", -1) ?: -1
            // NOT A LOSS: a relayed seed for a salon this account never mirrored is the app's to
            // check (Rust `store_graine_seeds_json`), so it is said apart and never counted as one.
            val leftToApp = parsed?.optInt("leftToApp", 0) ?: 0
            if (leftToApp > 0) {
                Log.i(TAG, "absorbGraineSeeds: $leftToApp seed(s) left to the app (relayed for an unread salon, or a sealed state record) group=${ConversationRef.of(groupId)}")
            }
            if (stored < 0) {
                Log.w(TAG, "absorbGraineSeeds: the native writer refused the payload group=${ConversationRef.of(groupId)}")
            } else if (offered > 0 && stored + leftToApp < offered) {
                Log.e(TAG, "absorbGraineSeeds: the native writer kept $stored of $offered seed(s) group=${ConversationRef.of(groupId)} - the rest never reached the mirror")
                if (stored > 0) drainPendingChannelFrames(cacheKey)
            } else {
                Log.d(TAG, "absorbGraineSeeds: stored $stored seed(s) group=${ConversationRef.of(groupId)}")
                // THE OTHER HALF OF THE ORDER-INDEPENDENCE. A seed is only useful against the
                // messages it unlocks, and some of them may already have gone up generic.
                drainPendingChannelFrames(cacheKey)
            }
        } catch (e: Throwable) {
            // UnsatisfiedLinkError included: an older native library has no such symbol, and a
            // crash in a push handler takes the whole notification with it.
            Log.e(TAG, "absorbGraineSeeds: ${e.javaClass.simpleName}")
        }
    }

    /**
     * Re-posts every held channel frame whose seed the mirror can now answer for.
     *
     * THE MIRROR IS ASKED, NOT THE PAYLOAD THAT WAS JUST WRITTEN. The frame carried a list of
     * sessions and the native writer may have kept only some of them; `graineSeedHeld` is the
     * same question `handleChannelMessage` asks and its answer is the state that actually exists,
     * so a retry never runs against a seed that was claimed and not stored.
     *
     * IN MESSAGE ORDER, NOT ARRIVAL ORDER, because the shade shows the lines in the order they are
     * added and two messages of one session have a defined order that FCM did not preserve.
     *
     * The posts happen OUTSIDE the lock: each fetches an avatar, and holding a lock the channel
     * handler needs across a network call would serialise every incoming push behind this one.
     */
    private fun drainPendingChannelFrames(cacheKey: String) {
        val ready = synchronized(PENDING_CHANNEL_LOCK) {
            val taken = mutableListOf<PendingChannelFrame>()
            val entries = PENDING_CHANNEL_FRAMES.entries.iterator()
            while (entries.hasNext()) {
                val frame = entries.next().value
                // Its generic post is still in flight and does not yet know the instant it will
                // stamp. That path re-reads the mirror after posting, so leaving it here is not a
                // deferral - it is the claim being made by the only caller that can make it.
                if (frame.genericStamp == 0L) continue
                if (!graineSeedHeld(
                        cacheKey,
                        frame.data["channelId"] ?: "",
                        frame.data["senderSessionId"] ?: "",
                    )
                ) continue
                taken.add(frame)
                entries.remove()
            }
            taken.sortedBy { it.data["messageIndex"]?.toIntOrNull() ?: 0 }
        }
        if (ready.isEmpty()) return
        Log.i(TAG, "drainPendingChannelFrames: ${ready.size} banner(s) waiting on this key material -> redrawing")
        for (frame in ready) {
            // PER FRAME, because one that throws must not take the others with it - the loss would
            // be a banner left reading "nouveau message" with nothing ever to correct it again.
            try {
                postChannelNotification(cacheKey, frame.data, seedHeld = true, supersedes = frame.genericStamp)
            } catch (e: Exception) {
                Log.e(TAG, "drainPendingChannelFrames: redraw failed channel=${frame.data["channelId"]}: ${throwableSite(e)}")
            }
        }
    }

    /**
     * Whether the seed mirror holds a Graine session - asked of Rust, which alone opens the sealed
     * file, so the seed never enters the JVM.
     *
     * The mirror is BOUNDED - the newest sessions per channel only - so a miss on an old session is
     * expected and not a fault: the notification degrades to the generic body, which is the correct
     * outcome and the same one an oversized ciphertext already produces. An unreadable mirror (-1)
     * reads as a miss too, and Rust has said why at error level.
     */
    private fun graineSeedHeld(cacheKey: String, channelId: String, sessionId: String): Boolean {
        if (sessionId.isEmpty()) return false
        return try {
            val held = nativeGraineSeedHeld(
                MlsContextLoader.tauriDataDir(this).absolutePath,
                cacheKey,
                channelId,
                sessionId,
            )
            if (held < 0) Log.e(TAG, "graineSeedHeld: the seed mirror is unreadable channel=${ConversationRef.ofSalon(channelId)}")
            held == 1
        } catch (e: Throwable) {
            // UnsatisfiedLinkError included, as in [absorbGraineSeeds].
            Log.e(TAG, "graineSeedHeld: ${e.message}") // log-safe: message of a system or native call (Throwable); this try parses and names no user input
            false
        }
    }

    /**
     * Title of a salon notification: `<Communaute> - #<salon>`.
     *
     * The community is named because a salon name alone is ambiguous across communities - two of
     * them may both have a `#general`. It DEGRADES to `#<salon>` when the server could not name the
     * workspace, which is what the title was before `workspaceName` travelled.
     * Three other surfaces spell the same format (the social-service APNs alert title, the iOS
     * extension, `canari_push.mm`); `channelPushFields.test.ts` holds the four together.
     */
    private fun buildChannelPushTitle(workspaceName: String, channelName: String): String =
        if (workspaceName.isNotEmpty()) "$workspaceName - #$channelName" else "#$channelName"

    /** Generic channel notification body used when the message cannot be decrypted. */
    /**
     * Replaces the `@[<64 hex>]` mention tokens a decrypted body carries with something readable.
     *
     * WHAT IT IS FOR. A mention is stored as a TOKEN, not a name: the web splits it and renders a
     * chip carrying the display name, and every consumer that forgot to do so printed the raw id.
     * The notification path was one - measured on 2026-09-05 by COMM-14, whose tray body came back
     * `@[f7a9bb80...5d8ce1]  COMM14-mtnq7c2dlh3-tagged` - and it is the worst place for it, because a
     * mention is exactly what posts on the high-priority `CHANNEL_MENTIONS` channel.
     *
     * NAMES FROM THE PHONE'S OWN COPY, NEVER FROM THE NETWORK (WP-MENTION-NAME, 2026-10-18). A
     * push handler has no name directory and a lookup would put a round trip per token on the path
     * that must post a banner in seconds. So the names come from `display_names.json`, which the
     * WebView writes with every name it has already resolved for this account ([loadMentionNames]);
     * this device's own id is "you", and an id the phone has never named stays the WORD "someone" -
     * never a hex blob, never a name the push carried.
     *
     * The double space the old body showed is gone with it: a token is replaced by its label, and
     * the run of whitespace that used to sit between `]` and the text is collapsed.
     *
     * @param text the decrypted message body, possibly carrying tokens
     * @param myUserId this device's user id, or null when the push context could not be read
     * @param res the (locale-aware) context the strings are read from
     * @param nameBook the phone's names, read once per BANNER: the salon path shares it with its
     *   speaker ([ChannelBannerAuthor]), so naming the speaker and the tokens costs one file read
     */
    private fun renderMentions(
        text: String,
        myUserId: String?,
        res: Context,
        nameBook: Lazy<JSONObject?> = lazy { loadMentionNames(myUserId?.lowercase()) },
    ): String {
        if (!text.contains("@[")) return text
        val me = myUserId?.lowercase()
        // Read only when a token names somebody else.
        val names by nameBook
        var named = 0
        var unknown = 0
        val rendered = MENTION_TOKEN.replace(text) { m ->
            val id = m.groupValues[1].lowercase()
            val label = if (id == NotificationLevelGate.EVERYONE) {
                // A picked `@tous` (`@[everyone]`): the call's word, never a name.
                res.getString(R.string.notif_mention_everyone)
            } else if (me != null && id == me) {
                res.getString(R.string.notif_mention_you)
            } else {
                names?.optString(id)?.takeIf { it.isNotBlank() }?.also { named++ }
                    ?: res.getString(R.string.notif_mention_someone).also { unknown++ }
            }
            "@" + label
        }.replace(Regex("[ \t]{2,}"), " ")
        if (named + unknown > 0) Log.d(TAG, "[MENTION_NAME] named=$named unknown=$unknown")
        return rendered
    }

    /**
     * The `names` map of `display_names.json`, or null when it cannot be used: absent, unreadable,
     * or written for another account than [me] (the file is one per install, two accounts may sign
     * in on one phone). Written by `store_display_names` (Rust, `commands/display_names.rs`).
     */
    private fun loadMentionNames(me: String?): JSONObject? = loadDisplayNames(this, me, "[MENTION_NAME]")

    private fun buildChannelFallbackText(res: Context, channelName: String): String =
        res.getString(R.string.notif_channel_new_message, channelName)

    /**
     * The title of a push for a GROUP, or null when the banner keeps "Conversation de groupe"
     * ([ConversationShape.groupTitle]): the name the device holds for it, else [serverName] when the
     * push still carries one (a server before sealed names slice C), else its other members' first
     * names, the app's label for an unnamed group.
     *
     * Composed by Rust (`nativeUnnamedGroupTitle`, the one native copy of the app's rule) from the
     * phone's own copies - `group_names.json`, and for the members the current tree the decrypt of
     * [decrypted] caught up to; nothing about it rode the push. A message this device could not open
     * has no tree, but its group's name is still read. Every reason there is none is said here, at
     * the level it deserves: Rust's own log reaches no logger in this process.
     */
    private fun groupTitle(
        groupId: String,
        decrypted: DecryptedMessage?,
        serverName: String,
        /** The install's cache key, read once for this push by [presentFrame]. */
        cacheKey: String,
        /** The push's server acceptance time: the date a name statement it carried takes. */
        serverAtMs: Long,
        /** The kind the push declared (`null`: nothing): a DM is never taught a name. */
        declaredGroup: Boolean?,
    ): String? {
        val tree: String? = decrypted?.treeMembersJson
        val members: String = when {
            tree != null -> tree
            decrypted == null -> {
                Log.d(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} unreadable message - no tree to name, only a name the device holds")
                ""
            }
            else -> {
                Log.e(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} ERROR the decrypt answer named no tree members (${decrypted.treeMembersError ?: "absent"}) - only a name the device holds") // log-safe: Rust's MlsError text for an unreadable tree, no message content or name
                ""
            }
        }
        val ctx = MlsContextLoader.loadPushContext(this)
        if (ctx == null) {
            Log.w(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} no push context - the generic title")
            return null
        }
        val answer = try {
            JSONObject(nativeUnnamedGroupTitle(
                MlsContextLoader.tauriDataDir(this).absolutePath, ctx.userId, groupId, members, ctx.locale,
                cacheKey,
                decrypted?.nameStatementJson ?: "", serverAtMs,
                when (declaredGroup) { true -> 1; false -> 0; null -> -1 },
            ))
        } catch (e: Exception) {
            Log.e(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} ERROR the title answer is unreadable: ${e.javaClass.simpleName} - the generic title")
            return null
        }
        logNameLesson(groupId, answer)
        val label = answer.optString("label").takeIf { !answer.isNull("label") && it.isNotEmpty() }
        val source = answer.optString("source")
        if (label != null && source == "sealed") {
            Log.d(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} titled by the name the device holds (chars=${label.length})")
            return label
        }
        if (serverName.isNotEmpty()) {
            if (legacyTitledGroups.add(groupId)) Log.i(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} [LEGACY] titled by the name the push carried - the device holds none (${answer.optString("nameReason")})") // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
            return serverName
        }
        if (label != null) {
            Log.d(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} titled by its members' first names (chars=${label.length})")
            return label
        }
        val reason = answer.optString("reason")
        when (reason) {
            // A group of one, a member the phone has never named (added while the app was away), a
            // phone that never resolved a name, or a message with no tree to read: ordinary states.
            "alone", "name-unknown", "no-name-file", "other-account", "no-tree" ->
                Log.i(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} no label ($reason unknown=${answer.optInt("unknown")} name=${answer.optString("nameReason")}) - the generic title") // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
            else ->
                Log.e(TAG, "[GROUP_LABEL] group=${ConversationRef.of(groupId)} ERROR no label ($reason) - the generic title")
        }
        return null
    }

    /** The lesson is an outcome token, never a name; `learned` is the one that changes the copy. */
    private fun logNameLesson(groupId: String, answer: JSONObject) {
        answer.optString("nameLesson").takeIf { it.isNotEmpty() }?.let {
            Log.i(TAG, "[GROUP_NAME_LEARN] group=${ConversationRef.of(groupId)} lesson=$it") // log-safe: nameLesson is a fixed Rust token, never a name
        }
    }

    /**
     * Teaches the names copy the statement of a SILENT name frame (`groupNamed`: a group created or
     * answered while the app was closed), which draws no banner and so never reaches [groupTitle].
     * The same Rust call, asked with no members: the title it answers is not used, the lesson is.
     * No MLS state is touched - the decrypt that read the statement already ran. [NameLesson] decides
     * whether one is owed; every refusal Rust gives is a `nameLesson` token, said here.
     */
    private fun learnSilentGroupName(groupId: String, statementJson: String?, serverAtMs: Long, declaredGroup: Boolean?) {
        val statement = NameLesson.owed(statementJson, declaredGroup)
        if (statement == null) {
            if (!statementJson.isNullOrEmpty()) Log.d(TAG, "[GROUP_NAME_LEARN] group=${ConversationRef.of(groupId)} a declared DM is never taught a name")
            return
        }
        Log.d(TAG, "[GROUP_NAME_LEARN] group=${ConversationRef.of(groupId)} a silent name frame - teaching the copy")
        val ctx = MlsContextLoader.loadPushContext(this)
        if (ctx == null) {
            Log.w(TAG, "[GROUP_NAME_LEARN] group=${ConversationRef.of(groupId)} no push context - the silent name frame is not learned")
            return
        }
        try {
            logNameLesson(groupId, JSONObject(nativeUnnamedGroupTitle(
                MlsContextLoader.tauriDataDir(this).absolutePath, ctx.userId, groupId, "", ctx.locale,
                NativeCacheKey.retrieve(this), statement, serverAtMs,
                when (declaredGroup) { true -> 1; false -> 0; null -> -1 },
            )))
        } catch (e: Exception) {
            Log.e(TAG, "[GROUP_NAME_LEARN] group=${ConversationRef.of(groupId)} ERROR the silent name frame was not learned: ${e.javaClass.simpleName}")
        }
    }

    /**
     * The (community, salon) names this phone holds for the salon [channelId], or null when it holds
     * none (`channel_names.json`, sealed, written by the app; Rust's `channel_names_answer`). Called
     * only for a push that carries no names, so a miss is a defect upstream (the WebView has not
     * restated the names yet, the account differs, the seal does not open) and is logged at WARN with
     * the fixed Rust token saying why; the banner then reads "a salon" rather than a wrong name.
     */
    private fun heldChannelNames(channelId: String, cacheKey: String): Pair<String, String>? {
        val ctx = MlsContextLoader.loadPushContext(this)
        if (ctx == null) {
            Log.w(TAG, "[CHANNEL_NAMES] channel=${ConversationRef.of(channelId)} no push context - the push named nothing")
            return null
        }
        val answer = try {
            JSONObject(nativeChannelNames(
                MlsContextLoader.tauriDataDir(this).absolutePath, ctx.userId, channelId, cacheKey,
            ))
        } catch (e: Exception) {
            Log.e(TAG, "[CHANNEL_NAMES] channel=${ConversationRef.of(channelId)} ERROR the names answer is unreadable: ${e.javaClass.simpleName}")
            return null
        }
        if (answer.isNull("title")) {
            Log.w(TAG, "[CHANNEL_NAMES] channel=${ConversationRef.of(channelId)} the push named nothing and no name is held (${answer.optString("reason")})") // log-safe: reason is a fixed Rust token, never a name
            return null
        }
        Log.d(TAG, "[CHANNEL_NAMES] channel=${ConversationRef.of(channelId)} named by the names the device holds")
        // An empty value is an ABSENT name, never a blank one: `optString` answers "" for a missing or
        // null key, and a banner titled " - #" would be worse than the unnamed-salon word.
        val workspace = answer.optString("workspace").takeIf { it.isNotEmpty() }
        val channel = answer.optString("channel").takeIf { it.isNotEmpty() }
        if (workspace == null || channel == null) {
            Log.w(TAG, "[CHANNEL_NAMES] channel=${ConversationRef.of(channelId)} the names answer carries an empty name (workspace=${workspace != null} channel=${channel != null})")
            return null
        }
        return Pair(workspace, channel)
    }

    /**
     * The name this phone holds for the group [groupId] (`group_names.json`, sealed, written by the
     * app), or null when it holds none - for a server push that names a conversation the server
     * cannot name (sealed names, slice C: the join-request push). The same Rust rule as
     * [groupTitle], asked with no members: only its `"source": "sealed"` answer is a name. Every
     * reason there is none is said, at the level it deserves.
     */
    private fun heldGroupName(
        groupId: String,
        tag: String = "[JOIN_ASK]",
        cacheKey: String = NativeCacheKey.retrieve(this),
    ): String? {
        if (groupId.isEmpty()) {
            Log.w(TAG, "$tag the push names no group")
            return null
        }
        val ctx = MlsContextLoader.loadPushContext(this)
        if (ctx == null) {
            Log.w(TAG, "$tag group=${ConversationRef.of(groupId)} no push context")
            return null
        }
        val answer = try {
            JSONObject(nativeUnnamedGroupTitle(
                MlsContextLoader.tauriDataDir(this).absolutePath, ctx.userId, groupId, "", ctx.locale,
                cacheKey,
                "", 0L, -1,
            ))
        } catch (e: Exception) {
            Log.e(TAG, "$tag group=${ConversationRef.of(groupId)} ERROR the name answer is unreadable: ${e.javaClass.simpleName}")
            return null
        }
        val label = answer.optString("label").takeIf { !answer.isNull("label") && it.isNotEmpty() }
        if (label != null && answer.optString("source") == "sealed") {
            Log.d(TAG, "$tag group=${ConversationRef.of(groupId)} named by the name the device holds (chars=${label.length})")
            return label
        }
        // The kind probe says its own, louder line when nothing is held ([GROUP_KIND] in presentFrame).
        if (tag == "[JOIN_ASK]") Log.i(TAG, "$tag group=${ConversationRef.of(groupId)} no name held (${answer.optString("nameReason")})") // log-safe: nameReason is a fixed Rust token saying why the device copy is absent, never a name
        return null
    }

    /**
     * Fallback text used when MLS decryption fails (group not yet initialized). A direct message
     * does not repeat the sender its title already names - see [FallbackLine].
     */
    private fun buildFallbackText(res: Context, senderName: String, groupName: String, declaredGroup: Boolean?): String =
        when (FallbackLine.of(senderName, groupName, declaredGroup)) {
            FallbackLine.Kind.FROM_SENDER -> res.getString(R.string.notif_new_message_from, senderName)
            FallbackLine.Kind.NEW_MESSAGE -> res.getString(R.string.notif_new_message)
            FallbackLine.Kind.ENCRYPTED -> res.getString(R.string.notif_new_message_generic)
        }

    private fun ensureNotificationChannels(manager: NotificationManager) =
        CanariApplication.ensureChannels(this, manager)
}
