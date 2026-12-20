package fr.emse.canari

import fr.emse.canari.avatar.avatarFileStem
import fr.emse.canari.avatar.iconSampleSize
import fr.emse.canari.mail.FaceMiss
import fr.emse.canari.mail.FaceMissLog
import fr.emse.canari.mail.NativeInboxItem
import fr.emse.canari.mail.NativeNoticeTexts
import fr.emse.canari.mail.faceAddressesJson
import fr.emse.canari.mail.faceAddressesOf
import fr.emse.canari.mail.faceMemberIdOrNull
import fr.emse.canari.mail.faceMemberOf
import fr.emse.canari.mail.facesEraseWanted
import fr.emse.canari.mail.isFaceMemberId
import fr.emse.canari.mail.mailNoticeOf
import fr.emse.canari.mail.nativeNoticeOf
import fr.emse.canari.mail.parseFaces
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The new-mail notice's face (D13, mail-client.md): the avatar icon's rules shared with the chat push,
 * the sealed map's read side and the miss log. Nothing here touches Android or the network.
 */
class MailFacesTest {

    private fun item(id: String, address: String?) =
        NativeInboxItem(id, "c1", "Bob", address, "Sujet", unread = true)

    private val texts = NativeNoticeTexts("Inconnu", "(sans objet)", "Nouveau mail")

    @Test
    fun `the face file stem is the one the page mirrors under`() {
        assertEquals("avatar_user-1_A", avatarFileStem("user-1_A"))
        assertEquals("avatar_a_b_c", avatarFileStem("a.b@c"))
        assertEquals("avatar_" + "x".repeat(40), avatarFileStem("x".repeat(60)))
    }

    @Test
    fun `the decode bound is the smallest power of two still at or above the icon`() {
        assertEquals(1, iconSampleSize(100, 128))
        assertEquals(1, iconSampleSize(255, 128))
        assertEquals(2, iconSampleSize(256, 128))
        assertEquals(8, iconSampleSize(1100, 128))
        assertEquals(16, iconSampleSize(3000, 128))
    }

    @Test
    fun `only distinct non blank sender addresses are asked of the map`() {
        val items = listOf(item("1", "a@etu.emse.fr"), item("2", " a@etu.emse.fr "), item("3", null), item("4", " "), item("5", "b@emse.fr"))
        assertEquals(listOf("a@etu.emse.fr", "b@emse.fr"), faceAddressesOf(items))
        assertEquals("""["a@etu.emse.fr","b@emse.fr"]""", faceAddressesJson(faceAddressesOf(items)))
    }

    @Test
    fun `the maps answer is read as addresses to allowed member ids and anything else is empty`() {
        val faces = parseFaces("""{"a@etu.emse.fr":"member-1","evil@etu.emse.fr":"../x","b@emse.fr":""}""")
        assertEquals(mapOf("a@etu.emse.fr" to "member-1"), faces)
        assertEquals(emptyMap<String, String>(), parseFaces("{}"))
        assertNull("a body that is not JSON is unreadable (null, so the caller says so), never a crash", parseFaces("not json"))
        assertEquals("member-1", faceMemberOf(" a@etu.emse.fr ", faces.orEmpty()))
        assertNull(faceMemberOf("stranger@etu.emse.fr", faces.orEmpty()))
        assertNull(faceMemberOf(null, faces.orEmpty()))
    }

    @Test
    fun `a member id names a file only through the allowlist`() {
        assertTrue(isFaceMemberId("a1_B-2.c@d"))
        for (bad in listOf("", "../x", "a/b", "a b", "a?b", "x".repeat(256))) assertFalse(bad, isFaceMemberId(bad))
        assertNull(faceMemberIdOrNull("../x"))
        assertEquals("ok", faceMemberIdOrNull("ok"))
        assertNull(faceMemberIdOrNull(null))
    }

    @Test
    fun `a forget erases the map with the cursor, and always when it does not know the account`() {
        assertTrue(facesEraseWanted(alsoCursor = true, userId = "alice"))
        assertTrue("the switch off and D8 erase every account's", facesEraseWanted(alsoCursor = false, userId = null))
        assertTrue(facesEraseWanted(alsoCursor = true, userId = null))
        assertFalse("a forget that keeps the cursor keeps the map", facesEraseWanted(alsoCursor = false, userId = "alice"))
    }

    @Test
    fun `a notice carries its members id only when the id is an allowed one`() {
        val ok = mailNoticeOf(5, "Bob", "Sujet", "Nouveau mail", "fr.emse.canari://mail/c1", "member-1").getOrThrow()
        assertEquals("member-1", ok.memberId)
        val bad = mailNoticeOf(5, "Bob", "Sujet", "Nouveau mail", "fr.emse.canari://mail/c1", "../x").getOrThrow()
        assertNull("a bad id is no face, and the mail still shows", bad.memberId)
        assertNull(mailNoticeOf(5, "Bob", "Sujet", "Nouveau mail", "fr.emse.canari://mail/c1").getOrThrow().memberId)
    }

    @Test
    fun `the native notice of an item takes the member the map named`() {
        val n = nativeNoticeOf(item("12", "a@etu.emse.fr"), texts, "member-1")!!.getOrThrow()
        assertEquals("member-1", n.memberId)
        assertNull(nativeNoticeOf(item("12", "a@etu.emse.fr"), texts)!!.getOrThrow().memberId)
    }

    @Test
    fun `a miss is said once per reason`() {
        val log = FaceMissLog()
        assertTrue(log.first(FaceMiss.UNKNOWN_SENDER))
        assertFalse(log.first(FaceMiss.UNKNOWN_SENDER))
        assertTrue("another reason is its own line", log.first(FaceMiss.NO_FILE))
        assertFalse(log.first(FaceMiss.NO_FILE))
    }
}
