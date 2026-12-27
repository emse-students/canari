package fr.emse.canari

import fr.emse.canari.push.ReactionBanner
import org.junit.Assert.assertEquals
import org.junit.Test

/** The bound on a banner's history drops reaction lines before any message line. */
class ReactionBannerBoundTest {
    private fun bound(lines: List<String>, max: Int) = ReactionBanner.bounded(lines, max) { it.startsWith("r") }

    @Test
    fun `under the bound nothing is dropped`() {
        assertEquals(listOf("m1", "r1"), bound(listOf("m1", "r1"), 3))
    }

    @Test
    fun `reactions go first, oldest first, and order is kept`() {
        assertEquals(listOf("m1", "m2", "r2", "m3"), bound(listOf("m1", "r1", "m2", "r2", "m3"), 4))
        assertEquals(listOf("m1", "m2", "m3"), bound(listOf("m1", "r1", "m2", "r2", "m3"), 3))
    }

    @Test
    fun `only when no reaction is left does the oldest message go`() {
        assertEquals(listOf("m2", "m3"), bound(listOf("m1", "r1", "m2", "m3"), 2))
    }
}
