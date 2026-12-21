package fr.emse.canari

import fr.emse.canari.push.SocialPushIcon
import fr.emse.canari.push.SocialPushIcon.Kind
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * The Canari mark is the picture of the SYSTEM actor only (owner, 2026-12-01): a push that names no
 * picture (an association with no logo, an anonymous actor) stays pictureless.
 */
class SocialPushIconTest {
    @Test
    fun `the system flag draws the mark`() {
        assertEquals(Kind.CANARI_MARK, SocialPushIcon.decide("", "", "1"))
    }

    @Test
    fun `no picture named is no picture, never the mark`() {
        assertEquals(Kind.NONE, SocialPushIcon.decide("", "", ""))
        assertEquals(Kind.NONE, SocialPushIcon.decide("", "", "0"))
    }

    @Test
    fun `a logo or a face wins over the flag`() {
        assertEquals(Kind.PUBLIC_MEDIA, SocialPushIcon.decide("m1", "", "1"))
        assertEquals(Kind.USER_AVATAR, SocialPushIcon.decide("", "u1", "1"))
    }

    @Test
    fun `a public image is asked for by its true name`() {
        assertEquals("/api/media/public/abc-1.webp", SocialPushIcon.publicMediaPath("abc-1"))
    }
}
