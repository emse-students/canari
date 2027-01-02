package fr.emse.canari.bridge

/** The JSON type of one argument a page passes to a bridge method. */
enum class ArgType { STRING, INT, BOOL, NUMBER }

/**
 * THE METHOD TABLE OF THE PAGE BRIDGES: bridge -> method -> argument types, in order. It is the
 * Kotlin reading of `libs/contracts/android-page-bridges.json` (the shim's spec and `MainActivity`'s
 * dispatch are read against the same file), and `PageBridgeTest` fails when the two differ. A call is
 * dispatched only when [matchesSignature] holds, so a wrong argument is refused and logged before any
 * handler sees it. NO ANDROID IMPORT (compiled by `android-tests`).
 */
val PAGE_BRIDGE_METHODS: Map<String, Map<String, List<ArgType>>> = mapOf(
    "canariTheme" to mapOf(
        "set" to listOf(ArgType.STRING),
        "setStatusBarHidden" to listOf(ArgType.BOOL),
        "setGround" to listOf(ArgType.STRING),
    ),
    "canariGestures" to mapOf(
        "setRightBand" to listOf(ArgType.INT, ArgType.INT),
        "clearRightBand" to emptyList(),
        "setLeftBand" to listOf(ArgType.INT, ArgType.INT),
        "clearLeftBand" to emptyList(),
    ),
    "canariBack" to mapOf("setOverlayDepth" to listOf(ArgType.INT)),
    "canariAudio" to mapOf(
        "hello" to emptyList(),
        "pullMediaVolume" to emptyList(),
    ),
    "canariOrientation" to mapOf("set" to listOf(ArgType.STRING)),
    "canariIme" to mapOf("pageReady" to emptyList()),
    "canariPrivacyScreen" to mapOf("set" to listOf(ArgType.BOOL)),
    "canariCamera" to mapOf("set" to listOf(ArgType.STRING)),
    "canariDeviceLock" to mapOf("unlockedAndActive" to emptyList()),
    "canariDeepLink" to mapOf(
        "claim" to listOf(ArgType.STRING),
        "acknowledge" to listOf(ArgType.STRING),
    ),
    "canariProcessExit" to mapOf(
        "take" to emptyList(),
        "acknowledge" to emptyList(),
    ),
    "canariWakes" to mapOf(
        "begin" to emptyList(),
        "proven" to listOf(ArgType.INT),
    ),
    "canariUpload" to mapOf(
        "part" to listOf(ArgType.STRING, ArgType.INT, ArgType.STRING, ArgType.STRING, ArgType.STRING),
        "cancel" to listOf(ArgType.STRING),
        "cancelAll" to emptyList(),
    ),
    // Posted by the scripts the SHELL runs in the page (turnSizeScript), never by the shim.
    "canariTurn" to mapOf(
        "size" to listOf(ArgType.INT, ArgType.NUMBER, ArgType.NUMBER, ArgType.NUMBER),
        "newDocument" to emptyList(),
    ),
    "canariCall" to mapOf(
        "start" to listOf(ArgType.STRING),
        "update" to listOf(ArgType.STRING),
        "stop" to listOf(ArgType.STRING, ArgType.STRING),
        "askFocus" to listOf(ArgType.STRING, ArgType.STRING),
        "ringStart" to listOf(ArgType.STRING),
        "ringStop" to listOf(ArgType.STRING, ArgType.STRING),
        "dndRegrantAnswered" to listOf(ArgType.STRING),
        "openCallChannelSettings" to emptyList(),
        "pageLoaded" to emptyList(),
        "isDndRegrantOwed" to emptyList(),
    ),
)

/** The methods the shell answers (they carry an id): a request, not a notification. */
val PAGE_BRIDGE_ASKS: Set<Pair<String, String>> = setOf(
    "canariCall" to "isDndRegrantOwed",
    "canariDeviceLock" to "unlockedAndActive",
    "canariDeepLink" to "claim",
    "canariProcessExit" to "take",
    "canariWakes" to "begin",
    "canariWakes" to "proven",
    "canariUpload" to "part",
)

/**
 * Whether this call names a known method and carries exactly its declared arguments, each of its
 * declared JSON type (an int where a string is declared is refused, never coerced), and an id when
 * and only when the method is a request.
 */
fun PageBridgeCall.matchesSignature(): Boolean {
    val types = PAGE_BRIDGE_METHODS[bridge]?.get(method) ?: return false
    if (args.length() != types.size) return false
    val isAsk = (bridge to method) in PAGE_BRIDGE_ASKS
    if ((id != null) != isAsk || (nonce != null) != isAsk) return false
    return types.withIndex().all { (i, t) ->
        when (t) {
            ArgType.STRING -> str(i) != null
            ArgType.INT -> args.opt(i).let { it is Int || it is Long }
            ArgType.BOOL -> bool(i) != null
            ArgType.NUMBER -> num(i)?.isFinite() == true
        }
    }
}
