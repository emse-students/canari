package app.tauri.customtabs

/**
 * WHETHER AN `https` SIGN-IN RETURN WOULD REACH THIS APP - pure, so a JVM test can pin it
 * (`SignInLinkVerdictTest`; no Android import allowed in this directory).
 *
 * An App Link opens the app only when the system verified the host against `assetlinks.json` for the
 * certificate this install is signed with (a Play install and a sideloaded APK of one build are
 * signed by different keys) and the member left link opening on. Anything short of that keeps the
 * custom scheme: a redirect that does not come back leaves the sign-in unfinished.
 */
internal data class SignInLinkVerdict(val state: String, val reason: String)

/** The first API level that answers a per-host verification state (Android 12). */
internal const val DOMAIN_VERIFICATION_SDK = 31

/**
 * [linkHandlingAllowed] and [hostVerified] are null when the system answered nothing for them:
 * no state for the package, or a host the manifest does not declare.
 */
internal fun signInLinkVerdict(
    sdk: Int,
    linkHandlingAllowed: Boolean?,
    hostVerified: Boolean?,
): SignInLinkVerdict =
    when {
        sdk < DOMAIN_VERIFICATION_SDK ->
            SignInLinkVerdict("unknown", "API $sdk is below Android 12, which has no per-host state")
        linkHandlingAllowed == null ->
            SignInLinkVerdict("unknown", "the system answered no domain verification state")
        !linkHandlingAllowed ->
            SignInLinkVerdict("unverified", "opening supported links is off for the app")
        hostVerified == null -> SignInLinkVerdict("unverified", "the host is not declared")
        !hostVerified -> SignInLinkVerdict("unverified", "the host is not verified for this signature")
        else -> SignInLinkVerdict("verified", "the host is verified")
    }
