package fr.emse.canari

import fr.emse.canari.push.ConversationShortcutIcon
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals

class ConversationShortcutIconTest {
    private val sender = "sender-face"
    private val group = "group-picture"
    private val placeholder = "group-initials"

    @Test
    fun aGroupWithACachedPictureShowsThePicture() {
        assertEquals(group, ConversationShortcutIcon.choose(true, sender, group) { placeholder })
    }

    @Test
    fun aGroupWithoutAPictureShowsThePlaceholderNeverTheSender() {
        val icon = ConversationShortcutIcon.choose(true, sender, null) { placeholder }
        assertEquals(placeholder, icon)
        assertNotEquals(sender, icon)
    }

    @Test
    fun aDirectMessageKeepsThePeersFace() {
        assertEquals(sender, ConversationShortcutIcon.choose(false, sender, group) { placeholder })
    }

    @Test
    fun thePlaceholderIsNotDrawnWhenThePictureIsThere() {
        var drawn = false
        ConversationShortcutIcon.choose(true, sender, group) { drawn = true; placeholder }
        assertEquals(false, drawn)
    }
}
