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

    private val MUTED = 0
    private val HIGH = 4
    private val DEFAULT = 3

    @Test
    fun `a muted social channel mutes posts and engagement but not device and sync`() {
        val system = mapOf<String, Pair<Int, Boolean?>>(
            "canari_social" to (MUTED to true),
            "canari_messages_v3" to (HIGH to false),
        )
        val of = { id: String -> system[id] }
        assertEquals(MUTED, SocialSoundKinds.importanceFor("canari_posts", of))
        assertEquals(MUTED, SocialSoundKinds.importanceFor("canari_engagement", of))
        assertEquals(HIGH, SocialSoundKinds.importanceFor("canari_device", of))
        assertEquals(HIGH, SocialSoundKinds.importanceFor("canari_sync", of))
    }

    @Test
    fun `device and sync follow the messages channel the user changed, not social`() {
        val system = mapOf<String, Pair<Int, Boolean?>>(
            "canari_social" to (HIGH to true),
            "canari_messages_v3" to (MUTED to true),
        )
        val of = { id: String -> system[id] }
        assertEquals(MUTED, SocialSoundKinds.importanceFor("canari_device", of))
        assertEquals(MUTED, SocialSoundKinds.importanceFor("canari_sync", of))
        assertEquals(HIGH, SocialSoundKinds.importanceFor("canari_posts", of))
    }

    @Test
    fun `no old channel gives the defaults`() {
        val none = { _: String -> null }
        assertEquals(DEFAULT, SocialSoundKinds.importanceFor("canari_posts", none))
        assertEquals(DEFAULT, SocialSoundKinds.importanceFor("canari_engagement", none))
        assertEquals(HIGH, SocialSoundKinds.importanceFor("canari_device", none))
        assertEquals(HIGH, SocialSoundKinds.importanceFor("canari_sync", none))
    }
}
