package fr.emse.canari

import android.app.ForegroundServiceStartNotAllowedException
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import fr.emse.canari.call.classifyStartRefusal
import fr.emse.canari.mail.MAIL_WATCH_CHANNEL_ID
import fr.emse.canari.mail.SUPERSEDED_MAIL_WATCH_CHANNEL_IDS
import fr.emse.canari.mail.MailWatchCommand
import fr.emse.canari.mail.MailWatchEffect
import fr.emse.canari.mail.MailWatchMode
import fr.emse.canari.mail.MailWatchSpec
import fr.emse.canari.mail.NativeHand
import fr.emse.canari.mail.decideHandToNative
import fr.emse.canari.mail.redrawWanted
import fr.emse.canari.mail.resumeOnScreen
import fr.emse.canari.mail.decideMailWatch
import fr.emse.canari.mail.logName
import fr.emse.canari.mail.guardedMailOp
import fr.emse.canari.push.throwableSite

/**
 * THE NEW-MAIL WATCH KEEPS ITS CONNECTION WHEN THE APP LEAVES THE SCREEN (lot 4, D11; the
 * Thunderbird / K-9 model, owner 2026-11-27).
 *
 * A process with nothing in the foreground loses its network (measured for calls on the Mi 9T,
 * 2026-10-20 - see [CallForegroundService]); a process holding a FOREGROUND SERVICE keeps it. This
 * service is that hold for the NATIVE watcher, the only one that watches off screen on Android: a
 * paused WebView defers the page's large IPC answers, so a page watch that went to the background hung
 * on its delta until the app came back (1.8.4-alpha.6). It holds the persistent notification Android
 * requires (MIN importance: no status-bar icon, collapsed at the bottom of the shade; silent, a title only). The page watches by itself only on
 * screen with nothing sealed, and holds no service for it.
 *
 * TYPE `specialUse`. `dataSync` is capped at six hours a day from Android 15 and cannot start from
 * boot; `remoteMessaging` is for handing messages between a user's devices. A connection held open to
 * wait for mail is what `specialUse` with a declared subtype is for (the manifest's
 * `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`), and Play reviews the declaration - an owner action.
 *
 * THE SEALED COPY DECIDES THE OWNER (lot 4b, owner decision 2026-11-28): while a sealed copy of the
 * password is there ([MailWatchVault]: "remember" ticked AND the switch on), the service holds the
 * foreground and runs [NativeMailWatcher] ([MailWatchMode.NATIVE]), page or no page. The page hands
 * it over once it armed the copy (the bridge's `native`, [handToNative]). It is RESUMED
 * by [CanariBootReceiver] at boot (after the first unlock: `BOOT_COMPLETED` only, never
 * `LOCKED_BOOT_COMPLETED` - the sealed copy is in credential-encrypted storage) and after an update,
 * and the system restarts it after killing the process (`START_STICKY` whenever a copy is armed; a restart's null
 * intent is a [MailWatchCommand.Resume]; a command still pending when the process died - the
 * `PageGone` of a swipe from Recents that kills it, MIUI - is delivered INSTEAD of that null intent,
 * and resumes the watch the same way, [fr.emse.canari.mail.MailWatchEffect.ResumeLost]). Such a start
 * from the background is the platform's to allow (Android 12+): a refusal is logged at error level,
 * classified, and the next return on screen resumes ([onAppOnScreen]). [decideMailWatch] is the whole table.
 */
class MailWatchService : Service() {
    companion object {
        private const val TAG = "MailWatchService"

        private const val ACTION_PAGE_GONE = "fr.emse.canari.mail.PAGE_GONE"
        private const val ACTION_RESUME = "fr.emse.canari.mail.RESUME"
        private const val ACTION_REDRAW = "fr.emse.canari.mail.REDRAW"
        private const val ACTION_NATIVE_ENDED = "fr.emse.canari.mail.NATIVE_ENDED"
        private const val ACTION_FORGOTTEN = "fr.emse.canari.mail.FORGOTTEN"
        private const val EXTRA_RUN = "run"
        private const val EXTRA_TITLE = "title"
        private const val EXTRA_REASON = "reason"

        /** The persistent notification's channel: MIN importance, silent, created on the first start. */
        const val CHANNEL_ID = MAIL_WATCH_CHANNEL_ID

        private const val NOTIFICATION_ID = fr.emse.canari.push.FixedNotifIds.MAIL_WATCH_FOREGROUND

        /** Who watches while the service holds the foreground. Written on the main thread. */
        @Volatile var mode: MailWatchMode = MailWatchMode.OFF
            private set

        /** Whether the service holds the foreground. */
        val running: Boolean get() = mode != MailWatchMode.OFF

        /** The id of the native run this service started last: an earlier run's end ends nothing. */
        @Volatile private var currentRun: Long = 0

        /** The app's language the held notification was last drawn in (`null`: not drawn by this process). */
        @Volatile private var drawnLocale: String? = null

        /** The app's chosen language, as the native strings read it ([appLocaleContext]). */
        private fun appLocaleTag(context: Context): String =
            appLocaleContext(context).resources.configuration.locales[0].toLanguageTag()

        /** The persistent notification's title - its only text: the app's resources, in the app's language. */
        fun resumeSpec(context: Context): MailWatchSpec =
            MailWatchSpec(appLocaleContext(context).getString(R.string.mail_watch_ongoing_title))

        /**
         * Boot, an update: resumes the native watch when a sealed copy is there. A foreground start
         * from `BOOT_COMPLETED` / `MY_PACKAGE_REPLACED` is one Android allows for `specialUse`.
         */
        fun resumeIfArmed(context: Context, why: String) {
            val copy = MailWatchVault.armed(context)
            if (copy == null) {
                Log.d(TAG, "resume ($why): nothing sealed - none resumed")
                return
            }
            // The table ignores a suspended copy too; not asking spares a foreground entered only to leave.
            if (MailWatchVault.suspended(context, copy.userId)) {
                Log.i(TAG, "resume ($why): the sealed copy is suspended - none resumed until the page arms again")
                return
            }
            try {
                context.startForegroundService(intentFor(context, MailWatchCommand.Resume(resumeSpec(context))))
                Log.i(TAG, "resume ($why): the native watch is asked for")
            } catch (e: Exception) {
                Log.e(TAG, "resume ($why) refused (${startRefusalCode(e)}): ${e.javaClass.simpleName}") // log-safe: a classified refusal code and a class name
            }
        }

        /**
         * Created on the first start (or when the reader opens the channel's settings), so a phone that
         * never turns the switch on never shows the channel. Also deletes the superseded LOW channel; a
         * refused delete is logged and never stops the service before it enters the foreground.
         */
        fun ensureWatchChannel(context: Context) {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            for (old in SUPERSEDED_MAIL_WATCH_CHANNEL_IDS) {
                if (manager.getNotificationChannel(old) == null) continue
                try {
                    manager.deleteNotificationChannel(old)
                    Log.i(TAG, "deleted the superseded watch channel $old (LOW importance, replaced by $CHANNEL_ID)") // log-safe: a fixed channel id from SUPERSEDED_MAIL_WATCH_CHANNEL_IDS
                } catch (e: SecurityException) {
                    Log.e(TAG, "could not delete the superseded watch channel $old: ${e.javaClass.simpleName}") // log-safe: a class name
                }
            }
            if (manager.getNotificationChannel(CHANNEL_ID) != null) return
            // The language chosen in the app, not the phone's - the rule every native string follows.
            val res = appLocaleContext(context)
            val channel = NotificationChannel(
                CHANNEL_ID,
                res.getString(R.string.notif_channel_mail_watch_name),
                NotificationManager.IMPORTANCE_MIN,
            ).apply {
                description = res.getString(R.string.notif_channel_mail_watch_desc)
                setSound(null, null)
                enableVibration(false)
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
            Log.d(TAG, "created channel $CHANNEL_ID at importance MIN")
        }

        /**
         * The classified code of a refused foreground start ([classifyStartRefusal]): the ONE spelling
         * every refusal line of this service logs and the page is told.
         */
        private fun startRefusalCode(e: Exception): String {
            val offScreenKind = e is SecurityException ||
                (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && e is ForegroundServiceStartNotAllowedException)
            return classifyStartRefusal(offScreenKind, MainActivity.isInForeground).code
        }

        /** Whether a sealed copy is there, and whether it is suspended - the table's two durable facts. */
        private fun copyFacts(context: Context): Pair<Boolean, Boolean> {
            val copy = MailWatchVault.armed(context) ?: return false to false
            return true to MailWatchVault.suspended(context, copy.userId)
        }

        /** The intent carrying [command] - the ONE encoding of a command, read back by [commandFrom]. */
        fun intentFor(context: Context, command: MailWatchCommand): Intent {
            val intent = Intent(context, MailWatchService::class.java)
            when (command) {
                MailWatchCommand.PageGone -> intent.setAction(ACTION_PAGE_GONE)
                is MailWatchCommand.Resume -> intent.setAction(ACTION_RESUME)
                    .putExtra(EXTRA_TITLE, command.spec.title)
                is MailWatchCommand.Redraw -> intent.setAction(ACTION_REDRAW)
                    .putExtra(EXTRA_TITLE, command.spec.title)
                is MailWatchCommand.NativeEnded -> intent.setAction(ACTION_NATIVE_ENDED)
                    .putExtra(EXTRA_REASON, command.reason)
                    .putExtra(EXTRA_RUN, command.run)
                MailWatchCommand.Forgotten -> intent.setAction(ACTION_FORGOTTEN)
            }
            return intent
        }

        private fun commandFrom(intent: Intent?): MailWatchCommand? = when (intent?.action) {
            ACTION_PAGE_GONE -> MailWatchCommand.PageGone
            ACTION_RESUME -> intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() }
                ?.let { MailWatchCommand.Resume(MailWatchSpec(it)) }
            ACTION_REDRAW -> intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() }
                ?.let { MailWatchCommand.Redraw(MailWatchSpec(it)) }
            ACTION_NATIVE_ENDED -> MailWatchCommand.NativeEnded(intent.getStringExtra(EXTRA_REASON) ?: "unspecified", intent.getLongExtra(EXTRA_RUN, -1))
            ACTION_FORGOTTEN -> MailWatchCommand.Forgotten
            else -> null
        }

        /**
         * The page hands an armed watch to the native watcher (the bridge's `native`, sent after its
         * `arm` and once its own on-screen run, if any, has stopped). On the ops thread, so AFTER that
         * arm sealed the copy: the page's hold is released, then a service holding nothing RESUMES
         * the native watch, and one already holding it is told the page let go (`PageGone`: a NATIVE
         * whose run a claim stopped starts it again). Idempotent: a native run that is there stays.
         * Off screen (a foreground start from the background is refused) it is left to the next
         * return on screen, which resumes it from the sealed copy ([onAppOnScreen]) - no page round trip.
         */
        fun handToNative(context: Context) {
            val app = context.applicationContext
            MailWatchVault.ops.execute(guardedMailOp(NativeMailWatcher.threw("hand to native")) {
                NativeMailWatcher.pageReleased()
                val armed = MailWatchVault.armed(app) != null
                when (decideHandToNative(mode, armed, MainActivity.isInForeground)) {
                    // The arm before this sealed nothing (`armed` `failed` told the page): no watcher.
                    NativeHand.NOTHING_SEALED -> Log.e(TAG, "ERROR: the page handed the watch over with nothing sealed - no watch runs")
                    NativeHand.TELL_SERVICE -> app.startService(intentFor(app, MailWatchCommand.PageGone))
                    // Not a failure: the next return on screen resumes it (`resumeOnScreen`).
                    NativeHand.DEFERRED_OFF_SCREEN -> Log.w(TAG, "hand to native deferred: the app is not on screen - resumed at its next return")
                    NativeHand.RESUME -> try {
                        app.startForegroundService(intentFor(app, MailWatchCommand.Resume(resumeSpec(app))))
                        Log.i(TAG, "the page handed the watch to the native watcher")
                    } catch (e: IllegalStateException) {
                        Log.e(TAG, "ERROR: hand to native refused (${startRefusalCode(e)}): ${e.javaClass.simpleName} - resumed at the next return on screen") // log-safe: a classified refusal code and a class name
                    }
                }
            })
        }

        /**
         * `MainActivity.onResume`: the app is on screen, the one moment a foreground start is always
         * allowed. On the ops thread (after any claim, arm or forget queued before it): with nothing
         * held, a copy sealed and the page not holding the watch ([resumeOnScreen]), the native watch
         * resumes - whatever left nobody watching (a refused hand-over, a run that ended by itself, a
         * relaunch whose page cannot arm yet). With the watch held, its notification is redrawn in the
         * app's language (an in-app language change).
         */
        fun onAppOnScreen(context: Context) {
            val app = context.applicationContext
            MailWatchVault.ops.execute(guardedMailOp(NativeMailWatcher.threw("on screen")) {
                if (mode == MailWatchMode.NATIVE) {
                    if (redrawWanted(mode, drawnLocale, appLocaleTag(app))) {
                        app.startService(intentFor(app, MailWatchCommand.Redraw(resumeSpec(app))))
                    }
                    return@guardedMailOp
                }
                val copy = MailWatchVault.armed(app)
                val suspended = copy != null && MailWatchVault.suspended(app, copy.userId)
                if (!resumeOnScreen(mode, copy != null, NativeMailWatcher.pageHolding, suspended)) return@guardedMailOp
                try {
                    app.startForegroundService(intentFor(app, MailWatchCommand.Resume(resumeSpec(app))))
                    Log.i(TAG, "back on screen with a copy sealed and nobody watching - the native watch resumes")
                } catch (e: IllegalStateException) {
                    Log.e(TAG, "ERROR: the on-screen resume was refused (${startRefusalCode(e)}): ${e.javaClass.simpleName}") // log-safe: a classified refusal code and a class name
                }
            })
        }

        /**
         * `MainActivity.onDestroy`, a removed task, or a new document (the bridge's `page`): the page
         * is gone. On the ops thread, AFTER any claim queued before it: the page's hold is released
         * first, then the table starts the native run again when armed and none is left (a claim
         * stopped it), else leaves; a native run that is there stays.
         */
        fun stopForPageGone(context: Context) {
            val app = context.applicationContext
            MailWatchVault.ops.execute {
                NativeMailWatcher.pageReleased()
                if (mode == MailWatchMode.OFF) return@execute
                Log.i(TAG, "the page that ran the mail watch is gone - telling the service")
                try {
                    app.startService(intentFor(app, MailWatchCommand.PageGone))
                } catch (e: IllegalStateException) {
                    Log.e(TAG, "stop for a gone page not delivered: ${e.javaClass.simpleName}")
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // A NULL intent is the system restarting this service after it killed the process: only a
        // START_STICKY return asks for that, returned whenever a copy is armed.
        val command = if (intent == null) MailWatchCommand.Resume(resumeSpec(this)) else commandFrom(intent)
        if (command == null) {
            Log.e(TAG, "unreadable command (action=${intent?.action}) - ignored")
            if (!running) stopSelf(startId)
            return stickiness()
        }
        val (armed, suspended) = copyFacts(this)
        val effect = decideMailWatch(mode, command, armed, suspended, currentRun, NativeMailWatcher.running)
        Log.i(TAG, "${command.logName} in $mode (armed=$armed, suspended=$suspended) -> ${effect.logName}") // log-safe: an enum mode, two booleans and fixed names
        if (command is MailWatchCommand.Resume && mode == MailWatchMode.OFF && effect !is MailWatchEffect.EnterForeground) {
            // A Resume arrives through startForegroundService (boot, update, a sticky restart): the
            // service MUST enter the foreground before it may leave, or the system kills the app
            // (review minor 4). It enters, then leaves at once.
            if (enterForegroundOnly(resumeSpec(this), startId)) leave("resume with nothing to watch", startId)
            return stickiness()
        }
        when (effect) {
            is MailWatchEffect.EnterForeground -> enterForeground(effect.spec, startId)
            is MailWatchEffect.Refresh -> {
                notificationManager().notify(NOTIFICATION_ID, notification(effect.spec))
                drawnLocale = appLocaleTag(this)
            }
            MailWatchEffect.HandToNative -> if (!startNative()) leave("the page holds the watch", startId)
            // Off screen this start may be refused (Android 12+ background start): `enterForegroundOnly`
            // logs the classified refusal at error level and the next return on screen resumes.
            MailWatchEffect.ResumeLost -> {
                Log.w(TAG, "the process that held the mail watch is gone (${command.logName} pending at its death) - resumed from the sealed copy") // log-safe: a fixed command name
                enterForeground(resumeSpec(this), startId)
            }
            is MailWatchEffect.Leave -> leave(effect.reason, startId)
            is MailWatchEffect.Ignore -> {
                Log.i(TAG, "ignored: ${effect.reason}")
                if (!running) stopSelf(startId)
            }
        }
        return stickiness()
    }

    /**
     * STICKY whenever a copy is armed (review of #4213, P2): a killed process is restarted with a null
     * intent, read as a Resume, and the native watcher takes over from the sealed copy. With nothing
     * armed a restart would only enter the foreground to leave it, so it is not asked for.
     */
    private fun stickiness(): Int = if (MailWatchVault.armed(this) != null) START_STICKY else START_NOT_STICKY

    /** Starts the native run; `false` when it was refused (the page holds the watch). */
    private fun startNative(): Boolean {
        val run = NativeMailWatcher.start(this) { run, reason ->
            try {
                startService(intentFor(this, MailWatchCommand.NativeEnded(reason, run)))
            } catch (e: Exception) {
                // Not delivered: the service would stay NATIVE, its notification up, for a run that is
                // gone. It reads the same end on its own main thread instead, through the same table.
                Log.e(TAG, "ERROR: the native end was not delivered: ${throwableSite(e)} - read on the main thread") // log-safe: a class and a frame
                Handler(Looper.getMainLooper()).post { nativeEndedUndelivered(run, reason) }
            }
        } ?: return false
        currentRun = run
        mode = MailWatchMode.NATIVE
        return true
    }

    /** A native end [startNative] could not deliver as a command: decided by the same table, here. */
    private fun nativeEndedUndelivered(run: Long, reason: String) {
        val (armed, suspended) = copyFacts(this)
        val effect = decideMailWatch(mode, MailWatchCommand.NativeEnded(reason, run), armed, suspended, currentRun, NativeMailWatcher.running)
        Log.i(TAG, "undelivered NativeEnded in $mode -> ${effect.logName}") // log-safe: an enum mode and a fixed name
        if (effect is MailWatchEffect.Leave) leave(effect.reason, null)
    }

    private fun enterForeground(spec: MailWatchSpec, startId: Int) {
        if (!enterForegroundOnly(spec, startId)) return
        Log.i(TAG, "in the foreground: the native mail watch keeps its connection")
        if (!startNative()) {
            leave("the page holds the watch", startId)
            return
        }
        MailWatchBridge.emit("started", MailWatchMode.NATIVE.name.lowercase())
    }

    /** Holds the foreground with [spec]; `false` (said to the page, the service stopped) when refused. */
    private fun enterForegroundOnly(spec: MailWatchSpec, startId: Int): Boolean {
        ensureWatchChannel(this)
        // The new-mail channel too, so its move to the heads-up id happens when the watch starts,
        // not under the reader's eyes at a mail.
        MailWatchBridge.ensureChannel(this)
        drawnLocale = appLocaleTag(this)
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification(spec),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0,
            )
        } catch (e: Exception) {
            val code = startRefusalCode(e)
            Log.e(TAG, "startForeground refused ($code): ${e.javaClass.simpleName}")
            MailWatchBridge.emit("failed", code)
            stopSelf(startId)
            return false
        }
        return true
    }

    private fun leave(reason: String, startId: Int?) {
        NativeMailWatcher.stopAsync(this, reason)
        mode = MailWatchMode.OFF
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        if (startId != null) stopSelf(startId) else stopSelf()
        Log.i(TAG, "left the foreground: $reason")
    }

    /**
     * The user swiped the app away: the page - and so the watcher - went with the task. Routed like
     * a gone page ([stopForPageGone]): on the ops thread, the page's hold released first, then the
     * table decides (a removed task IS a gone page: one command, `PageGone`). Where the swipe also
     * kills the process (MIUI), that `PageGone` reaches the restarted service in OFF and resumes the
     * watch ([fr.emse.canari.mail.MailWatchEffect.ResumeLost]).
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        Log.i(TAG, "the task was removed from Recents in $mode")
        stopForPageGone(this)
    }

    override fun onDestroy() {
        if (running) {
            Log.w(TAG, "destroyed while holding the foreground ($mode) - the page is told")
            NativeMailWatcher.stopAsync(this, "the service was destroyed")
            mode = MailWatchMode.OFF
            MailWatchBridge.emit("stopped", null)
        }
        super.onDestroy()
    }

    private fun notificationManager(): NotificationManager =
        getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    private fun notification(spec: MailWatchSpec): android.app.Notification {
        // A tap brings the running task forward with a LAUNCHER intent, which carries no deep link.
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        }
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            // The title only (owner, 2026-11-30): it names the running service, which is what Android
            // and Play ask of a foreground-service notification. No explanatory line.
            .setContentTitle(spec.title)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        if (open != null) builder.setContentIntent(open)
        return builder.build()
    }
}
