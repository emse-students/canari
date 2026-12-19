package app.tauri.gallery

/**
 * THE RECORD-THEN-PUBLISH SEQUENCE OF `ConversationShortcuts.push`, with nothing from Android, so a
 * JVM test can flip the signed-in account at any step of it ([ShortcutPushFlowTest]). The platform
 * calls, the record file and the signed-in file are lambdas; no clock, no timer.
 *
 * The invariant: after a sign-out, no shortcut of the erased account is left recorded or published,
 * whatever step the sign-out interleaved with. The id is recorded BEFORE the platform takes it (an
 * unrecorded shortcut is one no sign-out could name) and the guard brackets the publish.
 */
object ShortcutPushFlow {
    /** The decision lines (`android.util.Log` on the device). */
    interface Say {
        fun warn(msg: String)
        fun error(msg: String)
    }

    /**
     * @param ids the ids recorded before this push (the caller's snapshot); [id] is added to them.
     * @param readRecord reads the record file as it is now.
     * @param writeRecord writes the record file; false when it failed.
     * @param owner the signed-in account's id or null; read before and after the publish ([ShortcutPublishGuard]).
     * @param publish takes the shortcut on the platform; true when it did.
     * @param removeFromPlatform withdraws [id] from the platform; true when it did.
     * @return null when the record could not be written (nothing was pushed), else the guard's outcome
     *         with the record already made consistent with it.
     */
    fun run(
        id: String,
        ids: List<String>,
        readRecord: () -> List<String>,
        writeRecord: (List<String>) -> Boolean,
        owner: () -> String?,
        publish: () -> Boolean,
        removeFromPlatform: (List<String>) -> Boolean,
        say: Say,
    ): ShortcutPublishGuard.Outcome? {
        val recorded = ids.filter { it != id } + id
        if (!writeRecord(recorded)) {
            say.error("push: not recorded, so not pushed")
            return null
        }
        val outcome = ShortcutPublishGuard.publish(
            owner = owner,
            publish = publish,
            withdraw = {
                val gone = removeFromPlatform(listOf(id))
                if (gone && !writeRecord(readRecord().filter { it != id })) {
                    say.error("push: the withdrawn shortcut could not be struck from the record - the next clear names it again")
                }
                gone
            },
        )
        when (outcome) {
            ShortcutPublishGuard.Outcome.PUBLISHED, ShortcutPublishGuard.Outcome.REFUSED_BY_PLATFORM -> {}
            ShortcutPublishGuard.Outcome.REFUSED_SIGNED_OUT -> {
                say.warn("push: nobody is signed in - nothing published")
                if (!writeRecord(recorded - id)) say.error("push: the refused id could not be struck from the record - the next clear names it again")
            }
            ShortcutPublishGuard.Outcome.WITHDRAWN ->
                say.warn("push: the account signed out or changed during the publish - the shortcut was withdrawn")
            ShortcutPublishGuard.Outcome.WITHDRAWAL_FAILED ->
                say.error("push: the account changed during the publish and the shortcut could not be withdrawn - kept on record for the next clear")
        }
        return outcome
    }
}
