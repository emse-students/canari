package fr.emse.canari

import fr.emse.canari.sound.SocialSoundKinds
import fr.emse.canari.sound.SocialSoundKinds.Kind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which house sound a social push has (owner, 2026-12-13); the lists are mirrored in TypeScript and Objective-C. */
class SocialSoundKindsTest {
    @Test
    fun `a new post or repost has the post song`() {
        for (key in listOf("social_association_post", "social_followed_post", "social_association_repost", "social_member_repost")) {
            assertEquals(key, Kind.POST, SocialSoundKinds.kindOf("social", null, key))
        }
    }

    @Test
    fun `a reaction to a post, a follower or a trend has the pips`() {
        for (key in listOf("social_reaction", "social_friend_reaction", "social_follow_request", "social_follow_accepted", "social_campus_trend", "social_campus_trend_photo", "social_campus_trend_video")) {
            assertEquals(key, Kind.ENGAGEMENT, SocialSoundKinds.kindOf("social", null, key))
        }
    }

    @Test
    fun `the agenda, lives, birthdays and bookings stay silent`() {
        for (key in listOf("social_birthday", "social_event_open", "social_live_started", "social_booking_open", "social_repost_proposed", "agenda_event", null)) {
            assertEquals(key, Kind.SILENT, SocialSoundKinds.kindOf("social", null, key))
        }
    }

    @Test
    fun `a form notice and a comment win over the content key`() {
        assertEquals(Kind.FORM, SocialSoundKinds.kindOf("form_reminder", null, "social_association_post"))
        assertEquals(Kind.COMMENT, SocialSoundKinds.kindOf("social", "c1", "social_friend_comment"))
        assertEquals(Kind.COMMENT, SocialSoundKinds.kindOf("social", "c1", "social_association_post"))
    }

    @Test
    fun `no key is in both lists`() {
        assertTrue(SocialSoundKinds.POST.intersect(SocialSoundKinds.ENGAGEMENT).isEmpty())
    }
}
