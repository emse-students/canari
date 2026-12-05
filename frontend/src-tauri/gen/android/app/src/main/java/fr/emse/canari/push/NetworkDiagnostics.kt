package fr.emse.canari.push

/**
 * WHICH NETWORK REFUSED A BACKGROUND FETCH, AS ONE LOG FRAGMENT (2026-12-03).
 *
 * An Android reading of 2026-12-02 (1.8.4, Battery Saver on) showed 22 wake fetches failing with
 * `UnknownHostException` in the connecting phase, and the same exception in the background commit
 * catch-up. Two different facts throw it: a resolver that does not answer on a network that works,
 * and an OS that withholds the network from a background app (Data Saver's
 * `RESTRICT_BACKGROUND_STATUS_ENABLED`, or no validated network at all). The exception cannot tell
 * them apart; the state of the device at the throw can. This is that state, read where the failure
 * is logged, so the next export settles which one it was instead of a guess.
 *
 * WHAT IT CARRIES: system constants by name and booleans - nothing of the user, the server or the
 * network's identity.
 *
 * Compiled by the JVM test project too, so nothing here may import Android (see
 * [PushRecoveryLadder]): the constants are `ConnectivityManager`'s, copied by value.
 */
object NetworkDiagnostics {

    // ConnectivityManager.RESTRICT_BACKGROUND_STATUS_* (API 24; checked against android.jar 36).
    private const val RESTRICT_BACKGROUND_DISABLED = 1
    private const val RESTRICT_BACKGROUND_WHITELISTED = 2
    private const val RESTRICT_BACKGROUND_ENABLED = 3

    /** What the device said about its network at a failure; null for a field it could not read. */
    data class State(
        /** `ConnectivityManager.getRestrictBackgroundStatus()`. */
        val restrictBackground: Int?,
        /** Whether `getActiveNetwork()` answered a network at all. */
        val activeNetwork: Boolean?,
        /** `NET_CAPABILITY_INTERNET` of the active network - it claims to reach the internet. */
        val internet: Boolean?,
        /** `NET_CAPABILITY_VALIDATED` of the active network - the system PROVED it reaches it. */
        val validated: Boolean?,
    ) {
        companion object {
            /** The state could not be read at all. */
            val UNREAD = State(null, null, null, null)
        }
    }

    /** Data Saver's verdict on this app by name; an unknown code (a newer Android) keeps its number. */
    fun restrictBackgroundName(status: Int?): String = when (status) {
        null -> "?"
        RESTRICT_BACKGROUND_DISABLED -> "disabled"
        RESTRICT_BACKGROUND_WHITELISTED -> "allowed"
        RESTRICT_BACKGROUND_ENABLED -> "ENABLED"
        else -> "status-$status"
    }

    private fun flag(value: Boolean?): String = value?.toString() ?: "?"

    /** Whether Data Saver withholds the network from this app in the background. */
    fun restricted(status: Int?): Boolean = status == RESTRICT_BACKGROUND_ENABLED

    /**
     * WHETHER A NETWORK EVENT IS A RECOVERY a held wake waits for (2026-12-03, review of #4398): the
     * default network is VALIDATED and it is not the one the last pass already found validated - a new
     * network, or one that just passed validation. Repeated callbacks for the same validated network
     * (a signal-strength change) are not. [lastValidated] is the handle of the network a recovery was
     * last raised for, null when none was.
     */
    fun recovery(lastValidated: Long?, network: Long, validated: Boolean): Boolean =
        validated && network != lastValidated

    /**
     * The fragment appended to a failure line: `net(restrictBackground=disabled active=true
     * internet=true validated=false)`. An `ENABLED` restriction or a network that is not validated
     * reads as the OS; a validated network with no restriction leaves the resolver or the server.
     */
    fun line(state: State): String =
        "net(restrictBackground=${restrictBackgroundName(state.restrictBackground)} " +
            "active=${flag(state.activeNetwork)} internet=${flag(state.internet)} validated=${flag(state.validated)})"
}
