package fr.emse.canari

import fr.emse.canari.push.AddLockAnswer
import fr.emse.canari.push.BackgroundWelcomeAnswer
import fr.emse.canari.push.BackgroundWelcomeAnswer.Applied
import fr.emse.canari.push.BackgroundWelcomeAnswer.Level
import fr.emse.canari.push.BackgroundWelcomeAnswer.Outcome
import fr.emse.canari.push.BackgroundWelcomeAnswer.Refusal
import fr.emse.canari.push.BackgroundWelcomeAnswer.SettleReport
import fr.emse.canari.push.BackgroundWelcomeAnswer.Settlement
import fr.emse.canari.push.BackgroundWelcomeAnswer.StagedWelcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The background Welcome's reading of its answer (docs/wiki/backlog.md, Mi 9T 2026-10-22): the
 * phone logged "Welcome sent" for `HTTP 201 {status: "rejected", reason: "epoch_mismatch"}`.
 */
class BackgroundWelcomeAnswerTest {

    @Test
    fun aRefusalAnsweredWith201IsARefusal() {
        // THE READING: the server of the time answered a refusal with 201.
        val outcome = BackgroundWelcomeAnswer.classify(201, "rejected", "epoch_mismatch", 3)
        assertEquals(Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", 3), outcome)
    }

    @Test
    fun theTypedRefusalIsReadTheSameWay() {
        assertEquals(
            Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", 3),
            BackgroundWelcomeAnswer.classify(409, "rejected", "epoch_mismatch", 3),
        )
        assertEquals(
            Outcome.Refused(Refusal.CONCURRENT_COMMIT, "concurrent_commit", 7),
            BackgroundWelcomeAnswer.classify(409, "rejected", "concurrent_commit", 7),
        )
        assertEquals(
            Outcome.Refused(Refusal.NOT_A_MEMBER, "not_a_member", null),
            BackgroundWelcomeAnswer.classify(409, "rejected", "not_a_member", null),
        )
        assertEquals(
            Outcome.Refused(Refusal.OTHER, "something_new", null),
            BackgroundWelcomeAnswer.classify(409, "rejected", "something_new", null),
        )
    }

    @Test
    fun onlyAnAcceptedBodyIsAnAcceptance() {
        assertEquals(Outcome.Accepted, BackgroundWelcomeAnswer.classify(201, "accepted", null, null))
        // The server before the typed answer said `done`.
        assertEquals(Outcome.Accepted, BackgroundWelcomeAnswer.classify(201, "done", null, null))
        // A 2xx that does not say what happened is not an acceptance.
        assertEquals(Outcome.Unknown(201), BackgroundWelcomeAnswer.classify(201, null, null, null))
    }

    @Test
    fun noAnswerAndServerErrorsAreUnknownAndClientErrorsAreFailures() {
        assertEquals(Outcome.Unknown(null), BackgroundWelcomeAnswer.classify(null, null, null, null))
        assertEquals(Outcome.Unknown(502), BackgroundWelcomeAnswer.classify(502, null, null, null))
        assertEquals(Outcome.Failed(400), BackgroundWelcomeAnswer.classify(400, null, null, null))
        // The body's size answers every wire copy alike.
        assertEquals(Outcome.Failed(413), BackgroundWelcomeAnswer.classify(413, null, null, null))
    }

    /**
     * Only 400 and 413 refuse the commit's bytes: any other untyped 4xx may answer a silent retry of a
     * request the server accepted, so the stage is left for the foreground's resubmission.
     */
    @Test
    fun anUntypedRefusalOutsideTheWhitelistLeavesTheStage() {
        // The request guards, and what an edge or a proxy may answer with no typed body.
        listOf(401, 403, 404, 405, 408, 409, 418, 429).forEach { code ->
            val outcome = BackgroundWelcomeAnswer.classify(code, null, null, null)
            assertEquals("$code", Outcome.Unknown(code), outcome)
            assertEquals("$code", Settlement.Leave, BackgroundWelcomeAnswer.settle(outcome, 1))
        }
    }

    @Test
    fun anAcceptanceMergesARefusalClearsAndNoAnswerLeavesTheStage() {
        assertEquals(Settlement.Merge, BackgroundWelcomeAnswer.settle(Outcome.Accepted, 1))
        listOf(
            Outcome.Refused(Refusal.NOT_A_MEMBER, "not_a_member", null),
            Outcome.Refused(Refusal.OTHER, "x", null),
            Outcome.Failed(400),
        ).forEach { outcome ->
            assertEquals("$outcome", Settlement.Clear(null, null), BackgroundWelcomeAnswer.settle(outcome, 1))
        }
        // An answer nobody read may have been an acceptance: neither guess is made here.
        listOf(Outcome.Unknown(null), Outcome.Unknown(503)).forEach { outcome ->
            assertEquals("$outcome", Settlement.Leave, BackgroundWelcomeAnswer.settle(outcome, 1))
        }
        // The lock a `concurrent_commit` reports may be this commit's own first copy (a silent
        // retry of the POST): not a refusal of these bytes, so the stage is left too.
        assertEquals(
            Settlement.Leave,
            BackgroundWelcomeAnswer.settle(Outcome.Refused(Refusal.CONCURRENT_COMMIT, "concurrent_commit", 1), 1),
        )
    }

    @Test
    fun aStaleRefusalIsRecordedWithBothEpochs() {
        assertEquals(
            Settlement.Clear(1, 3),
            BackgroundWelcomeAnswer.settle(Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", 3), 1),
        )
        // Without the server's epoch there is nothing to record.
        assertEquals(
            Settlement.Clear(null, null),
            BackgroundWelcomeAnswer.settle(Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", null), 1),
        )
    }

    /**
     * A LINK'S ASK IS NEVER ANSWERED BY A PUSH (2026-10-31): the server refuses a target whose seat
     * awaits a member's admission, and the phone clears its stage and records the target, so the
     * requester's re-ask every 60 s is not answered again from the same mls.bin.
     */
    @Test
    fun aSeatAwaitingAdmissionClearsTheStageAndRecordsTheTarget() {
        val outcome = BackgroundWelcomeAnswer.classify(409, "rejected", "awaiting_admission", null)
        assertEquals(Outcome.Refused(Refusal.AWAITING_ADMISSION, "awaiting_admission", null), outcome)
        assertEquals(Settlement.Clear(null, null, targetRefused = true), BackgroundWelcomeAnswer.settle(outcome, 1))

        val staged = FakeStaged(report = SettleReport(ok = true, reason = null))
        assertEquals(Applied.Cleared, BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(outcome, 1), staged))
        assertEquals(listOf("clear(target)"), staged.calls)
        val line = BackgroundWelcomeAnswer.describe(outcome, 1)
        assertTrue(line, line.startsWith("REFUSED awaiting_admission"))
    }

    /**
     * A STALE ASK ANSWERED FROM A PUSH: the gate refuses an Add of a target whose seat already holds
     * the answer (`admit_redundant`). The stage is cleared and the target recorded, so the same
     * mls.bin does not answer that target again.
     */
    @Test
    fun aRedundantAdmissionClearsTheStageAndRecordsTheTarget() {
        val outcome = BackgroundWelcomeAnswer.classify(409, "rejected", "admit_redundant", 4)
        assertEquals(Outcome.Refused(Refusal.ADMIT_REDUNDANT, "admit_redundant", 4), outcome)
        assertEquals(Settlement.Clear(null, null, targetRefused = true), BackgroundWelcomeAnswer.settle(outcome, 4))

        val staged = FakeStaged(report = SettleReport(ok = true, reason = null))
        assertEquals(Applied.Cleared, BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(outcome, 4), staged))
        assertEquals(listOf("clear(target)"), staged.calls)
        val line = BackgroundWelcomeAnswer.describe(outcome, 4)
        assertTrue(line, line.startsWith("REFUSED admit_redundant"))
    }

    /**
     * THE GATE'S OWN READ OF THIS PHONE'S QUEUE (`queued_frame_would_strand`): a peer sent between the
     * phone's read and the commit. Nothing advanced; the stage is cleared with no record of a target or
     * a stale base (neither is the cause), and the line says what the app will do.
     */
    @Test
    fun aCommitThatWouldStrandTheQueueClearsTheStageAndIsNamed() {
        val outcome = BackgroundWelcomeAnswer.classify(409, "rejected", "queued_frame_would_strand", 6)
        assertEquals(Outcome.Refused(Refusal.QUEUED_FRAME_WOULD_STRAND, "queued_frame_would_strand", 6), outcome)
        assertEquals(Settlement.Clear(null, null), BackgroundWelcomeAnswer.settle(outcome, 6))

        val staged = FakeStaged(report = SettleReport(ok = true, reason = null))
        assertEquals(Applied.Cleared, BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(outcome, 6), staged))
        assertEquals(listOf("clear(null,null)"), staged.calls)
        val line = BackgroundWelcomeAnswer.describe(outcome, 6)
        assertTrue(line, line.startsWith("REFUSED queued_frame_would_strand"))
        assertTrue(line, !line.contains("sent"))
    }

    /** The ordinary refusals of the native prepare are said quietly; anything else accuses. */
    @Test
    fun onlyAnUnexpectedPrepareRefusalIsAWarning() {
        listOf("newcomer", "foreground-active", "warm-process", "commit-pending", "catch-up-too-far", "queued-frame-would-strand", "evicted-in-catch-up").forEach { token ->
            assertEquals(token, Level.DEBUG, BackgroundWelcomeAnswer.prepareRefusalLevel(token))
        }
        listOf("identity-mismatch", "state-unreadable", "add-failed", "catch-up-failed", "catch-up-unchecked", "something-new", null).forEach { token ->
            assertEquals("$token", Level.WARN, BackgroundWelcomeAnswer.prepareRefusalLevel(token))
        }
    }

    @Test
    fun theLogLineNeverSaysSentForARefusal() {
        val line = BackgroundWelcomeAnswer.describe(
            Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", 3), 1,
        )
        assertTrue(line, line.startsWith("REFUSED epoch_mismatch"))
        assertTrue(line, !line.contains("sent"))
    }

    /** The staged Add as the service drives it, recording what was asked of it. */
    private class FakeStaged(private val report: SettleReport?) : StagedWelcome {
        val calls = mutableListOf<String>()
        override fun merge(): SettleReport? {
            calls += "merge"
            return report
        }
        override fun clear(staleBase: Long?, serverEpoch: Long?, targetRefused: Boolean): SettleReport? {
            calls += if (targetRefused) "clear(target)" else "clear($staleBase,$serverEpoch)"
            return report
        }
    }

    @Test
    fun noAnswerCallsNothingAndLeavesTheStageToTheForeground() {
        val staged = FakeStaged(report = SettleReport(ok = true, reason = null))

        val applied = BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(Outcome.Unknown(null), 1), staged)

        assertEquals(Applied.Left("no definitive answer"), applied)
        assertEquals(emptyList<String>(), staged.calls)
        val (level, line) = BackgroundWelcomeAnswer.report(applied)
        assertEquals(Level.WARN, level)
        assertTrue(line, line.contains("foreground"))
    }

    @Test
    fun anAcceptanceWhoseMergeFindsTheLockBusyLeavesTheStageAndDeletesNothing() {
        val staged = FakeStaged(report = null)

        val applied = BackgroundWelcomeAnswer.apply(Settlement.Merge, staged)

        assertEquals(Applied.Left("lock busy"), applied)
        assertEquals(listOf("merge"), staged.calls)
        assertEquals(Level.WARN, BackgroundWelcomeAnswer.report(applied).first)
    }

    @Test
    fun anAcceptanceMerges() {
        val staged = FakeStaged(report = SettleReport(ok = true, reason = null))

        val applied = BackgroundWelcomeAnswer.apply(Settlement.Merge, staged)

        assertEquals(Applied.Merged, applied)
        assertEquals(listOf("merge"), staged.calls)
        assertEquals(Level.DEBUG, BackgroundWelcomeAnswer.report(applied).first)
    }

    @Test
    fun theNativeTokensAreReadAsTheirTypes() {
        assertEquals(
            Applied.AlreadySettled,
            BackgroundWelcomeAnswer.apply(Settlement.Merge, FakeStaged(SettleReport(false, "already-settled"))),
        )
        assertEquals(
            Applied.Left("left-to-foreground"),
            BackgroundWelcomeAnswer.apply(Settlement.Merge, FakeStaged(SettleReport(false, "left-to-foreground"))),
        )
        // The one error: the server holds a commit mls.bin no longer stages.
        val lost = BackgroundWelcomeAnswer.apply(Settlement.Merge, FakeStaged(SettleReport(false, "accepted-not-held")))
        assertEquals(Applied.NotHeld, lost)
        val (level, line) = BackgroundWelcomeAnswer.report(lost)
        assertEquals(Level.ERROR, level)
        assertTrue(line, line.contains("ACCEPTED AND NOT HELD"))
    }

    @Test
    fun aClearNeverMergesAndCarriesTheStaleEpochs() {
        val staged = FakeStaged(report = SettleReport(ok = true, reason = null))
        val refused = Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", 3)

        val applied = BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(refused, 1), staged)

        assertEquals(Applied.Cleared, applied)
        assertEquals(listOf("clear(1,3)"), staged.calls)
        assertEquals(Level.WARN, BackgroundWelcomeAnswer.report(applied).first)
    }

    @Test
    fun aRefusedTargetIsRememberedForThatTargetAndNothingElse() {
        // A holder answering the same target from the same mls.bin would commit and be refused again
        // on each of the newcomer's asks.
        listOf("welcome_target_unknown", "welcome_target_not_member").forEach { token ->
            val refused = BackgroundWelcomeAnswer.classify(409, "rejected", token, 7)
            assertTrue("$refused", refused is Outcome.Refused && refused.reason != Refusal.OTHER)
            assertEquals(Settlement.Clear(null, null, targetRefused = true), BackgroundWelcomeAnswer.settle(refused, 7))

            val staged = FakeStaged(report = SettleReport(ok = true, reason = null))
            assertEquals(Applied.Cleared, BackgroundWelcomeAnswer.apply(BackgroundWelcomeAnswer.settle(refused, 7), staged))
            assertEquals(listOf("clear(target)"), staged.calls)
        }
    }

    @Test
    fun aRefusedLockIsOneRequestAndNoWait() {
        // The lock held by another holder, an HTTP answer, an unreachable server: each is a typed
        // answer, asked ONCE (a retry on a clock is gone), and stages nothing.
        listOf<AddLockAnswer>(
            AddLockAnswer.Held,
            AddLockAnswer.Answered(429),
            AddLockAnswer.Unreachable("UnknownHostException"),
        ).forEach { answer ->
            var requests = 0
            val step = BackgroundWelcomeAnswer.acquireLockOnce {
                requests++
                answer
            }
            assertEquals(1, requests)
            assertEquals(BackgroundWelcomeAnswer.LockStep.NotHeld(answer), step)
        }
    }

    @Test
    fun anAcquiredLockCarriesItsToken() {
        var requests = 0
        val step = BackgroundWelcomeAnswer.acquireLockOnce {
            requests++
            AddLockAnswer.Acquired("tok")
        }
        assertEquals(1, requests)
        assertEquals(BackgroundWelcomeAnswer.LockStep.Held("tok"), step)
    }

    /** A missing mls.bin can be a device before its first checkpoint: said at WARN like any unknown refusal, never ERROR. */
    @Test
    fun `a missing state is a warning like any unknown prepare refusal`() {
        assertEquals(BackgroundWelcomeAnswer.Level.WARN, BackgroundWelcomeAnswer.prepareRefusalLevel(BackgroundWelcomeAnswer.STATE_ABSENT))
        assertEquals(BackgroundWelcomeAnswer.Level.WARN, BackgroundWelcomeAnswer.prepareRefusalLevel("anything-new"))
        assertEquals(BackgroundWelcomeAnswer.Level.DEBUG, BackgroundWelcomeAnswer.prepareRefusalLevel("warm-process"))
    }

    /** A phone behind its group tells the server; every other refusal is someone else's state or a fault. */
    @Test
    fun `only the behind-its-group refusals are reported to the server`() {
        listOf("catch-up-too-far", "queued-frame-would-strand", "epoch_mismatch", "queued_frame_would_strand").forEach {
            assertTrue(it, BackgroundWelcomeAnswer.refusalIsReported(it))
        }
        listOf("newcomer", "foreground-active", "warm-process", "commit-pending", "evicted-in-catch-up", "state-absent", "concurrent_commit", "not_a_member", null).forEach {
            assertTrue("$it", !BackgroundWelcomeAnswer.refusalIsReported(it))
        }
    }

    @Test
    fun `a commit the gate refused as stale or stranding is reported, any other outcome is not`() {
        assertEquals("epoch_mismatch", BackgroundWelcomeAnswer.commitRefusalToReport(Outcome.Refused(Refusal.EPOCH_MISMATCH, "epoch_mismatch", 9)))
        assertEquals("queued_frame_would_strand", BackgroundWelcomeAnswer.commitRefusalToReport(Outcome.Refused(Refusal.QUEUED_FRAME_WOULD_STRAND, "queued_frame_would_strand", 9)))
        assertEquals(null, BackgroundWelcomeAnswer.commitRefusalToReport(Outcome.Refused(Refusal.CONCURRENT_COMMIT, "concurrent_commit", 9)))
        assertEquals(null, BackgroundWelcomeAnswer.commitRefusalToReport(Outcome.Unknown(null)))
    }

    /** THE BLOCKER OF #5360: the report must come after the release, or a woken device meets the lock held. */
    @Test
    fun `a reportable refusal is reported only after the add-lock is released`() {
        val order = mutableListOf<String>()
        BackgroundWelcomeAnswer.releaseThenReport(
            release = { order += "release"; true },
            reason = "catch-up-too-far",
            report = { order += "report:$it" },
            onNotReleased = { order += "accuse:$it" },
        )
        assertEquals(listOf("release", "report:catch-up-too-far"), order)
    }

    @Test
    fun `a failed release reports nothing and accuses`() {
        val order = mutableListOf<String>()
        BackgroundWelcomeAnswer.releaseThenReport({ order += "release"; false }, "epoch_mismatch", { order += "report" }, { order += "accuse:$it" })
        assertEquals(listOf("release", "accuse:epoch_mismatch"), order)
    }

    @Test
    fun `nothing is reported for an ordinary refusal or none, but the lock is still released`() {
        listOf("newcomer", null).forEach { reason ->
            val order = mutableListOf<String>()
            BackgroundWelcomeAnswer.releaseThenReport({ order += "release"; true }, reason, { order += "report" }, { order += "accuse" })
            assertEquals("$reason", listOf("release"), order)
        }
    }

    @Test
    fun `a release that throws reports nothing`() {
        val order = mutableListOf<String>()
        try {
            BackgroundWelcomeAnswer.releaseThenReport({ throw IllegalStateException("net") }, "queued_frame_would_strand", { order += "report" }, { order += "accuse" })
        } catch (e: IllegalStateException) {
            order += "thrown"
        }
        assertEquals(listOf("thrown"), order)
    }

    /** The server answers 200 with released=false when the hold lapsed: that is NOT a free lock. */
    @Test
    fun `only a body saying released true is a release`() {
        assertTrue(BackgroundWelcomeAnswer.releaseTookEffect("{\"released\":true}"))
        assertTrue(!BackgroundWelcomeAnswer.releaseTookEffect("{\"released\":false}"))
        assertTrue(!BackgroundWelcomeAnswer.releaseTookEffect("{}"))
        assertTrue(!BackgroundWelcomeAnswer.releaseTookEffect("not json"))
        assertTrue(!BackgroundWelcomeAnswer.releaseTookEffect(""))
    }
}
