package fr.emse.canari

import fr.emse.canari.push.GroupPictureAnswer
import fr.emse.canari.push.GroupPictureAnswer.Verdict
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a background join does with the picture id the membership answer states. */
class GroupPictureAnswerTest {

    @Test
    fun aMediaIdIsKept() {
        assertEquals(Verdict.Picture("3f2b8c1e-0a5d-4c11-9f0e-7a1b2c3d4e5f"), GroupPictureAnswer.read("3f2b8c1e-0a5d-4c11-9f0e-7a1b2c3d4e5f"))
        assertEquals(Verdict.Picture("avatar_1-b"), GroupPictureAnswer.read("avatar_1-b"))
    }

    @Test
    fun noPictureIsNotAnError() {
        assertEquals(Verdict.None, GroupPictureAnswer.read(null))
        assertEquals(Verdict.None, GroupPictureAnswer.read(""))
    }

    @Test
    fun anIdOfTheWrongShapeIsRefusedWithoutBeingEchoed() {
        // It would be concatenated into a media route: a path, a query or a blank must never pass.
        for (bad in listOf("../etc/passwd", "a/b", "id?x=1", "id with space", "a".repeat(129), "id\n", ".", "..", "a.b")) {
            val verdict = GroupPictureAnswer.read(bad)
            assertTrue(bad, verdict is Verdict.Refused)
            assertEquals("length=${bad.length}", (verdict as Verdict.Refused).shape)
        }
    }
}
