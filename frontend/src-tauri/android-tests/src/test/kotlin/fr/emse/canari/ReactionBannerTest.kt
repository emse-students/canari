package fr.emse.canari

import fr.emse.canari.push.FixedNotifIds
import fr.emse.canari.push.ReactionBanner
import fr.emse.canari.push.RepostAlert
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A reaction is a SILENT LINE of its conversation's banner (owner, 2026-12-27, "Toujours dans la
 * conversation"): never an alert, on the banner's own channel, never an unread conversation.
 */
class ReactionBannerTest {

    private val messages = "canari_messages_v3"
    private val mentions = "canari_mentions_v3"
    private val channels = setOf(messages, mentions)

    @Test
    fun `a reaction never alerts, a message keeps the mode its own rules decided`() {
        // An update of a banner that stands: in place, no sound.
        assertEquals(RepostAlert.Mode.ONLY_ONCE, ReactionBanner.alertOf(true, hasExistingPost = true, normal = RepostAlert.Mode.ALERT))
        // No banner: a NEW post, which only setSilent can silence.
        assertEquals(RepostAlert.Mode.SILENT, ReactionBanner.alertOf(true, hasExistingPost = false, normal = RepostAlert.Mode.ALERT))
        // A message is untouched, in every mode.
        for (mode in RepostAlert.Mode.entries) {
            assertEquals(mode, ReactionBanner.alertOf(false, hasExistingPost = true, normal = mode))
            assertEquals(mode, ReactionBanner.alertOf(false, hasExistingPost = false, normal = mode))
        }
    }

    @Test
    fun `a reaction stays on its banner's channel, so a mention banner is not switched`() {
        assertEquals(mentions, ReactionBanner.postChannel(true, mentions, messages))
        assertEquals(messages, ReactionBanner.postChannel(true, null, messages))
        // A message keeps the channel it asked for: a mention upgrades a plain banner.
        assertEquals(mentions, ReactionBanner.postChannel(false, messages, mentions))
    }

    @Test
    fun `a banner of reactions only carries no message`() {
        assertFalse(ReactionBanner.carriesMessage(listOf(true)))
        assertFalse(ReactionBanner.carriesMessage(listOf(true, true)))
        assertTrue(ReactionBanner.carriesMessage(listOf(true, false)))
        assertTrue(ReactionBanner.carriesMessage(listOf(false)))
        // A notification that is not a MessagingStyle reads as no line at all: counted, as ever.
        assertTrue(ReactionBanner.carriesMessage(emptyList()))
    }

    @Test
    fun `the badge counts a conversation with a message, never one of reactions only`() {
        val shade = listOf(
            ReactionBanner.Shown(1001, messages, listOf(false, true)),
            ReactionBanner.Shown(1002, messages, listOf(true)),
            ReactionBanner.Shown(1003, mentions, listOf(false)),
            ReactionBanner.Shown(FixedNotifIds.GROUP_SUMMARY, messages, emptyList()),
            ReactionBanner.Shown(1004, "canari_social", listOf(false)),
        )
        assertEquals(setOf(1001, 1003), ReactionBanner.unreadIds(shade, channels, FixedNotifIds.ALL))
    }
}
