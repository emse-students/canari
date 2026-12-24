package fr.emse.canari

import fr.emse.canari.mail.MailNoticeError
import fr.emse.canari.mail.MailNoticeRefusal
import fr.emse.canari.mail.MailWatchCommand
import fr.emse.canari.mail.MailWatchEffect
import fr.emse.canari.mail.MailWatchMode
import fr.emse.canari.mail.MailWatchSpec
import fr.emse.canari.mail.decideMailWatch
import fr.emse.canari.mail.logName
import fr.emse.canari.mail.forgetTellsService
import fr.emse.canari.mail.NativeHand
import fr.emse.canari.mail.decideHandToNative
import fr.emse.canari.mail.nativeNoticesPosted
import fr.emse.canari.mail.resumeOnScreen
import fr.emse.canari.mail.NATIVE_END_CRASHED
import fr.emse.canari.mail.NativeRunEnd
import fr.emse.canari.mail.mailTabShownAfter
import fr.emse.canari.mail.nativeEndSuspendsCopy
import fr.emse.canari.mail.redrawWanted
import fr.emse.canari.mail.MAIL_NOTICE_TAGS
import fr.emse.canari.mail.MAIL_NOTIFICATION_TAG
import fr.emse.canari.mail.MAIL_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_WATCH_CHANNEL_ID
import fr.emse.canari.mail.MailBridgeOp
import fr.emse.canari.mail.SUPERSEDED_MAIL_WATCH_CHANNEL_IDS
import fr.emse.canari.mail.mailBridgeMessageAccepted
import fr.emse.canari.mail.mailBridgeOrigins
import fr.emse.canari.mail.mailNoticeOf
import fr.emse.canari.mail.mailSummaryOf
import fr.emse.canari.mail.MAIL_CHANNEL_ID
import fr.emse.canari.mail.MAIL_IMPORTANCE_DEFAULT
import fr.emse.canari.mail.MAIL_IMPORTANCE_HIGH
import fr.emse.canari.mail.OldMailChannel
import fr.emse.canari.mail.SUPERSEDED_MAIL_CHANNEL_IDS
import fr.emse.canari.mail.mailChannelImportance
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_WHEN
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The mail watch service (mail lots 4 and 4b): the service holds the foreground for the NATIVE watcher
 * only - armed, it owns the watch page or no page, and a page coming or going ends nothing - and the
 * link a new-mail notice opens is an allowlist of the app's own Mail tab.
 */
class MailWatchTest {
    private val spec = MailWatchSpec("Réception des mails")

    private val off = MailWatchMode.OFF
    private val native = MailWatchMode.NATIVE

    @Test
    fun `the service holds the foreground for the native watcher only - there is no page mode`() {
        // 1.8.4-alpha.6: a page watch in the background hung on its delta until the app came back,
        // so the page never watches off screen and no mode holds the foreground for it.
        assertEquals(listOf(off, native), MailWatchMode.entries)
    }

    @Test
    fun `a page that lets the watch go ends no native run`() {
        val gone = MailWatchCommand.PageGone
        assertTrue(decideMailWatch(native, gone, armed = true, suspended = false, currentRun = 1) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(native, gone, armed = false, suspended = false, currentRun = 1) is MailWatchEffect.Ignore)
        // OFF in a process that held the watch and left it (a run was started here): its own late
        // command, never a resume.
        assertTrue(decideMailWatch(off, gone, armed = true, suspended = false, currentRun = 2) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(off, gone, armed = false, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
    }

    @Test
    fun `a swipe from Recents that kills the process resumes the armed watch in the restarted one`() {
        // 1.9.0-alpha.4, Mi 9T (MIUI): the swipe killed the process; the restarted sticky service got
        // the dead process's pending PageGone instead of its null intent, in OFF, and ignored it -
        // nothing watched although a copy was sealed. A process that never started a run (0) and
        // finds a copy sealed resumes it, as the null intent would have.
        assertEquals(MailWatchEffect.ResumeLost, decideMailWatch(off, MailWatchCommand.PageGone, armed = true, suspended = false, currentRun = 0))
        assertEquals(MailWatchEffect.ResumeLost, decideMailWatch(off, MailWatchCommand.Redraw(spec), armed = true, suspended = false, currentRun = 0))
        // The null intent of the same restart, when nothing was pending, resumes it the same way.
        assertEquals(MailWatchEffect.EnterForeground(spec), decideMailWatch(off, MailWatchCommand.Resume(spec), armed = true, suspended = false, currentRun = 0))
        // Nothing sealed: nothing to resume.
        assertTrue(decideMailWatch(off, MailWatchCommand.PageGone, armed = false, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(off, MailWatchCommand.Redraw(spec), armed = false, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
        // A run's end or a forget pending at the death ends the watch: never a resume.
        assertTrue(decideMailWatch(off, MailWatchCommand.NativeEnded("unavailable", run = 1), armed = true, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(off, MailWatchCommand.Forgotten, armed = true, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
    }

    @Test
    fun `a suspended copy is never resumed - not by a restart, a boot, nor a dead process's command`() {
        // Review of #4507, F1: a run that ended unavailable or crashed writes the suspension mark BEFORE
        // its NativeEnded; a swipe that kills the process in that window must not resume the copy, and
        // nor may the null intent of the restart, a boot or an update. The page's next arm clears it.
        val suspended = true
        assertTrue(decideMailWatch(off, MailWatchCommand.PageGone, armed = true, suspended = suspended, currentRun = 0) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(off, MailWatchCommand.Redraw(spec), armed = true, suspended = suspended, currentRun = 0) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(off, MailWatchCommand.Resume(spec), armed = true, suspended = suspended, currentRun = 0) is MailWatchEffect.Ignore)
        // NATIVE whose run ended (its NativeEnded still pending) and a page gone: no new run on it - leave.
        assertTrue(decideMailWatch(native, MailWatchCommand.PageGone, armed = true, suspended = suspended, currentRun = 1, nativeAlive = false) is MailWatchEffect.Leave)
    }

    @Test
    fun `the service logs commands and effects by fixed names, never by renamed class names`() {
        // 1.9.0-alpha.4 logged `n in OFF (armed=true) -> t`: R8 renames these classes in a release build.
        assertEquals("PageGone", MailWatchCommand.PageGone.logName)
        assertEquals("Resume", MailWatchCommand.Resume(spec).logName)
        assertEquals("Redraw", MailWatchCommand.Redraw(spec).logName)
        assertEquals("NativeEnded", MailWatchCommand.NativeEnded("x", 1).logName)
        assertEquals("Forgotten", MailWatchCommand.Forgotten.logName)
        assertEquals("EnterForeground", MailWatchEffect.EnterForeground(spec).logName)
        assertEquals("Refresh", MailWatchEffect.Refresh(spec).logName)
        assertEquals("HandToNative", MailWatchEffect.HandToNative.logName)
        assertEquals("ResumeLost", MailWatchEffect.ResumeLost.logName)
        assertEquals("Leave", MailWatchEffect.Leave("x").logName)
        assertEquals("Ignore", MailWatchEffect.Ignore("x").logName)
    }

    @Test
    fun `boot, an update, a restart or the page's hand-over resumes native only when armed and idle`() {
        val resume = MailWatchCommand.Resume(spec)
        assertEquals(MailWatchEffect.EnterForeground(spec), decideMailWatch(off, resume, armed = true, suspended = false, currentRun = 0))
        assertTrue(decideMailWatch(off, resume, armed = false, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
        // A second hand-over while the native watcher runs: one watcher, nothing started twice.
        assertTrue(decideMailWatch(native, resume, armed = true, suspended = false, currentRun = 1) is MailWatchEffect.Ignore)
    }

    @Test
    fun `the page's hand-over resumes on screen, tells a held service, and starts nothing unsealed`() {
        assertEquals(NativeHand.RESUME, decideHandToNative(off, armed = true, appOnScreen = true))
        assertEquals(NativeHand.TELL_SERVICE, decideHandToNative(native, armed = true, appOnScreen = false))
        assertEquals(NativeHand.NOTHING_SEALED, decideHandToNative(off, armed = false, appOnScreen = true))
        assertEquals(NativeHand.NOTHING_SEALED, decideHandToNative(native, armed = false, appOnScreen = true))
        assertEquals(NativeHand.DEFERRED_OFF_SCREEN, decideHandToNative(off, armed = true, appOnScreen = false))
    }

    @Test
    fun `a hand-over refused off screen is resumed at the return on screen, from durable state`() {
        // S1: the hand-over arrives with the app already in the background - deferred, not retried by
        // the page; the next onResume finds the copy sealed and nobody watching, and resumes.
        assertEquals(NativeHand.DEFERRED_OFF_SCREEN, decideHandToNative(off, armed = true, appOnScreen = false))
        assertTrue(resumeOnScreen(off, armed = true, pageHolds = false, suspended = false))
        assertEquals(MailWatchEffect.EnterForeground(spec), decideMailWatch(off, MailWatchCommand.Resume(spec), armed = true, suspended = false, currentRun = 0))
    }

    @Test
    fun `a return on screen resumes only a sealed watch nobody runs and the page does not hold`() {
        // S1/S3: a hand-over refused off screen, or a relaunch whose page cannot arm yet (the device key
        // locked), leaves OFF with a copy nothing suspended: resumed here.
        assertTrue(resumeOnScreen(off, armed = true, pageHolds = false, suspended = false))
        assertFalse(resumeOnScreen(off, armed = false, pageHolds = false, suspended = false))
        assertFalse(resumeOnScreen(native, armed = true, pageHolds = false, suspended = false))
        // The page's own on-screen run holds the watch: never a second writer.
        assertFalse(resumeOnScreen(off, armed = true, pageHolds = true, suspended = false))
    }

    @Test
    fun `an inactive account or a crash suspends the copy - no resume loop at every return on screen`() {
        // Re-review S-new-1: the copy stays sealed after these ends, and resuming it at each onResume
        // would flash the notification, sign in to Partage and leave again, every time.
        assertTrue(nativeEndSuspendsCopy(NativeRunEnd.UNAVAILABLE.name.lowercase()))
        assertTrue(nativeEndSuspendsCopy(NATIVE_END_CRASHED))
        // No estate to ask the mail switch of: the copy stays, and only the page's next sign-in and arm help.
        assertTrue(nativeEndSuspendsCopy(NativeRunEnd.NO_ESTATE.name.lowercase()))
        // The ends that erase the copy need no mark, and a stop is no end.
        for (end in listOf(NativeRunEnd.STOPPED, NativeRunEnd.REFUSED, NativeRunEnd.ACCOUNT_CLOSED, NativeRunEnd.DISARMED, NativeRunEnd.NOTHING_SEALED, NativeRunEnd.MAIL_OFF)) {
            assertFalse(end.name, nativeEndSuspendsCopy(end.name.lowercase()))
        }
        assertFalse(resumeOnScreen(off, armed = true, pageHolds = false, suspended = true))
        // The page arms again (its facts left `unavailable`, or a new document): the mark is cleared.
        assertTrue(resumeOnScreen(off, armed = true, pageHolds = false, suspended = false))
    }

    @Test
    fun `a new document keeps the Mail tab flag its route already sent - only view changes it`() {
        // Re-review S-new-2: a notice tap cold-starts onto /mail - `view true`, then the `page` op.
        assertTrue(mailTabShownAfter(MailBridgeOp.PAGE, current = true, sent = false))
        assertTrue(mailTabShownAfter(MailBridgeOp.VIEW, current = false, sent = true))
        assertFalse(mailTabShownAfter(MailBridgeOp.VIEW, current = true, sent = false))
        assertTrue(mailTabShownAfter(MailBridgeOp.NOTIFY, current = true, sent = false))
    }

    @Test
    fun `the held notification is redrawn only when the app's language changed`() {
        assertFalse(redrawWanted(native, drawn = "fr", current = "fr"))
        assertTrue(redrawWanted(native, drawn = "fr", current = "en"))
        assertTrue(redrawWanted(native, drawn = null, current = "fr"))
        assertFalse(redrawWanted(off, drawn = "fr", current = "en"))
    }

    @Test
    fun `a redraw refreshes the held native notification, and nothing when none is held`() {
        val redraw = MailWatchCommand.Redraw(spec)
        assertEquals(MailWatchEffect.Refresh(spec), decideMailWatch(native, redraw, armed = true, suspended = false, currentRun = 1))
        assertTrue(decideMailWatch(off, redraw, armed = true, suspended = false, currentRun = 5) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(off, redraw, armed = false, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
    }

    @Test
    fun `a native run that ends by itself ends the native watch only`() {
        val ended = MailWatchCommand.NativeEnded("the password was refused", run = 3)
        assertTrue(decideMailWatch(native, ended, armed = false, suspended = false, currentRun = 3) is MailWatchEffect.Leave)
        assertTrue(decideMailWatch(off, ended, armed = false, suspended = false, currentRun = 3) is MailWatchEffect.Ignore)
    }

    @Test
    fun `the end of an earlier native run does not end the run started after it`() {
        // Review minor 2: run 3 ended, run 4 started before the end reached the service.
        val late = MailWatchCommand.NativeEnded("the sealed copy was erased", run = 3)
        assertTrue(decideMailWatch(native, late, armed = true, suspended = false, currentRun = 4) is MailWatchEffect.Ignore)
        // Review of #4507: run ids are persisted, so a dead process's last run (7) delivered to the
        // restarted service never carries the id of the run the new process started (8).
        val dead = MailWatchCommand.NativeEnded("unavailable", run = 7)
        assertTrue(decideMailWatch(native, dead, armed = true, suspended = true, currentRun = 8) is MailWatchEffect.Ignore)
    }

    @Test
    fun `a page gone in NATIVE with no run left starts one, or leaves when nothing is sealed`() {
        // Second round, 3: a reload handed the watch to native, a new page claimed it (the run is
        // joined), its start was refused off screen, then the activity went - NATIVE with no run.
        val gone = MailWatchCommand.PageGone
        assertEquals(MailWatchEffect.HandToNative, decideMailWatch(native, gone, armed = true, suspended = false, currentRun = 1, nativeAlive = false))
        assertTrue(decideMailWatch(native, gone, armed = false, suspended = false, currentRun = 1, nativeAlive = false) is MailWatchEffect.Leave)
        assertTrue(decideMailWatch(native, gone, armed = true, suspended = false, currentRun = 1, nativeAlive = true) is MailWatchEffect.Ignore)
    }

    @Test
    fun `the native watcher posts nothing while the reader looks at the Mail tab`() {
        assertFalse(nativeNoticesPosted(appOnScreen = true, mailTabShown = true))
        assertTrue(nativeNoticesPosted(appOnScreen = true, mailTabShown = false))
        // Off screen the Mail tab the page last said is not looked at: the notice is posted.
        assertTrue(nativeNoticesPosted(appOnScreen = false, mailTabShown = true))
        assertTrue(nativeNoticesPosted(appOnScreen = false, mailTabShown = false))
    }

    @Test
    fun `a new mail pops up on a fresh install and on an old channel the reader never touched`() {
        assertEquals(MAIL_IMPORTANCE_HIGH, mailChannelImportance(null))
        assertEquals(MAIL_IMPORTANCE_HIGH, mailChannelImportance(OldMailChannel(MAIL_IMPORTANCE_DEFAULT, userSetImportance = false)))
        // Android 9 cannot say who set it: the DEFAULT the app created is not the reader's choice.
        assertEquals(MAIL_IMPORTANCE_HIGH, mailChannelImportance(OldMailChannel(MAIL_IMPORTANCE_DEFAULT, userSetImportance = null)))
    }

    @Test
    fun `an importance the reader set on the old mail channel is carried over, never raised`() {
        // Lowered, blocked, or kept at DEFAULT by hand: theirs.
        assertEquals(2, mailChannelImportance(OldMailChannel(2, userSetImportance = true)))
        assertEquals(0, mailChannelImportance(OldMailChannel(0, userSetImportance = true)))
        assertEquals(MAIL_IMPORTANCE_DEFAULT, mailChannelImportance(OldMailChannel(MAIL_IMPORTANCE_DEFAULT, userSetImportance = true)))
        // Android 9: anything but the app's DEFAULT was the reader's.
        assertEquals(2, mailChannelImportance(OldMailChannel(2, userSetImportance = null)))
        assertEquals(0, mailChannelImportance(OldMailChannel(0, userSetImportance = null)))
    }

    @Test
    fun `the heads-up mail channel is a new id that supersedes the DEFAULT one`() {
        assertEquals(listOf("canari_mail_v2", "canari_mail"), SUPERSEDED_MAIL_CHANNEL_IDS)
        assertFalse(MAIL_CHANNEL_ID in SUPERSEDED_MAIL_CHANNEL_IDS)
    }

    @Test
    fun `the group summary carries no when, so a re-post keeps its first ranking time`() {
        // Android takes a given `when` as the ranking time and otherwise inherits the updated
        // instance's: 0 is "none", the only value that does not re-sort the bundle at every mail.
        assertEquals(0L, MAIL_GROUP_SUMMARY_WHEN)
    }

    @Test
    fun `the mail notice tag is not the heads-up channel and is no superseded channel either`() {
        // `canari_mail` survives as a tag; only the channel of that name was superseded.
        assertEquals("canari_mail", MAIL_NOTIFICATION_TAG)
        assertFalse(MAIL_NOTIFICATION_TAG == MAIL_CHANNEL_ID)
    }

    @Test
    fun `every mail notice tag is cleared at sign-out`() {
        assertTrue(MAIL_NOTICE_TAGS.containsAll(listOf(MAIL_NOTIFICATION_TAG, MAIL_SUMMARY_TAG, MAIL_GROUP_SUMMARY_TAG)))
    }

    @Test
    fun `a forget ends a native watch`() {
        // Review B1: erase while NATIVE - the service leaves.
        assertTrue(decideMailWatch(native, MailWatchCommand.Forgotten, armed = false, suspended = false, currentRun = 1) is MailWatchEffect.Leave)
        assertTrue(decideMailWatch(off, MailWatchCommand.Forgotten, armed = false, suspended = false, currentRun = 0) is MailWatchEffect.Ignore)
    }

    @Test
    fun `a notice opens the Mail tab and nothing else`() {
        val ok = mailNoticeOf(11515, "Ada", "Hello", "Nouveau mail", "fr.emse.canari://mail/-11515")
        assertEquals(11515, ok.getOrThrow().itemId)
        assertTrue(mailNoticeOf(1, "Ada", "", "Nouveau mail", "fr.emse.canari://mail").isSuccess)
        for (link in listOf(
            "https://evil.example/mail",
            "fr.emse.canari://chat/abc",
            "fr.emse.canari://mail/a/b",
            "fr.emse.canari://mail/a?x=1",
            "fr.emse.canari://mail/",
            "fr.emse.canari://mailbox",
            "",
        )) {
            assertEquals(link, MailNoticeRefusal.LINK, refusal(mailNoticeOf(1, "Ada", "s", "Nouveau mail", link)))
        }
    }

    @Test
    fun `a notice needs an item id and its texts`() {
        assertEquals(MailNoticeRefusal.ITEM_ID, refusal(mailNoticeOf(-1, "Ada", "s", "Nouveau mail", "fr.emse.canari://mail")))
        assertEquals(MailNoticeRefusal.ITEM_ID, refusal(mailNoticeOf(1L shl 40, "Ada", "s", "Nouveau mail", "fr.emse.canari://mail")))
        assertEquals(MailNoticeRefusal.TEXT, refusal(mailNoticeOf(1, " ", "s", "Nouveau mail", "fr.emse.canari://mail")))
        assertEquals(MailNoticeRefusal.TEXT, refusal(mailNoticeOf(1, "Ada", "s", "", "fr.emse.canari://mail")))
    }

    @Test
    fun `a summary counts at least one mail and opens the Mail tab only`() {
        assertEquals(12, mailSummaryOf(12, "12 nouveaux mails", "Dans ta boîte", "Nouveau mail", "fr.emse.canari://mail").getOrThrow().count)
        assertEquals(MailNoticeRefusal.ITEM_ID, refusal(mailSummaryOf(0, "t", "b", "p", "fr.emse.canari://mail")))
        assertEquals(MailNoticeRefusal.LINK, refusal(mailSummaryOf(3, "t", "b", "p", "https://evil.example")))
        assertEquals(MailNoticeRefusal.TEXT, refusal(mailSummaryOf(3, "", "b", "p", "fr.emse.canari://mail")))
    }

    @Test
    fun `the bridge acts only on the app's top frame`() {
        val app = setOf("http://tauri.localhost")
        assertTrue(mailBridgeMessageAccepted(true, "http://tauri.localhost", app))
        assertTrue(!mailBridgeMessageAccepted(false, "http://tauri.localhost", app))
        assertTrue(!mailBridgeMessageAccepted(true, "null", app))
        assertTrue(!mailBridgeMessageAccepted(true, null, app))
        // No wildcard any more (review minor 8): `*` is a string like any other.
        assertTrue(!mailBridgeMessageAccepted(true, "http://198.51.100.2:5173", setOf("*")))
    }

    @Test
    fun `the bridge listens to the app's origin, and to the dev server's in debug only`() {
        assertEquals(setOf("http://tauri.localhost"), mailBridgeOrigins(debug = false, devHost = "198.51.100.20"))
        assertEquals(
            setOf("http://tauri.localhost", "http://127.0.0.1:1420", "http://localhost:1420"),
            mailBridgeOrigins(debug = true, devHost = ""),
        )
        assertTrue("http://198.51.100.20:1420" in mailBridgeOrigins(debug = true, devHost = "198.51.100.20"))
        // A host that would smuggle a path or a port is not added.
        assertEquals(3, mailBridgeOrigins(debug = true, devHost = "evil.example/x").size)
        assertEquals(3, mailBridgeOrigins(debug = true, devHost = "a:1").size)
    }

    @Test
    fun `the bridge knows its ten ops and nothing else`() {
        assertEquals(
            listOf("notify", "summary", "page", "native", "view", "claim", "arm", "forget", "release", "watch-settings"),
            MailBridgeOp.entries.map { it.wire },
        )
        // The page's foreground hold is gone: a `start` or a `stop` is an unknown op.
        assertEquals(null, MailBridgeOp.of("start"))
        assertEquals(null, MailBridgeOp.of("stop"))
        assertEquals(MailBridgeOp.NATIVE, MailBridgeOp.of("native"))
        assertEquals(MailBridgeOp.SUMMARY, MailBridgeOp.of("summary"))
        assertEquals(null, MailBridgeOp.of("eval"))
    }

    @Test
    fun `the watch notification has its own MIN channel and the LOW one is superseded`() {
        // Importance of an existing channel is the reader's: the move from LOW is a NEW id.
        assertEquals("canari_mail_watch_min", MAIL_WATCH_CHANNEL_ID)
        assertEquals(listOf("canari_mail_watch"), SUPERSEDED_MAIL_WATCH_CHANNEL_IDS)
        assertFalse(MAIL_WATCH_CHANNEL_ID in SUPERSEDED_MAIL_WATCH_CHANNEL_IDS)
    }

    @Test
    fun `a forget with nothing armed starts no service`() {
        // The mail-off forget of every launch (re-review of #4213, P2): nothing erased, nothing stopped.
        assertFalse(forgetTellsService(erased = 0, stopped = false, serviceRunning = false))
        assertFalse(forgetTellsService(erased = 0, stopped = false, serviceRunning = true))
        // Something forgotten, but no service running: none holds a watch to leave.
        assertFalse(forgetTellsService(erased = 1, stopped = false, serviceRunning = false))
        // A running service is told when a copy went or a run stopped.
        assertTrue(forgetTellsService(erased = 1, stopped = false, serviceRunning = true))
        assertTrue(forgetTellsService(erased = 0, stopped = true, serviceRunning = true))
    }

    private fun refusal(result: Result<*>): MailNoticeRefusal? = (result.exceptionOrNull() as? MailNoticeError)?.refusal
}
