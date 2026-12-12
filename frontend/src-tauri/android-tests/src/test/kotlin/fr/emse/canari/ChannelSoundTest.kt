package fr.emse.canari

import fr.emse.canari.sound.ChannelSound
import fr.emse.canari.sound.ChannelSound.Audit
import fr.emse.canari.sound.ChannelSound.Carry
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * A channel's sound is stored as a URI and never changes. The numeric form
 * (`android.resource://pkg/2131623936`) froze an id a later build renumbered, so the phones played the
 * default sound (measured on the Mi 9T, 2026-12-09): the URI is built BY NAME.
 */
class ChannelSoundTest {
    private val pkg = "fr.emse.canari"

    @Test
    fun `the uri names the raw file and carries no numeric id`() {
        assertEquals("android.resource://fr.emse.canari/raw/canari_ring", ChannelSound.uri(pkg, ChannelSound.RAW_RING))
        assertEquals("android.resource://fr.emse.canari/raw/canari_gazouillis_message", ChannelSound.uri(pkg, ChannelSound.RAW_MESSAGE))
    }

    @Test
    fun `a fresh channel gets the house sound`() {
        assertEquals(Carry.OURS, ChannelSound.carry(false, null, pkg))
    }

    @Test
    fun `a stale numeric resource uri is ours, not the users choice`() {
        assertEquals(Carry.OURS, ChannelSound.carry(true, "android.resource://fr.emse.canari/2131623936", pkg))
    }

    @Test
    fun `the system default an unresolved id falls back to is not the users choice either`() {
        assertEquals(Carry.OURS, ChannelSound.carry(true, "content://settings/system/notification_sound", pkg))
        assertEquals(Carry.OURS, ChannelSound.carry(true, "content://settings/system/ringtone", pkg))
    }

    @Test
    fun `a sound the user picked is carried, and None stays None`() {
        assertEquals(Carry.CUSTOM, ChannelSound.carry(true, "content://media/internal/audio/media/42", pkg))
        assertEquals(Carry.SILENT, ChannelSound.carry(true, null, pkg))
    }

    @Test
    fun `another apps resource uri is a choice of the user`() {
        assertEquals(Carry.CUSTOM, ChannelSound.carry(true, "android.resource://other.app/raw/x", pkg))
    }

    @Test
    fun `importance is the users when they changed it, else the default`() {
        assertEquals(2, ChannelSound.carriedImportance(4, 2, true))
        assertEquals(4, ChannelSound.carriedImportance(4, 4, false))
        assertEquals(4, ChannelSound.carriedImportance(4, 3, false))
        assertEquals(4, ChannelSound.carriedImportance(4, null, null))
        // Android 9 cannot say who set it: anything but the default is read as the user's.
        assertEquals(2, ChannelSound.carriedImportance(4, 2, null))
        assertEquals(4, ChannelSound.carriedImportance(4, 4, null))
        // Blocked stays blocked.
        assertEquals(0, ChannelSound.carriedImportance(4, 0, true))
    }

    @Test
    fun `the startup audit accuses a numeric id and the system default and trusts the name`() {
        val expected = ChannelSound.RAW_MENTION
        assertEquals(Audit.OK, ChannelSound.audit(ChannelSound.uri(pkg, expected), pkg, expected))
        assertEquals(Audit.STALE_OWN, ChannelSound.audit("android.resource://fr.emse.canari/2131623936", pkg, expected))
        assertEquals(Audit.STALE_OWN, ChannelSound.audit(ChannelSound.uri(pkg, ChannelSound.RAW_MESSAGE), pkg, expected))
        assertEquals(Audit.SYSTEM_DEFAULT, ChannelSound.audit("content://settings/system/notification_sound", pkg, expected))
        assertEquals(Audit.USER_SILENT, ChannelSound.audit(null, pkg, expected))
        assertEquals(Audit.USER_CUSTOM, ChannelSound.audit("content://media/internal/audio/media/42", pkg, expected))
    }
}
