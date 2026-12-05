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
    fun `the listing reads only the notices' tags, one per link with its latest post time`() {
        val banners = listOf(
            NoticeBannerTag.of("fr.emse.canari://bookings") to 100L,
            null to 150L,
            "reaction:abc" to 160L,
            NoticeBannerTag.of("fr.emse.canari://post/abc?comment=one") to 200L,
            // A second banner under the bookings tag (a fresh id per push): one line, its later time.
            NoticeBannerTag.of("fr.emse.canari://bookings") to 300L,
        )
        assertEquals(
            listOf(
                NoticeBannerTag.Listed("fr.emse.canari://bookings", 300L),
                NoticeBannerTag.Listed("fr.emse.canari://post/abc", 200L),
            ),
            NoticeBannerTag.standing(banners),
        )
    }

    @Test
    fun `the listing round-trips through the one string the Rust door carries`() {
        val listed = listOf(
            NoticeBannerTag.Listed("fr.emse.canari://bookings", 1000L),
            NoticeBannerTag.Listed("fr.emse.canari://post/abc", 2000L),
        )
        val encoded = NoticeBannerTag.encode(listed)
        // The very string `notice_link_wire_tests` (commands/notifications.rs) decodes.
        assertEquals("1000\tfr.emse.canari://bookings\n2000\tfr.emse.canari://post/abc", encoded)
        assertEquals(
            NoticeBannerTag.Decoded(mapOf("fr.emse.canari://bookings" to 1000L, "fr.emse.canari://post/abc" to 2000L), 0),
            NoticeBannerTag.decode(encoded),
        )
        assertTrue(NoticeBannerTag.decode("").bounds.isEmpty())
        assertEquals(2, NoticeBannerTag.decode("x\tfr.emse.canari://a\nno-tab").malformedCount)
    }

    @Test
    fun `a removal takes the seen link's banners listed then, and nothing posted after or not a notice's`() {
        // (tag, id, postTime): two banners under one link, a message banner, a tag-shaped link, another
        // notice, and a bookings banner posted AFTER the listing (its row is not seen yet).
        data class B(val tag: String?, val id: Int, val at: Long)
        val standing = listOf(
            B(NoticeBannerTag.of("fr.emse.canari://bookings"), 1, 100L),
            B(NoticeBannerTag.of("fr.emse.canari://bookings"), 2, 300L),
            B(null, 3, 100L),
            B("fr.emse.canari://bookings", 4, 100L),
            B(NoticeBannerTag.of("fr.emse.canari://calendar"), 5, 100L),
            B(NoticeBannerTag.of("fr.emse.canari://bookings"), 6, 301L),
        )
        val gone = NoticeBannerTag.toWithdraw(standing, { it.tag }, { it.at }, mapOf("fr.emse.canari://bookings" to 300L))
        assertEquals(listOf(1, 2), gone.map { it.id })
        assertTrue(NoticeBannerTag.toWithdraw(standing, { it.tag }, { it.at }, emptyMap()).isEmpty())
    }

    @Test
    fun `two links never share a tag`() {
        assertNotEquals(
            NoticeBannerTag.of("fr.emse.canari://bookings"),
            NoticeBannerTag.of("fr.emse.canari://calendar"),
        )
    }
}
