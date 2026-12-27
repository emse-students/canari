package fr.emse.canari

import android.app.ActivityManager
import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.os.Build
import android.util.Log
import androidx.webkit.WebViewCompat
import app.tauri.gallery.ConversationShortcuts
import app.tauri.gallery.ShortcutIcons
import fr.emse.canari.call.IncomingRing
import fr.emse.canari.mail.MAIL_CHANNEL_ID
import fr.emse.canari.push.KeystoreHealth
import fr.emse.canari.push.ProcessExitLine
import fr.emse.canari.sound.ChannelSound
import fr.emse.canari.sound.SocialSoundKinds
import java.io.File
import java.time.ZoneId

/**
 * Custom Application loaded BEFORE any Android component (including the FCM services).
 * Roles:
 *  1. Load the native Rust library mines_app_lib.
 *  2. Create the Android notification channels (required since API 26).
 *  3. Transfer the pushSecret from pending_push_secret.txt to the Android Keystore
 *     (written by Tauri after FCM registration, read exactly once then deleted).
 *  4. Record the installing package so the WebView can tell a Play install from a
 *     sideload (see [recordInstallerPackage]).
 *
 * Registered in AndroidManifest.xml via android:name=".CanariApplication".
 */
class CanariApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        // WHY THE CONTEXT IS CACHED HERE. A notification built for a WEBSOCKET frame is asked for
        // by Rust, over a JNI upcall from a thread with no Android component behind it - no
        // Activity, no Service, nothing holding a Context. This is the one object guaranteed to
        // exist for the life of the process, and `onCreate` runs before any component of ours can.
        appContext = applicationContext
        // The launcher shortcuts (share suggestions, conversation notifications) draw their pictures
        // with the notifications' own fetch, cache and initials disc: the plugin that publishes them
        // cannot reach the app module, so the app hands it that path once, here.
        ShortcutIcons.source = CanariFirebaseMessagingService.shortcutIconSource
        try {
            System.loadLibrary("mines_app_lib")
        } catch (_: UnsatisfiedLinkError) {
            // The lib is not available on this architecture - native calls
            // will fail gracefully (a generic notification is shown).
        }
        // Channels live in the system, not in our storage, so they are the one thing that can
        // always be done here.
        createNotificationChannels()

        if (DirectBoot.storageReadable(this)) {
            initStorageBackedState()
        } else {
            // Every initialiser below reads credential-encrypted storage, and while it is locked
            // each one of them would misread "cannot open" as "nothing there" - the files report
            // exists() == false and the prefs load empty and stay empty for the life of the
            // process. Running them now cannot help and can only teach this process something
            // false, so they are deferred to the unlock (WP-DIRECTBOOT-1).
            Log.w(TAG, "onCreate: storage locked (pre-unlock process) - deferring init to ACTION_USER_UNLOCKED")
            registerUnlockReceiver()
        }
    }

    /**
     * The startup work that needs credential-encrypted storage, in its original order.
     * Idempotent: each step either no-ops or converges, so running it again after an unlock is
     * safe - which is what [registerUnlockReceiver] does.
     */
    private fun initStorageBackedState() {
        checkKeystoreHealth(adoptionFailed = processPendingPushSecret())
        recordInstallerPackage()
        logWebViewVersion()
        reportPreviousProcessExit()
        // An app that died in front left its held frames with no job: they get it back here - OFF the
        // main thread, since it reads the store.
        Thread({ HeldFrameWorker.resumeAtStart(this) }, "canari-held-resume").start()
        // A native quick reply whose handler died before its decision left its banner spinning:
        // every record found at the start of a process is a dead handler's (a live one records and
        // clears within its own process), decided here from durable state.
        Thread({ InFlightReplyStore.sweepAtStart(this) }, "canari-inflight-replies").start()
        // Before any push can be handled by this process: the key that seals the native caches,
        // created here and nowhere else ([NativeCacheKey]).
        try {
            NativeCacheKey.ensure(this)
        } catch (e: Exception) {
            Log.e(TAG, "NativeCacheKey.ensure: exception: ${e.message}", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
        // A SALON TAKES NO CONVERSATION SHORTCUT SINCE 2026-11-01 (`showMessageNotification`), and the
        // ones the socket trigger published before it would hold the shared dynamic budget until the
        // next sign-out. ONCE PER INSTALL: the done flag is durable state, written only after a
        // removal that did not fail, so a failed one is tried again at the next start.
        val migrations = getSharedPreferences(MIGRATIONS_PREFS, Context.MODE_PRIVATE)
        if (!migrations.getBoolean(SALON_SHORTCUTS_RETIRED, false)) {
            try {
                // The count is logged by the recorder itself, when there was anything to remove.
                val removed = ConversationShortcuts.removeRecordedWithPrefix(this, "${ConversationShortcuts.ID_PREFIX}channel_")
                if (removed != null) {
                    migrations.edit().putBoolean(SALON_SHORTCUTS_RETIRED, true).apply()
                    Log.d(TAG, "salon conversation shortcuts: retired ($removed) - not asked again")
                }
            } catch (e: Exception) {
                Log.e(TAG, "salon conversation shortcuts: not retired: ${e.message}", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
            }
        }
    }

    /**
     * Runs the deferred init the moment the user unlocks, for a process that was started before
     * they did. `ACTION_USER_UNLOCKED` is delivered to a runtime receiver only - it cannot be
     * declared in the manifest - and it is unregistered immediately so a re-lock/unlock cycle
     * later in the same boot does not run this again.
     */
    private fun registerUnlockReceiver() {
        try {
            registerReceiver(
                object : BroadcastReceiver() {
                    override fun onReceive(context: Context, intent: Intent) {
                        Log.i(TAG, "onUserUnlocked: storage available - running deferred init")
                        try { context.applicationContext.unregisterReceiver(this) } catch (_: Exception) {}
                        initStorageBackedState()
                    }
                },
                IntentFilter(Intent.ACTION_USER_UNLOCKED),
            )
        } catch (e: Exception) {
            // Never fatal: the next process start does the work anyway.
            Log.e(TAG, "registerUnlockReceiver: ${e.message}", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
    }

    /**
     * Writes the package that installed this app into `installer_package.txt`, read by the
     * Tauri command `get_installer_package`.
     *
     * The Play build is signed by Google Play App Signing and the GitHub APK by our upload
     * key, so NEITHER can install over the other. The in-app update prompt must therefore
     * send a Play install to the Play Store and a sideload to the APK - a build-time
     * constant cannot know which this is, only the system can.
     *
     * Writes an empty file when there is no installing package (adb / `pm install`), which
     * the reader treats as a sideload. Rewritten at every startup rather than cached: it
     * costs nothing and no staleness can survive a restart. Silent on failure like its
     * neighbours - an update hint must never block startup.
     */
    internal fun recordInstallerPackage() {
        try {
            val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                packageManager.getInstallSourceInfo(packageName).installingPackageName
            } else {
                @Suppress("DEPRECATION")
                packageManager.getInstallerPackageName(packageName)
            }
            File(MlsContextLoader.tauriDataDir(this), "installer_package.txt")
                .writeText(installer ?: "")
            Log.d(TAG, "recordInstallerPackage: installed by ${installer ?: "(none - sideload)"}")
        } catch (e: Exception) {
            Log.e(TAG, "recordInstallerPackage: exception: ${e.message}", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
    }

    /**
     * Logs which Android System WebView this process renders with, at info level.
     *
     * A WebView older than the bundle's floor (Chrome 111, see `app.html`'s guard) draws a blank
     * page and is not a crash, so no vitals report ever names it; this line is what an `adb logcat`
     * of a reported phone shows. LOG ONLY, deliberately: the register-device payload is changing
     * elsewhere, and the web guard already reads the same version from the user agent.
     */
    internal fun logWebViewVersion() {
        try {
            val pkg = WebViewCompat.getCurrentWebViewPackage(this)
            if (pkg == null) {
                Log.w(TAG, "logWebViewVersion: no WebView package is installed or enabled")
            } else {
                Log.i(TAG, "logWebViewVersion: ${pkg.packageName} ${pkg.versionName}") // log-safe: the WebView package name and version string, published by the system, no user data
            }
        } catch (e: Exception) {
            Log.e(TAG, "logWebViewVersion: exception: ${e.javaClass.simpleName}")
        }
    }

    /**
     * Set once a page ACKNOWLEDGED it reported the previous process's verdict ([acknowledgePreviousProcessExit]).
     * Until then the verdict stays readable: a page that was hidden before it could report (its ask
     * answered into a dying document) must leave it for the next one.
     */
    private val previousExitAcknowledged = java.util.concurrent.atomic.AtomicBoolean(false)

    /** The page reported the verdict: this process has none left to hand out. */
    internal fun acknowledgePreviousProcessExit() {
        previousExitAcknowledged.set(true)
    }

    /**
     * The verdict on the death of the PREVIOUS process, for the page's boot ([ProcessExitLine.verdictJson]),
     * or `null`: before Android 11, no record, or already ACKNOWLEDGED by a page of this process (a peek: it
     * consumes nothing, [acknowledgePreviousProcessExit] does). ONE-SHOT BY STATE: the newest record is the previous process's only for the process's first page; a page
     * reloaded in a live process would read an older death as its own.
     */
    internal fun takePreviousProcessExitVerdict(): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        if (previousExitAcknowledged.get()) return null
        return try {
            val manager = getSystemService(ActivityManager::class.java) ?: return null
            manager.getHistoricalProcessExitReasons(packageName, 0, EXIT_HISTORY_READ)
                .firstOrNull { it.processName == packageName }
                ?.let { ProcessExitLine.verdictJson(ProcessExitLine.Exit(it.reason, it.importance, it.status, it.timestamp, it.pid)) }
        } catch (e: Exception) {
            FcmLog.e(TAG, "takePreviousProcessExitVerdict: exception: ${e.javaClass.simpleName}")
            null
        }
    }

    /**
     * Says how the PREVIOUS process of this app ended, once, in the push service's own log - the file
     * the page takes into the in-app log - so a death `[APPLOG]` can only call "killed or crashed"
     * names its cause (`ActivityManager.getHistoricalProcessExitReasons`, Android 11+). The line and
     * its level are [ProcessExitLine]'s. Only the main process counts (a secondary process dying is
     * another story), and a death is reported once: the SET of the identities (the instants) reported
     * is durable state, compared for equality and written only after each line reached the in-app log;
     * every record read that is not in it is reported, oldest first. Nothing on an older Android, and never fatal.
     */
    internal fun reportPreviousProcessExit() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            Log.d(TAG, "reportPreviousProcessExit: before Android 11, no exit record to read")
            return
        }
        try {
            val manager = getSystemService(ActivityManager::class.java)
            if (manager == null) {
                Log.d(TAG, "reportPreviousProcessExit: no ActivityManager")
                return
            }
            // The system's list is newest first; only the main process counts.
            val records = manager.getHistoricalProcessExitReasons(packageName, 0, EXIT_HISTORY_READ)
                .filter { it.processName == packageName }
                .map { ProcessExitLine.Exit(it.reason, it.importance, it.status, it.timestamp, it.pid) }
            if (records.isEmpty()) {
                Log.d(TAG, "reportPreviousProcessExit: no main-process record among those read")
                return
            }
            val steps = getSharedPreferences(MIGRATIONS_PREFS, Context.MODE_PRIVATE)
            // A COPY: the set SharedPreferences hands back must never be modified.
            var reported = ProcessExitLine.seeded(
                records,
                steps.getStringSet(EXITS_REPORTED, null)?.toSet(),
                steps.getString(LAST_EXIT_REPORTED, null),
            )
            val reports = ProcessExitLine.plan(records, reported, ZoneId.systemDefault())
            if (reports.isEmpty()) {
                Log.d(TAG, "reportPreviousProcessExit: every death read was already reported")
                return
            }
            for (report in reports) {
                // The line reaches logcat as well; the marker moves only once it reached the in-app log.
                if (report.level == 'W') Log.w(TAG, report.line) else Log.i(TAG, report.line) // log-safe: a ProcessExitLine text, names of system constants and numbers only
                if (!NativePushLog.recordLine(report.level, TAG, report.line)) {
                    Log.w(TAG, "reportPreviousProcessExit: a line did not reach the in-app log - asked again at the next start")
                    return
                }
                reported = ProcessExitLine.remember(records, reported, report.key)
                steps.edit().putStringSet(EXITS_REPORTED, reported).remove(LAST_EXIT_REPORTED).apply()
            }
        } catch (e: Exception) {
            FcmLog.e(TAG, "reportPreviousProcessExit: exception: ${e.javaClass.simpleName}")
        }
    }

    private fun createNotificationChannels() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        ensureChannels(this, manager)
    }

    /**
     * Verifies that the Android Keystore can read the push secret (key not lost).
     * Writes `keystore_ok.flag` if OK, deletes it otherwise. The verdict is [KeystoreHealth]'s: a
     * secret the sign-out erased on purpose ([PushSecretKeystore.erasedBySignOut]) is not accused,
     * a ciphertext that no longer decrypts always is, and so is a pending secret that
     * [processPendingPushSecret] failed to store ([adoptionFailed], its answer in the same pass).
     * The Tauri command `check_push_secret_health` reads this flag to signal the UI.
     * Silent call: an error here must not block startup.
     */
    internal fun checkKeystoreHealth(adoptionFailed: Boolean) {
        try {
            if (!DirectBoot.storageReadable(this)) {
                // `push_context.json` merely LOOKS absent while locked, and the early return below
                // would read that as "not authenticated yet". It happens to be harmless - the
                // return is also what stops the flag being DELETED and background push falsely
                // reported dead - but two causes under one predicate is not a safety property.
                Log.w(TAG, "checkKeystoreHealth: storage locked - cannot tell, deferring")
                return
            }
            val dataDir = MlsContextLoader.tauriDataDir(this)
            val contextFile = File(dataDir, "push_context.json")
            if (!contextFile.exists()) return // not authenticated yet, no secret expected
            val markerFile = File(dataDir, "keystore_ok.flag")
            val verdict = KeystoreHealth.of(
                ciphertextPresent = PushSecretKeystore.ciphertextPresent(this),
                secretReadable = PushSecretKeystore.retrieve(this) != null,
                adoptionFailed = adoptionFailed,
                erasedBySignOut = PushSecretKeystore.erasedBySignOut(this),
            )
            when (verdict) {
                KeystoreHealth.OPERATIONAL -> {
                    markerFile.writeText("ok")
                    Log.d(TAG, "checkKeystoreHealth: Keystore operational")
                }
                KeystoreHealth.ERASED_BY_SIGN_OUT -> {
                    // The sign-out erased the secret on purpose and none was stored since: no loss.
                    markerFile.delete()
                    Log.i(TAG, "checkKeystoreHealth: no push secret - erased by the sign-out, none stored since")
                }
                KeystoreHealth.ADOPTION_FAILED -> {
                    markerFile.delete()
                    Log.e(TAG, "checkKeystoreHealth: the pending push secret could not be stored - background push disabled")
                }
                KeystoreHealth.LOST -> {
                    markerFile.delete()
                    Log.e(TAG, "checkKeystoreHealth: Keystore lost - background push disabled")
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "checkKeystoreHealth: exception: ${e.javaClass.simpleName}")
        }
    }

    /**
     * Moves `pending_push_secret.txt` into the Keystore. Returns whether the move FAILED - a
     * pending secret was there and could not be stored - which [checkKeystoreHealth] takes in the
     * same pass: the fact is carried from here, where it is known, never re-derived from the file
     * afterwards (a registration may write a new one in between).
     */
    internal fun processPendingPushSecret(): Boolean {
        return synchronized(PushSecretKeystore.handoffLock) {
            try {
                val file = File(MlsContextLoader.tauriDataDir(this), "pending_push_secret.txt")
                if (!file.exists()) return@synchronized false
                // Read raw bytes first so the overwrite covers the exact file size, including
                // any trailing newline. secret.length is a char count and diverges from byte
                // count for multi-byte UTF-8 sequences, leaving secret bytes unzeroed.
                val rawBytes = file.readBytes()
                val secret = rawBytes.toString(Charsets.UTF_8).trim()
                if (secret.isNotEmpty()) {
                    PushSecretKeystore.store(this, secret)
                    Log.i(TAG, "processPendingPushSecret: secret stored in the Keystore")
                }
                file.writeBytes(ByteArray(rawBytes.size) { 0 })
                file.delete()
                false
            } catch (e: Exception) {
                Log.e(TAG, "processPendingPushSecret: push secret transfer failed: ${e.javaClass.simpleName}")
                true
            }
        }
    }

    companion object {
        private const val TAG = "CanariApp"

        /** Identity (`pid:instant`) of the newest process death reported, so none is said twice. */
        private const val LAST_EXIT_REPORTED = "last_process_exit_reported"

        /** The identities of the process deaths already reported ([ProcessExitLine.remember]). */
        private const val EXITS_REPORTED = "process_exits_reported"

        /** How many of the system's kept deaths are read: enough to find the main process's. */
        private const val EXIT_HISTORY_READ = 5

        /** One-time steps this install has done, each a durable flag - see `initStorageBackedState`. */
        private const val MIGRATIONS_PREFS = "canari_one_time_steps"

        /** The salon conversation shortcuts of builds before 2026-11-01 were removed (or none were held). */
        private const val SALON_SHORTCUTS_RETIRED = "salon_shortcuts_retired"

        /**
         * The id of the channel `tauri-plugin-notification` creates when it loads
         * (`DEFAULT_NOTIFICATION_CHANNEL_ID` in its `TauriNotificationManager.kt`, 2.4.0), named
         * and described with the hardcoded English literal "Default" - a resource Paraglide and
         * `strings.xml` cannot reach, so a French app's notification settings listed six French
         * channels and one called "Default" (measured 2026-09-23).
         */
        private const val PLUGIN_DEFAULT_CHANNEL_ID = "default"

        /**
         * Deletes the plugin's empty "Default" channel. NOTHING POSTS TO IT: every builder in this app
         * names a `canari_*` channel, so the row is empty in BOTH build types and deleting it
         * loses no user setting.
         *
         * Called from `MainActivity.onResume`, not from [onCreate]: the plugin creates the channel
         * when it LOADS, which is after the Application exists, so a deletion at process start would
         * run before the creation it is meant to undo. It runs on every resume because the plugin
         * re-creates the channel at every load; the call is idempotent and cheap.
         */
        internal fun removePluginDefaultChannel(context: Context) {
            try {
                val manager = context.getSystemService(NotificationManager::class.java) ?: return
                if (manager.getNotificationChannel(PLUGIN_DEFAULT_CHANNEL_ID) == null) return
                manager.deleteNotificationChannel(PLUGIN_DEFAULT_CHANNEL_ID)
                Log.d(TAG, "removePluginDefaultChannel: deleted the plugin's \"Default\" channel")
            } catch (e: Exception) {
                Log.e(TAG, "removePluginDefaultChannel: exception: ${e.message}", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
            }
        }

        /**
         * The process-wide Application context, or null before [onCreate] has run.
         *
         * `@Volatile` because it is written on the main thread and read from whatever thread the
         * JNI upcall attached - see [CanariFirebaseMessagingService.notifyMessageFromWebSocket].
         */
        @Volatile
        private var appContext: Context? = null

        /** @return the Application context, or null if this process has no [CanariApplication]. */
        internal fun appContext(): Context? = appContext

        /**
         * The channel ids that carried the platform's default sound before the palette-A sounds
         * (2026-10-09), then the `_v2` ones whose sound was stored as a NUMERIC resource id that a later
         * build renumbered (2026-12-09, [ChannelSound]). A channel's sound is IMMUTABLE once created, so
         * the sounds live on new ids (`_v3`, by name) and these are deleted: left alone they would stay in the user's settings as a
         * second, dead "Messages" entry. Deleting is idempotent and cheap; what the user set on an old
         * channel (importance, vibration, a sound of their own) is read BEFORE the delete and carried.
         */
        private val SUPERSEDED_CHANNELS =
            listOf(
                "canari_messages", "canari_mentions", "canari_reactions",
                "canari_messages_v2", "canari_mentions_v2", "canari_reactions_v2",
                "canari_forms",
            ) + IncomingRing.SUPERSEDED_CHANNEL_IDS

        /**
         * What the user had set on the superseded calls channel, read before it is deleted. [channel]
         * is the old channel itself, for its sound ([ChannelSoundAndroid.apply]): None stays None, a
         * sound of the user's is kept, and only our own stale resource or the system default becomes
         * the ring - the new ring is not a reason to make a sound the user turned off.
         */
        private class OldCallsChannel(
            val importance: Int,
            val vibrates: Boolean,
            val channel: NotificationChannel,
        )

        /** SharedPreferences holding the one-time "re-grant Do Not Disturb" ask ([isDndRegrantOwed]). */
        private const val CALLS_CHANNEL_PREFS = "canari_calls_channel"
        private const val KEY_DND_REGRANT_OWED = "dnd_regrant_owed"

        /**
         * Reads and LOGS the superseded calls channel before it is deleted: its importance, whether
         * the user granted it "override Do Not Disturb" and whether it vibrates. The importance and
         * the vibration are carried to `canari_calls_v3`; the DND bypass CANNOT be - only the user
         * grants it - so a granted one records an ask the page shows until it is answered
         * ([isDndRegrantOwed], [dndRegrantAnswered]).
         * Null when there is no old channel (a fresh install, or the move is done).
         */
        private fun supersededCallsChannel(context: Context, manager: NotificationManager): OldCallsChannel? {
            for (id in IncomingRing.SUPERSEDED_CHANNEL_IDS) {
                val old = manager.getNotificationChannel(id) ?: continue
                val bypass = old.canBypassDnd()
                Log.i(TAG, "supersededCallsChannel: $id importance=${old.importance} canBypassDnd=$bypass shouldVibrate=${old.shouldVibrate()} lockscreenVisibility=${old.lockscreenVisibility} showBadge=${old.canShowBadge()} - carried to ${IncomingRing.CHANNEL_ID} (bypass owed to the user)")
                if (bypass) {
                    context.getSharedPreferences(CALLS_CHANNEL_PREFS, Context.MODE_PRIVATE)
                        .edit().putBoolean(KEY_DND_REGRANT_OWED, true).apply()
                }
                return OldCallsChannel(old.importance, old.shouldVibrate(), old)
            }
            return null
        }

        /** Whether the Do Not Disturb ask was shown in this process ([IncomingRing.dndAsk]). */
        private val dndAskedThisLaunch = java.util.concurrent.atomic.AtomicBoolean(false)

        /**
         * Whether the page asks the user, now, to grant the new calls channel "override Do Not
         * Disturb" again ([IncomingRing.dndAsk]). Only the user's answer clears the debt
         * ([dndRegrantAnswered]) - or the channel already having it, granted by hand; an unanswered
         * ask comes back at the next launch, never on every page load.
         */
        internal fun isDndRegrantOwed(context: Context): Boolean {
            val prefs = context.getSharedPreferences(CALLS_CHANNEL_PREFS, Context.MODE_PRIVATE)
            val owed = prefs.getBoolean(KEY_DND_REGRANT_OWED, false)
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val granted = manager.getNotificationChannel(IncomingRing.CHANNEL_ID)?.canBypassDnd() == true
            return when (IncomingRing.dndAsk(owed, granted, dndAskedThisLaunch.get())) {
                IncomingRing.DndAsk.NONE -> false
                IncomingRing.DndAsk.CLEAR -> {
                    prefs.edit().remove(KEY_DND_REGRANT_OWED).apply()
                    Log.i(TAG, "isDndRegrantOwed: ${IncomingRing.CHANNEL_ID} already overrides Do Not Disturb - the ask is dropped")
                    false
                }
                IncomingRing.DndAsk.ASK -> {
                    dndAskedThisLaunch.set(true)
                    Log.i(TAG, "isDndRegrantOwed: the user is still owed the calls channel Do Not Disturb ask - asked once this launch")
                    true
                }
            }
        }

        /** The user answered the ask - opened the settings, or closed it: it is not asked again. */
        internal fun dndRegrantAnswered(context: Context, how: String) {
            context.getSharedPreferences(CALLS_CHANNEL_PREFS, Context.MODE_PRIVATE)
                .edit().remove(KEY_DND_REGRANT_OWED).apply()
            Log.i(TAG, "dndRegrantAnswered: the Do Not Disturb ask is answered ($how)")
        }

        private fun deleteSupersededChannels(manager: NotificationManager) {
            for (id in SUPERSEDED_CHANNELS) {
                if (manager.getNotificationChannel(id) == null) continue
                manager.deleteNotificationChannel(id)
                Log.d(TAG, "deleteSupersededChannels: deleted $id (replaced by its _v3 channel)")
            }
        }

        /** One channel born with a house sound: its id, its two strings and the raw file stored BY NAME. */
        private data class SoundChannel(val id: String, val nameRes: Int, val descRes: Int, val raw: String)

        /** Each sounding channel and the raw file it must store BY NAME ([ChannelSoundAndroid.auditOnce]). */
        private val SOUNDING_CHANNELS = mapOf(
            CanariFirebaseMessagingService.CHANNEL_MESSAGES to ChannelSound.RAW_MESSAGE,
            CanariFirebaseMessagingService.CHANNEL_MENTIONS to ChannelSound.RAW_MENTION,
            CanariFirebaseMessagingService.CHANNEL_REACTIONS to ChannelSound.RAW_REACTION,
            CanariFirebaseMessagingService.CHANNEL_CALLS to ChannelSound.RAW_RING,
            MAIL_CHANNEL_ID to ChannelSound.RAW_MAIL,
            CanariFirebaseMessagingService.CHANNEL_COMMENTS to ChannelSound.RAW_COMMENT,
            CanariFirebaseMessagingService.CHANNEL_FORMS to ChannelSound.RAW_CONFIRM,
            CanariFirebaseMessagingService.CHANNEL_POSTS to ChannelSound.RAW_POST,
            CanariFirebaseMessagingService.CHANNEL_ENGAGEMENT to ChannelSound.RAW_SOCIAL,
            CanariFirebaseMessagingService.CHANNEL_DEVICE to ChannelSound.RAW_DEVICE,
            CanariFirebaseMessagingService.CHANNEL_SYNC to ChannelSound.RAW_SYNC,
        )

        /**
         * Creates the notification channels if they do not exist yet.
         * Called from [CanariApplication.onCreate] and as a fallback from
         * [CanariFirebaseMessagingService.ensureNotificationChannels].
         *  - canari_messages_v3 : DMs and group messages (IMPORTANCE_HIGH, vibration, palette-A "message" trill)
         *  - canari_social   : the agenda, lives, birthdays, bookings (IMPORTANCE_DEFAULT, silent)
         *  - canari_posts / canari_engagement / canari_device / canari_sync : the "post", "social",
         *                      "device" and "sync" gazouillis (owner, 2026-12-13)
         *  - canari_comments : comments and replies (IMPORTANCE_DEFAULT, palette "comment" sound)
         *  - canari_forms_v2 : form and booking reminders (IMPORTANCE_DEFAULT, palette "confirm" sound)
         *  - canari_calls_v3 : incoming call rings (WP-XP-5: IMPORTANCE_HIGH, RINGTONE usage,
         *                      bypass-DND requested - the user can confirm it in channel settings;
         *                      Canari's own ring `res/raw/canari_ring.wav` since 2026-11-01, which
         *                      the user may still change there)
         *  - canari_mentions_v3 : messages that @-mention the user (WP-XP-5: IMPORTANCE_HIGH,
         *                      bypass-DND requested)
         *
         * A channel's name and description are written HERE ONLY WHEN THE CHANNEL IS ABSENT (each
         * block below checks `getNotificationChannel(id) == null` first). Android itself would accept
         * a new name and description from a second `createNotificationChannel` on an existing id -
         * only the importance, sound and vibration are fixed once created (or once the user changed
         * them) - but this code never makes that call, so a user who switches the app's language
         * keeps the wording of the day the channel was created. Renaming on a language change is
         * possible without touching the user's sound or importance, and is not done. [context] is
         * threaded here so the creation uses the app's language rather than the system locale.
         */
        /** The attributes of every house notification sound (usage notification, sonification). */
        private fun houseAttrs(): AudioAttributes =
            AudioAttributes.Builder()
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                .build()

        internal fun ensureChannels(context: Context, manager: NotificationManager) {
            val res = appLocaleContext(context)
            // Read BEFORE the delete: what the user set on the old calls channel is carried to v2.
            val oldCalls = supersededCallsChannel(context, manager)
            // Superseded channels are deleted AFTER the new ones exist: a process killed in between
            // would otherwise lose what the user set on the old ones.
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_MESSAGES) == null) {
                val old = ChannelSoundAndroid.oldChannel(manager, listOf("canari_messages_v2", "canari_messages"))
                val audioAttrs = AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .build()
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_MESSAGES,
                        res.getString(R.string.notif_channel_messages_name),
                        ChannelSoundAndroid.importance(NotificationManager.IMPORTANCE_HIGH, old)
                    ).apply {
                        description = res.getString(R.string.notif_channel_messages_desc)
                        enableVibration(true)
                        ChannelSoundAndroid.apply(this, context, old, ChannelSound.RAW_MESSAGE, audioAttrs)
                    }
                )
            }
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_SOCIAL) == null) {
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_SOCIAL,
                        res.getString(R.string.notif_channel_social_name),
                        NotificationManager.IMPORTANCE_DEFAULT
                    ).apply {
                        description = res.getString(R.string.notif_channel_social_desc)
                        enableVibration(false)
                        setSound(null, null)
                    }
                )
            }
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_COMMENTS) == null) {
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_COMMENTS,
                        res.getString(R.string.notif_channel_comments_name),
                        NotificationManager.IMPORTANCE_DEFAULT
                    ).apply {
                        description = res.getString(R.string.notif_channel_comments_desc)
                        enableVibration(false)
                        ChannelSoundAndroid.apply(this, context, null, ChannelSound.RAW_COMMENT, houseAttrs())
                    }
                )
            }
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_FORMS) == null) {
                // The old `canari_forms` was created SILENT, so its null sound is not the user's
                // "None": it is only passed as the source when it holds a sound of the user's own,
                // and its importance is carried either way.
                val oldForms = ChannelSoundAndroid.oldChannel(manager, listOf("canari_forms"))
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_FORMS,
                        res.getString(R.string.notif_channel_forms_name),
                        ChannelSoundAndroid.importance(NotificationManager.IMPORTANCE_DEFAULT, oldForms)
                    ).apply {
                        description = res.getString(R.string.notif_channel_forms_desc)
                        enableVibration(false)
                        ChannelSoundAndroid.apply(
                            this, context, oldForms?.takeIf { it.sound != null },
                            ChannelSound.RAW_CONFIRM, houseAttrs(),
                        )
                    }
                )
            }
            // Four channels born with their sound on 2026-12-13, each from a kind that used to be silent
            // or ride the messages channel. The silent `canari_social` is not the user's "None", so its
            // sound is never carried (`takeIf { it.sound != null }`); its importance is, for posts and
            // engagement only. Device and sync rode the messages channel, so they inherit THAT importance
            // (`SocialSoundKinds.importanceFor`): muting social never hides the new-device notice.
            val oldSocial = ChannelSoundAndroid.oldChannel(manager, listOf("canari_social"))
            for ((id, nameRes, descRes, raw) in listOf(
                SoundChannel(CanariFirebaseMessagingService.CHANNEL_POSTS, R.string.notif_channel_posts_name, R.string.notif_channel_posts_desc, ChannelSound.RAW_POST),
                SoundChannel(CanariFirebaseMessagingService.CHANNEL_ENGAGEMENT, R.string.notif_channel_engagement_name, R.string.notif_channel_engagement_desc, ChannelSound.RAW_SOCIAL),
                SoundChannel(CanariFirebaseMessagingService.CHANNEL_DEVICE, R.string.notif_channel_device_name, R.string.notif_channel_device_desc, ChannelSound.RAW_DEVICE),
                SoundChannel(CanariFirebaseMessagingService.CHANNEL_SYNC, R.string.notif_channel_sync_name, R.string.notif_channel_sync_desc, ChannelSound.RAW_SYNC),
            )) {
                if (manager.getNotificationChannel(id) != null) continue
                manager.createNotificationChannel(
                    NotificationChannel(
                        id,
                        res.getString(nameRes),
                        SocialSoundKinds.importanceFor(id) { sourceId ->
                            manager.getNotificationChannel(sourceId)?.let {
                                it.importance to (if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) it.hasUserSetImportance() else null)
                            }
                        }
                    ).apply {
                        description = res.getString(descRes)
                        enableVibration(false)
                        val soundSource = if (SocialSoundKinds.importanceSourceId(id) == "canari_social") oldSocial?.takeIf { it.sound != null } else null
                        ChannelSoundAndroid.apply(this, context, soundSource, raw, houseAttrs())
                    }
                )
            }
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_CALLS) == null) {
                // Ringtone-class audio so an incoming call sounds like a call, not a message, and
                // Canari's own ring (`IncomingRing`, owner 2026-11-01), with the importance and the
                // vibration the user left on the old `canari_calls` (`supersededCallsChannel`).
                // setBypassDnd is a REQUEST: the system honors it only if the user grants the channel
                // "override Do Not Disturb" (surfaced in the channel settings) - which is why a grant
                // the old channel had is owed again, and the app asks for it once.
                val ringAttrs = AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .build()
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_CALLS,
                        res.getString(R.string.notif_channel_calls_name),
                        IncomingRing.inheritedImportance(oldCalls?.importance)
                    ).apply {
                        description = res.getString(R.string.notif_channel_calls_desc)
                        enableVibration(oldCalls?.vibrates ?: true)
                        vibrationPattern = IncomingRing.VIBRATION_PATTERN
                        // None stays None, the user's own sound stays; otherwise Canari's ring, by name.
                        ChannelSoundAndroid.apply(this, context, oldCalls?.channel, ChannelSound.RAW_RING, ringAttrs)
                        setBypassDnd(true)
                    }
                )
            }
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_REACTIONS) == null) {
                val old = ChannelSoundAndroid.oldChannel(manager, listOf("canari_reactions_v2", "canari_reactions"))
                // Heard but not intrusive: IMPORTANCE_DEFAULT makes a sound and shows in the shade
                // without a heads-up, and there is no vibration and no bypassDnd. A reaction is
                // something you want to know about, not something that should interrupt you - which
                // is the entire reason it left CHANNEL_MESSAGES.
                val audioAttrs = AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .build()
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_REACTIONS,
                        res.getString(R.string.notif_channel_reactions_name),
                        ChannelSoundAndroid.importance(NotificationManager.IMPORTANCE_DEFAULT, old)
                    ).apply {
                        description = res.getString(R.string.notif_channel_reactions_desc)
                        enableVibration(false)
                        ChannelSoundAndroid.apply(this, context, old, ChannelSound.RAW_REACTION, audioAttrs)
                    }
                )
            }
            if (manager.getNotificationChannel(CanariFirebaseMessagingService.CHANNEL_MENTIONS) == null) {
                val old = ChannelSoundAndroid.oldChannel(manager, listOf("canari_mentions_v2", "canari_mentions"))
                val audioAttrs = AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .build()
                manager.createNotificationChannel(
                    NotificationChannel(
                        CanariFirebaseMessagingService.CHANNEL_MENTIONS,
                        res.getString(R.string.notif_channel_mentions_name),
                        ChannelSoundAndroid.importance(NotificationManager.IMPORTANCE_HIGH, old)
                    ).apply {
                        description = res.getString(R.string.notif_channel_mentions_desc)
                        enableVibration(true)
                        ChannelSoundAndroid.apply(this, context, old, ChannelSound.RAW_MENTION, audioAttrs)
                        setBypassDnd(true)
                    }
                )
            }
            deleteSupersededChannels(manager)
            ChannelSoundAndroid.auditOnce(context, manager, SOUNDING_CHANNELS)
        }
    }
}
