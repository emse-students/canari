package fr.emse.canari

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import android.util.Log
import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.facesEraseWanted
import fr.emse.canari.mail.MailNotice
import fr.emse.canari.mail.MailNoticeError
import fr.emse.canari.mail.MailWatchCommand
import fr.emse.canari.mail.NATIVE_MAIL_SOAP_URL
import fr.emse.canari.mail.NATIVE_VERSION_PATH
import fr.emse.canari.mail.NATIVE_MAX_SINGLE_NOTICES
import fr.emse.canari.mail.nativeItemNumber
import fr.emse.canari.mail.NATIVE_WAIT_TIMEOUT_SECONDS
import fr.emse.canari.mail.NativeEraseReason
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeMailMode
import fr.emse.canari.mail.NativeMailPorts
import fr.emse.canari.mail.NativeMailRun
import fr.emse.canari.mail.NativeMailUnreadable
import fr.emse.canari.mail.NativeNoticeTexts
import fr.emse.canari.mail.NativeRunEnd
import fr.emse.canari.mail.NativeStopped
import fr.emse.canari.mail.NativeVaultRecord
import fr.emse.canari.mail.NetworkWake
import fr.emse.canari.mail.claimMailOp
import fr.emse.canari.mail.forgetMailOp
import fr.emse.canari.mail.forgetTellsService
import fr.emse.canari.mail.guardedMailOp
import fr.emse.canari.mail.faceAddressesOf
import fr.emse.canari.mail.faceMemberOf
import fr.emse.canari.mail.mailSummaryOf
import fr.emse.canari.mail.nativeNoticeOf
import fr.emse.canari.mail.nativeNoticesPosted
import fr.emse.canari.mail.NATIVE_END_CRASHED
import fr.emse.canari.mail.nativeEndSuspendsCopy
import fr.emse.canari.mail.nativeMailModeOf
import fr.emse.canari.mail.soapEnvelope
import fr.emse.canari.push.throwableSite
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.withLock

/**
 * THE NATIVE NEW-MAIL WATCHER, ANDROID'S SIDE (lot 4b, docs/wiki/mail-client-transport.md#as-built---lot-4b-the-native-android-watcher).
 *
 * The page's watcher (`mailWatcher.ts`), run natively: whenever a sealed copy is armed it is THE
 * watcher on Android, page or no page (a backgrounded page's large IPC answers wait for the app to
 * come back, 1.8.4-alpha.6). [MailWatchService] starts it at boot, after an update, after the system
 * restarted a killed process, and when the page hands an armed watch over. WHAT the run does
 * is pure and tested on a JVM ([NativeMailRun], `NativeMailRunTest`); this object is its ports: it
 * talks to [NATIVE_MAIL_SOAP_URL] over the PLATFORM's TLS (`HttpsURLConnection`: the system trust
 * store, hostname verification, NO redirect followed), opens the sealed copy ([MailWatchVault]) at
 * each sign-in, reads and writes the SAME cursor file the page uses (`mail_watch/cursor_<id>.json`,
 * atomic), and posts the notices through [MailWatchBridge].
 *
 * ONE WRITER OF THE CURSOR AT A TIME. Each run is its own [Run] handle, stopped by the handle captured
 * at the call (a stop never lands on a run started after it). The page CLAIMS the watch before its own
 * ON-SCREEN run starts (only with nothing armed) ([stopAndJoin], the bridge's `claim`): it is answered once the native run that was there
 * is JOINED, and no native run starts again until the page lets the watch go ([pageReleased]).
 *
 * CLAIM, RELEASE, ARM AND FORGET RUN ON ONE THREAD ([MailWatchVault.ops]), in the order their
 * messages arrived - so the page's hold and the sealed copy are never decided by two threads at once.
 *
 * FORGETTING IS ONE OP ([forget]): the sealed copy erased and the native run it concerns stopped and
 * joined, together, then the service told - every forget path of the page.
 */
object NativeMailWatcher {
    private const val TAG = "NativeMailWatcher"

    /** A wait asks the server for [NATIVE_WAIT_TIMEOUT_SECONDS]; a read silent this long is a dead connection. */
    private const val READ_TIMEOUT_MS = (NATIVE_WAIT_TIMEOUT_SECONDS + 60) * 1000
    private const val CONNECT_TIMEOUT_MS = 15_000

    /** The wait set's release after a stop: a stop, a claim and a forget wait for it, so seconds only. */
    private const val RELEASE_TIMEOUT_MS = 5_000

    /** The estate's version document is one small read: a silent server is a transport failure. */
    private const val VERSION_READ_TIMEOUT_MS = 15_000

    /** Why a run ended by itself: [MailWatchService] leaves the foreground on it, for THAT run only. */
    fun interface Ended {
        fun onEnded(run: Long, reason: String)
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
        var connection: HttpURLConnection? = null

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
            if (conn != null) Thread(guardedMailOp(threw("cut")) { conn.disconnect() }, "canari-mail-cut").start()
        }
    }

    private val lock = ReentrantLock()
    private var watchRun: Run? = null

    /** Where the last native run id is kept: ids are unique across processes ([nextRunId]). */
    private const val RUN_IDS_PREFS = "canari_mail_watch_runs"
    private const val KEY_LAST_RUN_ID = "last_run_id"

    /**
     * The next native run id, PERSISTED, so ids never repeat across processes: the `NativeEnded` of a
     * run in a process that died (delivered to the restarted service with the other pending commands)
     * can never carry the id of a run the new process started, and so never ends it by accident. Ids
     * start at 1: the service's `currentRun` of 0 means "no run started in this process" (`ResumeLost`).
     * Called under [lock], so two starts never read the same last id.
     */
    private fun nextRunId(app: Context): Long {
        val prefs = app.getSharedPreferences(RUN_IDS_PREFS, Context.MODE_PRIVATE)
        val id = prefs.getLong(KEY_LAST_RUN_ID, 0L) + 1
        if (!prefs.edit().putLong(KEY_LAST_RUN_ID, id).commit()) {
            Log.e(TAG, "ERROR: native run id $id was not persisted - a later process may give it again")
        }
        return id
    }

    /**
     * The failure handler of the watcher's guarded body [op]: what threw is said at error - the op,
     * the thread and where ([throwableSite], never the message) - and never left to kill the process.
     */
    fun threw(op: String): (Throwable) -> Unit = { t ->
        val thread = Thread.currentThread().name
        Log.e(TAG, "ERROR: mail watch $op threw on $thread: ${throwableSite(t)}") // log-safe: a fixed op name, a thread name the app gives, a class and a frame
    }

    /** The page claimed the watch and has not let it go. Written on [MailWatchVault.ops] only. */
    @Volatile private var pageHolds = false

    private var networkCallback: ConnectivityManager.NetworkCallback? = null

    /** The validated network's arrival, kept as state so a pause that begins after it still sees it. */
    private val networkWake = NetworkWake()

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
            val thread = Thread(guardedMailOp(threw("native run")) {
                val run = holder[0]!!
                val seenAtStart = MailWatchVault.order.writeSeen()
                val ports = Ports(app, run)
                val end = try {
                    NativeMailRun(ports).watch().name.lowercase()
                } catch (t: Throwable) {
                    // Every run ends through here, whatever it threw: the service is told and leaves.
                    Log.e(TAG, "native run ${run.id} failed unexpectedly: ${t.javaClass.simpleName}")
                    NATIVE_END_CRASHED
                }
                Log.i(TAG, "native run ${run.id} ended: $end") // log-safe: an enum constant's name or a fixed word
                if (nativeEndSuspendsCopy(end)) {
                    // Not retried at every return on screen with the same copy: the next arm clears it.
                    val account = run.account ?: MailWatchVault.armed(app)?.userId
                    if (account != null) MailWatchVault.suspendCopy(app, account, ports.seenAtOpen ?: seenAtStart)
                }
                lock.withLock { if (watchRun === run) watchRun = null }
                if (end != NativeRunEnd.STOPPED.name.lowercase()) ended.onEnded(run.id, end)
            }, "canari-mail-native")
            val run = Run(nextRunId(app), thread)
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
     * The page claims the watch (the bridge's `claim`, on [MailWatchVault.ops]): the native run that
     * is there is stopped and JOINED, and no native run starts until [pageReleased]. Once it ran, no
     * native run that was there writes the cursor or posts any more, and [reply] said `handed` - or,
     * when it threw, `claim-failed` with the hold let go ([claimMailOp]).
     */
    fun claimForPage(context: Context, id: String, reply: (String, String) -> Unit): Runnable =
        claimMailOp(id, { pageHolds = it }, { stopAndJoin(context, "the page claims the watch") }, reply, threw("claim"))

    /**
     * Stops every native run there NOW and waits for them (a stopped run releases its wait set with
     * short timeouts, so this ends in seconds). Never on the main thread.
     */
    fun stopAndJoin(context: Context, why: String) {
        val watch = lock.withLock { watchRun }
        watch?.stop(forget = false)
        watch?.thread?.let {
            Log.i(TAG, "stopping native run ${watch.id} ($why)")
            it.join()
        }
        unregisterNetwork(context.applicationContext)
    }

    /** Stops the run there NOW (captured at the call), without blocking the caller. */
    fun stopAsync(context: Context, why: String) {
        val run = lock.withLock { watchRun } ?: return
        run.stop(forget = false)
        Thread(guardedMailOp(threw("stop")) {
            run.thread?.join()
            Log.i(TAG, "native run ${run.id} stopped ($why)")
            unregisterNetwork(context.applicationContext)
        }, "canari-mail-native-stop").start()
    }

    /** Whether the page holds the watch for its own on-screen run (read on [MailWatchVault.ops]). */
    val pageHolding: Boolean get() = pageHolds

    /** The page stopped watching, or is gone (on [MailWatchVault.ops]): a native run may start again. */
    fun pageReleased() {
        if (pageHolds) Log.d(TAG, "the page no longer holds the watch")
        pageHolds = false
    }

    /**
     * FORGET - THE ONE ERASE-AND-STOP OP (B1, I4). Erases the sealed copy ([userId]'s, or every copy
     * when `null`: the server turned the mail off, or a sign-out that does not know the account),
     * stops and joins the native run it concerns (that account's, or one whose copy is gone - never
     * another account's), without releasing its wait set, then tells the service
     * ([MailWatchCommand.Forgotten]: a NATIVE watch leaves). Its order against the arms is fixed on
     * ARRIVAL: an arm sent before it seals nothing, one sent after it seals. Called by the bridge's
     * `forget` (every forget path of the page). [alsoCursor] (the switch off, D8, the account's wipe): the
     * account's cursor goes too, AFTER the runs are joined, so no run writes it back (review of #4213,
     * P3-2) - on Android this op is the ONLY deleter of the copy and the cursor. Returns at once; the
     * work runs on [MailWatchVault.ops].
     */
    fun forget(context: Context, userId: String? = null, alsoCursor: Boolean = false) {
        val app = context.applicationContext
        MailWatchVault.order.forgetSent()
        MailWatchVault.ops.execute(forgetMailOp({ forgetNow(app, userId, alsoCursor) }, { tellForgotten(app) }, threw("forget")))
    }

    /** [forget]'s body, on [MailWatchVault.ops]. */
    private fun forgetNow(app: Context, userId: String?, alsoCursor: Boolean) {
        val erased = MailWatchVault.erase(app, userId, alsoCursor = false, seen = null) ?: 0
        val watch = lock.withLock { watchRun }
        fun concerned(run: Run): Boolean {
            val account = run.account
            return userId == null || account == null || account == userId || !MailWatchVault.stillArmed(app, account)
        }
        val stopWatch = watch?.takeIf(::concerned)
        stopWatch?.stop(forget = true)
        stopWatch?.thread?.join()
        // Every run that could write this account's cursor is joined: it goes now, for good - and
        // the shown list with it, its notices cancelled (no watch will take them down any more).
        if (alsoCursor && userId != null) {
            MailWatchVault.eraseCursor(app, userId)
            MailShownNotices.erase(app, userId)
        }
        // The senders-who-are-members map goes with the cursor, and with EVERY account's when the
        // forget does not know the leaving one: a sealed list of someone's correspondents outlives
        // neither their sign-out nor their account.
        // A null account was already erased with the copies at the top ([MailWatchVault.erase] takes the
        // map for it): once is enough, so only a known account's is erased here.
        if (userId != null && facesEraseWanted(alsoCursor, userId)) MailWatchVault.eraseFaces(app, userId)
        if (watch != null && stopWatch == null) {
            Log.i(TAG, "forget: the native run watches another account - left running")
            return
        }
        val stopped = stopWatch != null
        if (erased == 0 && !stopped) {
            // The mail-off forget of every launch, with nothing armed: no news (re-review P2).
            Log.d(TAG, "forget: nothing sealed and no native run - nothing to do")
            return
        }
        unregisterNetwork(app)
        if (forgetTellsService(erased, stopped, MailWatchService.running)) tellForgotten(app)
        Log.i(TAG, "forgotten: $erased copy file(s) erased, native run stopped: $stopped") // log-safe: a count and a boolean
    }

    /** Tells the service the copy is forgotten: a NATIVE watch leaves the foreground. */
    private fun tellForgotten(app: Context) {
        try {
            app.startService(MailWatchService.intentFor(app, MailWatchCommand.Forgotten))
        } catch (e: IllegalStateException) {
            // A process with no foreground may not start a service; then none holds a watch either.
            Log.i(TAG, "forget: the service was not told (${e.javaClass.simpleName}) - none runs")
        }
    }

    /** The platform side of one [Run]. */
    private class Ports(private val context: Context, private val run: Run) : NativeMailPorts {
        /** The copy's writes seen at the last open: the run's own erase never removes a newer copy. */
        var seenAtOpen: Long? = null
            private set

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
            if (reason == NativeEraseReason.MAIL_OFF) {
                // The page's mail-off forget, from here: EVERY copy (`forget(null)`), no cursor - and not
                // through [forget], which would join this very run.
                MailWatchVault.erase(context, null, alsoCursor = false, seen = seenAtOpen)
                return
            }
            val account = run.account ?: return
            MailWatchVault.erase(context, account, alsoCursor = reason == NativeEraseReason.ACCOUNT_CLOSED, seen = seenAtOpen)
        }

        /**
         * One GET of the estate's `/api/version` (the `baseUrl` of the push context, the estate every
         * background call of this app talks to), published on the run like a SOAP call so a stop cuts
         * it. No redirect followed, no cache.
         */
        override fun mailMode(): NativeMailMode {
            checkStopped()
            val base = MlsContextLoader.loadBaseUrl(context) ?: return NativeMailMode.NO_ESTATE
            val url = try {
                URL("${base.trimEnd('/')}$NATIVE_VERSION_PATH")
            } catch (e: java.net.MalformedURLException) {
                // Not a transport failure: no retry can make this address valid. Said once, at error.
                Log.e(TAG, "ERROR: the push context's baseUrl is not a URL (${e.javaClass.simpleName}) - no estate to ask")
                return NativeMailMode.NO_ESTATE
            }
            val conn = url.openConnection() as HttpURLConnection
            publishConnection(conn)
            try {
                conn.instanceFollowRedirects = false
                conn.requestMethod = "GET"
                conn.connectTimeout = CONNECT_TIMEOUT_MS
                conn.readTimeout = VERSION_READ_TIMEOUT_MS
                conn.useCaches = false
                conn.setRequestProperty("Accept", "application/json")
                val status = conn.responseCode
                // A status is an answer, but not to this question: a 503 says nothing of the switch.
                if (status !in 200..299) throw NativeMailUnreadable("version HTTP $status")
                val text = conn.inputStream.use { String(it.readBytes(), Charsets.UTF_8) }
                return nativeMailModeOf(text)
            } catch (e: IOException) {
                if (run.stopping) throw NativeStopped()
                throw e
            } finally {
                unpublishConnection(conn)
                conn.disconnect()
            }
        }

        /** Publishes [conn] on the run UNDER its lock, after re-reading the stop flag there. */
        private fun publishConnection(conn: HttpURLConnection) = run.lock.withLock {
            if (run.stopping) throw NativeStopped()
            run.connection = conn
        }

        private fun unpublishConnection(conn: HttpURLConnection) = run.lock.withLock {
            if (run.connection === conn) run.connection = null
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

        override fun notify(fresh: List<NativeInboxItem>) = postNotices(context, run.account, fresh)

        override fun shownNotices(): List<Long> = run.account?.let { MailShownNotices.shown(context, it) }.orEmpty()

        override fun clearNotices(gone: List<Long>): MailGroupSummary {
            val account = run.account ?: return MailGroupSummary.KEEP
            return MailShownNotices.clear(context, account, gone)
        }

        override fun attemptStarting() = networkWake.attemptStarting()

        override fun pause(ms: Long): Unit = run.lock.withLock {
            checkStopped()
            // The network may have come back between the failure and this pause: the flag says so.
            if (!networkWake.takePending()) {
                run.wake.await(ms, TimeUnit.MILLISECONDS)
                checkStopped()
                if (networkWake.takePending()) Log.i(TAG, "a validated network arrived - the pause ends, retry now")
            } else {
                Log.i(TAG, "a validated network arrived before the pause - retry now")
            }
        }

        override fun checkStopped() {
            if (run.stopping) throw NativeStopped()
        }

        override fun log(line: String) {
            Log.i(TAG, line) // log-safe: the run's lines name codes, counts, item ids and class names - never content
        }

        override fun debug(line: String) {
            Log.d(TAG, line) // log-safe: the same lines as `log`, when nothing changed
        }

        override fun error(line: String) {
            Log.e(TAG, "ERROR: $line") // log-safe: the same lines as `log`, when they accuse
        }

        /**
         * One POST. With [publish], the connection is published on the run UNDER its lock, after
         * re-reading the stop flag there: a stop either sees it (and cuts it) or is seen here.
         * [timeoutMs] replaces both timeouts (the release after a stop).
         */
        private fun post(envelope: JSONObject, publish: Boolean, timeoutMs: Int?): JSONObject {
            val conn = URL(NATIVE_MAIL_SOAP_URL).openConnection() as HttpsURLConnection
            if (publish) publishConnection(conn)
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
                if (publish) unpublishConnection(conn)
                conn.disconnect()
            }
        }
    }

    /**
     * The page's `postMailNotices`, with the app's own words. The single notices go through
     * [MailShownNotices.post], which lists each for [userId] so it is taken down once its mail is read.
     */
    private fun postNotices(context: Context, userId: String?, fresh: List<NativeInboxItem>) {
        if (!nativeNoticesPosted(MainActivity.isInForeground, MailWatchBridge.mailTabShown)) {
            // The page's rule: the reader looks at the Mail tab, the mail is seen landing.
            Log.i(TAG, "${fresh.size} new mail(s) - the Mail tab is on screen, nothing posted")
            return
        }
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
            ).fold(
                onSuccess = { summary ->
                    // Followed as ONE group on the shown list, so it goes once none of its mails is unread.
                    if (userId == null) {
                        Log.e(TAG, "ERROR: a flood notice with no account - posted untracked")
                        MailShownNotices.postUntrackedFlood(context, summary)
                    } else {
                        MailShownNotices.postFlood(context, userId, fresh.mapNotNull { nativeItemNumber(it.id) }, summary)
                    }
                },
                onFailure = { refused(it) },
            )
            return
        }
        Log.i(TAG, "${fresh.size} new mail notification(s) to post")
        // The senders who are Canari members, from the sealed map the page wrote - ONE read for the
        // batch, never a request (a face is not worth a network call with no page alive).
        val faces = if (userId == null) emptyMap() else MailFaces.memberIdsOf(context, userId, faceAddressesOf(fresh))
        val notices = mutableListOf<MailNotice>()
        for (item in fresh) {
            val notice = nativeNoticeOf(item, texts, faceMemberOf(item.senderAddress, faces)) ?: continue
            notice.fold(onSuccess = { notices += it }, onFailure = { refused(it) })
        }
        if (userId == null) {
            // Never after a sign-in (the run's account is set there): said, and posted untracked.
            Log.e(TAG, "ERROR: ${notices.size} notice(s) with no account - posted untracked")
            for (notice in notices) MailWatchBridge.post(context, notice)
            return
        }
        MailShownNotices.post(context, userId, notices)
    }

    private fun refused(error: Throwable) {
        val why = (error as? MailNoticeError)?.refusal?.name ?: error.javaClass.simpleName
        Log.e(TAG, "notice refused: $why") // log-safe: an enum constant or a class name, never the notice's text
    }

    /** Ends the persistent run's backoff when a VALIDATED network comes back ([NetworkWake]). */
    private fun registerNetwork(context: Context) {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        lock.withLock {
            if (networkCallback != null) return
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
                    onNetworkState(network, caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
                }

                override fun onLost(network: Network) {
                    networkWake.onLost(network)
                }
            }
            try {
                val active = cm.activeNetwork
                networkWake.seed(active, active != null &&
                    cm.getNetworkCapabilities(active)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true)
                cm.registerDefaultNetworkCallback(cb)
                networkCallback = cb
            } catch (e: Exception) {
                Log.e(TAG, "network callback not registered: ${e.javaClass.simpleName}")
            }
        }
    }

    /**
     * The default network's validated state changed: records it, and wakes the pause when a validated
     * network ARRIVED (the flag, not the signal, is what a pause that has not started yet will read).
     */
    private fun onNetworkState(network: Network, validated: Boolean) {
        guardedMailOp(threw("network wake")) {
            if (!networkWake.onState(network, validated)) return@guardedMailOp
            Log.i(TAG, "a validated network arrived")
            val run = lock.withLock { watchRun } ?: return@guardedMailOp
            run.lock.withLock { run.wake.signalAll() }
        }.run()
    }

    private fun unregisterNetwork(context: Context) {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return
        val cb = lock.withLock {
            if (watchRun != null) return
            networkWake.reset()
            networkCallback.also { networkCallback = null }
        } ?: return
        try {
            cm.unregisterNetworkCallback(cb)
        } catch (e: Exception) {
            Log.i(TAG, "network callback not unregistered: ${e.javaClass.simpleName}")
        }
    }
}
