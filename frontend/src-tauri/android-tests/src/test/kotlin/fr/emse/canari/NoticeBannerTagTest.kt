package fr.emse.canari

import fr.emse.canari.push.NoticeBannerTag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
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
    fun `the listing reads only the notices' tags, in order`() {
        val tags = listOf(
            NoticeBannerTag.of("fr.emse.canari://bookings"),
            null,
            "reaction:abc",
            NoticeBannerTag.of("fr.emse.canari://post/abc?comment=one"),
        )
        assertEquals(
            listOf("fr.emse.canari://bookings", "fr.emse.canari://post/abc"),
            NoticeBannerTag.standingLinks(tags),
        )
    }

    @Test
    fun `the links round-trip through the one string the Rust door carries`() {
        val links = listOf("fr.emse.canari://bookings", "fr.emse.canari://post/abc")
        val joined = NoticeBannerTag.joinLinks(links)
        assertEquals("fr.emse.canari://bookings\nfr.emse.canari://post/abc", joined)
        assertEquals(links.toSet(), NoticeBannerTag.splitLinks(joined))
        assertTrue(NoticeBannerTag.splitLinks("").isEmpty())
    }

    @Test
    fun `a removal takes every banner of a seen link and nothing that is not a notice's`() {
        // (tag, id): two banners under one link (a fresh id each push), a message banner, another notice.
        val standing = listOf(
            NoticeBannerTag.of("fr.emse.canari://bookings") to 1,
            NoticeBannerTag.of("fr.emse.canari://bookings") to 2,
            null to 3,
            "fr.emse.canari://bookings" to 4,
            NoticeBannerTag.of("fr.emse.canari://calendar") to 5,
        )
        val gone = NoticeBannerTag.toWithdraw(standing, { it.first }, setOf("fr.emse.canari://bookings"))
        assertEquals(listOf(1, 2), gone.map { it.second })
        assertTrue(NoticeBannerTag.toWithdraw(standing, { it.first }, emptySet()).isEmpty())
    }

    @Test
    fun `two links never share a tag`() {
        assertNotEquals(
            NoticeBannerTag.of("fr.emse.canari://bookings"),
            NoticeBannerTag.of("fr.emse.canari://calendar"),
        )
    }
}
