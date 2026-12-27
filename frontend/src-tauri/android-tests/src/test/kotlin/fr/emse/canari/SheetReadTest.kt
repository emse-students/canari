package fr.emse.canari

import app.tauri.keystore.SheetRead
import app.tauri.keystore.SheetRead.Step
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The biometric sheet's callbacks against the one call they answer (`pure/SheetRead.kt`).
 * Regression: a refused first finger rejected the read while the sheet was still open, Rust called
 * it an empty keystore and the PIN keypad showed (owner's Android log, 2026-12-25, 1.12.3).
 */
class SheetReadTest {
    @Test
    fun a_failed_finger_leaves_the_call_open() {
        val read = SheetRead()
        assertEquals(Step.Wait, read.onFailedAttempt())
        assertFalse(read.isAnswered())
    }

    @Test
    fun a_failed_finger_then_a_good_one_resolves() {
        val read = SheetRead()
        assertEquals(Step.Wait, read.onFailedAttempt())
        assertEquals(Step.Wait, read.onFailedAttempt())
        assertEquals(Step.Resolve, read.onSucceeded())
        assertTrue(read.isAnswered())
    }

    @Test
    fun a_failed_finger_then_a_cancel_is_a_typed_dismissal() {
        val read = SheetRead()
        read.onFailedAttempt()
        val step = read.onError(10)
        assertEquals(Step.Reject("Authentication dismissed: 10", "PROMPT_DISMISSED"), step)
    }

    @Test
    fun the_three_closes_are_dismissals_and_a_lockout_is_not() {
        for (code in listOf(5, 10, 13)) assertTrue(SheetRead.isDismissal(code))
        // ERROR_LOCKOUT (7), ERROR_LOCKOUT_PERMANENT (9), ERROR_HW_UNAVAILABLE (1), ERROR_TIMEOUT (3).
        for (code in listOf(7, 9, 1, 3)) {
            val step = SheetRead().onError(code)
            assertEquals(Step.Reject("Authentication error: $code", "KEY_READ_FAILED"), step)
        }
    }

    @Test
    fun only_the_first_terminal_callback_answers() {
        val read = SheetRead()
        assertEquals(Step.Resolve, read.onSucceeded())
        assertEquals(Step.Wait, read.onError(10))
        assertEquals(Step.Wait, read.onSucceeded())
        val other = SheetRead()
        other.onError(7)
        assertEquals(Step.Wait, other.onSucceeded())
    }

    @Test
    fun a_saved_activity_state_is_a_typed_dismissal_never_a_hang() {
        val step = SheetRead.notInForeground()
        assertEquals("PROMPT_DISMISSED", step.code)
    }

    @Test
    fun a_log_line_names_the_step_never_its_class() {
        assertEquals("wait", SheetRead.describe(Step.Wait))
        assertEquals("resolve", SheetRead.describe(Step.Resolve))
        assertEquals("reject(KEY_READ_FAILED)", SheetRead.describe(SheetRead().onError(7)))
        assertEquals("reject(PROMPT_DISMISSED)", SheetRead.describe(SheetRead().onError(10)))
    }
}
