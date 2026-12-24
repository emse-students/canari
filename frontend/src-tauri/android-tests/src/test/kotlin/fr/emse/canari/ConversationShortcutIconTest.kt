package fr.emse.canari

import fr.emse.canari.push.ConversationShortcutIcon
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The arguments a conversation shortcut is published with, decided for a group and for a DM. */
class ConversationShortcutIconTest {
    private val sender = "sender-face"
    private val senderPerson = "sender-person"
    private val group = "group-picture"
    private val placeholder = "group-initials"

    private fun plan(isGroup: Boolean, picture: String?) =
        ConversationShortcutIcon.plan(isGroup, sender, senderPerson, { picture }, { placeholder })

    @Test
    fun aGroupWithACachedPictureShowsThePictureAndNoPerson() {
        val p = plan(true, group)
        assertEquals(group, p.icon)
        assertNull(p.person)
    }

    @Test
    fun aGroupWithoutAPictureShowsThePlaceholderNeverTheSenderNorItsPerson() {
        val p = plan(true, null)
        assertEquals(placeholder, p.icon)
        assertNotEquals(sender, p.icon)
        assertNull(p.person)
    }

    @Test
    fun aDirectMessageKeepsThePeersFaceAndPerson() {
        val p = plan(false, group)
        assertEquals(sender, p.icon)
        assertEquals(senderPerson, p.person)
    }

    @Test
    fun theSourceOfThePictureIsNamedForTheRecordedLine() {
        assertEquals(ConversationShortcutIcon.Source.GROUP_PICTURE, plan(true, group).source)
        assertEquals(ConversationShortcutIcon.Source.INITIALS, plan(true, null).source)
        assertEquals(ConversationShortcutIcon.Source.SENDER_FACE, plan(false, group).source)
        assertEquals(
            listOf("group-picture", "initials", "sender-face", "large-icon"),
            ConversationShortcutIcon.Source.entries.map { it.token },
        )
    }

    @Test
    fun aDirectMessageNeverAsksForAGroupPicture() {
        var asked = false
        ConversationShortcutIcon.plan(false, sender, senderPerson, { asked = true; group }, { placeholder })
        assertFalse(asked)
    }

    @Test
    fun thePlaceholderIsNotDrawnWhenThePictureIsThere() {
        var drawn = false
        ConversationShortcutIcon.plan(true, sender, senderPerson, { group }, { drawn = true; placeholder })
        assertFalse(drawn)
    }

    @Test
    fun aMissingStatementGivesNoPictureAndAsksNothing() {
        var cacheAsked = false
        val picture = ConversationShortcutIcon.groupPicture<String>({ null }, { cacheAsked = true; group }, { })
        assertNull(picture)
        assertFalse(cacheAsked)
    }

    @Test
    fun aStatedPictureIsReadFromTheCache() {
        assertEquals(group, ConversationShortcutIcon.groupPicture({ "m1" }, { if (it == "m1") group else null }, { }))
    }

    @Test
    fun anUnreadableStoreIsSaidAndGivesNoPicture() {
        val said = mutableListOf<Exception>()
        val picture = ConversationShortcutIcon.groupPicture<String>({ throw IllegalStateException("bad") }, { group }, { said.add(it) })
        assertNull(picture)
        assertEquals(1, said.size)
    }

    @Test
    fun anUnreadableCacheIsSaidAndGivesNoPicture() {
        val said = mutableListOf<Exception>()
        val picture = ConversationShortcutIcon.groupPicture<String>({ "m1" }, { throw IllegalStateException("io") }, { said.add(it) })
        assertNull(picture)
        assertTrue(said.size == 1)
    }
}
