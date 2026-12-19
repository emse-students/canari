package fr.emse.canari

import app.tauri.gallery.ShortcutPublishGuard
import app.tauri.gallery.ShortcutPushFlow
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

    // ---- ConversationShortcuts.push end to end, the signed-in FILE flipping (#4974 item 7) ----

    /** The device in miniature: push_context.json, the record file and the platform's shortcuts. */
    private class Device(account: String?) {
        val signedInFile: java.io.File = java.io.File.createTempFile("push_context", ".json").also { it.deleteOnExit() }
        var record: List<String> = emptyList()
        val platform = mutableSetOf<String>()
        val said = mutableListOf<String>()
        var platformRemovalWorks = true

        init { signIn(account) }

        fun signIn(account: String?) {
            if (account == null) signedInFile.delete() else signedInFile.writeText(account)
        }

        fun owner(): String? = if (signedInFile.exists()) signedInFile.readText() else null

        fun push(id: String, duringPublish: () -> Unit = {}) = ShortcutPushFlow.run(
            id = id,
            ids = record,
            readRecord = { record },
            writeRecord = { record = it; true },
            owner = ::owner,
            publish = { duringPublish(); platform.add(id); true },
            removeFromPlatform = { ids -> if (platformRemovalWorks) { platform.removeAll(ids.toSet()); true } else false },
            say = object : ShortcutPushFlow.Say {
                override fun warn(msg: String) { said += "W $msg" }
                override fun error(msg: String) { said += "E $msg" }
            },
        )
    }

    /** A DM and a sign-out in the same second: the sign-out lands between the platform and the guard. */
    @Test
    fun aSignOutDuringThePushLeavesNothingRecordedNorPublished() {
        val d = Device("alice")
        val out = d.push("canari-conv-1") { d.signIn(null) }
        assertEquals(Outcome.WITHDRAWN, out)
        assertEquals(emptyList<String>(), d.record)
        assertEquals(emptySet<String>(), d.platform)
        assertEquals(true, d.said.any { it.startsWith("W push: the account signed out") })
    }

    @Test
    fun aSignOutBeforeThePushPublishesAndRecordsNothing() {
        val d = Device(null)
        val out = d.push("canari-conv-1")
        assertEquals(Outcome.REFUSED_SIGNED_OUT, out)
        assertEquals(emptyList<String>(), d.record)
        assertEquals(emptySet<String>(), d.platform)
    }

    @Test
    fun anotherAccountSigningInDuringThePushIsNotInheritedEither() {
        val d = Device("alice")
        d.record = listOf("canari-conv-0")
        d.platform.add("canari-conv-0")
        val out = d.push("canari-conv-1") { d.signIn("bob") }
        assertEquals(Outcome.WITHDRAWN, out)
        assertEquals(listOf("canari-conv-0"), d.record)
        assertEquals(setOf("canari-conv-0"), d.platform)
    }

    /** The platform cannot withdraw: the id stays RECORDED so the next clear can still name it. */
    @Test
    fun aWithdrawalThatFailsKeepsTheIdOnRecordAndSaysSo() {
        val d = Device("alice")
        d.platformRemovalWorks = false
        val out = d.push("canari-conv-1") { d.signIn(null) }
        assertEquals(Outcome.WITHDRAWAL_FAILED, out)
        assertEquals(listOf("canari-conv-1"), d.record)
        assertEquals(true, d.said.any { it.startsWith("E push: the account changed") })
    }

    @Test
    fun aPushThatStaysSignedInIsRecordedAndPublished() {
        val d = Device("alice")
        assertEquals(Outcome.PUBLISHED, d.push("canari-conv-1"))
        assertEquals(listOf("canari-conv-1"), d.record)
        assertEquals(setOf("canari-conv-1"), d.platform)
    }
}
