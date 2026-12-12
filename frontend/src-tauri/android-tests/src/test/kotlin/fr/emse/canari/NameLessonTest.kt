package fr.emse.canari

import fr.emse.canari.push.NameLesson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** When a decrypted push teaches the names copy (`NameLesson`): a statement, never for a declared DM. */
class NameLessonTest {
    private val statement = """{"event":"groupNamed","data":"AQ==","sentAt":1}"""

    @Test
    fun `a statement on a group push is owed to the copy`() {
        assertEquals(statement, NameLesson.owed(statement, declaredGroup = true))
    }

    @Test
    fun `an undeclared kind still learns - undeclared is a server fault, healed at the next restatement`() {
        assertEquals(statement, NameLesson.owed(statement, declaredGroup = null))
    }

    @Test
    fun `a push the server declared a DM never teaches a name`() {
        assertNull(NameLesson.owed(statement, declaredGroup = false))
    }

    @Test
    fun `no statement owes nothing`() {
        assertNull(NameLesson.owed(null, declaredGroup = true))
        assertNull(NameLesson.owed("", declaredGroup = true))
    }
}
