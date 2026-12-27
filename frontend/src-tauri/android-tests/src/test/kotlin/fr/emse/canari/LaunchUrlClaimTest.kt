package fr.emse.canari

import fr.emse.canari.deeplink.LaunchUrlClaim
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A recreated activity must not act on the launch link a second time (Mi 9T, 2026-12-07: a text-size
 * change replayed the morning's sign-in callback). The claim lives in the process, so a second
 * "WebView" asking about the same URL is refused.
 */
class LaunchUrlClaimTest {
    private val callback = "fr.emse.canari://callback?code=spent&state=s"
    private val chat = "fr.emse.canari://chat/00000000-0000-0000-0000-000000000000"

    @Test
    fun theFirstAskWinsAndEveryRepeatIsRefused() {
        val claim = LaunchUrlClaim()
        assertTrue(claim.claim(callback))
        assertFalse(claim.claim(callback))
        assertFalse(claim.claim(callback))
    }

    @Test
    fun anAnswerThatNeverArrivedDoesNotCostTheLink() {
        val claim = LaunchUrlClaim()
        // The shell offered the link (unseen) but the answer was dropped: nothing was committed.
        assertTrue(claim.unseen(callback))
        assertTrue(claim.unseen(callback))
        // The page that got the answer acknowledges: now it is a repeat for every later WebView.
        claim.commit(callback)
        assertFalse(claim.unseen(callback))
        assertFalse(claim.claim(callback))
        assertTrue(claim.unseen(chat))
    }

    @Test
    fun aDifferentLinkIsANewEvent() {
        val claim = LaunchUrlClaim()
        assertTrue(claim.claim(callback))
        assertTrue(claim.claim(chat))
        assertFalse(claim.claim(chat))
    }
}
