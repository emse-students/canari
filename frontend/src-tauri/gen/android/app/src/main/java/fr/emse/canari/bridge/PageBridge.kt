package fr.emse.canari.bridge

import fr.emse.canari.mail.mailBridgeMessageAccepted
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * THE PAGE-TO-SHELL TRANSPORT OF THE SIX CALL-AND-CHROME BRIDGES (`canariTheme`, `canariGestures`,
 * `canariBack`, `canariAudio`, `canariOrientation`, `canariCall`): ONE web message listener that
 * Android delivers ONLY from the app's own origin, in place of six `addJavascriptInterface` objects
 * that every frame the WebView loads could reach (docs/wiki/frontend/mobile.md#the-android-bridges-six-objects-became-one-origin-checked-message-port-2026-12-25).
 *
 * NO ANDROID IMPORT: `android-tests` compiles this package, so the wire format, the origin rule and
 * the shim composition are tested on a plain JVM. `MainActivity` is the part that needs Android.
 *
 * The page keeps its API: `assets/canari-bridges.js` defines `window.canariTheme.set(...)` and the
 * rest at document start, each method posting ONE JSON message `{b: bridge, m: method, a: [args]}`
 * to [PORT]. Three things cannot be a plain call over a one-way message, and the shim answers each
 * explicitly (see the shim's header): `canariAudio.ringerMode()` reads a value the shell PUSHES,
 * `canariAudio.pullMediaVolume()` replaces the synchronous `mediaVolume()` with the event the iOS
 * pull already uses, and `canariCall.isDndRegrantOwed()` is a Promise.
 */

/** The name of the web message listener, so `window.canariBridge.postMessage` on an allowed origin only. */
const val BRIDGE_PORT = "canariBridge"

/** One call from the page: [bridge] and [method] name what to run, [args] are the JSON arguments. */
class PageBridgeCall(val bridge: String, val method: String, val args: JSONArray, val id: Int?, val nonce: Int? = null) {
    /** The string argument at [i], or null when absent or not a string (never coerced). */
    fun str(i: Int): String? = args.opt(i) as? String

    /** The integer argument at [i], or null when absent or not a number. */
    fun int(i: Int): Int? = (args.opt(i) as? Number)?.toInt()

    /** The numeric argument at [i] as a double, or null when absent or not a number. */
    fun num(i: Int): Double? = (args.opt(i) as? Number)?.toDouble()

    /** The boolean argument at [i], or null when absent or not a boolean. */
    fun bool(i: Int): Boolean? = args.opt(i) as? Boolean
}

/** What one message from the port is: a call to dispatch, or a refusal with the reason to log. */
sealed class PageBridgeMessage {
    data class Call(val call: PageBridgeCall) : PageBridgeMessage()
    data class Refused(val why: String) : PageBridgeMessage()
}

/**
 * Whether a message may be acted on: the TOP frame only, from an origin of [allowedOrigins]. Android
 * already filters by origin at the listener; this repeats the rule where the decision is made, so a
 * future widening of the listener's rules cannot widen what is obeyed (the mail bridge's rule).
 */
fun pageBridgeMessageAccepted(isMainFrame: Boolean, origin: String?, allowedOrigins: Set<String>): Boolean =
    mailBridgeMessageAccepted(isMainFrame, origin, allowedOrigins)

/**
 * Reads one message's JSON text. Everything that is not `{b: string, m: string, a: array}` (with an
 * optional integer `i`) is a [PageBridgeMessage.Refused] carrying a reason that names no user input.
 */
fun parsePageBridgeMessage(data: String?): PageBridgeMessage {
    if (data == null) return PageBridgeMessage.Refused("no text payload")
    val o = try {
        JSONObject(data)
    } catch (e: JSONException) {
        return PageBridgeMessage.Refused("not JSON: ${e.javaClass.simpleName}")
    }
    val bridge = o.optString("b", "")
    val method = o.optString("m", "")
    if (bridge.isEmpty() || method.isEmpty()) return PageBridgeMessage.Refused("no bridge or method name")
    val args = o.optJSONArray("a") ?: JSONArray()
    val id = if (o.has("i")) (o.opt("i") as? Number)?.toInt() else null
    val nonce = if (o.has("n")) (o.opt("n") as? Number)?.toInt() else null
    return PageBridgeMessage.Call(PageBridgeCall(bridge, method, args, id, nonce))
}

/**
 * The document-start script: the shim's [source] followed by its install for [names], the bridges
 * this build exposes (`canariCall` only when the call service is declared in the manifest). A name
 * is JSON-quoted, never spliced as code.
 */
fun pageBridgeScript(source: String, names: List<String>): String =
    source.trimEnd() + "\ncanariBridgesInstall(window," + JSONArray(names).toString() + ");\n"

/**
 * The script that hands the page the phone's ringer mode (`canariAudio.ringerMode()` reads it), then
 * tells the page it is KNOWN ([RINGER_EVENT]): a tone asked before the first push waits for it.
 */
fun ringerModeScript(mode: Int): String =
    "window.__canariRinger=$mode;window.dispatchEvent(new CustomEvent('$RINGER_EVENT'));"

/** The DOM event dispatched after every ringer push; its twin is `RINGER_EVENT` in `androidRinger.ts`. */
const val RINGER_EVENT = "canari:ringer"

/**
 * The script that answers the page's request [id] with a boolean (numbers and a boolean only). [nonce] is the one
 * the asking DOCUMENT drew at shim start and sent with the request: request ids restart at 1 in every
 * document, so the shim ignores an answer whose nonce is not its own (an answer to a document that was
 * reloaded meanwhile).
 */
fun answerScript(id: Int, nonce: Int, value: Boolean): String =
    "window.__canariBridgeAnswer&&window.__canariBridgeAnswer($id,$nonce,$value);"

/** What `canariWakes.begin` answers when the session cannot be begun: the page sends no proof. */
const val WAKE_SESSION_NONE = -1L

/** The answer to `canariWakes.begin()`: the foreground session number (a plain integer, never quoted). */
fun answerScript(id: Int, nonce: Int, value: Long): String =
    "window.__canariBridgeAnswer&&window.__canariBridgeAnswer($id,$nonce,$value);"

/**
 * The same answer for a request whose reply is TEXT (`canariProcessExit.take`). The value is a JSON
 * string literal ([JSONObject.quote]: quotes, backslashes and the line separators are escaped), never
 * spliced raw, so a reply can never end the script early.
 */
fun answerScript(id: Int, nonce: Int, value: String): String =
    "window.__canariBridgeAnswer&&window.__canariBridgeAnswer($id,$nonce,${JSONObject.quote(value)});"
