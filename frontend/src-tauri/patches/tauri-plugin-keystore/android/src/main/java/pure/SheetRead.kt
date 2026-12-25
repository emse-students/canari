package app.tauri.keystore

/**
 * What a biometric sheet's callbacks mean for the ONE call that raised it - pure, so a JVM test pins
 * it (`SheetReadTest`; no Android import allowed in this directory).
 *
 * THE RULE: only a TERMINAL callback answers the call. `onAuthenticationFailed` is not one - it is
 * "this finger was not recognised" and the sheet STAYS OPEN for another try, so answering there
 * rejected the read while the user was still on the sheet; Rust then read the rejection as an empty
 * keystore (`keystore_empty`) and showed the PIN keypad, and the second, successful finger resolved
 * an invoke that was already answered (owner's Android log, 2026-12-25, 1.12.3).
 *
 * The numeric codes are `BiometricPrompt.ERROR_*`, restated here because this directory sees no
 * AndroidX; `KeystorePlugin` is the only caller and passes the platform's own number.
 */
class SheetRead {
    /** What the plugin does with an invoke after a callback. */
    sealed class Step {
        /** Leave the invoke open: the sheet is still up and a terminal callback will come. */
        object Wait : Step()

        /** Answer the invoke with the key. */
        object Resolve : Step()

        /** Reject the invoke; [code] is the typed rejection code Rust reads, null for a plain one. */
        data class Reject(val message: String, val code: String?) : Step()
    }

    private var answered = false

    /** True once a terminal callback answered; every later callback is a [Step.Wait]. */
    fun isAnswered(): Boolean = answered

    /** A finger or face the sensor did not recognise. NEVER terminal: the sheet stays open. */
    fun onFailedAttempt(): Step = Step.Wait

    /** The sheet accepted the user. Terminal, once. */
    fun onSucceeded(): Step {
        if (answered) return Step.Wait
        answered = true
        return Step.Resolve
    }

    /**
     * The sheet ended. A close by the user or the system is [PROMPT_DISMISSED] (the key IS in the
     * keystore, it was not read); every other end (a lockout, no hardware) keeps its number in a rejection
     * typed [KEY_READ_FAILED]. Terminal, once.
     */
    fun onError(errorCode: Int): Step {
        if (answered) return Step.Wait
        answered = true
        return if (isDismissal(errorCode)) {
            Step.Reject("Authentication dismissed: $errorCode", PROMPT_DISMISSED)
        } else {
            // Typed, so Rust never reads a lockout as an empty keystore.
            Step.Reject("Authentication error: $errorCode", KEY_READ_FAILED)
        }
    }

    companion object {
        /**
         * The answer when the activity's state is already saved (the app is leaving the foreground):
         * androidx.biometric 1.1.0 then returns from `authenticate()` with no sheet and no callback, so
         * the call would never be answered. A typed dismissal: the key is there, a retry from the
         * foreground can read it.
         */
        fun notInForeground(): Step.Reject =
            Step.Reject("the biometric sheet cannot be raised: the app is not in the foreground", PROMPT_DISMISSED)

        /** A fixed word for a log line (a plain object would print its class and hash). */
        fun describe(step: Step): String = when (step) {
            is Step.Wait -> "wait"
            is Step.Resolve -> "resolve"
            // Closed vocabulary: only the two typed codes are named, anything else is "untyped".
            is Step.Reject -> when (step.code) {
                PROMPT_DISMISSED -> "reject(PROMPT_DISMISSED)"
                KEY_READ_FAILED -> "reject(KEY_READ_FAILED)"
                else -> "reject(untyped)"
            }
        }

        /** Kept in step with `PROMPT_DISMISSED` in `keystore_bridge.rs` and `KeystorePlugin`. */
        const val PROMPT_DISMISSED = "PROMPT_DISMISSED"

        /** A read that ended without the key (lockout, hardware, decrypt): the key may be there. */
        const val KEY_READ_FAILED = "KEY_READ_FAILED"

        // BiometricPrompt.ERROR_CANCELED, ERROR_USER_CANCELED, ERROR_NEGATIVE_BUTTON.
        private const val ERROR_CANCELED = 5
        private const val ERROR_USER_CANCELED = 10
        private const val ERROR_NEGATIVE_BUTTON = 13

        /** Cancel, the negative button, or a system or app cancel: a dismissal, not a failure. */
        fun isDismissal(errorCode: Int): Boolean =
            errorCode == ERROR_USER_CANCELED ||
                errorCode == ERROR_NEGATIVE_BUTTON ||
                errorCode == ERROR_CANCELED
    }
}
