package fr.emse.canari.mail

import org.json.JSONObject
import java.io.IOException

/**
 * THE NATIVE WATCHER'S RUN, WITH NOTHING FROM ANDROID IN IT (lot 4b,
 * docs/wiki/mail-client-transport.md#as-built---lot-4b-the-native-android-watcher).
 *
 * The whole loop of the page's `mailWatcher.ts`, over [NativeMailPorts]: what talks to the server,
 * opens the sealed copy, reads and writes the cursor, posts the notices and pauses is the Android
 * adapter's (`NativeMailWatcher.kt`); WHEN each happens, and what every answer means, is here - so
 * `NativeMailRunTest` drives the real loop on a JVM against a fake server: an erased copy ends a run
 * after the next wait, a refused or closed account erases, a lapsed session is re-signed-in only after
 * a normal wait, a page that does not advance ends the delta.
 */

/** Why a run ended. Every value but [STOPPED] is the run ending BY ITSELF (the service leaves). */
enum class NativeRunEnd {
    /** Stopped from outside: a page claim, a stop, a forget. */
    STOPPED,

    /** Nothing sealed when it started (the switch off, "remember" unticked). */
    NOTHING_SEALED,

    /** A forget path erased the sealed copy while it ran. */
    DISARMED,

    /** The server refused the sealed password: the copy is erased. */
    REFUSED,

    /** The school closed the account (`account.NO_SUCH_ACCOUNT` at sign-in, D8): copy and cursor erased. */
    ACCOUNT_CLOSED,

    /** The account is inactive (`account.ACCOUNT_INACTIVE`): nothing erased, the run ends. */
    UNAVAILABLE,

    /** The estate's `mail_mode` answered OFF before a sign-in: every sealed copy erased, no sign-in. */
    MAIL_OFF,

    /** This device names no estate to ask the switch of (no push context): nothing erased, no sign-in. */
    NO_ESTATE,
}

/**
 * What the estate's `GET /api/version` says of the mail (`mail.mode`, D12), asked before EVERY sign-in
 * to Partage - the switch is the server's, and a native run that signs in without its answer is the
 * leftover of the re-review of #4213 (P3-3): a phone rebooted after the mail was turned off, its app
 * never opened, resumed the watch from the sealed copy and signed in anyway.
 */
enum class NativeMailMode {
    ON,

    /** `off`, or an absent or unknown value (the contract: a client reads those as `off`). */
    OFF,

    /** The device names no estate (no `baseUrl` in its push context): nobody to ask. */
    NO_ESTATE,
}

/** Why the run erases its sealed copy itself. */
enum class NativeEraseReason {
    /** The password is refused: the copy alone goes (the page will ask for it). */
    REFUSED,

    /** The account is gone (D8): the copy AND the cursor go. */
    ACCOUNT_CLOSED,

    /** The estate turned the mail off: EVERY copy goes, as the page's mail-off forget (no cursor). */
    MAIL_OFF,
}

/** The run was stopped from outside: thrown by [NativeMailPorts] at its next step. */
class NativeStopped : Exception()

/** What the run needs from the platform. Each call may throw [NativeStopped] once a stop is asked. */
interface NativeMailPorts {
    /** One SOAP call; the ENVELOPE answered (a fault included). [IOException] on a transport failure. */
    fun call(body: JSONObject, token: String?): JSONObject

    /**
     * The same, on a fresh SHORT-timeout connection that a stop does not refuse: the wait set's
     * release only - a stop waits for it, so it must end in seconds, never in a wait's minutes.
     */
    fun callAfterStop(body: JSONObject, token: String): JSONObject

    /** Whether a stopped run releases its wait set: not on a forget (the copy is gone, leave at once). */
    fun releaseAllowed(): Boolean

    /** A MONOTONIC clock in ms: only to bound the rate of waits the server answers empty at once. */
    fun elapsedMs(): Long

    /**
     * The estate's mail switch, asked NOW - before every sign-in. [NativeMailMode.NO_ESTATE] when the
     * device names no estate. Throws [IOException] on a transport failure and [NativeMailUnreadable] on
     * an answer that is not the version document (a status other than 2xx included): both go on the
     * run's ladder, and neither is ever read as "on".
     */
    fun mailMode(): NativeMailMode

    /** Opens the sealed copy NOW (at each sign-in: the password is never held for the run), or `null`. */
    fun openVault(): NativeVaultRecord?

    /** Whether the sealed copy is still there: every forget path erases it. */
    fun stillArmed(): Boolean

    fun eraseVault(reason: NativeEraseReason)

    fun readCursor(): String?

    fun writeCursor(text: String): Boolean

    /**
     * Posts the notices of [fresh] - each id written to the shown list BEFORE its notice is posted, so a
     * process killed between the two leaves an id with no notice (its cancel later is a no-op), never
     * a notice nobody will take down.
     */
    fun notify(fresh: List<NativeInboxItem>)

    /** The ids of the mail notices the watch shows (the durable list beside the cursor). */
    fun shownNotices(): List<Long>

    /**
     * Cancels the notices of [gone], removes them from the list, and cancels the group summary when
     * the list is then empty - in one step against the dismiss and tap events. Returns what the
     * summary did.
     */
    fun clearNotices(gone: List<Long>): MailGroupSummary

    /**
     * The ladder's pause: ends at [ms], when a VALIDATED network arrived since the last
     * [attemptStarting] (at once, even if it arrived before the pause began), or by throwing on a stop.
     */
    fun pause(ms: Long)

    /** An attempt (a sign-in, a wait) is about to run: a network arrival before it is served by it. */
    fun attemptStarting() {}

    /** Throws [NativeStopped] when a stop was asked. */
    fun checkStopped()

    fun log(line: String)

    /** A line that reports nothing changed (the NOISE rule): debug level. */
    fun debug(line: String)

    /** A line that ACCUSES (a state the design says should not exist): error level. */
    fun error(line: String)
}

/** A fault, classified at the throw. */
private class NativeFault(val kind: NativeMailFault, val code: String) : Exception("fault $code")

/** The copy was erased while the run read. */
private class NativeDisarmed : Exception()

/** The run ends by itself with [end]. */
private class NativeEnds(val end: NativeRunEnd) : Exception()

/**
 * A wait the server answers EMPTY sooner than this did not block: counted as a failure on the
 * ladder, so a server answering at once cannot drive a tight loop. A RATE bound only - a change is
 * never decided by it (a wait that reports a change is read whatever its duration).
 */
const val NATIVE_FAST_EMPTY_WAIT_MS = 30_000L

/** One native run (the persistent watch) over [ports]. */
class NativeMailRun(private val ports: NativeMailPorts) {
    private var token: String? = null
    private var account: String? = null

    /** A wait completed normally since the last sign-in: only then is a lapsed session re-signed-in at once. */
    private var waitedSinceSignIn = false

    /** The persistent watch: until stopped, or until it ends by itself. */
    fun watch(): NativeRunEnd {
        var failures = 0
        var healthy = false
        var waitSet: String? = null
        try {
            while (true) {
                ports.checkStopped()
                ports.attemptStarting()
                try {
                    signIn()
                    val created = waitSetOf(call(nativeCreateWaitSetRequest(account!!)))
                    waitSet = created.id
                    // Once at the start of a run: a mail read while no run watched takes its notice down now.
                    recheckShown()
                    readAndNotify()
                    var seq = created.seq
                    while (true) {
                        val asked = ports.elapsedMs()
                        ports.attemptStarting()
                        val answer = waitAnswerOf(call(nativeWaitSetRequest(created.id, seq)))
                        // After EVERY wait: a copy erased while the run waited ends it now, with no
                        // other word to the server - not at the next change.
                        ensureArmed()
                        if (answer.canceled) throw NativeFault(NativeMailFault.WAIT_LOST, "canceled")
                        if (!answer.changed && ports.elapsedMs() - asked < NATIVE_FAST_EMPTY_WAIT_MS) {
                            failures++
                            ports.log("a wait was answered empty without blocking - retry $failures")
                            seq = answer.seq
                            ports.pause(nativeRetryDelayMs(failures))
                            continue
                        }
                        healthy = true
                        waitedSinceSignIn = true
                        failures = 0
                        seq = answer.seq
                        if (answer.changed) {
                            ports.log("the mailbox changed - reading the delta")
                            // Any change wakes the wait, a mail read elsewhere included (measured on
                            // Partage, 2026-11-28): the notices shown are rechecked at every one.
                            recheckShown()
                            readAndNotify()
                        }
                    }
                } catch (f: NativeFault) {
                    when (f.kind) {
                        NativeMailFault.SESSION_EXPIRED -> {
                            token = null
                            if (waitedSinceSignIn) {
                                ports.log("the session lapsed (${f.code}) - signing in again")
                            } else {
                                // A session refused again before any wait completed is a FAILURE: signing
                                // in in a loop is how an account gets locked.
                                failures++
                                ports.log("the session lapsed again before any wait (${f.code}) - retry $failures")
                                ports.pause(nativeRetryDelayMs(failures))
                            }
                        }
                        NativeMailFault.WAIT_LOST -> {
                            waitSet = null
                            if (healthy) {
                                ports.log("the wait set lapsed after a normal wait - created again")
                                healthy = false
                            } else {
                                failures++
                                ports.log("the wait set was lost before any wait blocked (${f.code}) - retry $failures")
                                ports.pause(nativeRetryDelayMs(failures))
                            }
                        }
                        else -> {
                            failures++
                            ports.log("fault ${f.code} - retry $failures")
                            ports.pause(nativeRetryDelayMs(failures))
                        }
                    }
                } catch (e: IOException) {
                    ports.checkStopped()
                    // The connection the wait set was created on is gone: the next turn creates
                    // another, and a stop does not try to release this one.
                    waitSet = null
                    failures++
                    healthy = false
                    ports.log("transport failure (${e.javaClass.simpleName}) - retry $failures")
                    ports.pause(nativeRetryDelayMs(failures))
                } catch (e: NativeMailUnreadable) {
                    failures++
                    ports.log("${e.message} - retry $failures")
                    ports.pause(nativeRetryDelayMs(failures))
                }
            }
        } catch (_: NativeStopped) {
            release(waitSet)
            return NativeRunEnd.STOPPED
        } catch (_: NativeDisarmed) {
            ports.log("the sealed copy was erased - the run ends")
            return NativeRunEnd.DISARMED
        } catch (e: NativeEnds) {
            return e.end
        }
    }

    /** Signs in when no token is held: the copy is opened NOW, and an account fault at sign-in decides. */
    private fun signIn() {
        if (token != null) return
        val record = ports.openVault() ?: throw NativeEnds(if (account == null) NativeRunEnd.NOTHING_SEALED else NativeRunEnd.DISARMED)
        // THE SWITCH IS ASKED BEFORE EVERY SIGN-IN, never remembered: the copy was sealed while the
        // mail was on, and the estate may have turned it off since - with no page to say so (a reboot,
        // the process restarted, a session lapsed in a watch nobody opened). Its answer decides.
        when (ports.mailMode()) {
            NativeMailMode.OFF -> {
                ports.log("the estate's mail switch is off - every sealed copy is erased, no sign-in")
                ports.eraseVault(NativeEraseReason.MAIL_OFF)
                throw NativeEnds(NativeRunEnd.MAIL_OFF)
            }
            NativeMailMode.NO_ESTATE -> {
                ports.error("a sealed copy with no estate to ask the mail switch of - no sign-in, nothing erased")
                throw NativeEnds(NativeRunEnd.NO_ESTATE)
            }
            NativeMailMode.ON -> ports.debug("the estate's mail switch is on")
        }
        ports.log("signing in from the sealed copy")
        val envelope = ports.call(nativeAuthRequest(record.account, record.password), null)
        val code = faultCodeOf(envelope)
        if (code != null) {
            when (val kind = nativeFaultOf(code, NativeFaultOrigin.AUTH)) {
                NativeMailFault.BAD_CREDENTIALS -> {
                    ports.log("the server refuses the sealed password ($code) - erased")
                    ports.eraseVault(NativeEraseReason.REFUSED)
                    throw NativeEnds(NativeRunEnd.REFUSED)
                }
                NativeMailFault.ACCOUNT_CLOSED -> {
                    ports.log("the account is closed ($code) - the copy and the cursor are erased")
                    ports.eraseVault(NativeEraseReason.ACCOUNT_CLOSED)
                    throw NativeEnds(NativeRunEnd.ACCOUNT_CLOSED)
                }
                NativeMailFault.UNAVAILABLE -> {
                    ports.log("the account is unavailable ($code) - the run ends, nothing erased")
                    throw NativeEnds(NativeRunEnd.UNAVAILABLE)
                }
                else -> throw NativeFault(kind, code)
            }
        }
        token = authTokenOf(envelope)
        account = record.account
        waitedSinceSignIn = false
    }

    /** One call with the session token; a fault becomes a typed [NativeFault]. */
    private fun call(body: JSONObject): JSONObject {
        val envelope = ports.call(body, token)
        val code = faultCodeOf(envelope)
        if (code != null) throw NativeFault(nativeFaultOf(code, NativeFaultOrigin.CALL), code)
        return envelope
    }

    private fun ensureArmed() {
        ports.checkStopped()
        if (!ports.stillArmed()) throw NativeDisarmed()
    }

    /** The page's `readNewInboxMail` + `postMailNotices`, on the shared cursor. */
    private fun readAndNotify() {
        val mailbox = account!!
        val cursor = nativeCursorOf(ports.readCursor(), mailbox)
        if (cursor == null) {
            val top = nativeBaselineOf(inboxPageOf(call(nativeInboxPageRequest(null))))
            ensureArmed()
            val written = ports.writeCursor(nativeCursorText(NativeCursor(nativeAddress(mailbox), top)))
            ports.log("baseline taken at item $top (written: $written) - nothing notified")
            return
        }
        val above = mutableListOf<NativeInboxItem>()
        var after: String? = null
        val seen = mutableSetOf<String>()
        while (true) {
            val step = nativeDeltaStep(inboxPageOf(call(nativeInboxPageRequest(after))), cursor)
            above += step.above
            val next = step.nextAfter ?: break
            if (!seen.add(next)) {
                // A page cursor met before in this read would be asked for forever (a repeat, or a
                // cycle): the read stops here, and says so.
                ports.error("an inbox page did not advance - the read stops there")
                break
            }
            after = next
        }
        val highest = nativeNextHighest(cursor, above)
        ensureArmed()
        if (highest != cursor.highest && !ports.writeCursor(nativeCursorText(cursor.copy(highest = highest)))) {
            ports.error("the cursor was not written - nothing notified, the next read retries")
            return
        }
        val unread = above.filter { it.unread }
        // A reaction is a nod, not a mail to open (principle 3): no notice. The cursor moved past it already.
        val reactionCount = unread.count { nativeIsReactionFragment(it.fragment) }
        val fresh = unread.filterNot { nativeIsReactionFragment(it.fragment) }
        ports.log("delta: ${above.size} above the cursor, ${unread.size} unread ($reactionCount reaction(s) not notified), cursor ${cursor.highest} -> $highest")
        if (fresh.isEmpty()) return
        ensureArmed()
        ports.notify(fresh)
    }

    /**
     * THE RECHECK OF THE NOTICES SHOWN (2026-12-01): ONE search for exactly the listed ids; every one
     * that is no longer unread in the inbox (read, deleted, moved) has its notice cancelled and leaves
     * the list, and an empty list takes the group summary down. A transport failure or a lapsed
     * session goes up to the run's ladder as for any call. A fault of no other meaning, or an answer
     * that cannot prove which are read, cancels nothing and says so at error level: the watch itself
     * goes on, and the next wake-up asks again.
     */
    private fun recheckShown() {
        val shown = ports.shownNotices()
        if (shown.isEmpty()) {
            ports.debug("recheck: no notice shown - nothing asked")
            return
        }
        val check = try {
            mailShownCheckOf(shown, inboxPageOf(call(mailShownCheckRequest(shown))))
        } catch (f: NativeFault) {
            if (f.kind != NativeMailFault.OTHER) throw f
            ports.error("recheck of ${shown.size} shown notice(s) refused (${f.code}) - nothing cancelled")
            return
        } catch (e: NativeMailUnreadable) {
            ports.error("recheck of ${shown.size} shown notice(s) unreadable (${e.message}) - nothing cancelled")
            return
        }
        if (check == null) {
            ports.error("recheck of ${shown.size} shown notice(s) answered a partial page - nothing cancelled")
            return
        }
        if (check.cancel.isEmpty()) {
            ports.debug("recheck: checked ${shown.size}, all still unread in the inbox - nothing cancelled")
            return
        }
        val summary = ports.clearNotices(check.cancel)
        ports.log(recheckCancelledLine(shown.size, check.cancel, summary))
    }

    /** Releases the wait set best effort after a stop (short timeouts), never after a forget. */
    private fun release(waitSet: String?) {
        val t = token ?: return
        if (waitSet == null) return
        if (!ports.releaseAllowed()) {
            ports.log("forgotten - the wait set is left to lapse by itself")
            return
        }
        try {
            ports.callAfterStop(nativeDestroyWaitSetRequest(waitSet), t)
            ports.log("wait set released")
        } catch (e: Exception) {
            ports.log("the wait set was not released (${e.javaClass.simpleName}) - it lapses by itself")
        }
    }
}

/**
 * The line a recheck that cancelled notices logs. It names WHICH summary it speaks of: the group
 * summary (`canari_mail_group`, the stack's header) is not the flood notice (`canari_mail_summary`,
 * the one-notice stand-in for a flood), and a reader seeing "summary cancelled" while the flood notice
 * stayed on screen (owner's reading, 2026-12-06) took the line for a lie. [summary] CANCEL means the
 * list is now empty: the group summary went, and so did the flood notice when one stood.
 */
fun recheckCancelledLine(checked: Int, cancelled: List<Long>, summary: MailGroupSummary): String {
    val ids = cancelled.joinToString(",")
    val stillUnread = checked - cancelled.size
    val tail = if (summary == MailGroupSummary.CANCEL) {
        "none of the shown mails is unread in the inbox: group summary cancelled, flood notice cancelled if one stood"
    } else {
        "group summary kept, flood notice kept if one stands ($stillUnread of $checked still unread)"
    }
    return "recheck: checked $checked, cancelled ${cancelled.size} ($ids) read, deleted or moved - $tail"
}
