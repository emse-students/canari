package fr.emse.canari

import fr.emse.canari.mail.MailNoticeError
import fr.emse.canari.mail.MailNoticeRefusal
import fr.emse.canari.mail.MailWatchCommand
import fr.emse.canari.mail.MailWatchEffect
import fr.emse.canari.mail.MailWatchSpec
import fr.emse.canari.mail.decideMailWatch
import fr.emse.canari.mail.stopReachesService
import fr.emse.canari.mail.MAIL_NOTICE_TAGS
import fr.emse.canari.mail.MAIL_NOTIFICATION_TAG
import fr.emse.canari.mail.MAIL_SUMMARY_TAG
import fr.emse.canari.mail.MAIL_GROUP_SUMMARY_TAG
import fr.emse.canari.mail.MailBridgeOp
import fr.emse.canari.mail.mailBridgeMessageAccepted
import fr.emse.canari.mail.mailNoticeOf
import fr.emse.canari.mail.mailSummaryOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The mail watch service (mail lot 4): it never outlives the page that runs the watcher, and the
 * link a new-mail notice opens is an allowlist of the app's own Mail tab.
 */
class MailWatchTest {
    private val spec = MailWatchSpec("Réception des mails", "Canari attend tes nouveaux mails de l'école.")

    @Test
    fun `a start enters the foreground once and refreshes after`() {
        assertEquals(MailWatchEffect.EnterForeground(spec), decideMailWatch(false, MailWatchCommand.Start(spec)))
        assertEquals(MailWatchEffect.Refresh(spec), decideMailWatch(true, MailWatchCommand.Start(spec)))
    }

    @Test
    fun `the switch off or the page gone both leave`() {
        assertTrue(decideMailWatch(true, MailWatchCommand.Stop("switch off")) is MailWatchEffect.Leave)
        assertTrue(decideMailWatch(true, MailWatchCommand.PageGone) is MailWatchEffect.Leave)
    }

    @Test
    fun `a stop reaches the service only when a watch is held or a start is queued`() {
        assertTrue(!stopReachesService(running = false, startsQueued = 0))
        assertTrue(stopReachesService(running = true, startsQueued = 0))
        assertTrue(stopReachesService(running = false, startsQueued = 1))
    }

    @Test
    fun `every mail notice tag is cleared at sign-out`() {
        assertTrue(MAIL_NOTICE_TAGS.containsAll(listOf(MAIL_NOTIFICATION_TAG, MAIL_SUMMARY_TAG, MAIL_GROUP_SUMMARY_TAG)))
    }

    @Test
    fun `with no watch held every end is ignored`() {
        assertTrue(decideMailWatch(false, MailWatchCommand.Stop("switch off")) is MailWatchEffect.Ignore)
        assertTrue(decideMailWatch(false, MailWatchCommand.PageGone) is MailWatchEffect.Ignore)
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
        assertTrue(!mailBridgeMessageAccepted(false, "http://10.0.0.2:5173", setOf("*")))
        assertTrue(mailBridgeMessageAccepted(true, "http://10.0.0.2:5173", setOf("*")))
    }

    @Test
    fun `the bridge knows four ops and nothing else`() {
        assertEquals(MailBridgeOp.STOP, MailBridgeOp.of("stop"))
        assertEquals(MailBridgeOp.SUMMARY, MailBridgeOp.of("summary"))
        assertEquals(null, MailBridgeOp.of("eval"))
    }

    private fun refusal(result: Result<*>): MailNoticeRefusal? = (result.exceptionOrNull() as? MailNoticeError)?.refusal
}
