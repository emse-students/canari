package fr.emse.canari

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import android.webkit.WebView
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import fr.emse.canari.mail.MAIL_CHANNEL_ID
import fr.emse.canari.mail.MAIL_WATCH_CHANNEL_ID
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_WHEN
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_NOTIFICATION_TAG
import fr.emse.canari.mail.MAIL_SHOWN_ACTION_DISMISSED
import fr.emse.canari.mail.MAIL_SHOWN_ALL
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_ITEM
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_TOKEN
import fr.emse.canari.mail.MAIL_SHOWN_EXTRA_USER
import fr.emse.canari.mail.MAIL_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_SHOWN_FLOOD
import fr.emse.canari.mail.FaceMiss
import fr.emse.canari.mail.FaceMissLog
import fr.emse.canari.mail.MailBridgeOp
import fr.emse.canari.mail.MailNotice
import fr.emse.canari.mail.MailNoticeError
import fr.emse.canari.mail.MailSummary
import fr.emse.canari.mail.NativeVaultRecord
import fr.emse.canari.mail.OldMailChannel
import fr.emse.canari.mail.SUPERSEDED_MAIL_CHANNEL_IDS
import fr.emse.canari.sound.ChannelSound
import fr.emse.canari.mail.armMailOp
import fr.emse.canari.mail.nativeAddress
import fr.emse.canari.mail.mailBridgeMessageAccepted
import fr.emse.canari.mail.mailChannelImportance
import fr.emse.canari.mail.mailNoticeOf
import fr.emse.canari.mail.mailTabShownAfter
import fr.emse.canari.mail.mailSummaryOf
import org.json.JSONException
import org.json.JSONObject

/**
 * THE PAGE'S HANDLE ON [MailWatchService] AND ON THE NEW-MAIL NOTIFICATIONS (lot 4,
 * docs/wiki/mail-client-transport.md#as-built---lot-4). Its twin is `mobile/androidMailWatch.ts`.
 *
 * Down: `MainActivity` registers `window.canariMail` through [register] - a WEB MESSAGE LISTENER,
 * one JSON op per message (`notify`, `summary`, `view`, and for lot 4b's native watcher `page`,
 * `native`, `claim`, `arm`, `forget`, `release`), delivered only from the app's origins
 * (`mailBridgeOrigins`) and acted on only from the top frame.
 * Up: ONE DOM event, `canari:mail-native`, `kind` `started` (`code` `native`), `failed` (with the
 * `StartRefusal` `code`, logged by the page: the next `onResume` resumes the watch natively),
 * `stopped` (the service went away on its own), `handed` (the native run is joined: the page's own
 * on-screen run may start) or `armed` (`code` `ok` / `failed`).
 *
 * A new-mail notification is posted HERE, natively, because its tap must open the message: the
 * notification plugin's tap opens the app onto nothing (`useNotifications.svelte.ts`). It carries no
 * mail body - the sender and the subject only - and a PUBLIC version for a lock screen that hides
 * sensitive content: what the lock screen shows is the reader's own system setting, as for a chat
 * message.
 */
object MailWatchBridge {
    private const val TAG = "MailWatchBridge"

    /** The DOM event the page listens to. Its twin is `NATIVE_MAIL_EVENT` in `androidMailWatch.ts`. */
    const val EVENT = "canari:mail-native"

    /**
     * The new-mail channel: HIGH, so a new mail pops up as a chat message does (owner, 2026-11-30) -
     * the reader turned the switch on to be told, and the channel stays theirs to lower.
     */
    const val CHANNEL_ID = MAIL_CHANNEL_ID

    /**
     * The group the new-mail notifications are bundled under in the shade. A GROUP KEY, not a channel
     * id: it is not the superseded `canari_mail` channel and must not follow [CHANNEL_ID]'s rename.
     */
    private const val GROUP = "canari_mail"

    @Volatile private var webView: WebView? = null

    /**
     * Whether the page said its Mail tab is shown (`view`): with the app on screen, the native watcher
     * then posts nothing ([fr.emse.canari.mail.nativeNoticesPosted]) - the reader sees the mail land.
     * It is reset whenever the WebView is attached or detached (the document may be gone without its
     * teardown having run): a stale `true` would silence every notice of an app relaunched in front,
     * its cursor advancing past them. A new document (`page`) does not reset it
     * ([fr.emse.canari.mail.mailTabShownAfter]): its Mail route may already have said `true`.
     */
    @Volatile var mailTabShown: Boolean = false
        private set

    fun attach(view: WebView) {
        webView = view
        mailTabShown = false
    }

    /**
     * Clears [view] only if it is still the attached one: a relaunched activity attaches first.
     * `true` when [view] WAS the page - only then is its going the page's going.
     */
    fun detach(view: WebView): Boolean {
        if (webView !== view) return false
        webView = null
        mailTabShown = false
        return true
    }

    /** Sends one event to the page; built with [JSONObject], so nothing is spliced in as code. */
    fun emit(kind: String, code: String?) {
        val view = webView
        if (view == null) {
            Log.i(TAG, "event $kind not delivered: no page is attached")
            return
        }
        val detail = JSONObject().put("kind", kind)
        if (code != null) detail.put("code", code)
        val script = "window.dispatchEvent(new CustomEvent('$EVENT',{detail:$detail}))"
        view.post { view.evaluateJavascript(script, null) }
    }

    /** The inbox's own link: what the group summary opens. */
    private const val MAIL_INBOX_LINK = "fr.emse.canari://mail"

    /**
     * The group summary's tap request code. NOT 0: the flood notice's tap opens the same link with
     * request code 0, and two activity intents that differ only in their extras are ONE PendingIntent
     * (`Intent.filterEquals` ignores extras) - `FLAG_UPDATE_CURRENT` would hand one's extras to the
     * other, and a tap on the flood notice would empty the shown list.
     */
    private const val GROUP_SUMMARY_TAP_REQUEST = -1

    /**
     * The tap request code of a FOLLOWED flood notice (the native watch's, on its list). Not the
     * untracked one's 0: two activity intents differing only in their extras are one PendingIntent, so
     * a page-posted flood (no extras) would otherwise strip the list's extras from the followed one.
     */
    private const val FLOOD_TAP_REQUEST = -2

    /**
     * Posts [notice]: its id is the message's under [MAIL_NOTIFICATION_TAG], so a repost replaces.
     * [shownBy] is the shown list that holds it (the native watch, through [MailShownNotices.post]):
     * its tap and its dismissal then take it off that list, and it is BUNDLED under the group summary.
     * `null` for a notice no list follows (the page's, or one whose list could not be written): it is
     * posted OUTSIDE the group, so cancelling the group summary - which takes its children with it -
     * never takes down a notice no list knows of. Returns whether it was handed to `notify`.
     */
    fun post(context: Context, notice: MailNotice, shownBy: MailShownNotices.Shown? = null): Boolean {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) {
            Log.i(TAG, "item ${notice.itemId} not notified: notifications are off for the app")
            return false
        }
        ensureChannel(context)
        val silent = CanariFirebaseMessagingService.callHoldsSound()
        val face = faceOf(context, notice)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            // The sender's Canari face when they are a member and their photo is mirrored on the
            // device; no large icon otherwise (D13). Never fetched: see [faceOf].
            .apply { if (face != null) setLargeIcon(face) }
            .setContentTitle(notice.title)
            .setContentText(notice.body)
            // The header shows "Mail" next to "Canari": without it a sender and a subject look like a chat message.
            .setSubText(appLocaleContext(context).getString(R.string.mail_notif_subtext))
            .setCategory(NotificationCompat.CATEGORY_EMAIL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(context, notice.publicTitle))
            .setAutoCancel(true)
            .setContentIntent(tapIntent(context, notice.link, notice.itemId, shownBy, notice.itemId.toLong()))
            // A call holds the sound: shown, without its sound.
            .setSilent(silent)
            .apply {
                if (shownBy != null) {
                    setGroup(GROUP)
                    setDeleteIntent(dismissIntent(context, shownBy, notice.itemId.toLong()))
                }
            }
            .build()
        return try {
            manager.notify(MAIL_NOTIFICATION_TAG, notice.itemId, notification)
            if (shownBy != null) postGroupSummary(context, manager, notice.publicTitle, shownBy)
            Log.i(TAG, "item ${notice.itemId} notified (silent=$silent, listed=${shownBy != null})")
            true
        } catch (e: SecurityException) {
            Log.e(TAG, "item ${notice.itemId} not notified: ${e.javaClass.simpleName}")
            false
        }
    }

    /** What was already said, per reason, about a notice with no face: once per reason per process. */
    private val faceMisses = FaceMissLog()

    /**
     * The sender's face for [notice]'s large icon: the mirrored `files/avatar_<id>.jpg` of the member
     * the page or the sealed map named, circle-cropped ([AvatarIcon.fromMirror]). `null` - and no
     * icon - for an unknown sender or a member whose file is not there, said at DEBUG once per reason
     * ([FaceMissLog]). THERE IS NO NETWORK CALL IN THIS PATH, whatever it finds: a face is not worth a
     * request with no page alive (owner, 2026-12-20).
     */
    private fun faceOf(context: Context, notice: MailNotice): android.graphics.Bitmap? {
        val member = notice.memberId
        if (member == null) {
            if (faceMisses.first(FaceMiss.UNKNOWN_SENDER)) Log.d(TAG, "no face: the sender is not a known member (said once)")
            return null
        }
        val bitmap = AvatarIcon.fromMirror(context, member)
        if (bitmap == null && faceMisses.first(FaceMiss.NO_FILE)) {
            Log.d(TAG, "no face: a known member's photo is not mirrored on this device (said once)")
        }
        return bitmap
    }

    /**
     * Posts the ONE notice standing for [summary]'s flood: replaced by the next one, never stacked.
     * [shownBy] is the shown list that follows it as its flood group ([MailShownNotices.postFlood]):
     * its tap and its dismissal then take the group off that list. `null` for a flood no list follows
     * (the page's). Returns whether it was handed to `notify`.
     */
    fun postSummary(context: Context, summary: MailSummary, shownBy: MailShownNotices.Shown? = null): Boolean {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) {
            Log.i(TAG, "summary of ${summary.count} not posted: notifications are off for the app")
            return false
        }
        ensureChannel(context)
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(summary.title)
            .setContentText(summary.body)
            .setSubText(appLocaleContext(context).getString(R.string.mail_notif_subtext))
            .setNumber(summary.count)
            .setCategory(NotificationCompat.CATEGORY_EMAIL)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicVersion(context, summary.publicTitle))
            .setAutoCancel(true)
            .setSilent(CanariFirebaseMessagingService.callHoldsSound())
            .apply {
                if (shownBy == null) {
                    setContentIntent(tapIntent(context, summary.link, 0))
                } else {
                    setContentIntent(tapIntent(context, summary.link, FLOOD_TAP_REQUEST, shownBy, MAIL_SHOWN_FLOOD))
                    setDeleteIntent(dismissIntent(context, shownBy, MAIL_SHOWN_FLOOD))
                }
            }
            .build()
        return try {
            manager.notify(MAIL_SUMMARY_TAG, 0, notification)
            Log.i(TAG, "summary of ${summary.count} new mails posted (listed=${shownBy != null})")
            true
        } catch (e: SecurityException) {
            Log.e(TAG, "summary not posted: ${e.javaClass.simpleName}")
            false
        }
    }

    /**
     * The shade's group summary of the single notices: Android bundles a group only under one, and
     * without it four mail notices are four loose rows. Silent: the notice it bundles already alerted.
     * Posted with every notice as an IN-PLACE UPDATE that changes nothing: the same tag and id, the
     * same text, `when` [MAIL_GROUP_SUMMARY_WHEN] and `setOnlyAlertOnce`. The Builder's default `when`
     * (the post time) gave every re-post a new ranking time and re-sorted the bundle under the reader's
     * eyes (the flicker, 1.8.4-alpha.7); with no `when` the system keeps the ranking time it gave the
     * first post. No "is it shown already" read: `notify` is asynchronous, so a burst could read the
     * shade before the first summary landed - an identical update needs no such read, and a summary
     * the reader dismissed comes back with the next mail.
     */
    private fun postGroupSummary(context: Context, manager: NotificationManagerCompat, publicTitle: String, shownBy: MailShownNotices.Shown) {
        val summary = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(publicTitle)
            .setCategory(NotificationCompat.CATEGORY_EMAIL)
            .setGroup(GROUP)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setOnlyAlertOnce(true)
            .setWhen(MAIL_GROUP_SUMMARY_WHEN)
            .setShowWhen(false)
            .setAutoCancel(true)
            // Tapped or dismissed, the bundle goes with its children: the whole list goes with it.
            .setContentIntent(tapIntent(context, MAIL_INBOX_LINK, GROUP_SUMMARY_TAP_REQUEST, shownBy, MAIL_SHOWN_ALL))
            .setDeleteIntent(dismissIntent(context, shownBy, MAIL_SHOWN_ALL))
            .build()
        try {
            manager.notify(MAIL_GROUP_SUMMARY_TAG, 0, summary)
        } catch (e: SecurityException) {
            Log.e(TAG, "group summary not posted: ${e.javaClass.simpleName}")
        }
    }

    private fun publicVersion(context: Context, publicTitle: String): android.app.Notification =
        NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(publicTitle)
            .build()

    /**
     * The tap: the link, opened in the app. [shown] (the list's account and token) and [item] (the
     * item id, [MAIL_SHOWN_ALL] for the summary) ride along, so [MailShownNotices.onTapped] takes the
     * notice off the list - a tap removes an auto-cancel notice WITHOUT its delete intent.
     */
    private fun tapIntent(
        context: Context,
        link: String,
        requestCode: Int,
        shown: MailShownNotices.Shown? = null,
        item: Long = 0L,
    ): PendingIntent {
        val tap = Intent(context, MainActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = Uri.parse(link)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            if (shown != null) {
                putExtra(MAIL_SHOWN_EXTRA_USER, shown.userId)
                putExtra(MAIL_SHOWN_EXTRA_TOKEN, shown.token)
                putExtra(MAIL_SHOWN_EXTRA_ITEM, item)
            }
        }
        return PendingIntent.getActivity(
            context, requestCode, tap,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * The delete intent of a followed notice ([item], [MAIL_SHOWN_ALL] for the summary, [MAIL_SHOWN_FLOOD]
     * for the flood notice): the
     * system sends it when the READER dismisses it (a swipe, "clear all"), never when the app
     * cancels it, so it says exactly "the reader took this one away" ([MailNoticeDismissReceiver]).
     * The request code is the item id, so each notice keeps its own extras.
     */
    private fun dismissIntent(context: Context, shown: MailShownNotices.Shown, item: Long): PendingIntent {
        val dismissed = Intent(context, MailNoticeDismissReceiver::class.java).apply {
            action = MAIL_SHOWN_ACTION_DISMISSED
            putExtra(MAIL_SHOWN_EXTRA_USER, shown.userId)
            putExtra(MAIL_SHOWN_EXTRA_TOKEN, shown.token)
            putExtra(MAIL_SHOWN_EXTRA_ITEM, item)
        }
        return PendingIntent.getBroadcast(
            context, item.toInt(), dismissed,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * Created when the watch starts ([MailWatchService]) and before a notice, so a phone that never
     * turns the switch on never shows it. A channel's importance is fixed once created, so the HIGH
     * channel is a NEW id: the superseded `canari_mail` is read first - an importance the reader set
     * there is carried over ([mailChannelImportance]), with its sound (a custom one included),
     * vibration, lock-screen and badge choices - then deleted. Deleting it takes down the mail notices
     * still shown on it, once. The delete runs at EVERY call, before the early return: a process
     * killed between the create and the delete would otherwise leave the dead channel for good.
     */
    fun ensureChannel(context: Context) {
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (manager.getNotificationChannel(CHANNEL_ID) != null) {
            deleteSupersededMailChannels(manager)
            return
        }
        val old = SUPERSEDED_MAIL_CHANNEL_IDS.firstNotNullOfOrNull { manager.getNotificationChannel(it) }
        val oldChoice = old?.let {
            OldMailChannel(
                it.importance,
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) it.hasUserSetImportance() else null,
            )
        }
        val importance = mailChannelImportance(oldChoice)
        // The language chosen in the app, not the phone's - the rule every native string follows.
        val res = appLocaleContext(context)
        val houseAttrs = android.media.AudioAttributes.Builder()
            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
            .build()
        val channel = NotificationChannel(CHANNEL_ID, res.getString(R.string.notif_channel_mail_name), importance).apply {
            description = res.getString(R.string.notif_channel_mail_desc)
            // The reader's sound (None, or one they picked) is kept; the system default the old channel
            // fell back to becomes the mail gazouillis, by name (owner, 2026-12-09: every notification
            // kind has its own house sound).
            ChannelSoundAndroid.apply(this, context, old, ChannelSound.RAW_MAIL, houseAttrs)
        }
        manager.createNotificationChannel(channel)
        deleteSupersededMailChannels(manager)
        Log.i(TAG, "created channel $CHANNEL_ID at importance $importance (superseded: ${old?.id}, its importance ${oldChoice?.importance}, set by the reader: ${oldChoice?.userSetImportance})") // log-safe: channel ids, importances and a boolean
    }

    /** Deletes every superseded mail channel still there (`CanariApplication.deleteSupersededChannels`'s shape). */
    private fun deleteSupersededMailChannels(manager: NotificationManager) {
        for (id in SUPERSEDED_MAIL_CHANNEL_IDS) {
            if (manager.getNotificationChannel(id) == null) continue
            manager.deleteNotificationChannel(id)
            Log.i(TAG, "deleted the superseded mail channel $id")
        }
    }

    /**
     * Registers `window.canariMail` on [webView]: a WEB MESSAGE LISTENER, so Android itself delivers
     * only messages from [allowedOrigins], and [onMessage] drops any not from the top frame
     * ([mailBridgeMessageAccepted]). `false` on a WebView without the feature (no bridge: the page
     * reads its absence and says so).
     */
    fun register(webView: WebView, context: Context, allowedOrigins: Set<String>): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Log.e(TAG, "this WebView has no web message listener - no canariMail bridge")
            return false
        }
        val app = context.applicationContext
        WebViewCompat.addWebMessageListener(webView, "canariMail", allowedOrigins) { _, message, origin, isMainFrame, _ ->
            onMessage(app, message.data, origin.toString(), isMainFrame, allowedOrigins)
        }
        Log.d(TAG, "canariMail bridge registered for ${allowedOrigins.size} origin rule(s)")
        return true
    }

    /** One bridge message (UI thread). Every refusal is logged; nothing is thrown at the page. */
    private fun onMessage(context: Context, data: String?, origin: String, isMainFrame: Boolean, allowedOrigins: Set<String>) {
        if (!mailBridgeMessageAccepted(isMainFrame, origin, allowedOrigins)) {
            Log.e(TAG, "message refused: not from the app's top frame (mainFrame=$isMainFrame)")
            return
        }
        val o = try {
            JSONObject(data ?: "")
        } catch (e: JSONException) {
            Log.e(TAG, "message refused: not a description: ${e.javaClass.simpleName}")
            return
        }
        when (MailBridgeOp.of(o.optString("op", ""))) {
            MailBridgeOp.NOTIFY -> mailNoticeOf(
                o.optLong("itemId", -1),
                o.optString("title", ""),
                o.optString("body", ""),
                o.optString("publicTitle", ""),
                o.optString("link", ""),
                o.optString("memberId", "").ifBlank { null },
            ).fold(onSuccess = { post(context, it) }, onFailure = ::refused)
            MailBridgeOp.SUMMARY -> mailSummaryOf(
                o.optLong("count", 0),
                o.optString("title", ""),
                o.optString("body", ""),
                o.optString("publicTitle", ""),
                o.optString("link", ""),
            ).fold(onSuccess = { MailShownNotices.postUntrackedFlood(context, it) }, onFailure = ::refused)
            // A new document does NOT reset the Mail tab flag (`mailTabShownAfter`): its Mail route may
            // already have said `true`. The WebView attached or detached resets it.
            MailBridgeOp.PAGE -> MailWatchService.stopForPageGone(context)
            MailBridgeOp.NATIVE -> MailWatchService.handToNative(context)
            MailBridgeOp.VIEW -> {
                mailTabShown = mailTabShownAfter(MailBridgeOp.VIEW, mailTabShown, o.optBoolean("mailTab", false))
                Log.d(TAG, "the Mail tab is shown: $mailTabShown") // log-safe: a boolean the page sent, never content
            }
            MailBridgeOp.CLAIM -> claim(context, o.optString("id", ""))
            MailBridgeOp.ARM -> arm(
                context,
                o.optString("userId", ""),
                o.optString("account", ""),
                o.optString("password", ""),
            )
            MailBridgeOp.FORGET -> NativeMailWatcher.forget(
                context,
                o.optString("userId", "").ifBlank { null },
                alsoCursor = o.optBoolean("alsoCursor", false),
            )
            MailBridgeOp.RELEASE -> MailWatchVault.ops.execute { NativeMailWatcher.pageReleased() }
            MailBridgeOp.WATCH_SETTINGS -> openWatchChannelSettings(context)
            null -> Log.e(TAG, "message refused: an unknown op")
        }
    }

    /**
     * The page's ON-SCREEN watcher is about to run: every native run stops and is JOINED - it writes no cursor
     * and posts nothing any more - before `handed`, carrying the claim's [id], lets THAT claim's run
     * start. On the ops thread (a join, ordered with the release, arms and forgets); a claim that
     * throws answers `claim-failed` for [id], never nothing.
     */
    private fun claim(context: Context, id: String) {
        MailWatchVault.ops.execute(
            NativeMailWatcher.claimForPage(context, id) { kind, code ->
                if (kind == "handed") Log.i(TAG, "the watch is handed to the page")
                emit(kind, code)
            },
        )
    }

    /**
     * Seals the password for the native watcher. The page sends it ONLY with "remember" ticked AND the
     * switch on (`mailWatch.svelte.ts`); the password is never logged, and leaves this frame sealed.
     */
    private fun arm(context: Context, userId: String, account: String, password: String) {
        if (userId.isBlank() || account.isBlank() || password.isEmpty()) {
            Log.e(TAG, "arm refused: a missing field")
            emit("armed", "failed")
            return
        }
        // The generation is read NOW, on the message's arrival: a forget sent after this arm bumps it,
        // and the arm, run after on the same executor, then seals nothing (review I3).
        val sentAt = MailWatchVault.order.armSent()
        MailWatchVault.ops.execute(
            armMailOp(
                { MailWatchVault.arm(context, userId, NativeVaultRecord(nativeAddress(account), password), sentAt) },
                ::emit,
                NativeMailWatcher.threw("arm"),
            ),
        )
    }

    /**
     * Opens the system settings of the watch's own channel, where the reader can hide it entirely:
     * the service keeps running and mail keeps arriving (the channel only carries its notification).
     */
    private fun openWatchChannelSettings(context: Context) {
        Log.i(TAG, "opening the watch channel settings")
        // The channel may not exist yet (the service never started): a settings page for a missing one is empty.
        MailWatchService.ensureWatchChannel(context)
        val intent = Intent(android.provider.Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
            .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, context.packageName)
            .putExtra(android.provider.Settings.EXTRA_CHANNEL_ID, MAIL_WATCH_CHANNEL_ID)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(intent)
        } catch (e: android.content.ActivityNotFoundException) {
            Log.e(TAG, "no settings screen answered for the watch channel: ${e.javaClass.simpleName}")
        }
    }

    private fun refused(error: Throwable) {
        val why = (error as? MailNoticeError)?.refusal?.name ?: error.javaClass.simpleName
        Log.e(TAG, "notice refused: $why") // log-safe: an enum constant or a class name, never the notice's text
    }
}
