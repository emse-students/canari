package fr.emse.canari

import fr.emse.canari.share.ShareRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A share is untrusted input from another app: what it may make us copy, and how much of it the
 * page will later read into memory.
 */
class ShareRulesTest {
    private val pkg = "fr.emse.canari"

    @Test
    fun aFileMayTakeTheFullCeilingWhenNothingIsKeptYet() {
        assertEquals(ShareRules.MAX_FILE_BYTES, ShareRules.nextFileCeiling(0))
    }

    @Test
    fun theTotalBoundsTheNextFileOnceTheShareIsLarge() {
        val kept = ShareRules.MAX_TOTAL_BYTES - 10
        assertEquals(10L, ShareRules.nextFileCeiling(kept))
    }

    @Test
    fun aFullShareRefusesTheNextFileUnread() {
        assertTrue(ShareRules.nextFileCeiling(ShareRules.MAX_TOTAL_BYTES) <= 0)
    }

    @Test
    fun theCeilingsKeepWhatThePageReadsBounded() {
        assertTrue(ShareRules.MAX_FILE_BYTES <= ShareRules.MAX_TOTAL_BYTES)
        assertTrue(ShareRules.MAX_TOTAL_BYTES <= 300L * 1024 * 1024)
    }

    @Test
    fun aPickedVideoHasNoCeilingBecauseItsEncoderReadsItByRanges() {
        // A camera clip over 200 MB was always sendable from the composer: a ceiling here would
        // hand it over empty and the page would call it unreadable.
        assertEquals(null, ShareRules.pickCeiling("video/mp4"))
        assertEquals(null, ShareRules.pickCeiling("video/quicktime"))
    }

    @Test
    fun anyOtherPickKeepsTheShareCeiling() {
        assertEquals(ShareRules.MAX_FILE_BYTES, ShareRules.pickCeiling("application/pdf"))
        assertEquals(ShareRules.MAX_FILE_BYTES, ShareRules.pickCeiling("image/jpeg"))
        assertEquals(ShareRules.MAX_FILE_BYTES, ShareRules.pickCeiling("application/octet-stream"))
    }

    @Test
    fun ourOwnFileProviderIsRefused() {
        assertTrue(ShareRules.isOwnAuthority("fr.emse.canari.fileprovider", pkg))
        assertTrue(ShareRules.isOwnAuthority("fr.emse.canari", pkg))
        assertTrue(ShareRules.isOwnAuthority("com.other;fr.emse.canari.fileprovider", pkg))
    }

    private val fp = "fr.emse.canari.fileprovider"
    private val token = "0123456789abcdef0123456789abcdef"

    /** The token of `content://<authority><encodedPath>`, through the URI parser the JDK has. */
    private fun tokenOf(authority: String?, encodedPath: String): String? =
        ShareRules.sharedOutToken(authority, encodedPath, pkg)

    @Test
    fun theFileCanariJustSharedOutIsTakenBackUnderItsToken() {
        // "Partager" on a message, then a Canari conversation in the system sheet: the stream is
        // our own FileProvider's `share_out/<token>/<name>` (read on the Mi 9T, 2026-12-03).
        assertEquals(token, tokenOf(fp, "/share_out/$token/vocal_1.m4a"))
        assertTrue(ShareRules.takesBack(token, token))
    }

    @Test
    fun aWellFormedUriWithTheWrongOrAReusedTokenIsRefused() {
        val other = "fedcba9876543210fedcba9876543210"
        // Shape accepted, permission refused: the record names another share...
        assertEquals(other, tokenOf(fp, "/share_out/$other/photo.jpg"))
        assertFalse(ShareRules.takesBack(other, token))
        // ...or none at all: consumed by the first intake, so a replay takes nothing.
        assertFalse(ShareRules.takesBack(token, null))
        // A record that is not a token takes nothing back, even when presented verbatim.
        assertFalse(ShareRules.takesBack("", ""))
        assertFalse(ShareRules.takesBack("not-a-token", "not-a-token"))
    }

    @Test
    fun theUriIsReadThroughARealParser() {
        val parsed = java.net.URI("content://$fp/share_out/$token/vocal%20note.m4a")
        assertEquals(token, tokenOf(parsed.authority, parsed.rawPath))
        assertEquals(listOf("share_out", token, "vocal note.m4a"), ShareRules.pathSegmentsOf(parsed.rawPath))
        // An encoded separator is decoded INTO the name segment, then refused there.
        val climbing = java.net.URI("content://$fp/share_out/$token/..%2F..%2Fx")
        assertEquals(null, tokenOf(climbing.authority, climbing.rawPath))
    }

    @Test
    fun everyOtherOwnUriStaysRefused() {
        // Other roots of the same provider: the gallery staging, the picker's inbox.
        assertEquals(null, tokenOf(fp, "/tauri_cache/$token/x.jpg"))
        assertEquals(null, tokenOf(fp, "/picked_inbox/$token/x.jpg"))
        // The old shape, with no token, and a malformed token.
        assertEquals(null, tokenOf(fp, "/share_out/vocal_1.m4a"))
        assertEquals(null, tokenOf(fp, "/share_out/${token.uppercase()}/a.jpg"))
        assertEquals(null, tokenOf(fp, "/share_out/${token}0/a.jpg"))
        assertEquals(null, tokenOf(fp, "/share_out/../a.jpg"))
        // Anything that is not exactly one plain name under the token.
        assertEquals(null, tokenOf(fp, "/share_out/$token"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/a/b"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/.."))
        assertEquals(null, tokenOf(fp, "/share_out/$token/."))
        assertEquals(null, tokenOf(fp, "/share_out/$token/..%5Cx"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/bad%"))
        // NUL and the other control characters, raw or encoded.
        assertEquals(null, tokenOf(fp, "/share_out/$token/a%00.jpg"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/a\u0000.jpg"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/a%0A.jpg"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/a%1F.jpg"))
        assertEquals(null, tokenOf(fp, "/share_out/$token/a%7F.jpg"))
        // A lookalike root: a Cyrillic o in `share_оut`, raw and encoded.
        assertEquals(null, tokenOf(fp, "/share_\u043Eut/$token/a.jpg"))
        assertEquals(null, tokenOf(fp, "/share_%D0%BEut/$token/a.jpg"))
        // Another authority of ours, an uppercase spelling, a lookalike, a list, none.
        assertEquals(null, tokenOf("fr.emse.canari", "/share_out/$token/a.jpg"))
        assertEquals(null, tokenOf("FR.EMSE.CANARI.FILEPROVIDER", "/share_out/$token/a.jpg"))
        assertEquals(null, tokenOf("fr.emse.canari.files", "/share_out/$token/a.jpg"))
        assertEquals(null, tokenOf("com.other;$fp", "/share_out/$token/a.jpg"))
        assertEquals(null, tokenOf(null, "/share_out/$token/a.jpg"))
    }

    @Test
    fun anUppercaseSpellingOfOurAuthorityIsStillOurs() {
        assertTrue(ShareRules.isOwnAuthority("FR.EMSE.CANARI.FILEPROVIDER", pkg))
        assertTrue(ShareRules.isOwnAuthority("Fr.Emse.Canari", pkg))
    }

    @Test
    fun aMissingAuthorityIsRefused() {
        assertTrue(ShareRules.isOwnAuthority(null, pkg))
        assertTrue(ShareRules.isOwnAuthority("", pkg))
    }

    @Test
    fun anotherAppsProviderIsAccepted() {
        assertFalse(ShareRules.isOwnAuthority("com.google.android.apps.photos.contentprovider", pkg))
        // A prefix that is not a dot-separated child is someone else's package.
        assertFalse(ShareRules.isOwnAuthority("fr.emse.canarifake.provider", pkg))
    }

    @Test
    fun aUriUnderAGrantWeHoldIsRefused() {
        val grants = listOf("content://com.android.externalstorage.documents/tree/primary%3ADocuments")
        assertTrue(
            ShareRules.coveredByHeldGrant(
                "content://com.android.externalstorage.documents/tree/primary%3ADocuments%2Fsecret.pdf",
                grants
            )
        )
        assertTrue(ShareRules.coveredByHeldGrant(grants[0], grants))
    }

    @Test
    fun aUriOutsideEveryHeldGrantIsAccepted() {
        val grants = listOf("content://com.android.externalstorage.documents/tree/primary%3ADocuments")
        assertFalse(ShareRules.coveredByHeldGrant("content://media/external/images/media/42", grants))
        assertFalse(ShareRules.coveredByHeldGrant("content://media/external/images/media/42", emptyList()))
    }

    @Test
    fun emptyingTheLastShareOutRemovesTheTokenItsTmpAndEveryShare() {
        val cache = java.nio.file.Files.createTempDirectory("share-out").toFile()
        try {
            val token = "0123456789abcdef0123456789abcdef"
            val dir = java.io.File(java.io.File(cache, ShareRules.SHARE_OUT_ROOT), token)
            assertTrue(dir.mkdirs())
            java.io.File(dir, "vocal.m4a").writeText("plaintext")
            java.io.File(cache, ShareRules.SHARE_OUT_TOKEN_FILE).writeText(token)
            java.io.File(cache, "${ShareRules.SHARE_OUT_TOKEN_FILE}.tmp").writeText(token)
            val unrelated = java.io.File(cache, "shared_inbox").apply { mkdirs() }
            assertEquals(0, ShareRules.emptySharedOut(cache))
            assertFalse(java.io.File(cache, ShareRules.SHARE_OUT_TOKEN_FILE).exists())
            assertFalse(java.io.File(cache, "${ShareRules.SHARE_OUT_TOKEN_FILE}.tmp").exists())
            assertFalse(dir.exists())
            assertTrue("only share_out and its token are touched", unrelated.exists())
            // Nothing left to empty is not a failure.
            assertEquals(0, ShareRules.emptySharedOut(cache))
        } finally {
            cache.deleteRecursively()
        }
    }
}
