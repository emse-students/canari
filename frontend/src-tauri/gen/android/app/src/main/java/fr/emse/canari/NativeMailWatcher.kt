package fr.emse.canari

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.SystemClock
import android.util.Log
import fr.emse.canari.mail.MailNoticeError
import fr.emse.canari.mail.MailWatchCommand
import fr.emse.canari.mail.NATIVE_MAIL_SOAP_URL
import fr.emse.canari.mail.NATIVE_MAX_SINGLE_NOTICES
import fr.emse.canari.mail.NATIVE_WAIT_TIMEOUT_SECONDS
import fr.emse.canari.mail.NativeCheckEnd
import fr.emse.canari.mail.NativeEraseReason
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeMailPorts
import fr.emse.canari.mail.NativeMailRun
import fr.emse.canari.mail.NativeMailUnreadable
import fr.emse.canari.mail.NativeNoticeTexts
import fr.emse.canari.mail.NativeRunEnd
import fr.emse.canari.mail.NativeStopped
import fr.emse.canari.mail.NativeVaultRecord
import fr.emse.canari.mail.forgetTellsService
import fr.emse.canari.mail.mailSummaryOf
import fr.emse.canari.mail.nativeNoticeOf
import fr.emse.canari.mail.soapEnvelope
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URL
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.withLock

/**
 * THE NATIVE NEW-MAIL WATCHER, ANDROID'S SIDE (lot 4b, docs/wiki/mail-client-transport.md#as-built---lot-4b-the-native-android-watcher).
 *
 * The page's watcher (`mailWatcher.ts`), run with no page: [MailWatchService] starts it at boot, after
 * an update, after the system restarted a killed process, and when the page goes. WHAT the run does
 * is pure and tested on a JVM ([NativeMailRun], `NativeMailRunTest`); this object is its ports: it
 * talks to [NATIVE_MAIL_SOAP_URL] over the PLATFORM's TLS (`HttpsURLConnection`: the system trust
 * store, hostname verification, NO redirect followed), opens the sealed copy ([MailWatchVault]) at
 * each sign-in, reads and writes the SAME cursor file the page uses (`mail_watch/cursor_<id>.json`,
 * atomic), and posts the notices through [MailWatchBridge].
 *
 * ONE WRITER OF THE CURSOR AT A TIME. Each run - the persistent watch, or one push check - is its own
 * [Run] handle, stopped by the handle captured at the call (a stop never lands on a run started after
 * it). The page CLAIMS the watch before its own run starts ([stopAndJoin], the bridge's `claim`): it is
 * answered once every native run that was there is JOINED, and no persistent run starts again until
 * the page lets the watch go ([pageReleased]); a push check does nothing while a watcher runs, and a
 * run starting waits for a check in flight.
 *
 * CLAIM, RELEASE, ARM AND FORGET RUN ON ONE THREAD ([MailWatchVault.ops]), in the order their
 * messages arrived - so the page's hold and the sealed copy are never decided by two threads at once.
 *
 * FORGETTING IS ONE OP ([forget]): the sealed copy erased and the native runs it concerns stopped and
 * joined, together, then the service told - the page's forget paths, and (mail lot 5) a remote
 * `mail-forget` push from the FCM service.
 */
object NativeMailWatcher {
    private const val TAG = "NativeMailWatcher"

    /** A wait asks the server for [NATIVE_WAIT_TIMEOUT_SECONDS]; a read silent this long is a dead connection. */
    private const val READ_TIMEOUT_MS = (NATIVE_WAIT_TIMEOUT_SECONDS + 60) * 1000
    private const val CONNECT_TIMEOUT_MS = 15_000

    /** The wait set's release after a stop: a stop, a claim and a forget wait for it, so seconds only. */
    private const val RELEASE_TIMEOUT_MS = 5_000

    /** Why a run ended by itself: [MailWatchService] leaves the foreground on it, for THAT run only. */
    fun interface Ended {
        fun onEnded(run: Long, reason: String)
    }

    /** What [checkOnce] answers its caller (the push path, mail lot 5). */
    enum class CheckOutcome {
        /** The delta was read and notified (perhaps nothing new). */
        DONE,

        /** Nothing is sealed (the switch off, "remember" unticked, or a forget path erased it). */
        NOTHING_SEALED,

        /** A watcher already watches - the page's or the persistent native run: it notifies itself. */
        WATCHING,

        /** Another check runs right now: this one would read the same delta. */
        BUSY,

        /** The server refused the sealed password: the copy is erased. */
        REFUSED,

        /** The school closed the account: the copy and the cursor are erased. */
        ACCOUNT_CLOSED,

        /** The account is inactive: nothing erased. */
        UNAVAILABLE,

        /** A transport or server failure: the next push or open reads the same delta. */
        FAILED,
    }

    /** One run's handle: its own stop flag, its open connection, its pause and its account. */
    private class Run(val id: Long, val thread: Thread?) {
        val lock = ReentrantLock()
        val wake = lock.newCondition()!!
        @Volatile var stopping = false

        /** Stopped by a forget: the copy is gone, the wait set is not released (the run leaves at once). */
        @Volatile var forgotten = false

        /** The Canari account of the copy this run opened (`null` until its first sign-in). */
        @Volatile var account: String? = null
        var connection: HttpsURLConnection? = null

        /**
         * Stops this run: the flag set and the pause woken on the CALLER's thread, under the lock the
         * connection is published under - and the socket torn down OFF it (the caller may be the
         * main thread: `onStartCommand`, `onDestroy`).
         */
        fun stop(forget: Boolean) {
            val conn = lock.withLock {
                stopping = true
                if (forget) forgotten = true
                wake.signalAll()
                connection
            }
            if (conn != null) Thread({ conn.disconnect() }, "canari-mail-cut").start()
        }
    }

    private val lock = ReentrantLock()
    private var watchRun: Run? = null
    private var checkRun: Run? = null
    private var lastRunId = 0L

    /** Held for the whole of one [checkOnce], so a claim, a forget or a starting run waits for it. */
    private val checkLock = ReentrantLock()

    /** The page claimed the watch and has not let it go. Written on [MailWatchVault.ops] only. */
    @Volatile private var pageHolds = false

    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    /** Whether a persistent native run is going (not stopping). */
    val running: Boolean get() = lock.withLock { watchRun?.let { !it.stopping && it.thread?.isAlive == true } == true }

    /**
     * Starts the persistent run for the armed copy, unless one runs, and returns its id - [ended]
     * hands it back, so the service tells the end of THIS run from an earlier one's. `null` (refused)
     * while the page holds the watch: two writers of one cursor.
     */
    fun start(context: Context, ended: Ended): Long? {
        val app = context.applicationContext
        val id = lock.withLock {
            if (pageHolds) {
                Log.e(TAG, "start refused: the page holds the watch")
                return null
            }
            val live = watchRun
            if (live != null && !live.stopping && live.thread?.isAlive == true) {
                Log.i(TAG, "start: native run ${live.id} is already there")
                return live.id
            }
            val holder = arrayOfNulls<Run>(1)
            val thread = Thread({
                // A push check in flight ends first: one writer of the cursor.
                checkLock.withLock { }
                val run = holder[0]!!
                val end = try {
                    NativeMailRun(Ports(app, run)).watch().name.lowercase()
                } catch (t: Throwable) {
                    // Every run ends through here, whatever it threw: the service is told and leaves.
                    Log.e(TAG, "native run ${run.id} failed unexpectedly: ${t.javaClass.simpleName}")
                    "crashed"
                }
                Log.i(TAG, "native run ${run.id} ended: $end") // log-safe: an enum constant's name or a fixed word
                lock.withLock { if (watchRun === run) watchRun = null }
                if (end != NativeRunEnd.STOPPED.name.lowercase()) ended.onEnded(run.id, end)
            }, "canari-mail-native")
            val run = Run(++lastRunId, thread)
            holder[0] = run
            watchRun = run
            thread.start()
            run.id
        }
        registerNetwork(app)
        Log.i(TAG, "native run $id started")
        return id
    }

    /**
     * The page claims the watch (the bridge's `claim`, on [MailWatchVault.ops]): every native run
     * that is there - the persistent one and a check in flight - is stopped and JOINED, and no
     * persistent run starts until [pageReleased]. On return, no native run that was there writes the
     * cursor or posts any more.
     */
    fun claimForPage(context: Context) {
        pageHolds = true
        stopAndJoin(context, "the page claims the watch")
    }

    /**
     * Stops every native run there NOW and waits for them (a stopped run releases its wait set with
     * short timeouts, so this ends in seconds). Never on the main thread.
     */
    fun stopAndJoin(context: Context, why: String) {
        val (watch, check) = lock.withLock { watchRun to checkRun }
        watch?.stop(forget = false)
        check?.stop(forget = false)
        watch?.thread?.let {
            Log.i(TAG, "stopping native run ${watch.id} ($why)")
            it.join()
        }
        checkLock.withLock { }
        unregisterNetwork(context.applicationContext)
    }

    /** Stops the run there NOW (captured at the call), without blocking the caller. */
    fun stopAsync(context: Context, why: String) {
        val run = lock.withLock { watchRun } ?: return
        run.stop(forget = false)
        Thread({
            run.thread?.join()
            Log.i(TAG, "native run ${run.id} stopped ($why)")
            unregisterNetwork(context.applicationContext)
        }, "canari-mail-native-stop").start()
    }

    /** The page stopped watching, or is gone (on [MailWatchVault.ops]): a native run may start again. */
    fun pageReleased() {
        if (pageHolds) Log.d(TAG, "the page no longer holds the watch")
        pageHolds = false
    }

    /**
     * FORGET - THE ONE ERASE-AND-STOP OP (B1, I4). Erases the sealed copy ([userId]'s, or every copy
     * and the Keystore key when `null`: a remote revocation does not know the account), stops and
     * joins the native runs it concerns (that account's, or one whose copy is gone - never another
     * account's), without releasing their wait sets, then tells the service ([MailWatchCommand.Forgotten]:
     * a NATIVE watch leaves). Its order against the arms is fixed on ARRIVAL: an arm sent before it
     * seals nothing, one sent after it seals. Called by the bridge's `forget` (every forget path of the
     * page) and - mail lot 5 - by the FCM service on a `mail-forget` data push (device revoked, account
     * deleted, signed out everywhere). [alsoCursor] (the switch off, D8, the account's wipe): the
     * account's cursor goes too, AFTER the runs are joined, so no run writes it back (review of #4213,
     * P3-2) - on Android this op is the ONLY deleter of the copy and the cursor. Returns at once; the
     * work runs on [MailWatchVault.ops].
     */
    fun forget(context: Context, userId: String? = null, alsoCursor: Boolean = false) {
        val app = context.applicationContext
        MailWatchVault.order.forgetSent()
        MailWatchVault.ops.execute {
            val erased = MailWatchVault.erase(app, userId, alsoCursor = false, seen = null) ?: 0
            val (watch, check) = lock.withLock { watchRun to checkRun }
            fun concerned(run: Run): Boolean {
                val account = run.account
                return userId == null || account == null || account == userId || !MailWatchVault.stillArmed(app, account)
            }
            val stopWatch = watch?.takeIf(::concerned)
            val stopCheck = check?.takeIf(::concerned)
            stopWatch?.stop(forget = true)
            stopCheck?.stop(forget = true)
            stopWatch?.thread?.join()
            if (stopCheck != null) checkLock.withLock { }
            // Every run that could write this account's cursor is joined: it goes now, for good.
            if (alsoCursor && userId != null) MailWatchVault.eraseCursor(app, userId)
            if (watch != null && stopWatch == null) {
                Log.i(TAG, "forget: the native run watches another account - left running")
                return@execute
            }
            val stopped = stopWatch != null || stopCheck != null
            if (erased == 0 && !stopped) {
                // The mail-off forget of every launch, with nothing armed: no news (re-review P2).
                Log.d(TAG, "forget: nothing sealed and no native run - nothing to do")
                return@execute
            }
            unregisterNetwork(app)
            if (forgetTellsService(erased, stopped, MailWatchService.running)) {
                try {
                    app.startService(MailWatchService.intentFor(app, MailWatchCommand.Forgotten))
                } catch (e: IllegalStateException) {
                    // A process with no foreground may not start a service; then none holds a watch either.
                    Log.i(TAG, "forget: the service was not told (${e.javaClass.simpleName}) - none runs")
                }
            }
            Log.i(TAG, "forgotten: $erased copy file(s) erased, native run stopped: $stopped") // log-safe: a count and a boolean
        }
    }

    /**
     * ONE delta check, then notify - THE ENTRY POINT OF THE PUSH PATH (mail lot 5: the FCM handler
     * calls it on an empty data push that says the mailbox changed). The same sealed copy, cursor file
     * and notices as the persistent run. It does nothing while the page or the persistent native run
     * watches (they notify by themselves); a claim, a forget or a starting run waits for it. Blocking:
     * call it from a worker thread, never the main thread. Needs no foreground service.
     */
    fun checkOnce(context: Context): CheckOutcome {
        val app = context.applicationContext
        if (!checkLock.tryLock()) {
            Log.i(TAG, "check: another check runs - nothing more to read")
            return CheckOutcome.BUSY
        }
        try {
            val run = lock.withLock {
                val live = watchRun
                if ((live != null && live.thread?.isAlive == true) || pageHolds) {
                    Log.i(TAG, "check: a watcher already watches - left to it")
                    return CheckOutcome.WATCHING
                }
                Run(++lastRunId, null).also { checkRun = it }
            }
            val end = try {
                NativeMailRun(Ports(app, run)).checkOnce()
            } catch (t: Throwable) {
                Log.e(TAG, "check failed unexpectedly: ${t.javaClass.simpleName}")
                NativeCheckEnd.FAILED
            }
            Log.i(TAG, "check: ${end.name}") // log-safe: an enum constant
            return when (end) {
                NativeCheckEnd.DONE -> CheckOutcome.DONE
                NativeCheckEnd.STOPPED -> CheckOutcome.WATCHING
                NativeCheckEnd.NOTHING_SEALED, NativeCheckEnd.DISARMED -> CheckOutcome.NOTHING_SEALED
                NativeCheckEnd.REFUSED -> CheckOutcome.REFUSED
                NativeCheckEnd.ACCOUNT_CLOSED -> CheckOutcome.ACCOUNT_CLOSED
                NativeCheckEnd.UNAVAILABLE -> CheckOutcome.UNAVAILABLE
                NativeCheckEnd.FAILED -> CheckOutcome.FAILED
            }
        } finally {
            lock.withLock { checkRun = null }
            checkLock.unlock()
        }
    }

    /** The platform side of one [Run]. */
    private class Ports(private val context: Context, private val run: Run) : NativeMailPorts {
        /** The copy's writes seen at the last open: the run's own erase never removes a newer copy. */
        private var seenAtOpen: Long? = null

        override fun call(body: JSONObject, token: String?): JSONObject {
            checkStopped()
            return post(soapEnvelope(body, token), publish = true, timeoutMs = null)
        }

        override fun callAfterStop(body: JSONObject, token: String): JSONObject =
            post(soapEnvelope(body, token), publish = false, timeoutMs = RELEASE_TIMEOUT_MS)

        override fun releaseAllowed(): Boolean = !run.forgotten

        override fun elapsedMs(): Long = SystemClock.elapsedRealtime()

        override fun openVault(): NativeVaultRecord? {
            val armed = MailWatchVault.armed(context) ?: return null
            val mine = run.account
            if (mine != null && mine != armed.userId) {
                Log.e(TAG, "the sealed copy now names another account - the run ends")
                return null
            }
            run.account = armed.userId
            seenAtOpen = MailWatchVault.order.writeSeen()
            return MailWatchVault.open(armed)
        }

        override fun stillArmed(): Boolean = run.account?.let { MailWatchVault.stillArmed(context, it) } == true

        override fun eraseVault(reason: NativeEraseReason) {
            val account = run.account ?: return
            MailWatchVault.erase(context, account, alsoCursor = reason == NativeEraseReason.ACCOUNT_CLOSED, seen = seenAtOpen)
        }

        private fun cursorFile(): File? = run.account?.let { MailWatchVault.cursorFile(context, it) }

        override fun readCursor(): String? = cursorFile()?.takeIf { it.exists() }?.readText()

        /** Atomic, as `write_cursor` in Rust: a sibling file renamed over it. */
        override fun writeCursor(text: String): Boolean {
            val f = cursorFile() ?: return false
            return try {
                f.parentFile?.mkdirs()
                val tmp = File(f.parentFile, "${f.name}.tmp")
                tmp.writeText(text)
                tmp.renameTo(f).also { if (!it) Log.e(TAG, "the cursor was not renamed into place") }
            } catch (e: Exception) {
                Log.e(TAG, "the cursor was not written: ${e.javaClass.simpleName}")
                false
            }
        }

        override fun notify(fresh: List<NativeInboxItem>) = postNotices(context, fresh)

        override fun pause(ms: Long) = run.lock.withLock {
            checkStopped()
            run.wake.await(ms, TimeUnit.MILLISECONDS)
            checkStopped()
        }

        override fun checkStopped() {
            if (run.stopping) throw NativeStopped()
        }

        override fun log(line: String) {
            Log.i(TAG, line) // log-safe: the run's lines name codes, counts, item ids and class names - never content
        }

        /**
         * One POST. With [publish], the connection is published on the run UNDER its lock, after
         * re-reading the stop flag there: a stop either sees it (and cuts it) or is seen here.
         * [timeoutMs] replaces both timeouts (the release after a stop).
         */
        private fun post(envelope: JSONObject, publish: Boolean, timeoutMs: Int?): JSONObject {
            val conn = URL(NATIVE_MAIL_SOAP_URL).openConnection() as HttpsURLConnection
            if (publish) {
                run.lock.withLock {
                    if (run.stopping) throw NativeStopped()
                    run.connection = conn
                }
            }
            try {
                conn.instanceFollowRedirects = false
                conn.requestMethod = "POST"
                conn.connectTimeout = timeoutMs ?: CONNECT_TIMEOUT_MS
                conn.readTimeout = timeoutMs ?: READ_TIMEOUT_MS
                conn.doOutput = true
                conn.useCaches = false
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.setRequestProperty("Accept", "application/json")
                conn.outputStream.use { it.write(envelope.toString().toByteArray(Charsets.UTF_8)) }
                val status = conn.responseCode
                val stream = if (status in 200..299) conn.inputStream else conn.errorStream
                    ?: throw IOException("HTTP $status with no body")
                val text = stream.use { String(it.readBytes(), Charsets.UTF_8) }
                return try {
                    JSONObject(text)
                } catch (_: Exception) {
                    throw NativeMailUnreadable("HTTP $status without a SOAP envelope")
                }
            } catch (e: IOException) {
                if (publish && run.stopping) throw NativeStopped()
                throw e
            } finally {
                if (publish) run.lock.withLock { if (run.connection === conn) run.connection = null }
                conn.disconnect()
            }
        }
    }

    /** The page's `postMailNotices`, with the app's own words. */
    private fun postNotices(context: Context, fresh: List<NativeInboxItem>) {
        val res = appLocaleContext(context)
        val texts = NativeNoticeTexts(
            res.getString(R.string.mail_sender_unknown),
            res.getString(R.string.mail_no_subject),
            res.getString(R.string.mail_notif_public_title),
        )
        if (fresh.size > NATIVE_MAX_SINGLE_NOTICES) {
            Log.i(TAG, "${fresh.size} new mails - one summary notice")
            mailSummaryOf(
                fresh.size.toLong(),
                res.resources.getQuantityString(R.plurals.mail_notif_summary_title, fresh.size, fresh.size),
                res.getString(R.string.mail_notif_summary_body),
                texts.publicTitle,
                "fr.emse.canari://mail",
            ).fold(onSuccess = { MailWatchBridge.postSummary(context, it) }, onFailure = { refused(it) })
            return
        }
        Log.i(TAG, "${fresh.size} new mail notification(s) to post")
        for (item in fresh) {
            val notice = nativeNoticeOf(item, texts) ?: continue
            notice.fold(onSuccess = { MailWatchBridge.post(context, it) }, onFailure = { refused(it) })
        }
    }

    private fun refused(error: Throwable) {
        val why = (error as? MailNoticeError)?.refusal?.name ?: error.javaClass.simpleName
        Log.e(TAG, "notice refused: $why") // log-safe: an enum constant or a class name, never the notice's text
    }

    /** Wakes the persistent run's pause when a network comes back. */
    private fun registerNetwork(context: Context) {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        lock.withLock {
            if (networkCallback != null) return
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    val run = lock.withLock { watchRun } ?: return
                    run.lock.withLock { run.wake.signalAll() }
                }
            }
            try {
                cm.registerDefaultNetworkCallback(cb)
                networkCallback = cb
            } catch (e: Exception) {
                Log.e(TAG, "network callback not registered: ${e.javaClass.simpleName}")
            }
        }
    }

    private fun unregisterNetwork(context: Context) {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        val cb = lock.withLock {
            if (watchRun != null) return
            networkCallback.also { networkCallback = null }
        } ?: return
        try {
            cm.unregisterNetworkCallback(cb)
        } catch (e: Exception) {
            Log.i(TAG, "network callback not unregistered: ${e.javaClass.simpleName}")
        }
    }
}
