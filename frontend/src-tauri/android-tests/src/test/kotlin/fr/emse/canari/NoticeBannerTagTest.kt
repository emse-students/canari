package fr.emse.canari

import fr.emse.canari.push.NoticeBannerTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The tag of a notice banner round-trips its deep link, and only notices' tags are read back. */
class NoticeBannerTagTest {

    @Test
    fun `a deep link round-trips through its tag`() {
        for (link in listOf(
            "fr.emse.canari://bookings",
            "fr.emse.canari://follow-requests",
            "fr.emse.canari://post/abc",
            "fr.emse.canari://form/42",
        )) {
            assertEquals(link, NoticeBannerTag.deepLinkOf(NoticeBannerTag.of(link)))
        }
    }

    @Test
    fun `a post's comments share one tag, so its one live notification is replaced in place`() {
        assertEquals(
            NoticeBannerTag.of("fr.emse.canari://post/abc?comment=one"),
            NoticeBannerTag.of("fr.emse.canari://post/abc?comment=two"),
        )
        assertEquals("fr.emse.canari://post/abc", NoticeBannerTag.deepLinkOf(NoticeBannerTag.of("fr.emse.canari://post/abc?comment=one")))
    }

    @Test
    fun `a tag that is not a notice's names no link`() {
        assertNull(NoticeBannerTag.deepLinkOf(null))
        assertNull(NoticeBannerTag.deepLinkOf("reaction:abc"))
        assertNull(NoticeBannerTag.deepLinkOf(""))
    }

    @Test
    fun `two links never share a tag`() {
        assertNotEquals(
            NoticeBannerTag.of("fr.emse.canari://bookings"),
            NoticeBannerTag.of("fr.emse.canari://calendar"),
        )
    }
}
