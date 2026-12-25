package fr.emse.canari.mail

/**
 * THE MAIL WATCH SERVICE'S DECISIONS, WITH NOTHING FROM ANDROID IN THEM (lot 4,
 * docs/wiki/mail-client-transport.md#as-built---lot-4).
 *
 * ON ANDROID A BACKGROUNDED PAGE NEVER WATCHES (1.8.4-alpha.6, measured on the Mi 9T): a paused
 * WebView defers the page's large IPC answers, so a page watch that went to the background hung on its
 * delta until the app came back. So whenever a sealed copy is armed the NATIVE watcher of lot 4b owns
 * the watch, page or no page ([MailWatchMode.NATIVE], `NativeMailWatch.kt`), and
 * [fr.emse.canari.MailWatchService] holds the foreground for it (the persistent connection of D11);
 * the page watches by itself only on screen, and only with nothing armed, holding no service. Every
 * command reaching the service goes through [decideMailWatch], and every notice the page hands the
 * native builder through [mailNoticeOf] - pure, so `android-tests` runs both on a JVM (`MailWatchTest`).
 *
 * Compiled by the JVM test project too, so nothing here may import Android (see `PushRecoveryLadder`).
 */

/**
 * The persistent notification while the service holds the foreground: a TITLE ONLY, from the native
 * resources (owner, 2026-11-30: no explanatory line). The title names the running service, which is
 * all a foreground-service notification owes the reader.
 */
data class MailWatchSpec(val title: String)

/** Who watches while the service holds the foreground (lot 4b). */
enum class MailWatchMode {
    /** Nothing held. */
    OFF,

    /** The native watcher runs from the sealed copy ([NativeVaultRecord]), with or without a page. */
    NATIVE,
}

/** What reaches the service. */
sealed interface MailWatchCommand {
    /**
     * The page let the watch go - the activity destroyed, a new document replaced it, the task swiped
     * away from Recents (it arrives as `onTaskRemoved`, which logs which), or the page handed an armed
     * watch over (`native`) - while the service already held the foreground.
     */
    data object PageGone : MailWatchCommand

    /**
     * A reason to watch natively with nothing held: the phone booted, the app was updated, the system
     * restarted the service after killing the process, or the page handed an armed watch over
     * (`native`). [spec] is the native resources' text.
     */
    data class Resume(val spec: MailWatchSpec) : MailWatchCommand

    /**
     * The app came back on screen while the native watch is held: the persistent notification is
     * drawn again from the resources in the app's language (an in-app language change, N1).
     */
    data class Redraw(val spec: MailWatchSpec) : MailWatchCommand

    /**
     * The native run [run] ended by itself (the password refused, the account closed, the sealed copy
     * erased). [run] is the id [fr.emse.canari.NativeMailWatcher.start] gave it: the end of an EARLIER
     * run, delivered after a new one started, ends nothing.
     */
    data class NativeEnded(val reason: String, val run: Long) : MailWatchCommand

    /** The sealed copy was forgotten and every native run joined (`NativeMailWatcher.forget`). */
    data object Forgotten : MailWatchCommand
}

/** What the service does about a command. */
sealed interface MailWatchEffect {
    /** Nothing held: the foreground is entered and the native watcher starts. */
    data class EnterForeground(val spec: MailWatchSpec) : MailWatchEffect

    /** The native watch is held: its persistent notification is drawn again with [spec]. */
    data class Refresh(val spec: MailWatchSpec) : MailWatchEffect

    /** In the foreground with no native run left and a sealed copy there: the native watcher starts. */
    data object HandToNative : MailWatchEffect

    /**
     * A command that presupposes a held watch (`PageGone`, `Redraw`) reached a process that never
     * started a native run, with a copy sealed: the process that held the watch is GONE (a swipe from
     * Recents kills it on MIUI, 1.9.0-alpha.4) and the system restarted the sticky service with that
     * pending command instead of its null intent. The watch is resumed as that null intent would have
     * resumed it: the foreground entered with the resume text, the native watcher started.
     */
    data object ResumeLost : MailWatchEffect

    data class Leave(val reason: String) : MailWatchEffect

    data class Ignore(val reason: String) : MailWatchEffect
}

/**
 * The one transition table. [armed] is whether a sealed copy exists (the user ticked "remember" AND
 * turned the switch on - the page arms it only then, and every forget path erases it). [suspended]
 * whether that copy is SUSPENDED ([nativeEndSuspendsCopy]: a run on it ended in a way a retry with the
 * same copy would only repeat) - no command resumes a suspended copy, only the page's next arm clears
 * it. [currentRun] is the id of the native run the service started last - `0` in a process that never
 * started one (run ids are persisted and start at 1, so they never repeat across processes), which is
 * how a command sent by a process that held the watch and died is told from one this process already
 * answered; [nativeAlive] whether a native run is
 * going (a page that claimed it for its on-screen watch leaves NATIVE with none until the forget
 * that came with that claim lands - or the next page-gone starts one again).
 *
 * - THE SEALED COPY DECIDES THE OWNER: armed, the native watcher watches; the page never does then.
 * - NOTHING BUT A FORGET OR ITS OWN END ENDS A NATIVE RUN - a page coming or going does not.
 * - A WATCH HELD BY A DEAD PROCESS IS RESUMED, whichever command the restart delivers first
 *   ([MailWatchEffect.ResumeLost]): the null intent (`Resume`) or a command still pending when the
 *   process died (`PageGone` from its `onTaskRemoved`, `Redraw`).
 */
fun decideMailWatch(
    mode: MailWatchMode,
    command: MailWatchCommand,
    armed: Boolean,
    suspended: Boolean,
    currentRun: Long,
    nativeAlive: Boolean = true,
): MailWatchEffect = when (command) {
    MailWatchCommand.PageGone -> {
        val what = "the page let the watch go"
        when (mode) {
            MailWatchMode.NATIVE -> when {
                nativeAlive -> MailWatchEffect.Ignore("$what - the native watcher runs without it")
                armed && !suspended -> MailWatchEffect.HandToNative
                armed -> MailWatchEffect.Leave("$what, no native run and the copy suspended")
                else -> MailWatchEffect.Leave("$what, no native run and nothing sealed")
            }
            MailWatchMode.OFF ->
                if (lostWithItsProcess(armed, suspended, currentRun)) MailWatchEffect.ResumeLost
                else MailWatchEffect.Ignore("$what with no watch held")
        }
    }
    is MailWatchCommand.Resume -> when {
        mode != MailWatchMode.OFF -> MailWatchEffect.Ignore("resume while already watching")
        !armed -> MailWatchEffect.Ignore("resume with nothing sealed")
        suspended -> MailWatchEffect.Ignore("resume of a suspended copy - the page's next arm clears it")
        else -> MailWatchEffect.EnterForeground(command.spec)
    }
    is MailWatchCommand.Redraw -> when {
        mode == MailWatchMode.NATIVE -> MailWatchEffect.Refresh(command.spec)
        lostWithItsProcess(armed, suspended, currentRun) -> MailWatchEffect.ResumeLost
        else -> MailWatchEffect.Ignore("redraw with no watch held")
    }
    is MailWatchCommand.NativeEnded -> when {
        mode != MailWatchMode.NATIVE -> MailWatchEffect.Ignore("a native end while not native (${command.reason})")
        command.run != currentRun -> MailWatchEffect.Ignore("the end of an earlier native run (${command.reason})")
        else -> MailWatchEffect.Leave(command.reason)
    }
    MailWatchCommand.Forgotten ->
        if (mode == MailWatchMode.NATIVE) MailWatchEffect.Leave("the sealed copy is forgotten")
        else MailWatchEffect.Ignore("forgotten with no native watch held")
}

/**
 * Whether a command presupposing a held watch, found in OFF, was sent by a process that held it and
 * died, with a watch to resume: a copy sealed and not suspended (a run that ended unavailable or
 * crashed writes the mark BEFORE its `NativeEnded`, so a swipe in that window must not resume it),
 * and no native run ever started in THIS process. Only a process holding the watch
 * sends `PageGone` (`stopForPageGone` sends nothing in OFF) or `Redraw`, so in a process that never
 * held it the command is the dead one's. A process that held the watch and left it (`currentRun` set)
 * answered for itself: its late command is ignored, never a resume loop.
 */
private fun lostWithItsProcess(armed: Boolean, suspended: Boolean, currentRun: Long): Boolean =
    armed && !suspended && currentRun == 0L

/**
 * A command's name for the log. Spelled out, never `javaClass.simpleName`: R8 renames these classes
 * in a release build, and the field log of 1.9.0-alpha.4 read `n in OFF (armed=true) -> t`.
 */
val MailWatchCommand.logName: String
    get() = when (this) {
        MailWatchCommand.PageGone -> "PageGone"
        is MailWatchCommand.Resume -> "Resume"
        is MailWatchCommand.Redraw -> "Redraw"
        is MailWatchCommand.NativeEnded -> "NativeEnded"
        MailWatchCommand.Forgotten -> "Forgotten"
    }

/** An effect's name for the log ([logName] of a command: R8-proof). */
val MailWatchEffect.logName: String
    get() = when (this) {
        is MailWatchEffect.EnterForeground -> "EnterForeground"
        is MailWatchEffect.Refresh -> "Refresh"
        MailWatchEffect.HandToNative -> "HandToNative"
        MailWatchEffect.ResumeLost -> "ResumeLost"
        is MailWatchEffect.Leave -> "Leave"
        is MailWatchEffect.Ignore -> "Ignore"
    }

/** What the page's hand-over (`native`) does, decided on the ops thread after the arm before it. */
enum class NativeHand {
    /** The arm before it sealed nothing: no watcher runs, said at error level. */
    NOTHING_SEALED,

    /** The service already holds the watch: told the page let go (`PageGone` restarts a stopped run). */
    TELL_SERVICE,

    /** Off screen: a foreground start would be refused. The next return on screen resumes it ([resumeOnScreen]). */
    DEFERRED_OFF_SCREEN,

    /** Nothing held, on screen: the native watch is resumed (`Resume`). */
    RESUME,
}

/** The hand-over's decision ([NativeHand]). Pure. */
fun decideHandToNative(mode: MailWatchMode, armed: Boolean, appOnScreen: Boolean): NativeHand = when {
    !armed -> NativeHand.NOTHING_SEALED
    mode != MailWatchMode.OFF -> NativeHand.TELL_SERVICE
    !appOnScreen -> NativeHand.DEFERRED_OFF_SCREEN
    else -> NativeHand.RESUME
}

/**
 * Whether a return on screen RESUMES the native watch (`MainActivity.onResume`): nothing held, a copy
 * sealed and not [suspended], and the page not holding the watch for its own on-screen run. The
 * durable state decides, never a page round trip: a hand-over refused off screen, or a relaunch whose
 * page cannot arm yet (the device key locked), is watched again from here. A copy that should not be
 * sealed is the page's to forget.
 *
 * [suspended]: a native run on THIS copy ended in a way the copy itself cannot change
 * ([nativeEndSuspendsCopy]: the account inactive, a crash). Resuming it at every return on screen
 * would flash the persistent notification, sign in to Partage and leave again - each time. It stays
 * suspended until the page arms again (a new document, or its facts moving), which clears the mark.
 */
fun resumeOnScreen(mode: MailWatchMode, armed: Boolean, pageHolds: Boolean, suspended: Boolean): Boolean =
    mode == MailWatchMode.OFF && armed && !pageHolds && !suspended

/** The word a native run that threw ends with (`NativeMailWatcher`): not a [NativeRunEnd]. */
const val NATIVE_END_CRASHED = "crashed"

/**
 * Whether a native run's [end] SUSPENDS the copy it ran on ([resumeOnScreen]): an end the copy keeps
 * (nothing erased) and that a retry with the same copy would only repeat - the account inactive at the
 * school, no estate to ask the mail switch of (the page's next sign-in writes one, then arms again),
 * or a crash. The ends that erase the copy (refused, closed) need no mark; a stop is no end.
 */
fun nativeEndSuspendsCopy(end: String): Boolean =
    end == NativeRunEnd.UNAVAILABLE.name.lowercase() || end == NativeRunEnd.NO_ESTATE.name.lowercase() || end == NATIVE_END_CRASHED

/**
 * Whether the held notification is drawn again at a return on screen: only when the app's language
 * changed since it was drawn ([drawn] `null`: never drawn by this process) - not at every resume.
 */
fun redrawWanted(mode: MailWatchMode, drawn: String?, current: String): Boolean =
    mode == MailWatchMode.NATIVE && drawn != current

/**
 * What the Mail tab flag becomes on a bridge op: only `view` changes it. A new document (`page`) does
 * NOT reset it - that document's Mail route may already have said `true` (a notice tap that cold-starts
 * onto the Mail tab). The WebView attached or detached resets it, outside this table.
 */
fun mailTabShownAfter(op: MailBridgeOp, current: Boolean, sent: Boolean): Boolean =
    if (op == MailBridgeOp.VIEW) sent else current

/**
 * Whether the native watcher posts the notices it found: not while the reader is looking at the Mail
 * tab ([appOnScreen] AND the page said its Mail tab is shown, the bridge's `view`) - the page's own
 * rule (`notifyUnlessOnScreen`): the mail is seen landing, and its cursor is written all the same.
 */
fun nativeNoticesPosted(appOnScreen: Boolean, mailTabShown: Boolean): Boolean = !(appOnScreen && mailTabShown)

/**
 * The tag every new-mail notification is posted under: its id is the message's, in its own space. A
 * NOTIFICATION TAG, not a channel id: it is not the superseded `canari_mail` channel and stays as is.
 */
const val MAIL_NOTIFICATION_TAG = "canari_mail"

/** The only links a mail notice may open: the Mail tab of this app. */
private const val MAIL_LINK_PREFIX = "fr.emse.canari://mail"

/** One new-mail notification, as the page described it and the builder posts it. */
data class MailNotice(
    /** The message's Zimbra item id: the notification id under [MAIL_NOTIFICATION_TAG]. */
    val itemId: Int,
    val title: String,
    val body: String,
    /** What the lock screen shows when the reader hides sensitive content (the OS setting). */
    val publicTitle: String,
    val link: String,
    /**
     * The Canari member who sent it, when the page or the sealed map ([fr.emse.canari.MailFaces]) KNOWS
     * the sender's address is one (D13): the notice's large icon is their mirrored face. `null` for
     * everyone else - an unknown sender draws no icon, and nothing is asked to find out.
     */
    val memberId: String? = null,
)

/** Why a notice the page handed over is refused (logged; nothing is posted). */
enum class MailNoticeRefusal { ITEM_ID, TEXT, LINK }

/**
 * The notice of the page's fields, or why it is refused. THE LINK IS AN ALLOWLIST: it becomes an
 * `ACTION_VIEW` intent to the app, so only `fr.emse.canari://mail` and `fr.emse.canari://mail/<id>`
 * pass - never another host or scheme, whatever the page sends.
 */
fun mailNoticeOf(
    itemId: Long,
    title: String,
    body: String,
    publicTitle: String,
    link: String,
    memberId: String? = null,
): Result<MailNotice> {
    if (itemId < 0 || itemId > Int.MAX_VALUE) return Result.failure(MailNoticeError(MailNoticeRefusal.ITEM_ID))
    if (title.isBlank() || publicTitle.isBlank()) return Result.failure(MailNoticeError(MailNoticeRefusal.TEXT))
    val linkOk = link == MAIL_LINK_PREFIX ||
        (link.startsWith("$MAIL_LINK_PREFIX/") && link.length > MAIL_LINK_PREFIX.length + 1 &&
            link.substring(MAIL_LINK_PREFIX.length + 1).none { it == '/' || it == '?' || it == '#' || it.isWhitespace() })
    if (!linkOk) return Result.failure(MailNoticeError(MailNoticeRefusal.LINK))
    // A member id that is not an allowed one is no face, never a refused notice: the mail still shows.
    return Result.success(MailNotice(itemId.toInt(), title, body, publicTitle, link, faceMemberIdOrNull(memberId)))
}

/** A refused notice, typed by its [refusal]. */
class MailNoticeError(val refusal: MailNoticeRefusal) : IllegalArgumentException("mail notice refused: $refusal")

/** The tag of the ONE notice standing for a flood of new mails (more than the page notifies singly). */
const val MAIL_SUMMARY_TAG = "canari_mail_summary"

/** The tag of the shade's group summary that bundles the single notices (Android draws it as a stack). */
const val MAIL_GROUP_SUMMARY_TAG = "canari_mail_group"

/**
 * The group summary's `when`: NONE (0). Android ranks a notification by its `when` when one is given,
 * else by the ranking time of the instance it updates (`NotificationRecord.calculateRankingTimeMs`).
 * The Builder's default `when` is the post time, so the summary re-posted with every mail took a new
 * ranking time each time and re-sorted the bundle under the reader's eyes - the "flicker" of two mails
 * 20 s apart (1.8.4-alpha.7, Mi 9T). With 0, every re-post is an identical in-place update.
 */
const val MAIL_GROUP_SUMMARY_WHEN: Long = 0L

/** The new-mail channel (heads-up, owner 2026-11-30). `canari_mail` was created DEFAULT and cannot be raised; `_v3` (2026-12-09) because `_v2` was created with NO sound (the system default) and carries the message trill by name. */
const val MAIL_CHANNEL_ID = "canari_mail_v3"

/** The channels [MAIL_CHANNEL_ID] replaces: read for the user's choice, then deleted. */
val SUPERSEDED_MAIL_CHANNEL_IDS: List<String> = listOf("canari_mail_v2", "canari_mail")

/** `NotificationManager.IMPORTANCE_*`, spelled here because this file may not import Android. */
const val MAIL_IMPORTANCE_DEFAULT = 3
const val MAIL_IMPORTANCE_HIGH = 4

/**
 * What the reader left on a superseded mail channel. [userSetImportance] is
 * `NotificationChannel.hasUserSetImportance()` (Android 10+), `null` where the platform cannot say
 * (Android 9).
 */
data class OldMailChannel(val importance: Int, val userSetImportance: Boolean?)

/**
 * The importance [MAIL_CHANNEL_ID] is created with. A new mail pops up like a chat message
 * ([MAIL_IMPORTANCE_HIGH]) - UNLESS the reader chose otherwise on the old channel: an importance they
 * set (lowered, silenced, blocked, or already raised) is carried over, never overridden. On Android 9,
 * which cannot say who set it, anything but the DEFAULT the app created is read as the reader's.
 */
fun mailChannelImportance(old: OldMailChannel?): Int {
    if (old == null) return MAIL_IMPORTANCE_HIGH
    val readersChoice = old.userSetImportance ?: (old.importance != MAIL_IMPORTANCE_DEFAULT)
    return if (readersChoice) old.importance else MAIL_IMPORTANCE_HIGH
}

/** Every tag a mail notice is posted under: what a Canari sign-out takes down (`clearAccountNotifications`). */
val MAIL_NOTICE_TAGS: Set<String> = setOf(MAIL_NOTIFICATION_TAG, MAIL_SUMMARY_TAG, MAIL_GROUP_SUMMARY_TAG)

/** The summary of [count] new mails: it opens the inbox. */
data class MailSummary(val count: Int, val title: String, val body: String, val publicTitle: String, val link: String)

/** The summary of the page's fields, or why it is refused - the same text and link rules as [mailNoticeOf]. */
fun mailSummaryOf(count: Long, title: String, body: String, publicTitle: String, link: String): Result<MailSummary> {
    if (count < 1 || count > Int.MAX_VALUE) return Result.failure(MailNoticeError(MailNoticeRefusal.ITEM_ID))
    return mailNoticeOf(0, title, body, publicTitle, link).map { MailSummary(count.toInt(), it.title, it.body, it.publicTitle, it.link) }
}

/**
 * The channel of the "Receiving mail" foreground-service notification: IMPORTANCE_MIN (no status-bar
 * icon, collapsed at the bottom of the shade). An existing channel's importance can only be lowered
 * by the reader, never by the app, so the move from LOW is a NEW id ([SUPERSEDED_MAIL_WATCH_CHANNEL_IDS]
 * are deleted at the first start).
 */
const val MAIL_WATCH_CHANNEL_ID = "canari_mail_watch_min"

/** The watch channels this one replaced (LOW importance, a status-bar icon): deleted when found. */
val SUPERSEDED_MAIL_WATCH_CHANNEL_IDS: List<String> = listOf("canari_mail_watch")

/** What the page's bridge may ask, one JSON message each (`androidMailWatch.ts`). */
enum class MailBridgeOp(val wire: String) {
    NOTIFY("notify"), SUMMARY("summary"),

    /** A new document: the page before it is gone (`PageGone`). */
    PAGE("page"),

    /**
     * The page's facts want the native watch (switch on, password remembered) and its arm was sent
     * before this: the native watcher owns the watch from now, page or no page (`Resume` / `PageGone`).
     */
    NATIVE("native"),

    /** Whether the page's Mail tab is shown ([nativeNoticesPosted]). */
    VIEW("view"),

    /** The page's ON-SCREEN watcher is about to run: the native run stops, joined, then `handed` answers. */
    CLAIM("claim"),

    /** Seal the password for the native watcher (lot 4b): only with "remember" ticked AND the switch on. */
    ARM("arm"),

    /** EVERY forget path: erase the sealed copy AND stop every native run, as one op (review B1). */
    FORGET("forget"),

    /** The page's watcher stopped: the native watcher may run again (review minor 3). */
    RELEASE("release"),

    /** Open the system settings of the watch's own notification channel (hide it, owner 2026-12-24). */
    WATCH_SETTINGS("watch-settings");

    companion object {
        fun of(wire: String): MailBridgeOp? = entries.firstOrNull { it.wire == wire }
    }
}

/**
 * Whether a bridge message may be acted on: from the TOP frame only, whatever the origin rule let
 * through - a frame inside the page (a mail's sandbox) never drives the service or posts a notice.
 */
fun mailBridgeMessageAccepted(isMainFrame: Boolean, origin: String?, allowedOrigins: Set<String>): Boolean =
    isMainFrame && origin != null && origin in allowedOrigins

/** The release app's one origin. */
const val MAIL_BRIDGE_RELEASE_ORIGIN = "http://tauri.localhost"

/**
 * The origins the bridge listens to: the app's own, and in a DEBUG build the dev server's too
 * (`devUrl`, and `TAURI_DEV_HOST`'s when a phone loads it over the network: [devHost]) - never a
 * wildcard (review minor 8).
 */
fun mailBridgeOrigins(debug: Boolean, devHost: String?): Set<String> {
    if (!debug) return setOf(MAIL_BRIDGE_RELEASE_ORIGIN)
    val origins = linkedSetOf(MAIL_BRIDGE_RELEASE_ORIGIN, "http://127.0.0.1:1420", "http://localhost:1420")
    val host = devHost?.trim().orEmpty()
    if (host.isNotEmpty() && host.none { it == '/' || it == ':' || it.isWhitespace() }) origins += "http://$host:1420"
    return origins
}

/**
 * Whether a done forget tells the service ([MailWatchCommand.Forgotten]) - re-review of #4213, P2.
 * With the mail off the page forgets every copy at EVERY launch, and production has the mail off
 * by default: a forget that erased nothing and stopped nothing is no news, and a service that is not
 * running holds no watch to leave - starting it would only log its own start and stop for nothing.
 * [erased] the copy files removed, [stopped] a native run stopped, [serviceRunning] the service's mode
 * is not OFF.
 */
fun forgetTellsService(erased: Int, stopped: Boolean, serviceRunning: Boolean): Boolean =
    (erased > 0 || stopped) && serviceRunning
