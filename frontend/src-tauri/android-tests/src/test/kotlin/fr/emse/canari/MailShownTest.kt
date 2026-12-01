package fr.emse.canari

import fr.emse.canari.mail.MAIL_SHOWN_ALL
import fr.emse.canari.mail.MailGroupSummary
import fr.emse.canari.mail.MailShownCheck
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeInboxPage
import fr.emse.canari.mail.mailGroupSummaryAfter
import fr.emse.canari.mail.mailShownAdded
import fr.emse.canari.mail.mailShownCheckOf
import fr.emse.canari.mail.mailShownCheckRequest
import fr.emse.canari.mail.mailShownGoneBy
import fr.emse.canari.mail.mailShownOf
import fr.emse.canari.mail.mailShownRemoved
import fr.emse.canari.mail.mailShownText
import org.junit.Assert.assertEquals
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
    fun `the file round-trips, and anything else reads as an empty list`() {
        assertEquals(listOf(5L, 6L), mailShownOf(mailShownText(listOf(5L, 6L))))
        assertEquals(emptyList<Long>(), mailShownOf(null))
        assertEquals(emptyList<Long>(), mailShownOf("not json"))
        assertEquals(emptyList<Long>(), mailShownOf("""{"v":2,"ids":[1]}"""))
        assertEquals(listOf(1L), mailShownOf("""{"v":1,"ids":[1,1,0,-3,"x"]}"""))
    }
}
