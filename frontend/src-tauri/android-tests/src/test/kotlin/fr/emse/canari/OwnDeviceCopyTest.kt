package fr.emse.canari

import fr.emse.canari.push.OwnDeviceCopy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which silent pushes are this account's own message from another device, and owe the cache a row. */
class OwnDeviceCopyTest {
    private val me = "11111111-aaaa-bbbb-cccc-000000000001"

    private fun caches(
        silent: Boolean = true,
        sender: String = me,
        mine: String? = me,
        type: String? = "text",
        id: String? = "m1",
    ) = OwnDeviceCopy.cachesRow(silent, sender, mine, type, id)

    @Test
    fun anOwnMessageFromAnotherDeviceIsCached() {
        for (type in listOf("text", "reply", "media", "poll")) assertTrue(type, caches(type = type))
    }

    @Test
    fun theAccountIsMatchedWhateverTheCase() {
        assertTrue(caches(sender = me.uppercase()))
    }

    @Test
    fun aVisiblePushIsNotThisRulesBusiness() {
        assertFalse(caches(silent = false))
    }

    @Test
    fun aSilentMessageOfSomeoneElseIsNeverCached() {
        // A muted conversation or a disabled category: what the member silenced stays out of their badge.
        assertFalse(caches(sender = "22222222-aaaa-bbbb-cccc-000000000002"))
    }

    @Test
    fun anUnreadablePushContextCachesNothing() {
        assertFalse(caches(mine = null))
        assertFalse(caches(mine = ""))
    }

    @Test
    fun onlyAMessageBubbleIsARow() {
        for (type in listOf("reaction", "system", "call_invite", "call_control", "graine_key_material", "", null)) {
            assertFalse("type=$type", caches(type = type))
        }
        assertEquals(setOf("text", "reply", "media", "poll"), OwnDeviceCopy.ROW_TYPES)
    }

    @Test
    fun aFrameWithoutAnIdCannotBeACacheKey() {
        assertFalse(caches(id = null))
        assertFalse(caches(id = ""))
    }
}
