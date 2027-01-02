package fr.emse.canari

import app.tauri.customtabs.signInLinkVerdict
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * THE PHONE ASKS FOR THE `https` SIGN-IN RETURN ONLY ON A VERIFIED HOST: the GitHub release APK is
 * signed by a key `assetlinks.json` does not list, and its sign-in would never come back.
 */
class SignInLinkVerdictTest {
    private fun state(sdk: Int, allowed: Boolean?, verified: Boolean?): String =
        signInLinkVerdict(sdk, allowed, verified).state

    @Test
    fun `verified only when links are allowed and the host is verified`() {
        assertEquals("verified", state(31, true, true))
        assertEquals("unverified", state(34, true, false))
        assertEquals("unverified", state(34, true, null))
        assertEquals("unverified", state(34, false, true))
    }

    @Test
    fun `below Android 12 or with no answer it is unknown`() {
        assertEquals("unknown", state(30, true, true))
        assertEquals("unknown", state(34, null, null))
    }
}
