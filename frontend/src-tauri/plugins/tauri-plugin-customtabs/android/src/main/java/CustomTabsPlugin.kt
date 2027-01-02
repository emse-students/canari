package app.tauri.customtabs

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.verify.domain.DomainVerificationManager
import android.content.pm.verify.domain.DomainVerificationUserState
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

private const val TAG = "CustomTabsPlugin"
private const val CUSTOM_TABS_ACTION = "android.support.customtabs.action.CustomTabsService"

@TauriPlugin
class CustomTabsPlugin(private val activity: Activity) : Plugin(activity) {
    @InvokeArg
    class OpenCustomTabArgs {
        lateinit var url: String
    }

    @InvokeArg
    class SignInLinkArgs {
        lateinit var host: String
    }

    /// Whether the system verified `host` as an App Link of THIS install ([signInLinkVerdict]):
    /// the fact an `https` sign-in return depends on, read on the device since one build is signed
    /// by different keys (Play, GitHub APK).
    @Command
    fun signInLinkState(invoke: Invoke) {
        val host = invoke.parseArgs(SignInLinkArgs::class.java).host
        var allowed: Boolean? = null
        var verified: Boolean? = null
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val state =
                    activity.getSystemService(DomainVerificationManager::class.java)
                        ?.getDomainVerificationUserState(activity.packageName)
                allowed = state?.isLinkHandlingAllowed
                verified =
                    state?.hostToStateMap?.get(host)?.let {
                        it == DomainVerificationUserState.DOMAIN_STATE_VERIFIED
                    }
            } catch (e: Exception) {
                Log.e(TAG, "ERROR signInLinkState: unreadable (${e.javaClass.simpleName}), answered unknown")
            }
        }
        val verdict = signInLinkVerdict(Build.VERSION.SDK_INT, allowed, verified)
        Log.d(TAG, "signInLinkState: $host ${verdict.state} (${verdict.reason})")
        val result = JSObject()
        result.put("state", verdict.state)
        result.put("reason", verdict.reason)
        invoke.resolve(result)
    }

    /// Builds a Custom Tab intent pinned to an installed provider, so a default browser without
    /// the Custom Tabs service (Jelly) cannot turn the tab into an external browser launch.
    /// A provider that also resolves an https VIEW is preferred, but that never empties the list.
    /// With no provider at all the intent stays unpinned and the OS default opens it: that is the
    /// very degradation this fixes, so the branch is logged at error level.
    private fun customTabsIntent(origin: String, builder: CustomTabsIntent.Builder): CustomTabsIntent {
        val tab = builder.build()
        val pm = activity.packageManager
        val view = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com"))
            .addCategory(Intent.CATEGORY_BROWSABLE)
        val defaultPackage =
            defaultBrowserPackage(
                pm.resolveActivity(view, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
            )
        val viewHandlers = pm.queryIntentActivities(view, 0).map { it.activityInfo.packageName }
        val providers =
            pm.queryIntentServices(Intent(CUSTOM_TABS_ACTION), 0)
                .map { it.serviceInfo.packageName }
        Log.d(TAG, "$origin: default=$defaultPackage providers=$providers viewHandlers=$viewHandlers")
        val chosen = chooseCustomTabsProvider(defaultPackage, providers, viewHandlers)
        if (chosen == null) {
            Log.e(TAG, "ERROR $origin: no Custom Tabs provider installed (default browser: ${defaultPackage ?: "none"}), falling back to the external browser")
        } else {
            val pinnedPackage = chosen.packageName
            val pinnedRule = chosen.rule
            tab.intent.setPackage(pinnedPackage)
            Log.d(TAG, "$origin: custom tab pinned to $pinnedPackage ($pinnedRule)")
        }
        return tab
    }

    /// Opens `url` in a Chrome Custom Tab bound to this Activity's task (WP-OIDC-TAB-1).
    ///
    /// Unlike the plain ACTION_VIEW launch tauri-plugin-opener performs, a Custom Tab is closed
    /// by the OS automatically once the launching Activity returns to the foreground - which is
    /// exactly what happens when the OIDC deep-link callback (`fr.emse.canari://callback`) brings
    /// this app back. Nothing on our side has to track or dismiss the tab.
    ///
    /// Answers `{ outcome: "handedOff" }` - the same typed contract as the iOS session
    /// (`CustomTabOutcome` in `src/models.rs`). The tab is another activity the OS owns, so its
    /// end is not this plugin's to see: it IS the app's foreground edge, which the login page
    /// already observes, whether the user signed in or closed the tab.
    @Command
    fun openCustomTab(invoke: Invoke) {
        val args = invoke.parseArgs(OpenCustomTabArgs::class.java)
        // The URL is never logged: it carries the OIDC state and the PKCE challenge.
        // The identity provider's host was checked by the Rust command, which runs before this one
        // (build-time VITE_AUTHENTIK_URL, src/url_gate.rs): no second copy of the host lives here.
        try {
            val customTabsIntent = customTabsIntent("openCustomTab", CustomTabsIntent.Builder())
            customTabsIntent.launchUrl(activity, Uri.parse(args.url))
            Log.d(TAG, "openCustomTab: tab launched, handed off to the OS")
            val result = JSObject()
            result.put("outcome", "handedOff")
            invoke.resolve(result)
        } catch (e: ActivityNotFoundException) {
            Log.e(TAG, "ERROR openCustomTab: the pinned browser cannot open the tab: ${e.javaClass.simpleName}")
            invoke.reject("openCustomTab failed: no browser could open the tab")
        } catch (e: Exception) {
            Log.w(TAG, "openCustomTab failed: ${e.javaClass.simpleName}")
            invoke.reject("openCustomTab failed: ${e.message}")
        }
    }

    /// Opens a payment's payer page in a Chrome Custom Tab, kept over Canari (owner, 2026-12-12).
    ///
    /// The same surface as the sign-in tab, and closed the same way: the OS ends it when this
    /// activity returns to the foreground - the https App Link the payment returns on, or the
    /// payer's own back gesture. Answers `handedOff`: the app's foreground edge is the end signal,
    /// which the checkout's watch already reads. The URL is never logged (it names the payment).
    @Command
    fun openPaymentPage(invoke: Invoke) {
        val args = invoke.parseArgs(OpenCustomTabArgs::class.java)
        // Only a Lydia https page opens: the command is granted to the whole webview.
        val refusal = payerUrlRefusal(args.url)
        if (refusal != null) {
            Log.e(TAG, "ERROR openPaymentPage: refused a payer page: $refusal")
            invoke.reject("payer page refused: $refusal")
            return
        }
        try {
            customTabsIntent("openPaymentPage", CustomTabsIntent.Builder().setShowTitle(true))
                .launchUrl(activity, Uri.parse(args.url))
            Log.d(TAG, "openPaymentPage: tab launched, handed off to the OS")
            val result = JSObject()
            result.put("outcome", "handedOff")
            invoke.resolve(result)
        } catch (e: ActivityNotFoundException) {
            Log.e(TAG, "ERROR openPaymentPage: the pinned browser cannot open the tab: ${e.javaClass.simpleName}")
            invoke.reject("openPaymentPage failed: no browser could open the tab")
        } catch (e: Exception) {
            Log.e(TAG, "openPaymentPage failed: ${e.javaClass.simpleName}")
            invoke.reject("openPaymentPage failed: ${e.message}")
        }
    }

    /// Nothing to close: the Custom Tab ends itself when the payment's return brings this
    /// activity back to the foreground (see [openPaymentPage]).
    @Command
    fun closePaymentPage(invoke: Invoke) {
        Log.d(TAG, "closePaymentPage: the Custom Tab closes itself on return, nothing to do")
        val result = JSObject()
        result.put("outcome", "handedOff")
        invoke.resolve(result)
    }
}
