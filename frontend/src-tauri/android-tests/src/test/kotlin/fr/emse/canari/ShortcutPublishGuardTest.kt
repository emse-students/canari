package fr.emse.canari

import app.tauri.gallery.ShortcutPublishGuard
import app.tauri.gallery.ShortcutPublishGuard.Outcome
import org.junit.Assert.assertEquals
import org.junit.Test

/** A shortcut published by a message in flight at sign-out must not outlive the erase. */
class ShortcutPublishGuardTest {
    @Test
    fun aSignedInAccountThatStaysPublishes() {
        var withdrawn = false
        val out = ShortcutPublishGuard.publish({ "alice" }, { true }, { withdrawn = true; true })
        assertEquals(Outcome.PUBLISHED, out)
        assertEquals(false, withdrawn)
    }

    @Test
    fun nobodySignedInPublishesNothing() {
        var published = false
        val out = ShortcutPublishGuard.publish({ null }, { published = true; true }, { true })
        assertEquals(Outcome.REFUSED_SIGNED_OUT, out)
        assertEquals(false, published)
    }

    /** The interleaving: the sign-out lands while the platform is taking the shortcut. */
    @Test
    fun aSignOutDuringThePublishWithdrawsTheShortcut() {
        var account: String? = "alice"
        var withdrawn = false
        val out = ShortcutPublishGuard.publish(
            owner = { account },
            publish = { account = null; true },
            withdraw = { withdrawn = true; true },
        )
        assertEquals(Outcome.WITHDRAWN, out)
        assertEquals(true, withdrawn)
    }

    @Test
    fun anotherAccountSigningInDuringThePublishWithdrawsItToo() {
        var account: String? = "alice"
        val out = ShortcutPublishGuard.publish({ account }, { account = "bob"; true }, { true })
        assertEquals(Outcome.WITHDRAWN, out)
    }

    @Test
    fun aFailedWithdrawalIsReportedNotHidden() {
        var account: String? = "alice"
        val out = ShortcutPublishGuard.publish({ account }, { account = null; true }, { false })
        assertEquals(Outcome.WITHDRAWAL_FAILED, out)
    }

    @Test
    fun aPlatformRefusalNeedsNoWithdrawal() {
        var withdrawn = false
        val out = ShortcutPublishGuard.publish({ "alice" }, { false }, { withdrawn = true; true })
        assertEquals(Outcome.REFUSED_BY_PLATFORM, out)
        assertEquals(false, withdrawn)
    }
}
