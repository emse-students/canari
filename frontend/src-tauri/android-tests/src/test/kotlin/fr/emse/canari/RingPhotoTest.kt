package fr.emse.canari

import fr.emse.canari.call.RingPhoto
import fr.emse.canari.call.RingPhoto.Cache
import fr.emse.canari.call.RingPhoto.Plan
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A ring is posted once: re-posting its notification for the photo stopped its looping sound
 * (measured 2026-12-18), so the photo is in the first post or not on the ring at all.
 */
class RingPhotoTest {
    @Test
    fun `a cached photo is drawn in the first post, never by a second one`() {
        assertEquals(Plan.IN_FIRST_POST, RingPhoto.plan(named = true, cache = Cache.HIT))
    }

    @Test
    fun `an uncached photo is fetched for the next call and never re-posted onto the ring`() {
        assertEquals(Plan.NONE_WARM_CACHE, RingPhoto.plan(named = true, cache = Cache.MISS))
    }

    @Test
    fun `a caller with no photo, or not named, fetches nothing`() {
        assertEquals(Plan.NONE, RingPhoto.plan(named = true, cache = Cache.ABSENT))
        assertEquals(Plan.NONE, RingPhoto.plan(named = false, cache = Cache.HIT))
        assertEquals(Plan.NONE, RingPhoto.plan(named = false, cache = Cache.MISS))
    }
}
