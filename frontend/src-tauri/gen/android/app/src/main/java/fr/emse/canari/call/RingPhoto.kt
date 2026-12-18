package fr.emse.canari.call

/**
 * THE CALLER'S PHOTO ON THE NATIVE RING: DRAWN IN THE FIRST POST OR NOT AT ALL (2026-12-18).
 *
 * WHY: the ring is the notification's own looping sound (`FLAG_INSISTENT` on the `canari_calls_v3`
 * channel). Posting the SAME notification id again - which is what drawing the photo afterwards did,
 * 20 ms after the first post when the photo was cached - makes Android's `RingtonePlayer` stop the
 * sound it had just started ("About to release MediaPlayer ... due to notif cancelled", measured on a
 * Mi 9T, Android 16, 2026-12-18): the phone rang for under a second, then stayed silent for the rest
 * of the 60 s window, with the call screen and the vibration intact. So a ring is posted ONCE, and
 * what decides the photo is only what is already on the phone.
 *
 * No Android import is allowed here (compiled by the plain-JVM `android-tests` project).
 */
object RingPhoto {
    /** What the photo cache knows of the caller, without the network. */
    enum class Cache { HIT, ABSENT, MISS }

    /** What the ring does with the photo. */
    enum class Plan {
        /** The cached photo is in the FIRST post. */
        IN_FIRST_POST,

        /** No photo on this ring (the caller is not named, or has none); nothing to fetch. */
        NONE,

        /** No photo on this ring; it is fetched AFTER the post into the cache, for the next call, and never re-posted. */
        NONE_WARM_CACHE,
    }

    /** [named]: this phone has named the caller (a photo is fetched only for a caller it has named). */
    fun plan(named: Boolean, cache: Cache): Plan = when {
        !named -> Plan.NONE
        cache == Cache.HIT -> Plan.IN_FIRST_POST
        cache == Cache.ABSENT -> Plan.NONE
        else -> Plan.NONE_WARM_CACHE
    }
}
