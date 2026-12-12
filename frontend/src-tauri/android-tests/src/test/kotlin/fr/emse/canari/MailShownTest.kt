package fr.emse.canari

import fr.emse.canari.mail.MAIL_SHOWN_ALL
import fr.emse.canari.mail.MAIL_SHOWN_CAP
import fr.emse.canari.mail.MAIL_SHOWN_FLOOD
import fr.emse.canari.mail.MailShownCleared
import fr.emse.canari.mail.mailShownChecked
import fr.emse.canari.mail.mailShownCleared
import fr.emse.canari.mail.mailShownFlooded
import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.MailShownCheck
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeInboxPage
import fr.emse.canari.mail.mailGroupSummaryAfter
import fr.emse.canari.mail.MAIL_CHANNEL_ID
import fr.emse.canari.mail.MAIL_SHOWN_ACTION_APP_BLOCK
import fr.emse.canari.mail.MAIL_SHOWN_ACTION_CHANNEL_BLOCK
import fr.emse.canari.mail.mailShownAdded
import fr.emse.canari.mail.mailShownDroppedByBlock
import fr.emse.canari.mail.mailShownCheckOf
import fr.emse.canari.mail.mailShownCheckRequest
import fr.emse.canari.mail.mailShownGoneBy
import fr.emse.canari.mail.MailShownRead
import fr.emse.canari.mail.MailShownState
import fr.emse.canari.mail.mailShownRead
import fr.emse.canari.mail.mailShownTokenAccepted
import fr.emse.canari.mail.mailShownRemoved
import fr.emse.canari.mail.mailShownText
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * THE SHOWN LIST'S RULES (`mail/MailShown.kt`, owner question 2026-12-01): which notices a recheck
 * cancels, what the group summary does, what a dismissal or a tap takes away, and the file's form.
 */
class MailShownTest {
    private fun item(id: String, unread: Boolean) = NativeInboxItem(id, null, null, null, null, unread)

    @Test
    fun `a mail read, deleted or moved is cancelled - one still unread in the inbox is kept`() {
        // 1 read (flag gone), 2 still unread, 3 absent (deleted, or moved out of the inbox).
        val answer = NativeInboxPage(listOf(item("1", false), item("2", true)), more = false)
        assertEquals(MailShownCheck(cancel = listOf(1L, 3L), keep = listOf(2L)), mailShownCheckOf(listOf(1L, 2L, 3L), answer))
    }

    @Test
    fun `an answer that says more is held cannot prove a mail read - nothing is cancelled`() {
        val answer = NativeInboxPage(listOf(item("2", true)), more = true)
        assertNull(mailShownCheckOf(listOf(1L, 2L), answer))
    }

    @Test
    fun `an item of another mailbox in the answer never keeps a notice`() {
        val answer = NativeInboxPage(listOf(item("acct:1", true)), more = false)
        assertEquals(listOf(1L), mailShownCheckOf(listOf(1L), answer)!!.cancel)
    }

    @Test
    fun `the check asks for exactly the listed ids, in the inbox, one page`() {
        val q = mailShownCheckRequest(listOf(7L, 9L)).getJSONObject("SearchRequest")
        assertEquals("inid:\"2\" item:{7,9}", q.getString("query"))
        assertEquals("message", q.getString("types"))
        assertEquals(2, q.getInt("limit"))
    }

    @Test
    fun `the summary goes with the last notice and is never touched while one is left`() {
        assertEquals(MailGroupSummary.CANCEL, mailGroupSummaryAfter(emptyList()))
        assertEquals(MailGroupSummary.KEEP, mailGroupSummaryAfter(listOf(4L)))
    }

    @Test
    fun `a post adds each id once, and beyond the cap the oldest is pushed out to be cancelled`() {
        assertEquals(listOf(1L, 2L, 3L), mailShownAdded(listOf(1L, 2L), listOf(2L, 3L)).shown.sorted())
        val full = mailShownAdded(listOf(1L, 2L, 3L), listOf(4L, 5L), cap = 3)
        assertEquals(listOf(3L, 4L, 5L), full.shown)
        assertEquals(listOf(1L, 2L), full.pushedOut)
    }

    @Test
    fun `a dismissed or tapped notice takes itself away, the summary takes the whole bundle`() {
        val shown = listOf(1L, 2L)
        assertEquals(listOf(2L), mailShownGoneBy(shown, 2L))
        assertEquals(emptyList<Long>(), mailShownGoneBy(shown, 9L))
        assertEquals(shown, mailShownGoneBy(shown, MAIL_SHOWN_ALL))
        assertEquals(emptyList<Long>(), mailShownGoneBy(shown, -1L))
        assertEquals(listOf(1L), mailShownRemoved(shown, setOf(2L)))
    }

    @Test
    fun `the file round-trips within one boot, and anything unreadable is said as such`() {
        val text = mailShownText(7, "tok", listOf(5L, 6L))
        assertEquals(MailShownRead(MailShownState.CURRENT, "tok", listOf(5L, 6L)), mailShownRead(text, 7))
        assertEquals(MailShownRead(MailShownState.ABSENT, null, emptyList()), mailShownRead(null, 7))
        assertEquals(MailShownState.UNREADABLE, mailShownRead("not json", 7).state)
        assertEquals(MailShownState.UNREADABLE, mailShownRead("""{"v":2,"token":"t","ids":[1]}""", 7).state)
        assertEquals(MailShownState.UNREADABLE, mailShownRead("""{"v":1,"ids":[1]}""", 7).state)
        assertEquals(listOf(1L), mailShownRead("""{"v":1,"token":"t","boot":7,"ids":[1,1,0,-3,"x"]}""", 7).ids)
        // A valid empty list is CURRENT, not unreadable: nothing to say about it.
        assertEquals(MailShownState.CURRENT, mailShownRead(mailShownText(7, "t", emptyList()), 7).state)
    }

    @Test
    fun `a list written in an earlier boot shows nothing - a reboot removed every notice, its token is kept`() {
        // Review of #4338, M1: X and Y listed, a reboot, then Z posted and read - Z's cancel must leave
        // an EMPTY list, so the summary goes instead of standing alone with no child.
        val before = mailShownText(7, "tok", listOf(1L, 2L))
        val read = mailShownRead(before, 8)
        assertEquals(MailShownRead(MailShownState.OTHER_BOOT, "tok", emptyList()), read)
        val afterZ = mailShownAdded(read.ids, listOf(3L)).shown
        assertEquals(MailGroupSummary.CANCEL, mailGroupSummaryAfter(mailShownRemoved(afterZ, setOf(3L))))
        // The boot count unreadable: the list is read as current (the caller says so at ERROR).
        assertEquals(listOf(1L, 2L), mailShownRead(before, null).ids)
    }

    @Test
    fun `the flood notice is one group - rechecked with the rest, gone once none of its mails is left`() {
        // 2026-12-05: six mails at once, ONE flood notice; it goes when the last of them is read.
        val flood = mailShownFlooded(listOf(16L, 15L, 14L, 13L, 12L, 11L))
        assertEquals(listOf(1L, 16L, 15L, 14L, 13L, 12L, 11L), mailShownChecked(listOf(1L), flood))
        assertEquals(
            MailShownCleared(ids = listOf(1L), flood = listOf(13L, 12L, 11L), floodGone = false),
            mailShownCleared(listOf(1L), flood, setOf(16L, 15L, 14L)),
        )
        assertEquals(
            MailShownCleared(ids = emptyList(), flood = emptyList(), floodGone = true),
            mailShownCleared(listOf(1L), listOf(13L, 12L, 11L), setOf(1L, 13L, 12L, 11L)),
        )
        // No flood followed: nothing to cancel.
        assertFalse(mailShownCleared(listOf(1L), emptyList(), setOf(1L)).floodGone)
        // A flood beyond the cap follows its newest mails.
        val many = (1000L downTo 900L).toList()
        assertEquals(many.take(MAIL_SHOWN_CAP), mailShownFlooded(many))
    }

    @Test
    fun `the flood group round-trips in the file, and a list written before it reads as no flood`() {
        val text = mailShownText(7, "tok", listOf(5L), listOf(9L, 8L))
        assertEquals(MailShownRead(MailShownState.CURRENT, "tok", listOf(5L), listOf(9L, 8L)), mailShownRead(text, 7))
        assertEquals(emptyList<Long>(), mailShownRead(mailShownText(7, "tok", listOf(5L)), 7).flood)
        // A reboot removed the flood notice too.
        assertEquals(emptyList<Long>(), mailShownRead(text, 8).flood)
    }

    @Test
    fun `a flood group dropped when an untracked flood replaced its notice cancels nothing when its mails are read`() {
        // Review of #4462: the page posted a flood under the same tag and id; the native group of the
        // older flood is dropped, so reading ITS mails can no longer cancel the page's newer notice.
        val before = mailShownCleared(listOf(1L), listOf(16L, 15L), setOf(16L, 15L))
        assertTrue(before.floodGone)
        val afterDrop = mailShownCleared(listOf(1L), emptyList(), setOf(16L, 15L))
        assertFalse(afterDrop.floodGone)
        assertEquals(listOf(1L), afterDrop.ids)
    }

    @Test
    fun `a dismissed or tapped flood notice never takes a single notice with it`() {
        assertEquals(emptyList<Long>(), mailShownGoneBy(listOf(1L, 2L), MAIL_SHOWN_FLOOD))
    }

    @Test
    fun `only an intent carrying the list's own token changes it`() {
        assertTrue(mailShownTokenAccepted("t", "t"))
        assertFalse(mailShownTokenAccepted("t", "u"))
        assertFalse(mailShownTokenAccepted("t", null))
        assertFalse(mailShownTokenAccepted(null, null))
    }

    @Test
    fun `a block of the app or of the mail channel drops the list, so the next read mail takes the summary down`() {
        // Verification of #4338: X and Y listed, notifications blocked (Android removed them), unblocked,
        // Z posted and read elsewhere - with the list dropped at the block, Z's cancel empties it.
        assertTrue(mailShownDroppedByBlock(MAIL_SHOWN_ACTION_APP_BLOCK, blocked = true, channelId = null))
        assertTrue(mailShownDroppedByBlock(MAIL_SHOWN_ACTION_CHANNEL_BLOCK, blocked = true, channelId = MAIL_CHANNEL_ID))
        val afterBlock = emptyList<Long>()
        val afterZ = mailShownAdded(afterBlock, listOf(3L)).shown
        assertEquals(MailGroupSummary.CANCEL, mailGroupSummaryAfter(mailShownRemoved(afterZ, setOf(3L))))
        // An unblock, another channel, or another action drops nothing.
        assertFalse(mailShownDroppedByBlock(MAIL_SHOWN_ACTION_APP_BLOCK, blocked = false, channelId = null))
        assertFalse(mailShownDroppedByBlock(MAIL_SHOWN_ACTION_CHANNEL_BLOCK, blocked = true, channelId = "canari_messages_v3"))
        assertFalse(mailShownDroppedByBlock("android.intent.action.BOOT_COMPLETED", blocked = true, channelId = MAIL_CHANNEL_ID))
    }
}
