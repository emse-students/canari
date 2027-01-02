package fr.emse.canari

import fr.emse.canari.mail.mailBridgeOrigins
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import android.view.KeyEvent
import android.view.OrientationEventListener
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import app.tauri.gallery.SaveDocumentBridge
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebViewRenderProcess
import androidx.webkit.WebViewRenderProcessClient
import com.google.firebase.messaging.FirebaseMessaging
import fr.emse.canari.bridge.BRIDGE_PORT
import fr.emse.canari.bridge.PageBridgeCall
import fr.emse.canari.bridge.PageBridgeMessage
import fr.emse.canari.bridge.WAKE_SESSION_NONE
import fr.emse.canari.bridge.answerScript
import fr.emse.canari.bridge.matchesSignature
import fr.emse.canari.bridge.pageBridgeMessageAccepted
import fr.emse.canari.bridge.pageBridgeScript
import fr.emse.canari.bridge.parsePageBridgeMessage
import fr.emse.canari.bridge.ringerModeScript
import fr.emse.canari.push.HeldFrames
import fr.emse.canari.deeplink.LaunchUrlClaim
import fr.emse.canari.camera.CameraKeyAction
import fr.emse.canari.camera.angleWorthSending
import fr.emse.canari.camera.cameraKeyAction
import fr.emse.canari.gesture.Edge
import fr.emse.canari.gesture.ExclusionBand
import fr.emse.canari.gesture.bandsFor
import fr.emse.canari.keyboard.ImeAnimationSpec
import fr.emse.canari.keyboard.ImeAnnouncements
import fr.emse.canari.keyboard.ImeAnswer
import fr.emse.canari.keyboard.imeAnswerOf
import fr.emse.canari.keyboard.imeAnnouncementScript
import fr.emse.canari.keyboard.imeCssPx
import fr.emse.canari.keyboard.SafeAreaPx
import fr.emse.canari.keyboard.rideableImeAnimation
import fr.emse.canari.keyboard.safeAreaScript
import fr.emse.canari.keyboard.sampleImeCurve
import fr.emse.canari.orientation.OrientationMode
import fr.emse.canari.orientation.TURN_SIZE_STOP_SCRIPT
import fr.emse.canari.orientation.TurnAbandon
import fr.emse.canari.orientation.TurnFrameGate
import fr.emse.canari.orientation.isTurn
import fr.emse.canari.orientation.isUnrotatedFlip
import fr.emse.canari.orientation.turnNewDocumentScript
import fr.emse.canari.orientation.turnPortReaches
import fr.emse.canari.orientation.turnSizeScript
import fr.emse.canari.orientation.requestedOrientationFor
import java.io.File

/** Whether the WebView's turn capabilities were logged: once per process, not per WebView or activity. */
private var turnCapabilitiesLogged = false

class MainActivity : TauriActivity() {
    companion object {
        /**
         * The launch links this PROCESS has acted on, behind `window.canariDeepLink`. Static on purpose:
         * a text-size change recreates the activity and its WebView but not the process, and the
         * deep-link plugin keeps answering `getCurrent()` with the morning's sign-in callback.
         */
        private val launchUrlClaim = LaunchUrlClaim()

        /**
         * True while the activity is in the foreground (between onResume and onPause).
         * Used by CanariFirebaseMessagingService to suppress MLS message notifications
         * when the app is open (the WebSocket has already delivered them).
         */
        @Volatile var isInForeground: Boolean = false

        /**
         * Which foreground session this is: bumped at every [onResume]. A registration the page BEGAN
         * in one session proves nothing about the next ([WakeSessionBridge], [HeldFrames.sessionProven]).
         */
        private val foregroundSession = java.util.concurrent.atomic.AtomicLong(0)

        /** What `canariTheme.setGround` accepts, compiled once. */
        private val GROUND_COLOUR = Regex("^#[0-9a-fA-F]{6}$")

        /**
         * The page of the activity alive now, for a caller outside it ([tellPage]). Set with
         * `liveWebView` in `onWebViewCreate`, cleared in `onDestroy` only when it is still that one.
         */
        @Volatile private var pageWebView: WebView? = null

        /**
         * Tells the live page that something waits for it in a file, by a plain `CustomEvent` named
         * [event] (no detail: the page takes the file itself). For a caller off this activity - the
         * notification action receiver and the push service's cache writer, on their own threads.
         * Returns whether a page attached to a window was there to be told; a page that is not loaded
         * takes the file when its session registers instead, and a
         * failure to dispatch is logged.
         */
        fun tellPage(event: String): Boolean {
            val webView = pageWebView ?: return false
            // A view no longer in a window runs no script: the page is NOT told, and says so - its
            // caller logs the file as taken at the next registration, never "the page was told".
            if (!webView.isAttachedToWindow) return false
            webView.post {
                try {
                    webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('$event'));", null)
                } catch (e: Exception) {
                    Log.w("MainActivity", "tellPage($event) not delivered, the page takes the file at its next registration: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                }
            }
            return true
        }
    }

    /**
     * The live WebView, for {@link pushForeground}. Null until `onWebViewCreate`, and deliberately
     * not a `lateinit`: the lifecycle callbacks below run in configurations where it may not exist
     * yet, and a crash there would be a worse outcome than a page that keeps its last value.
     */
    private var liveWebView: WebView? = null

    /** The phone's media volume, told to the page while the app is in front (`DeviceVolumeWatch`). */
    private val deviceVolumeWatch by lazy { DeviceVolumeWatch(this) { liveWebView } }

    /**
     * How many overlays the page says a Back can still close (`BackBridge`). Lowered by
     * `onBackPressed` at the moment it hands a Back over, so two fast Backs close one overlay each.
     */
    private val overlayDepth = java.util.concurrent.atomic.AtomicInteger(0)

    /** One atomic step: the decision (a Back is available) and the decrement it implies. */
    private fun takeOverlayBack(): Boolean {
        while (true) {
            val depth = overlayDepth.get()
            if (depth <= 0) return false
            if (overlayDepth.compareAndSet(depth, depth - 1)) return true
        }
    }

    /**
     * THE HARDWARE BACK PRESS STEPS THE WEBVIEW'S HISTORY, AND WITHOUT THIS LINE NOTHING DECIDED
     * THAT - Chromium did, when it felt like it.
     *
     * `WryActivity` registers an `OnBackPressedCallback` that asks `canGoBack()` and calls
     * `goBack()`, which is the behaviour this app wants: every mobile overlay is a history entry
     * (`historyOverlayStack`), so stepping the history IS closing the overlay. `TauriActivity`
     * turns that callback off (`handleBackNavigation = false`), leaving the press to the system.
     * With `targetSdk 36` the system back is the predictive-back dispatcher, and the only thing
     * registered on it is the one Chromium's WebView installs for its own history - registered on
     * its own schedule, which is not a contract.
     *
     * MEASURED ON A Mi 9T, Android 16, 2026-09-21, all three runs with `history.length 3` and an
     * overlay entry on top, read through CDP at the moment of the press:
     *
     *   - one process stepped conversation -> list -> posts -> exit, the journey asked for;
     *   - another exited on the FIRST press, and did so again at 3 s, 8 s and 20 s after the
     *     landing, so it is not a settling race.
     *
     * Same build, same screen, same history - so the press had no owner. Turning the callback back
     * on gives it one, in the only layer that can see both the WebView and the activity.
     */
    override val handleBackNavigation: Boolean = true

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        // The web layer reads system-bar insets via env(safe-area-inset-*) everywhere (status
        // bar, nav bar, keyboard) - without this call that only holds by luck of OS-enforced
        // edge-to-edge on Android 15+ targetSdk 35+; below that, or on OEMs that don't apply it
        // consistently (seen on a Xiaomi/HyperOS device), the nav bar sits outside the window and
        // the insets read back as zero, leaving the composer flush against the nav bar.
        //
        // THE NAVIGATION BAR HAS NO SCRIM OF ITS OWN: the default style paints a 90 % white one over
        // a 3-button bar (and the system adds another while contrast is enforced), so the strip
        // under the composer was white on a page whose ground is grey (user, 2026-10-04). The page
        // paints that strip itself, through the bottom inset, in its own colour.
        enableEdgeToEdge(
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT)
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        // A phone starts in portrait; a tablet is a PC here and keeps its rotation. The threshold
        // is a resource qualifier rather than a manifest attribute because
        // `android:screenOrientation` takes one literal value, which cannot serve both. A video or
        // camera screen asks for another mode through `canariOrientation` while it is mounted.
        requestedOrientation = requestedOrientationFor(OrientationMode.PORTRAIT, lockPortrait())
        lastOrientation = resources.configuration.orientation
        super.onCreate(savedInstanceState)
        applyKeyboardInsets()
        // While the in-app ring plays the screen stays on: a screen that timed out mid-ring would
        // read, at `onStop`, as the power button - which silences the call (CallRingPlayer).
        CallRingPlayer.screenHold = ringScreenHold
        // A relaunch after a configuration change, or from the recents list, re-delivers the intent
        // that STARTED the task: taking it again would offer the same share twice.
        val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        // Before any capture, and once per process: no page is alive yet, so nothing is staging.
        // (What the last process SHARED OUT waits for the first resume: see onResume.)
        IncomingShare.sweepOrphansOnce(this)
        // The file chooser's copies an earlier process left (PickedFiles), for the same reason.
        PickedFiles.sweepOnce(this)
        // THE SAVE PICKER OUTLIVES THE PROCESS: its launcher is registered under a fixed key on EVERY
        // create, so a recreated activity receives the result of a picker opened before Android ended
        // the app (a one-time microphone grant), and finishes the copy. A fresh start (no saved state)
        // abandons what the dead task left. The page takes what it must tell the member (SaveDocumentBridge).
        SaveDocumentBridge.register(this, freshStart = savedInstanceState == null) {
            tellPage("canari-save-outcome")
        }
        if (savedInstanceState == null && !fromHistory && IncomingShare.isShare(intent)) {
            IncomingShare.capture(this, intent) { runOnUiThread { pushIncomingShare() } }
        }
        // An Answer on the native ring: written for the page to drain at mount, BEFORE onResume
        // ends the rings (and their records) - see CallRingAnswer.
        if (savedInstanceState == null && !fromHistory) CallRingAnswer.takeAnswer(this, intent)
        // A mail notice tapped on a cold start leaves the mail watch's shown list (a tap sends no
        // delete intent) - once: a re-delivered summary tap would empty the list of newer notices.
        if (savedInstanceState == null && !fromHistory) MailShownNotices.onTapped(this, intent)
        // A banner tapped to start the app leaves the shade with no delete intent: its record goes now.
        if (savedInstanceState == null && !fromHistory) CanariFirebaseMessagingService.forgetTappedBanner(intent)

        // Request the notification permission natively on Android 13+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 101)
            }
        }

        // A SIGN-OUT THAT COULD NOT DELETE ITS TOKEN IS COMPLETED HERE, and the old token is not
        // mirrored: it belongs to the account that left. The deletion fetches the fresh one.
        if (PushRegistrationEnd.isDeletionOwed(this)) {
            Log.i("MainActivity", "FCM token deletion owed by a sign-out - completing it")
            val appContext = applicationContext
            Thread({ PushRegistrationEnd.completeOwedDeletion(appContext) }, "canari-push-end").start()
        } else {
            // Sync the FCM token to fcm_token.txt read by the Rust command get_fcm_token.
            // Needed on restart: onNewToken is not called again when the token is unchanged.
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                if (!token.isNullOrEmpty()) {
                    try {
                        val dataDir = MlsContextLoader.tauriDataDir(this).also { it.mkdirs() }
                        File(dataDir, "fcm_token.txt").writeText(token)
                        getSharedPreferences(CanariFirebaseMessagingService.PREFS_NAME, MODE_PRIVATE)
                            .edit().putString(CanariFirebaseMessagingService.KEY_FCM_TOKEN, token).apply()
                        Log.i("MainActivity", "FCM token synced (${token.length} chars)")
                    } catch (e: Exception) {
                        Log.w("MainActivity", "FCM token sync failed: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
                    }
                }
            }
        }
    }

    /**
     * Tells the page where the soft keyboard is; never resizes the content for it.
     *
     * `android:windowSoftInputMode="adjustResize"` does nothing for this window. An edge-to-edge
     * window is not resized for the IME - from Android 15, `dumpsys window` says so outright
     * (`EDGE_TO_EDGE_ENFORCED` next to the `adjust=resize` we asked for), and below 15 it was measured
     * just as inert (API 34 emulator, WebView 113, 2026-11-14: `innerHeight` 915 open and closed, an
     * 883 px IME inset announced as 336.38 CSS px). The content used to be PADDED by the IME inset
     * here instead, and that resize is what this replaces (2026-11-14, keyboard-and-send-motion.md):
     * a resized WebView shows its last frame, cropped or stretched, until the page has drawn at the
     * new size - 8 frames on a rise (Mi 9T), 13 on a fall (Pixel 6a). No order of announcing and
     * padding hides it, so the WebView keeps its full height and the PAGE lays itself out over the
     * keyboard: `window.canariImeTarget({ px, durationMs, curve })`, once per change of the inset,
     * with the animation [ImeAnimationCapture] saw in `onPrepare` - before the keys move. The page
     * rides its composer and thread on that timing (`keyboardRide.ts`).
     *
     * A value counts as told only once the page TOOK it ([ImeAnnouncements], [ImeAnswer]). A page with
     * no hook yet is told when it says it is ready (`ImeBridge.pageReady`); a page that REFUSED is a
     * broken contract, accused at `Log.e`, and told again on its next ready signal - which it gives
     * at once after refusing an animated announcement - never by an insets pass.
     *
     * THE INSETS ARE PASSED ON UNTOUCHED - the navigation bar's included (review of #3556, D2). This
     * listener used to withdraw the bar's inset while the keyboard was up (the bar is then behind the
     * keyboard, and the web layer's `env(safe-area-inset-bottom)` strip an empty band). But Chromium
     * applies a changed inset to `env()` a frame or more after the announcement: the composer's
     * floor fell 12 px one frame into the ride and the thread's bottom moved under it. The PAGE now
     * zeroes its bottom safe area while the keyboard covers the window
     * (`keyboardSafeAreaBottomOverride`), in the announcement's own task - one writer for the bottom.
     *
     * THE KEYBOARD MOVES LIKE MESSENGER'S BECAUSE AN ANIMATION CALLBACK IS REGISTERED (2026-11-13).
     * With no `WindowInsetsAnimation` callback in the hierarchy, Android plays the UNSYNCED IME
     * animation: 200 ms, the keyboard fading in from a short offset and fading out in place. With one,
     * it plays the synced one: 285 ms, opaque, sliding the full height on a decelerating curve - the
     * curve [ImeAnimationCapture] samples for the page.
     */
    private fun applyKeyboardInsets() {
        val content = findViewById<View>(android.R.id.content) ?: return
        ViewCompat.setWindowInsetsAnimationCallback(content, imeAnimationCapture)
        ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets ->
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            if (imeAnnouncements.shouldAnnounce(ime)) {
                announceIme(ime, imeAnimationCapture.take(), "the keyboard moved")
            }
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            publishSafeArea(SafeAreaPx(top = bars.top, bottom = bars.bottom, left = bars.left, right = bars.right), "insets changed")
            insets
        }
    }

    /** The safe area the page holds (`publishSafeArea`); null until one is sent, and after a new document. */
    private var publishedSafeArea: SafeAreaPx? = null

    /** True once the "no WebView yet" decision of `publishSafeArea` was logged: it is logged once. */
    private var loggedSafeAreaBeforeWebView = false

    /**
     * Publishes the window's system-bar and cutout insets to the page as CSS variables
     * (`safeAreaScript`): THE ONE SOURCE of the safe area on Android, because an older System WebView
     * reports `env(safe-area-inset-*)` as 0 on an edge-to-edge window and the header drew under the
     * status bar (measured 2026-12-12, Chrome 124 on Android 15). Sent only when the value changed
     * or the page is a new document (`forget`); the system bars are NOT withdrawn while the keyboard
     * is up (the page pins the bottom itself, `keyboardSafeAreaBottomOverride`).
     */
    private fun publishSafeArea(px: SafeAreaPx, why: String, forget: Boolean = false) {
        if (forget) publishedSafeArea = null
        if (px == publishedSafeArea) return
        val webView = liveWebView ?: run {
            // Before the WebView exists the insets pass runs several times; the page's ready signal
            // (`forget = true`) is the defined first publish, so say so once, not on every pass.
            if (!loggedSafeAreaBeforeWebView) {
                loggedSafeAreaBeforeWebView = true
                Log.d("MainActivity", "safe area $px: no WebView yet, first published at the page's ready signal")  // log-safe: four inset sizes in px, numbers the shell computed
            }
            return
        }
        publishedSafeArea = px
        Log.d("MainActivity", "safe area: $px px -> page told ($why)")  // log-safe: four inset sizes in px, numbers the shell computed
        webView.evaluateJavascript(safeAreaScript(px, resources.displayMetrics.density), null)
    }

    /** What the page holds of the keyboard's inset, and what is on its way (`ImeAnnouncements`). */
    private val imeAnnouncements = ImeAnnouncements()

    /**
     * Tells the page the keyboard's height and, when it moves animated, the animation's duration and
     * curve (`imeAnnouncementScript`). One logcat line per announcement, and one per answer that is
     * not [ImeAnswer.TAKEN]: a page not ready yet at debug (its `pageReady` announces), a refusal at
     * ERROR (a broken contract between the shell and the page).
     */
    private fun announceIme(ime: Int, animation: ImeAnimationSpec?, why: String) {
        val webView = liveWebView ?: return
        val css = imeCssPx(ime, resources.displayMetrics.density)
        val timing = if (animation != null) "${animation.durationMs} ms" else "no animation"
        Log.d("MainActivity", "IME inset: $ime px -> page told $css ($timing; $why)")  // log-safe: a CSS pixel count and an animation duration, numbers the shell computed
        val ticket = imeAnnouncements.sent(ime)
        webView.evaluateJavascript(imeAnnouncementScript(css, animation)) { raw ->
            val answer = imeAnswerOf(raw)
            if (!imeAnnouncements.answered(ticket, answer)) {
                Log.d("MainActivity", "IME inset $ime: answer $raw is stale - the page said it was ready since")  // log-safe: raw is the JSON answer of a fixed script, one of three literals or null
                return@evaluateJavascript
            }
            when (answer) {
                ImeAnswer.TAKEN -> Unit
                ImeAnswer.NOT_READY -> Log.d("MainActivity", "IME inset $ime: the page has no keyboard hook yet - announced when it says it is ready")
                ImeAnswer.REFUSED -> Log.e("MainActivity", "IME inset $ime: the page REFUSED the keyboard (answered $raw) - a broken contract; announced again on the page's next ready signal")  // log-safe: raw is the JSON answer of a fixed script, one of three literals or null
            }
        }
    }

    /** The one insets-animation callback of this window: see [ImeAnimationCapture]. */
    private val imeAnimationCapture = ImeAnimationCapture()

    /**
     * Keeps the IME animation `onPrepare` announces - its duration and its interpolator sampled
     * (`sampleImeCurve`) - for the insets listener, which Android calls with the END state right
     * after `onPrepare` and before `onStart`. Its presence also selects the synced animation (see
     * [applyKeyboardInsets]). What `onPrepare` kept and no inset change took is dropped in `onEnd`,
     * so a later change without an animation is never announced with a stale one.
     *
     * `DISPATCH_MODE_STOP` stops the animation's dispatch at the content view: no descendant receives
     * `onPrepare` / `onStart` / `onProgress` / `onEnd`. That is safe because none listens - the WebView
     * (Chromium) registers no insets-animation callback, and the page follows the keyboard from the
     * announcement, never per frame - and no other view in this window sets one. What it would silence
     * is a FUTURE descendant's callback: one added below the content view must switch this to
     * `DISPATCH_MODE_CONTINUE_ON_SUBTREE`, or it will never be called. It does not touch the plain
     * insets dispatch the listener above runs on.
     */
    private class ImeAnimationCapture : WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_STOP) {
        private var prepared: ImeAnimationSpec? = null

        override fun onPrepare(animation: WindowInsetsAnimationCompat) {
            if (animation.typeMask and WindowInsetsCompat.Type.ime() == 0) return
            val interpolator = animation.interpolator
            val curve = sampleImeCurve(interpolator?.let { i -> { t: Float -> i.getInterpolation(t) } })
            if (curve == null) {
                Log.w("MainActivity", "IME animation: ${animation.durationMillis} ms, its interpolator gave a non-finite value - announced without a curve")
            }
            prepared = rideableImeAnimation(animation.durationMillis, curve)
            if (animation.durationMillis < 0) {
                Log.d("MainActivity", "IME animation: controlled (no duration, a gesture drives it) - announced without an animation")
            } else {
                Log.d("MainActivity", "IME animation: ${animation.durationMillis} ms, interpolator ${interpolator?.javaClass?.simpleName ?: "none (linear)"}")  // log-safe: a duration and a framework class name
            }
        }

        override fun onProgress(
            insets: WindowInsetsCompat,
            runningAnimations: MutableList<WindowInsetsAnimationCompat>
        ): WindowInsetsCompat = insets

        override fun onEnd(animation: WindowInsetsAnimationCompat) {
            if (animation.typeMask and WindowInsetsCompat.Type.ime() != 0) prepared = null
        }

        /** The animation of the change being applied now, once; null when it has none. */
        fun take(): ImeAnimationSpec? = prepared.also { prepared = null }
    }

    // By default on Android >= API 21, third-party cookies are blocked in the WebView.
    // The app makes fetch() requests with credentials:'include' from tauri://localhost
    // to canari.emse.fr - without this flag the canari_refresh cookie is never stored
    // nor sent back, which breaks session persistence after every restart.
    override fun onWebViewCreate(webView: WebView) {
        super.onWebViewCreate(webView)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)
        // Transparent background lets the Activity windowBackground show through while
        // SvelteKit hydrates, eliminating the ~1s black flash on startup.
        webView.setBackgroundColor(Color.TRANSPARENT)
        // The web layer cannot see this activity's lifecycle any other way - see `pushForeground`.
        // Held from here because it is the only hook that is handed the WebView at all.
        liveWebView = webView
        pageWebView = webView
        pushForeground(isInForeground)
        // The six chrome-and-call bridges: ONE web message listener from the app's own origin only
        // (the page API is unchanged, `assets/canari-bridges.js`). `canariCall` is exposed only when the
        // page reads its absence as a build that lost the declaration.
        CallBridge.attach(webView)
        val callBridge = if (CallBridge.serviceDeclared(this)) CallBridge.JsInterface(applicationContext) else null
        val portUp = registerPageBridges(webView, callBridge)
        // The new-mail watch (lot 4): the service that keeps its connection off screen, and the
        // native builder of its notifications.
        MailWatchBridge.attach(webView)
        // A web message listener, not a JavaScript interface: only the app's own origin, top frame
        // only. A debug build may load the dev server, whose origin is the developer's machine.
        MailWatchBridge.register(webView, applicationContext, mailBridgeOrigins(BuildConfig.DEBUG, BuildConfig.MAIL_DEV_HOST))
        webView.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> applyEdgeExclusions() }
        holdDrawAcrossTurns(webView, portUp)
    }

    /** The origins the page bridges obey: the app's own (and the dev server in a debug build). */
    private val pageBridgeOrigins: Set<String> by lazy {
        mailBridgeOrigins(BuildConfig.DEBUG, BuildConfig.MAIL_DEV_HOST)
    }

    /** The `canariCall` target, or null in a build whose manifest lost the call service. */
    private var pageCallBridge: CallBridge.JsInterface? = null

    /** Tells the page when the ringer mode changes, for `canariAudio.ringerMode()`; unregistered in onDestroy. */
    private var ringerReceiver: BroadcastReceiver? = null

    /**
     * THE SIX CHROME-AND-CALL BRIDGES ARE ONE WEB MESSAGE LISTENER, NOT SIX JAVASCRIPT INTERFACES
     * (backlog "the Android JavaScript bridges answer any frame the WebView loads"): Android delivers
     * a message only from the app's own origin ([pageBridgeOrigins]), [onPageBridgeMessage] drops any
     * not from the top frame, and the shim `assets/canari-bridges.js` is injected at document start
     * for that origin only, so a frame of another origin has neither the objects nor the port. A
     * WebView without `WEB_MESSAGE_LISTENER` or `DOCUMENT_START_SCRIPT` gets NO bridge, and says so at
     * error level: there is no fallback to `addJavascriptInterface`, which would reopen the hole.
     * Returns whether the port is UP (listener registered), which the turn hold needs: it releases only on a
     * size report the port carries.
     */
    private fun registerPageBridges(webView: WebView, callBridge: CallBridge.JsInterface?): Boolean {
        val listener = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        val documentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        Log.i("MainActivity", "page bridges: web message listener=$listener, document start script=$documentStart, call service=${callBridge != null}") // log-safe: three booleans
        if (!listener || !documentStart) {
            secureWithoutBridges("the WebView lacks a feature the bridges need")
            Log.e("MainActivity", "page bridges: this WebView lacks a feature they need (listener=$listener, documentStart=$documentStart) - canariTheme, canariGestures, canariBack, canariAudio, canariOrientation, canariIme, canariPrivacyScreen, canariCamera, canariDeviceLock, canariDeepLink, canariProcessExit, canariWakes and canariCall are NOT registered") // log-safe: two booleans
            return false
        }
        val source = try {
            assets.open("canari-bridges.js").bufferedReader().use { it.readText() }
        } catch (e: java.io.IOException) {
            secureWithoutBridges("the shim asset could not be read")
            Log.e("MainActivity", "page bridges: the shim asset could not be read, no bridge is registered: ${e.javaClass.simpleName}") // log-safe: class name only
            return false
        }
        pageCallBridge = callBridge
        val origins = pageBridgeOrigins
        // The listener first: the port object exists in the document before the shim looks for it.
        WebViewCompat.addWebMessageListener(webView, BRIDGE_PORT, origins) { _, message, origin, isMainFrame, _ ->
            val data = try { message.data } catch (e: IllegalStateException) { null }
            onPageBridgeMessage(data, origin.toString(), isMainFrame)
        }
        val names = mutableListOf(
            "canariTheme", "canariGestures", "canariBack", "canariAudio", "canariOrientation",
            "canariIme", "canariPrivacyScreen", "canariCamera", "canariDeviceLock",
            "canariDeepLink", "canariProcessExit", "canariWakes", "canariUpload",
        )
        if (callBridge != null) names += "canariCall"
        WebViewCompat.addDocumentStartJavaScript(webView, pageBridgeScript(source, names), origins)
        registerRingerWatch()
        Log.d("MainActivity", "page bridges registered for ${origins.size} origin rule(s), ${names.size} bridge(s)") // log-safe: two counters
        return true
    }

    /**
     * PRIVACY FAILS SAFE: with no bridge the page can never ask for `FLAG_SECURE` (`canariPrivacyScreen`),
     * so a referent space could be open in the app switcher and in a screenshot. The window is secured for
     * the whole session instead (the shell is the only one who can), and the missing capability is still
     * logged at error by the caller.
     */
    private fun secureWithoutBridges(why: String) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        Log.w("MainActivity", "page bridges absent ($why): the window is FLAG_SECURE for the whole session, the privacy screen cannot be asked for") // log-safe: a fixed reason
    }

    /** One message from the page port (UI thread). Every refusal is logged; nothing is thrown at the page. */
    private fun onPageBridgeMessage(data: String?, origin: String, isMainFrame: Boolean) {
        if (!pageBridgeMessageAccepted(isMainFrame, origin, pageBridgeOrigins)) {
            Log.e("MainActivity", "page bridge message refused: not from the app's top frame (mainFrame=$isMainFrame)") // log-safe: a boolean
            return
        }
        when (val parsed = parsePageBridgeMessage(data)) {
            is PageBridgeMessage.Refused -> Log.e("MainActivity", "page bridge message refused: ${parsed.why}") // log-safe: a fixed reason naming no input
            is PageBridgeMessage.Call -> {
                val call = parsed.call
                if (!call.matchesSignature() || !dispatchPageBridgeCall(call)) {
                    Log.e("MainActivity", "page bridge call refused: unknown or malformed ${call.bridge}.${call.method}") // log-safe: names the page's own bridge and method
                }
            }
        }
    }

    /** Runs one call on its bridge; false when the method is unknown or an argument is not the expected type. */
    private fun dispatchPageBridgeCall(c: PageBridgeCall): Boolean {
        when (c.bridge) {
            "canariTheme" -> {
                val theme = ThemeBridge()
                when (c.method) {
                    "set" -> theme.set(c.str(0) ?: return false)
                    "setStatusBarHidden" -> theme.setStatusBarHidden(c.bool(0) ?: return false)
                    "setGround" -> theme.setGround(c.str(0) ?: return false)
                    else -> return false
                }
            }
            "canariGestures" -> {
                val gestures = GestureBridge()
                when (c.method) {
                    "setRightBand" -> gestures.setRightBand(c.int(0) ?: return false, c.int(1) ?: return false)
                    "clearRightBand" -> gestures.clearRightBand()
                    "setLeftBand" -> gestures.setLeftBand(c.int(0) ?: return false, c.int(1) ?: return false)
                    "clearLeftBand" -> gestures.clearLeftBand()
                    else -> return false
                }
            }
            "canariBack" -> when (c.method) {
                "setOverlayDepth" -> BackBridge().setOverlayDepth(c.int(0) ?: return false)
                else -> return false
            }
            "canariOrientation" -> when (c.method) {
                "set" -> OrientationBridge().set(c.str(0) ?: return false)
                else -> return false
            }
            "canariIme" -> when (c.method) {
                "pageReady" -> ImeBridge().pageReady()
                else -> return false
            }
            "canariPrivacyScreen" -> when (c.method) {
                "set" -> PrivacyScreenBridge().set(c.bool(0) ?: return false)
                else -> return false
            }
            "canariCamera" -> when (c.method) {
                "set" -> CameraBridge().set(c.str(0) ?: return false)
                else -> return false
            }
            "canariDeviceLock" -> when (c.method) {
                "unlockedAndActive" -> answerDeviceLock(c.id ?: return false, c.nonce ?: return false)
                else -> return false
            }
            "canariDeepLink" -> when (c.method) {
                "claim" -> answerDeepLinkClaim(c.str(0) ?: return false, c.id ?: return false, c.nonce ?: return false)
                "acknowledge" -> acknowledgeDeepLink(c.str(0) ?: return false)
                else -> return false
            }
            "canariProcessExit" -> when (c.method) {
                "take" -> answerProcessExit(c.id ?: return false, c.nonce ?: return false)
                "acknowledge" -> {
                    Log.d("MainActivity", "canariProcessExit: acknowledged by the page, no verdict left to hand out")
                    (application as? CanariApplication)?.acknowledgePreviousProcessExit()
                }
                else -> return false
            }
            "canariWakes" -> when (c.method) {
                "begin" -> wakeSessionBridge.begin(c.id ?: return false, c.nonce ?: return false)
                "proven" -> wakeSessionBridge.proven(c.int(0)?.toLong() ?: return false, c.id ?: return false, c.nonce ?: return false)
                else -> return false
            }
            "canariTurn" -> when (c.method) {
                "size" -> pageReportedSize(c.int(0)?.toLong() ?: return false, c.num(1) ?: return false, c.num(2) ?: return false, c.num(3) ?: return false)
                "newDocument" -> abandonTurn(TurnAbandon.NEW_DOCUMENT)
                else -> return false
            }
            "canariUpload" -> when (c.method) {
                "part" -> answerAwayPart(c.str(0) ?: return false, c.int(1) ?: return false, c.str(2) ?: return false, c.str(3) ?: return false, c.str(4) ?: return false, c.id ?: return false, c.nonce ?: return false)
                "cancel" -> AwayUploadWorker.cancel(applicationContext, c.str(0) ?: return false)
                "cancelAll" -> AwayUploadWorker.cancelAll(applicationContext)
                else -> return false
            }
            "canariAudio" -> when (c.method) {
                // The page's first message: it learns the ringer mode now, before any tone asks.
                "hello" -> pushRingerMode()
                "pullMediaVolume" -> deviceVolumeWatch.tell()
                else -> return false
            }
            "canariCall" -> {
                val call = pageCallBridge ?: return false
                when (c.method) {
                    "start" -> call.start(c.str(0) ?: return false)
                    "update" -> call.update(c.str(0) ?: return false)
                    "stop" -> call.stop(c.str(0) ?: return false, c.str(1) ?: return false)
                    "askFocus" -> call.askFocus(c.str(0) ?: return false, c.str(1) ?: return false)
                    "ringStart" -> call.ringStart(c.str(0) ?: return false)
                    "ringStop" -> call.ringStop(c.str(0) ?: return false, c.str(1) ?: return false)
                    "dndRegrantAnswered" -> call.dndRegrantAnswered(c.str(0) ?: return false)
                    "openCallChannelSettings" -> call.openCallChannelSettings()
                    "pageLoaded" -> call.pageLoaded()
                    "isDndRegrantOwed" -> answerDndRegrantOwed(call, c.id ?: return false, c.nonce ?: return false)
                    else -> return false
                }
            }
            else -> return false
        }
        return true
    }

    /** Runs the one page-bridge call that reads the system off the UI thread (see [answerDndRegrantOwed]). */
    private val bridgeIo: java.util.concurrent.ExecutorService by lazy { java.util.concurrent.Executors.newSingleThreadExecutor() }

    /**
     * `canariCall.isDndRegrantOwed`: a SharedPreferences first load and a notification-channel binder call
     * ([CanariApplication.isDndRegrantOwed]), so NOT on the UI thread the listener runs on. The answer
     * goes back to the page from the UI thread. A read that throws is logged at error level and answered
     * `false` (nothing is asked; the next launch asks again), so the page's Promise never hangs.
     */
    private fun answerDndRegrantOwed(call: CallBridge.JsInterface, id: Int, nonce: Int) {
        Log.d("MainActivity", "canariCall.isDndRegrantOwed: reading off the UI thread")
        bridgeIo.execute {
            val owed = try {
                call.isDndRegrantOwed()
            } catch (e: Exception) {
                Log.e("MainActivity", "canariCall.isDndRegrantOwed: the read failed, answered false: ${e.javaClass.simpleName}") // log-safe: class name only
                false
            }
            runOnUiThread { runOnPage(answerScript(id, nonce, owed), "canariCall.isDndRegrantOwed request $id") }
        }
    }

    /**
     * Evaluates [script] in the live page (UI thread); a page that cannot be told is logged, with [what]
     * (a request, for an answer) so a lost answer is traceable to the ask it belonged to.
     */
    private fun runOnPage(script: String, what: String = "a script") {
        val webView = liveWebView
        if (webView == null) {
            Log.w("MainActivity", "runOnPage: no page is attached, $what was not delivered") // log-safe: a fixed label and a counter
            return
        }
        try {
            webView.evaluateJavascript(script, null)
        } catch (e: Exception) {
            Log.w("MainActivity", "runOnPage: $what not delivered: ${e.javaClass.simpleName}") // log-safe: a fixed label and a class name
        }
    }

    /**
     * Hands the page the phone's ringer mode, which `canariAudio.ringerMode()` returns (the page reads it
     * before each of its own tones, `androidRinger.ts`: the WebView plays them on the MEDIA stream, which
     * ignores the ringer). Sent at the page's `hello` and at every change, so it is never stale. A read that
     * fails answers -1 (`RINGER_MODE_UNREADABLE` on the page: the tone plays, said once) and is logged here.
     */
    private fun pushRingerMode() {
        val mode = try {
            (getSystemService(AUDIO_SERVICE) as AudioManager).ringerMode
        } catch (e: Exception) {
            Log.e("MainActivity", "canariAudio: reading the ringer mode failed", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
            -1
        }
        if (liveWebView == null) {
            // A tone asked on a page that was never told waits for this push (`androidRinger.ts`), so a
            // push with no page to receive it is the one case where that wait can never end.
            Log.e("MainActivity", "canariAudio: the ringer mode could not be told, no page is attached")
            return
        }
        runOnPage(ringerModeScript(mode))
    }

    /** Pushes the ringer mode at every change, for the WebView's life (unregistered in [onDestroy]). */
    private fun registerRingerWatch() {
        if (ringerReceiver != null) return
        val registered = object : BroadcastReceiver() {
            override fun onReceive(c: Context?, intent: Intent?) = pushRingerMode()
        }
        try {
            if (android.os.Build.VERSION.SDK_INT >= 33) {
                registerReceiver(registered, IntentFilter(AudioManager.RINGER_MODE_CHANGED_ACTION), Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                registerReceiver(registered, IntentFilter(AudioManager.RINGER_MODE_CHANGED_ACTION))
            }
            ringerReceiver = registered
        } catch (e: Exception) {
            Log.e("MainActivity", "ringer watch not registered, the page keeps the mode it was told at load: ${e.javaClass.simpleName}") // log-safe: class name only
        }
    }

    /** Whether the page's turn reports travel over the message port (false only in the `CANARI_TURN_LEGACY` measurement build). */
    private var turnOverPort = true

    /** The draw hold across a turn ([TurnFrameGate]); UI thread only. */
    private val turnFrameGate = TurnFrameGate()

    /** The display's rotation at the WebView's last layout, so [isTurn] sees a rotation change. */
    private var lastLayoutRotation = -1

    /**
     * A TURN SHOWS NO STALE FRAME (owner, Mi 9T, 2026-11-15: "Garder l'ancienne image jusqu'a la
     * nouvelle"; screen-orientation.md). When the display rotated AND the WebView's box flipped shape
     * ([isTurn]) the window's draw is held (a pre-draw listener answering false); the page reports its
     * size ([turnSizeScript], through `window.canariTurn`), and once it IS the box ([pageMatchesBox])
     * `postVisualStateCallback` is posted, so the frame it waits for is laid out at the new size. The
     * window manager waits for the window's first draw in the new rotation, so the screen keeps the
     * old picture until then and turns straight onto the laid-out page. Every event that proves no
     * answer can come ([TurnAbandon]: a new document, the WebView detached, the activity paused or
     * stopped, the renderer unresponsive) releases at ERROR. No clock anywhere.
     */
    private fun holdDrawAcrossTurns(webView: WebView, portUp: Boolean) {
        val overPort = !BuildConfig.TURN_LEGACY
        val documentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        if (overPort && (!portUp || !documentStart)) {
            // No port (feature missing, shim asset unreadable), no size report: a held draw could never be released, so it is never held.
            Log.e("MainActivity", "turn: the message port is not up (up=$portUp, documentStart=$documentStart), a turn is NOT held (the old frame may show)") // log-safe: two booleans
            return
        }
        Log.i("MainActivity", "turn: size reports travel over ${if (overPort) "the message port" else "the legacy JavaScript interface (measurement build)"}") // log-safe: one of two fixed texts
        turnOverPort = overPort
        if (!overPort) webView.addJavascriptInterface(TurnBridge(), "canariTurn")
        if (documentStart) {
            WebViewCompat.addDocumentStartJavaScript(webView, turnNewDocumentScript(overPort), setOf("*"))
        }
        val unresponsive = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_VIEW_RENDERER_CLIENT_BASIC_USAGE)
        if (unresponsive) {
            WebViewCompat.setWebViewRenderProcessClient(webView, object : WebViewRenderProcessClient() {
                override fun onRenderProcessUnresponsive(view: WebView, renderer: WebViewRenderProcess?) =
                    abandonTurn(TurnAbandon.UNRESPONSIVE)

                override fun onRenderProcessResponsive(view: WebView, renderer: WebViewRenderProcess?) = Unit
            })
        }
        if (!turnCapabilitiesLogged) {
            turnCapabilitiesLogged = true
            Log.i("MainActivity", "turn: this WebView reports new documents=$documentStart, an unresponsive renderer=$unresponsive (otherwise a held turn ends at the next pause)")  // log-safe: two capability booleans
        }
        webView.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
            override fun onViewAttachedToWindow(v: View) = Unit
            override fun onViewDetachedFromWindow(v: View) = abandonTurn(TurnAbandon.DETACHED)
        })
        webView.viewTreeObserver.addOnPreDrawListener { !turnFrameGate.holding }
        lastLayoutRotation = webView.display?.rotation ?: -1
        webView.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
            val width = right - left
            val height = bottom - top
            val rotation = webView.display?.rotation ?: -1
            val turned = isTurn(lastLayoutRotation, rotation, oldRight - oldLeft, oldBottom - oldTop, width, height)
            if (isUnrotatedFlip(lastLayoutRotation, rotation, oldRight - oldLeft, oldBottom - oldTop, width, height)) {
                // A split screen, a freeform window or a fold - or a turn whose rotation was read stale
                // (the display's cached rotation lagging the layout), shown unheld. This line tells them apart.
                Log.w("MainActivity", "turn: the WebView flipped to ${width}x$height with the display rotation still $rotation - NOT held; a stale frame may show if this was a turn")  // log-safe: a box and a rotation
            }
            lastLayoutRotation = rotation
            if (turned && turnOverPort && !turnPortReaches(webView.url, pageBridgeOrigins)) {
                // The page on screen is not on an origin the port serves: its size report would go nowhere.
                Log.e("MainActivity", "turn: the page on screen is outside the port's origins, this turn is NOT held (the old frame may show)") // log-safe: fixed text
            } else if (turned) {
                val turn = turnFrameGate.hold(width, height, System.nanoTime())
                Log.i("MainActivity", "turn ${turn.number} laid out at ${width}x$height (rotation $rotation): draw held until the page has a frame at that size")  // log-safe: a turn counter, a box and a rotation
                webView.evaluateJavascript(turnSizeScript(turn.number, turnOverPort), null)
            } else if (turnFrameGate.rebox(width, height)) {
                val turn = turnFrameGate.held ?: return@addOnLayoutChangeListener
                Log.i("MainActivity", "turn ${turn.number}: the box moved to ${width}x$height while held - waiting for the page at that size")  // log-safe: a turn counter and a box
                webView.evaluateJavascript(turnSizeScript(turn.number, turnOverPort), null)
            }
        }
    }

    private fun msSince(turn: TurnFrameGate.Turn): Long = (System.nanoTime() - turn.startedAtNanos) / 1_000_000

    /** Ends a held turn on an event proving no answer can come: at ERROR, since the old frame may show. */
    private fun abandonTurn(why: TurnAbandon) {
        val turn = turnFrameGate.abandon() ?: return
        Log.e("MainActivity", "turn ${turn.number}: released WITHOUT its frame after ${msSince(turn)} ms - ${why.reason}")  // log-safe: a turn counter, a duration and a fixed reason
        liveWebView?.let {
            it.evaluateJavascript(TURN_SIZE_STOP_SCRIPT, null)
            it.invalidate()
        }
    }

    /**
     * LEGACY, compiled in only by `CANARI_TURN_LEGACY=1` (the measurement build the port is compared against,
     * deleted with its backlog entry): `window.canariTurn`, the page's size for a held turn ([turnSizeScript]) and its new documents.
     * Typed parameters: the bridge coerces whatever the page passes to numbers before this code runs
     * (a non-finite one never matches a box), so a page can neither put text into a log nor log per call.
     */
    private inner class TurnBridge {
        @JavascriptInterface
        fun size(turn: Long, cssWidth: Double, cssHeight: Double, devicePixelRatio: Double) {
            runOnUiThread { pageReportedSize(turn, cssWidth, cssHeight, devicePixelRatio) }
        }

        @JavascriptInterface
        fun newDocument() {
            runOnUiThread { abandonTurn(TurnAbandon.NEW_DOCUMENT) }
        }
    }

    private fun pageReportedSize(number: Long, cssWidth: Double, cssHeight: Double, devicePixelRatio: Double) {
        val turn = turnFrameGate.held ?: return
        val proof = turnFrameGate.pageSize(number, cssWidth, cssHeight, devicePixelRatio) ?: return
        val webView = liveWebView ?: run {
            abandonTurn(TurnAbandon.DETACHED)
            return
        }
        Log.i("MainActivity", "turn ${turn.number}: the page is at the new size after ${msSince(turn)} ms - waiting for its frame")  // log-safe: a turn counter and a duration
        webView.postVisualStateCallback(proof, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                val released = turnFrameGate.frameReady(requestId)
                if (released != null) {
                    Log.i("MainActivity", "turn ${released.number}: the page's frame at the new size is ready after ${msSince(released)} ms - draw released")  // log-safe: a turn counter and a duration
                    webView.evaluateJavascript(TURN_SIZE_STOP_SCRIPT, null)
                    webView.invalidate()
                } else {
                    Log.d("MainActivity", "turn ${turn.number}: its frame proof came after ${msSince(turn)} ms, superseded - nothing released")  // log-safe: a turn counter and a duration
                }
            }
        })
    }

    /**
     * `window.canariIme`: the page's keyboard viewport tells the shell it is READY to be told the
     * keyboard from scratch - a NEW DOCUMENT is up (`initKeyboardViewport` registering
     * `canariImeTarget`), or the page has just refused an animated announcement (`takeImeTarget`). An
     * announcement made to the previous document, made before this one could take it, or refused, is
     * lost, so the keyboard's current inset is announced again, without an animation - the form the
     * page always takes, which is why a refusal asks at most once. Wry's generated client offers no page-start
     * hook, and a gone renderer takes this process with it (wry's client does not override
     * `onRenderProcessGone`), so this is where the page's lifecycle is seen.
     */
    private inner class ImeBridge {
        @JavascriptInterface
        fun pageReady() {
            runOnUiThread {
                val content = findViewById<View>(android.R.id.content) ?: return@runOnUiThread
                val ime = ViewCompat.getRootWindowInsets(content)?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
                imeAnnouncements.forgetPage()
                // A reloaded document holds no status bar request (its holder count starts at 0), so a
                // bar the previous document hid would stay hidden: show it here, once per document.
                // The viewer hides it again from its own effect if it is turned.
                WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.statusBars())
                Log.d("MainActivity", "status bar shown for a new page")
                announceIme(ime, null, "the page said it is ready")
                // A new document has none of the inline variables the previous one held.
                val bars = ViewCompat.getRootWindowInsets(content)?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                if (bars == null) {
                    Log.w("MainActivity", "safe area: no root insets at the page's ready signal - published on the first insets pass")
                } else {
                    publishSafeArea(SafeAreaPx(top = bars.top, bottom = bars.bottom, left = bars.left, right = bars.right), "the page said it is ready", forget = true)
                }
            }
        }
    }

    /**
     * `canariUpload.part(...)`: answered once the part is on disk (or refused), from the worker's writing
     * thread, so the page seals the next one only then and never holds the file in base64.
     */
    private fun answerAwayPart(uploadId: String, index: Int, url: String, ticket: String, base64: String, id: Int, nonce: Int) {
        AwayUploadWorker.part(applicationContext, uploadId, index, url, ticket, base64) { kept ->
            runOnUiThread { runOnPage(answerScript(id, nonce, kept), "canariUpload.part request $id") }
        }
    }

    /**
     * `window.canariDeepLink.claim(url)` (a Promise on the page, `deepLinkClaims.ts`): the process-scoped
     * claim on a launch link. Answers true the first time this process sees [url]. The claim is an
     * in-memory compare, so it runs right here on the UI thread, in the ORDER the page posted its
     * claims (a port keeps message order, which a claim-before-acting caller relies on). The URL is
     * compared and never logged (a sign-in callback carries a one-time code).
     */
    private fun answerDeepLinkClaim(url: String, id: Int, nonce: Int) {
        val first = launchUrlClaim.unseen(url)
        if (first) {
            Log.d("MainActivity", "deep-link claim: first sight, offered to the page (consumed when it acknowledges)")
        } else {
            Log.d("MainActivity", "deep-link claim: already acted on in this process, refused")
        }
        runOnPage(answerScript(id, nonce, first), "canariDeepLink.claim request $id")
    }

    /**
     * `canariDeepLink.acknowledge(url)`: the page HOLDS the "first sight" answer and acts on [url], so it
     * is consumed now. Consuming at the answer instead would lose the link for good when the answer was
     * dropped (no live WebView, a reload between the post and the answer): the old synchronous return
     * could not be dropped, so this restores that guarantee. A reload between the answer and this
     * message can replay the link once, which the page-local claim bounds; a lost link cannot be undone.
     */
    private fun acknowledgeDeepLink(url: String) {
        launchUrlClaim.commit(url)
        Log.d("MainActivity", "deep-link claim: acknowledged by the page, now a repeat for this process")
    }

    /**
     * `window.canariBack`: the page's overlay depth for the Back (see `overlayDepth`). Registered like the
     * other bridges, on the app's own WebView, which loads only the app's own origin.
     */
    private inner class BackBridge {
        /** The page's count of overlays a Back can close, pushed whenever it changes. */
        fun setOverlayDepth(depth: Int) {
            overlayDepth.set(depth.coerceAtLeast(0))
        }
    }

    /** `R.bool.canari_lock_portrait`: true on a phone, false on a tablet (`values-sw600dp`). */
    private fun lockPortrait(): Boolean = resources.getBoolean(R.bool.canari_lock_portrait)

    /** The mode last applied, so a repeated request changes nothing and logs nothing. */
    private var orientationMode = OrientationMode.PORTRAIT

    /** The configuration's orientation last seen, so `onConfigurationChanged` logs a turn once. */
    private var lastOrientation = Configuration.ORIENTATION_UNDEFINED

    /**
     * NOTHING OF THE REFERENTS' SPACE IN THE APP SWITCHER, NOR IN A SCREENSHOT: while a screen holds it
     * (`privacyScreen.ts`), the window is `FLAG_SECURE`. Every page boot releases it, so a reload never
     * leaves it on.
     */
    private inner class PrivacyScreenBridge {
        @JavascriptInterface
        fun set(hold: Boolean) {
            runOnUiThread {
                if (hold) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                // No line: one saying the space was opened would date its opening (privacyScreen.ts).
            }
        }
    }

    /**
     * `window.canariOrientation`: which way the app may turn (`screenOrientation.svelte.ts`). The page
     * sends `portrait` at every boot (a reload must not inherit a screen's landscape) and whatever the
     * mounted video or camera screen asks; anything else is logged and ignored. One line per change.
     * Design: docs/wiki/frontend/screen-orientation.md.
     */
    private inner class OrientationBridge {
        fun set(mode: String) {
            val parsed = OrientationMode.parse(mode)
            if (parsed == null) {
                Log.w("MainActivity", "orientation: unknown mode '$mode' ignored")
                return
            }
            runOnUiThread { applyOrientation(parsed) }
        }
    }

    private fun applyOrientation(mode: OrientationMode) {
        if (mode == orientationMode) return
        val value = requestedOrientationFor(mode, lockPortrait())
        Log.i(
            "MainActivity",
            "orientation ${orientationMode.wire} -> ${mode.wire} (requestedOrientation=$value)"
        )
        orientationMode = mode
        requestedOrientation = value
    }

    /**
     * A TURN OF THE SCREEN IS A CONFIGURATION CHANGE THIS ACTIVITY HANDLES IN PLACE: `orientation`,
     * `screenSize`, `smallestScreenSize` and `screenLayout` are all in the manifest's
     * `configChanges`, so the WebView, the MLS state and an in-flight send survive it. This line is
     * the proof on a phone: a rotation logs it and never a second `onCreate`.
     */
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (newConfig.orientation != lastOrientation) {
            lastOrientation = newConfig.orientation
            val name = if (newConfig.orientation == Configuration.ORIENTATION_LANDSCAPE) "landscape" else "portrait"
            Log.i("MainActivity", "configuration changed in place: $name (activity not recreated)")
        }
    }

    /**
     * Whether the page's camera is live and in front (`cameraHardware.svelte.ts`): the volume keys are
     * its shutter and the sensor reports the phone's angle. Set by [CameraBridge], cleared by it and by
     * `onPause` - never by a timer. Read on the UI thread by `dispatchKeyEvent`.
     */
    @Volatile private var cameraArmed = false

    /**
     * The volume keys whose `down` the camera took and whose `up` has not come: their repeats and
     * their `up` stay the camera's even after a disarm ([cameraKeyAction]). UI thread only.
     */
    private val cameraKeysHeld = mutableSetOf<Int>()

    /** The angle last sent to the page, null until the first reading of this arming. */
    private var cameraAngleSent: Int? = null

    /**
     * The phone's angle while the camera is armed: `OrientationEventListener` reads the accelerometer
     * whatever the rotation lock says, as a camera must (the screen itself stays portrait). Created on
     * the first arming, enabled only while armed.
     */
    private var cameraAngleListener: OrientationEventListener? = null

    /**
     * `window.canariCamera`: `on` while the page's camera preview is live and in front, `off` at its
     * teardown and at every page load (screen-orientation.md, "The camera keeps its layout"). Anything
     * else is logged and ignored.
     */
    private inner class CameraBridge {
        @JavascriptInterface
        fun set(state: String) {
            val on = when (state) {
                "on" -> true
                "off" -> false
                else -> {
                    Log.w("MainActivity", "canariCamera: unknown state '$state' ignored")
                    return
                }
            }
            runOnUiThread { applyCameraArmed(on, "the page") }
        }
    }

    /** Arms or disarms the volume shutter and the angle sensor together; one line per change. */
    private fun applyCameraArmed(on: Boolean, why: String) {
        if (on == cameraArmed) return
        cameraArmed = on
        Log.i("MainActivity", "camera ${if (on) "armed" else "disarmed"} by $why: volume keys ${if (on) "are the shutter" else "back to the system"}")
        if (on) {
            cameraAngleSent = null
            val listener = cameraAngleListener ?: object : OrientationEventListener(this) {
                override fun onOrientationChanged(orientation: Int) {
                    if (!cameraArmed || !angleWorthSending(cameraAngleSent, orientation)) return
                    cameraAngleSent = orientation
                    pushCameraEvent("canari:device-angle", "{degrees:$orientation}")
                }
            }.also { cameraAngleListener = it }
            if (listener.canDetectOrientation()) {
                listener.enable()
            } else {
                Log.w("MainActivity", "camera armed with no orientation sensor: the glyphs stay upright")
            }
        } else {
            cameraAngleListener?.disable()
        }
    }

    /** One camera event to the page (`cameraHardware.svelte.ts`); `detail` is a JS object literal of numbers or quoted words. */
    private fun pushCameraEvent(name: String, detail: String) {
        val webView = liveWebView ?: run {
            Log.w("MainActivity", "$name with no WebView - dropped")
            return
        }
        try {
            webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('$name',{detail:$detail}));", null)
        } catch (e: Exception) {
            Log.w("MainActivity", "$name not delivered to the page: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
    }

    /**
     * A VOLUME KEY IS THE CAMERA'S SHUTTER WHILE IT IS ARMED, and the system volume does not move:
     * the activity sees every key before the WebView and the system, so the press and the release are
     * consumed here and sent to the page; a held key's repeats are swallowed. Everywhere else, and for
     * every other key, the platform's own path runs.
     */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val held = event.keyCode in cameraKeysHeld
        val action = cameraKeyAction(cameraArmed, held, event.keyCode, event.action, event.repeatCount)
        if (event.action == KeyEvent.ACTION_UP) cameraKeysHeld.remove(event.keyCode)
        when (action) {
            CameraKeyAction.PASS -> return super.dispatchKeyEvent(event)
            CameraKeyAction.SWALLOW -> {
                if (!cameraArmed && event.action == KeyEvent.ACTION_UP) {
                    Log.d("MainActivity", "volume key ${event.keyCode} up after a disarm: swallowed, the page cancelled the hold")
                }
                return true
            }
            CameraKeyAction.PRESS -> {
                cameraKeysHeld.add(event.keyCode)
                Log.d("MainActivity", "volume key ${event.keyCode} down: the camera's shutter press")
                pushCameraEvent("canari:camera-key", "{phase:'down'}")
            }
            CameraKeyAction.RELEASE -> {
                Log.d("MainActivity", "volume key ${event.keyCode} up: the camera's shutter release")
                pushCameraEvent("canari:camera-key", "{phase:'up'}")
            }
        }
        return true
    }

    /**
     * `window.canariDeviceLock`: whether the phone is UNLOCKED and this activity RESUMED right now -
     * the fact the call-only unlock needs before it opens a session over a ringing call (owner
     * decision of 2026-12-05, "téléphone déverrouillé"; `frontend/src/lib/mobile/deviceLock.ts`).
     * Read at the moment of the question: `KeyguardManager.isDeviceLocked` (false once the phone's
     * own PIN, pattern or biometric was passed, or when the phone has no lock) and [isInForeground] (read by [answerDeviceLock]
     * (set in onResume, cleared in onPause - the activity on screen). A read that throws answers
     * locked, logged: the call then waits for the app lock, as before.
     */
    private fun deviceUnlocked(): Boolean = try {
        val locked = (getSystemService(KEYGUARD_SERVICE) as android.app.KeyguardManager).isDeviceLocked
        Log.d("MainActivity", "canariDeviceLock: locked=$locked") // log-safe: one boolean of the keyguard, no content
        !locked
    } catch (e: Exception) {
        Log.e("MainActivity", "canariDeviceLock: reading the keyguard failed - answered locked", e) // log-safe: message of a system or native call (Exception); this try parses and names no user input
        false
    }

    /**
     * Answers `canariDeviceLock.unlockedAndActive()` (a Promise on the page): the keyguard binder call runs
     * off the UI thread like [answerDndRegrantOwed], and [isInForeground] is read AGAIN on the UI thread
     * that delivers the answer and ANDed with it, so a pause during the binder read answers false (the
     * page never hears "active" for a window that was already gone). A failed read answers false (locked),
     * so the Promise never hangs.
     */
    private fun answerDeviceLock(id: Int, nonce: Int) {
        Log.d("MainActivity", "canariDeviceLock: asked, reading the keyguard off the UI thread")
        bridgeIo.execute {
            val unlocked = deviceUnlocked()
            runOnUiThread {
                val ok = unlocked && isInForeground
                Log.d("MainActivity", "canariDeviceLock: unlocked=$unlocked resumed=$isInForeground -> $ok") // log-safe: three booleans
                runOnPage(answerScript(id, nonce, ok), "canariDeviceLock request $id")
            }
        }
    }

    /**
     * `window.canariProcessExit.take()` (a Promise on the page, `appLog.ts`): the verdict on how the
     * PREVIOUS process died (`CanariApplication.takePreviousProcessExitVerdict`, a PEEK: it is consumed only
     * when the page calls `acknowledge` after reporting, so a page hidden first leaves it to the next), so
     * the page's "ended while on screen" line accuses only a death in front. Empty when there is none.
     * The exit-info read is a system call, so it runs off the UI thread like [answerDeviceLock]; a read
     * that throws is logged and answered empty (no verdict, the page keeps accusing, as it did without
     * one), so the Promise never hangs.
     */
    private fun answerProcessExit(id: Int, nonce: Int) {
        Log.d("MainActivity", "canariProcessExit: asked, reading the previous exit off the UI thread")
        val answerEmpty = { why: String ->
            Log.e("MainActivity", "canariProcessExit: $why, answered empty") // log-safe: a fixed reason
            runOnPage(answerScript(id, nonce, ""), "canariProcessExit.take request $id")
        }
        try {
            bridgeIo.execute {
                val verdict = try {
                    (application as? CanariApplication)?.takePreviousProcessExitVerdict() ?: ""
                } catch (e: Exception) {
                    Log.e("MainActivity", "canariProcessExit: the read failed, answered empty: ${e.javaClass.simpleName}") // log-safe: class name only
                    ""
                }
                runOnUiThread { runOnPage(answerScript(id, nonce, verdict), "canariProcessExit.take request $id") }
            }
        } catch (e: java.util.concurrent.RejectedExecutionException) {
            // The executor refused the work: the Promise must still settle, or the previous session's end is never reported.
            answerEmpty("the read could not be scheduled")
        }
    }

    /**
     * WHAT LETS THE APP'S OPENING SETTLE A HELD ENVELOPE WAKE (backlog "push payloads", WP-W4).
     *
     * A resume alone proves nothing: the app may have opened offline, or stopped at the PIN gate, and
     * a held wake it settled would be a notice lost for good. The proof is the page's own: its push
     * registration, which sweeps the server's envelopes, was ANSWERED in this foreground session.
     * [begin] is asked before the registration is sent and returns this session's number; [proven] is
     * called only when the server answered, and settles the held visible envelopes only when
     * [HeldFrames.sessionProven] holds (the same session, in front, the phone unlocked). Every answer
     * is logged; a false one leaves the wake held for its replay.
     */
    private inner class WakeSessionBridge {
        /**
         * The hold sequence at the FIRST `begin()` of a session ([HeldFrameWorker.holdSeq]): only wakes
         * held at or before it can be settled by that session's proof (a wake held later is content the
         * registration could not have swept). The first, so a later registration of the same session
         * never widens it. One entry per session, the latest kept.
         */
        private val begunHold = java.util.concurrent.atomic.AtomicReference<Pair<Long, Long>?>(null)

        /**
         * `canariWakes.begin()` (a Promise on the page): the session number is read HERE, on the UI thread
         * that received the message, and the page awaits the answer before it sends its registration, so
         * the begin always precedes the registration. The hold sequence is a SharedPreferences read, so it
         * runs off the UI thread. A read that fails answers [WAKE_SESSION_NONE]: the page then sends no
         * proof and the wake stays held for its replay (never a hang).
         */
        fun begin(id: Int, nonce: Int) {
            val sessionCount = foregroundSession.get()
            Log.d("MainActivity", "canariWakes.begin: asked, session=$sessionCount, reading the hold sequence off the UI thread") // log-safe: a session counter, no content
            val appContext = applicationContext
            val answerNone = { why: String ->
                Log.e("MainActivity", "canariWakes.begin: $why, answered none - the held wakes stay held") // log-safe: a fixed reason
                runOnPage(answerScript(id, nonce, WAKE_SESSION_NONE), "canariWakes.begin request $id")
            }
            try {
                bridgeIo.execute {
                    val seqCount = try {
                        HeldFrameWorker.holdSeq(appContext)
                    } catch (e: Exception) {
                        Log.e("MainActivity", "canariWakes.begin: the hold sequence could not be read: ${e.javaClass.simpleName}") // log-safe: class name only
                        null
                    }
                    if (seqCount == null) {
                        runOnUiThread { answerNone("the hold sequence is unreadable") }
                        return@execute
                    }
                    begunHold.updateAndGet { it?.takeIf { (session, _) -> session == sessionCount } ?: (sessionCount to seqCount) }
                    Log.d("MainActivity", "canariWakes.begin: session=$sessionCount holdSeq=$seqCount") // log-safe: two counters
                    runOnUiThread { runOnPage(answerScript(id, nonce, sessionCount), "canariWakes.begin request $id") }
                }
            } catch (e: java.util.concurrent.RejectedExecutionException) {
                answerNone("the read could not be scheduled")
            }
        }

        /**
         * `canariWakes.proven(begun)` (a Promise<boolean> on the page): the keyguard binder call runs off
         * the UI thread like [answerDeviceLock], and the session, [isInForeground] and the verdict are read
         * on the UI thread that delivers the answer, so a pause during the read answers false. A failure
         * answers false (the wakes stay held), so the Promise never hangs.
         */
        fun proven(begun: Long, id: Int, nonce: Int) {
            Log.d("MainActivity", "canariWakes.proven: asked for session $begun, reading the keyguard off the UI thread") // log-safe: a session counter, no content
            val appContext = applicationContext
            val answerFalse = { why: String ->
                Log.e("MainActivity", "canariWakes.proven: $why - the held wakes stay held") // log-safe: a fixed reason
                runOnPage(answerScript(id, nonce, false), "canariWakes.proven request $id")
            }
            try {
                bridgeIo.execute {
                    val unlocked = deviceUnlocked()
                    runOnUiThread {
                        try {
                            val ok = HeldFrames.sessionProven(begun, foregroundSession.get(), isInForeground, unlocked)
                            val beforeSeq = begunHold.get()?.takeIf { (session, _) -> session == begun }?.second
                            Log.d("MainActivity", "canariWakes.proven: begun=$begun current=${foregroundSession.get()} foreground=$isInForeground unlocked=$unlocked beforeSeq=$beforeSeq -> $ok") // log-safe: counters and booleans
                            if (ok && beforeSeq == null) {
                                Log.e("MainActivity", "canariWakes.proven: no begin() recorded for this session - the held wakes stay held")
                            }
                            if (ok && beforeSeq != null) {
                                bridgeIo.execute {
                                    try {
                                        HeldFrameWorker.sessionProven(appContext, beforeSeq)
                                    } catch (e: Exception) {
                                        Log.e("MainActivity", "canariWakes.proven: the held envelope wakes were not settled: ${e.javaClass.simpleName}") // log-safe: class name only
                                    }
                                }
                            }
                            runOnPage(answerScript(id, nonce, ok), "canariWakes.proven request $id")
                        } catch (e: Exception) {
                            answerFalse("the proof could not be read: ${e.javaClass.simpleName}") // log-safe: class name only
                        }
                    }
                }
            } catch (e: java.util.concurrent.RejectedExecutionException) {
                answerFalse("the read could not be scheduled")
            }
        }
    }

    /** The one [WakeSessionBridge]: its `begunHold` must survive between `begin` and `proven`. */
    private val wakeSessionBridge by lazy { WakeSessionBridge() }

    /**
     * THE STATUS AND NAVIGATION BAR ICONS FOLLOW THE PAGE'S THEME, AND THE PAGE IS THE ONLY THING
     * THAT KNOWS IT.
     *
     * `enableEdgeToEdge()` picks light or dark icons ONCE, from the OS `uiMode` at the moment it is
     * called. This activity declares `uiMode` in `configChanges`, so a live OS switch never
     * recreates it and never calls it again: MEASURED on a Mi 9T, Android 16, 2026-10-01, a cold
     * start in either theme is right (`mLastAppearance=LIGHT_STATUS_BARS`), but dark -> light while
     * the app is open left WHITE icons on the white page (`AppearanceRegion{ ...}`, no light flag).
     * The in-app preference (Light while the OS is Dark, and the reverse) was wrong from the first
     * frame for the same reason - the OS is not what paints under the bar, the page is.
     *
     * So `themeStore` hands the resolved theme here, the Android twin of the iOS `canariTheme`
     * message handler, on every apply (start, preference change, live OS change).
     */
    private inner class ThemeBridge {
        fun set(theme: String) {
            val light = theme == "light"
            runOnUiThread {
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                controller.isAppearanceLightStatusBars = light
                controller.isAppearanceLightNavigationBars = light
                Log.d("MainActivity", "theme=$theme -> light bar icons=$light")
            }
        }

        /**
         * THE STATUS BAR, HIDDEN OR SHOWN (2026-12-14): the CanaReels viewer draws edge to edge when
         * the phone is turned. A swipe from the top edge shows the bar again, transiently.
         */
        fun setStatusBarHidden(hidden: Boolean) {
            runOnUiThread {
                val controller = WindowCompat.getInsetsController(window, window.decorView)
                if (hidden) {
                    controller.systemBarsBehavior =
                        androidx.core.view.WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    controller.hide(WindowInsetsCompat.Type.statusBars())
                    Log.d("MainActivity", "status bar hidden")
                } else {
                    controller.show(WindowInsetsCompat.Type.statusBars())
                    Log.d("MainActivity", "status bar shown")
                }
            }
        }

        /**
         * THE PAGE'S GROUND, PAINTED UNDER THE WEBVIEW (2026-11-13, keyboard-and-send-motion.md).
         * The WebView is transparent, so the band the keyboard padding opens below it - visible
         * while the keyboard is still sliding over it - showed the launch background, a dark navy
         * strip under a light page (owner's recording). The page sends the opaque colour painted at
         * its bottom edge (`nativeGround.ts`) - a conversation's grey, a full-bleed screen's black,
         * the tab bar's surface - on a keyboard rise AND on every other change of that surface (a
         * settled route, a theme apply, the tab bar mounted or unmounted), only when it changed:
         * posted once per rise, a conversation's grey outlived the conversation and showed under the
         * feed's white bar wherever the WebView leaves the bottom inset uncovered (2026-11-26).
         * Anything but `#rrggbb` is logged and ignored. Since 2026-11-14 the content is no longer
         * padded, so no band opens under the page; the ground is kept for whatever strip the page
         * itself leaves transparent.
         */
        fun setGround(color: String) {
            val parsed = if (GROUND_COLOUR.matches(color.trim())) Color.parseColor(color.trim()) else null
            if (parsed == null) {
                Log.w("MainActivity", "ground colour '$color' is not #rrggbb - ignored")
                return
            }
            runOnUiThread {
                findViewById<View>(android.R.id.content)?.setBackgroundColor(parsed)
                Log.d("MainActivity", "ground=$color under the WebView")
            }
        }
    }

    /**
     * The vertical span in WebView px the page asked to exclude, per edge: the message list on the
     * RIGHT while a conversation is open, the posts feed on the LEFT while it is shown. An absent
     * edge has no band and keeps the system Back gesture.
     */
    private val bandSpans = mutableMapOf<Edge, Pair<Int, Int>>()

    /** What was last handed to the system, so an unchanged layout pass neither re-sets nor logs. */
    private var appliedBands: List<ExclusionBand> = emptyList()

    /**
     * THE PAGE SAYS WHICH SURFACE IS ON SCREEN AND WHERE IT IS; NOTHING NATIVE KNOWS EITHER.
     *
     * Each band exists for one swipe the system Back gesture was eating (see `edgeExclusion`): the
     * RIGHT one for a reply swipe on an own bubble (Mi 9T, 2026-10-14), declared ONLY while the
     * message list is mounted; the LEFT one for the feed's swipe to the camera (Mi 9T, 2026-10-21),
     * declared ONLY while the posts feed is shown. Everywhere else both edges keep their back swipe.
     * Called from a JavaScript thread.
     */
    private inner class GestureBridge {
        fun setRightBand(topPx: Int, bottomPx: Int) = setBand(Edge.RIGHT, Pair(topPx, bottomPx))

        fun clearRightBand() = setBand(Edge.RIGHT, null)

        fun setLeftBand(topPx: Int, bottomPx: Int) = setBand(Edge.LEFT, Pair(topPx, bottomPx))

        fun clearLeftBand() = setBand(Edge.LEFT, null)

        private fun setBand(edge: Edge, span: Pair<Int, Int>?) {
            runOnUiThread {
                if (span == null) bandSpans.remove(edge) else bandSpans[edge] = span
                applyEdgeExclusions()
            }
        }
    }

    /**
     * Declares (or clears) both edges' exclusions on the WebView. Runs when the page reports and on
     * every layout change of the WebView (rotation, keyboard resize), skipping an unchanged result -
     * never per frame. `setSystemGestureExclusionRects` is API 29+ (below, the call is skipped
     * and the log says so), and the gesture inset reads 0 on 3-button navigation, where there is nothing to
     * exclude. The whole list is replaced each time (`bandsFor` composes both edges), so it never
     * accumulates past Android's cap of 200 dp per edge, and one edge's report never erases the other.
     */
    private fun applyEdgeExclusions() {
        val webView = liveWebView ?: return
        val insets = ViewCompat.getRootWindowInsets(webView)?.getInsets(WindowInsetsCompat.Type.systemGestures())
        val bands = bandsFor(
            bandSpans, insets?.left ?: 0, insets?.right ?: 0,
            webView.width, webView.height, resources.displayMetrics.density
        )
        if (bands == appliedBands) return
        appliedBands = bands
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            // No exclusion API below Android 10, and no gesture navigation to exclude from either.
            Log.d("MainActivity", "gesture exclusion: spans=$bandSpans -> $bands, API < 29: not applied")
            return
        }
        Log.d("MainActivity", "gesture exclusion: spans=$bandSpans -> $bands")
        ViewCompat.setSystemGestureExclusionRects(webView, bands.map { Rect(it.left, it.top, it.right, it.bottom) })
    }

    /**
     * Tells the page whether this activity is on screen, because NOTHING ELSE DOES.
     *
     * `document.visibilityState` is the obvious answer and it is WRONG here. Measured on device
     * 2026-09-05, a Mi 9T on Android 16: a backgrounded app reports
     * `{visibilityState: "visible", hidden: false, hasFocus: true}` - byte for byte what it reports
     * in the foreground - while its JS keeps running (a 1.5 s timer fired in 1507 ms). `WryActivity`
     * already calls `mWebView.onPause()` on the way out, so this is not a missing lifecycle call:
     * `WebView.onPause()` simply does not drive the Page Visibility API.
     *
     * What that cost: a backgrounded phone was never told about a message it had already received.
     * The app keeps its WebSocket, gets the message and ACKs it, so the server sends no push and the
     * FCM handler never runs; the web layer would have raised the notification itself, but every
     * check it could make said the user was looking at the app. **`isInForeground` is the one honest
     * statement of that fact in the process** - `showNotification` already suppresses itself on it -
     * and this hands the same statement to the layer that needs it.
     *
     * A GLOBAL AND AN EVENT, because they answer different questions. A listener that mounts after a
     * transition would miss the event and know nothing, so `window.__canariForeground` always holds
     * the current value for whoever asks later; the event is for whoever wants to react at the
     * moment it changes. Both, or a page loaded while backgrounded starts life believing it is on
     * screen.
     *
     * Best-effort by construction: `evaluateJavascript` needs the UI thread and a live WebView, and
     * both lifecycle callbacks below are on it. If the WebView is not up yet, `onWebViewCreate`
     * pushes the current value the moment it is.
     */
    private fun pushForeground(foreground: Boolean, opening: String? = null) {
        val webView = liveWebView ?: return
        // `opening`: the link THIS resume opens (a tapped notification), so the page knows it in the
        // same dispatch as the edge and does not read the conversation left on screen
        // (`resumeOpening.svelte.ts`). JSON-quoted: it is page data, never code.
        val openingJs = if (opening != null) org.json.JSONObject.quote(opening) else "null"
        val js = "window.__canariForeground=$foreground;" +
            "window.dispatchEvent(new CustomEvent('canari:foreground',{detail:{foreground:$foreground,opening:$openingJs}}));"
        try {
            webView.evaluateJavascript(js, null)
        } catch (e: Exception) {
            // A page that cannot be told is a page that keeps its last value, which is the safe one:
            // it believes it is in the foreground and stays quiet. Logged because a silent failure
            // here reads exactly like the defect this exists to fix.
            Log.w("MainActivity", "pushForeground($foreground) failed: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
    }

    /**
     * A BACK PRESS AT THE ROOT SENDS THE APP TO THE BACKGROUND, IT NEVER FINISHES IT (owner, 2026-11-14;
     * the call case below predates it and is kept, so a call is never torn down by a Back).
     *
     * Wry's callback calls this once the WebView has no history left. Left to the platform, it
     * finishes the activity (measured on the Mi 9T: tao then exits the process), which destroys the
     * WebView and any call with it (see `onDestroy`). With
     * a call in the foreground service, Back means "leave the screen", as on every phone app.
     */
    // Not calling super is the whole point (see above): super would finish the activity and the process.
    @android.annotation.SuppressLint("MissingSuperCall")
    @Deprecated("Called by WryActivity's back callback; the dispatcher has no other hook for the root case")
    override fun onBackPressed() {
        // A BACK THE PAGE CAN TAKE IS TAKEN BY THE PAGE. Wry calls this only after `canGoBack()` said
        // no, and Chromium says no for an entry the page pushed with no user activation behind it -
        // the discard question after a first Back on a take (Mi 9T, 2026-11-02): the second Back
        // finished the app with a take pending. The page publishes how many overlays a Back can still
        // close (`BackBridge`, `historyOverlayStack.ts`), so this reads a fact instead of asking a
        // question: above zero the depth falls HERE and the page steps its own history; zero leaves.
        val web = liveWebView
        if (web != null && takeOverlayBack()) {
            Log.i("MainActivity", "Back handed to the page: an overlay is open")
            web.evaluateJavascript("window.__canariBackFromNative&&window.__canariBackFromNative()", null)
            return
        }
        // A SCREEN REACHED FROM THE MENU WITH NO HISTORY BELOW IT IS NOT A ROOT (Galaxy A32 report,
        // 2026-12-24: Back in the Agenda left the app). The page answers whether the screen is one of the
        // Menu's and, if so, replaces itself with the Menu (`menuBack.ts`); the callback runs on the main
        // thread, so a page that says no (a tab root) leaves exactly as below, no clock involved.
        // ACCEPTED: if the renderer is hung and the callback never fires, this Back does nothing. The
        // system ends a dead renderer (onRenderProcessGone usually kills the app) and the repo rejects
        // clocks, so no timeout is added to force a leave.
        if (web != null) {
            // What separates the causes of a Back that leaves: whether the WebView still had a history to step.
            val canGoBack = web.canGoBack()
            val where = (web.url ?: "?").substringBefore('?').substringBefore('#')
            web.evaluateJavascript("window.__canariBackAtRoot?window.__canariBackAtRoot():false") { answer ->
                // The raw answer is page-controlled text: only these two comparisons reach the log.
                Log.i("MainActivity", "Back at the root: canGoBack=$canGoBack, answeredTrue=${answer == "true"}, answeredNull=${answer == "null"}, at $where")
                if (answer == "true") {
                    Log.i("MainActivity", "Back with no history on a Menu screen - the page returns to the Menu")
                } else {
                    // The raw answer tells "null" (page not loaded, or a bundle without the hook) from a real "false".
                    Log.i("MainActivity", "Back at the root: answeredNull=${answer == "null"} - leaving")
                    leaveAtRoot()
                }
            }
            return
        }
        leaveAtRoot()
    }

    /** Back at a root with nothing left for the page to take: the call keeps its task, else the app goes to the background. */
    private fun leaveAtRoot() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S && CallForegroundService.running) {
            Log.i("MainActivity", "Back at the root during a call on API ${Build.VERSION.SDK_INT} - moving the task back")
            moveTaskToBack(true)
            return
        }
        // BACK AT A ROOT TAB WITH NO HISTORY GOES TO THE BACKGROUND, LIKE MESSENGER (owner, 2026-11-14).
        // `super.onBackPressed()` finishes the activity, and tao's Android event loop then ends with
        // `std::process::exit`, so the next launch was a cold start (read on the Mi 9T, 2026-11-14,
        // docs/wiki/frontend/mobile.md, "Back at a root tab goes to the background"). Moving the task back keeps the
        // process and the WebView warm on every API level; the system still ends them under memory pressure.
        Log.i("MainActivity", "Back at the root with no history on API ${Build.VERSION.SDK_INT} - moving the task to the background")
        moveTaskToBack(true)
    }

    /** The link the next `onResume` opens, set by `onNewIntent` and taken by that resume. */
    private var resumeOpening: String? = null

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // Keep getIntent()/deep-link getCurrent() aligned with the notification tap intent.
        setIntent(intent)
        // A link opened into a running app (a notification tap) is the resume's purpose: it rides
        // the foreground edge `onResume` sends next - onNewIntent always precedes onResume, so the
        // page learns it before it can read the conversation left on screen (owner, 2026-11-02).
        resumeOpening = if (intent.action == Intent.ACTION_VIEW) intent.dataString else null
        // A mail notice tapped into a running app: it leaves the mail watch's shown list.
        MailShownNotices.onTapped(this, intent)
        // A banner tapped into a running app leaves the shade with no delete intent: its record goes now.
        CanariFirebaseMessagingService.forgetTappedBanner(intent)
        if (IncomingShare.isShare(intent)) {
            IncomingShare.capture(this, intent) { runOnUiThread { pushIncomingShare() } }
        }
        // Taken here, before onResume. The page is TOLD as well: an activity already visible (a warm
        // app at the PIN gate) sees no visibility change, so no resume drain would follow.
        if (CallRingAnswer.takeAnswer(this, intent)) pushCallAccept()
    }

    /**
     * Tells a page that is already alive that an answer waits in `pending_call_accept.json`
     * (`canari:call-accept`, drained by `ChatBackgroundService`). A page not loaded yet drains the
     * file at mount instead. The iOS twin is `CanariTellPageOfPendingCallAccept`.
     */
    private fun pushCallAccept() {
        val webView = liveWebView ?: run {
            Log.d("MainActivity", "call answer before the WebView: the page drains it at mount")
            return
        }
        try {
            webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('canari:call-accept'));") {
                Log.d("MainActivity", "call answer waits - the page was told")
            }
        } catch (e: Exception) {
            Log.w("MainActivity", "pushCallAccept failed, the page drains at its next resume: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
    }

    /**
     * Tells a page that is already alive that a share is waiting in `pending_share.json`. A page
     * that is not loaded yet misses this and drains the file at mount instead - see `IncomingShare`.
     */
    private fun pushIncomingShare() {
        val webView = liveWebView ?: run {
            Log.d("MainActivity", "share ready before the WebView: the page drains it at mount")
            return
        }
        try {
            webView.evaluateJavascript("window.dispatchEvent(new CustomEvent('canari:incoming-share'));", null)
        } catch (e: Exception) {
            Log.w("MainActivity", "pushIncomingShare failed, the page drains at its next resume: ${e.message}") // log-safe: message of a system or native call (Exception); this try parses and names no user input
        }
    }

    override fun onResume() {
        super.onResume()
        isInForeground = true
        val sessionCount = foregroundSession.incrementAndGet()
        Log.d("MainActivity", "onResume: foreground session $sessionCount") // log-safe: a counter
        deviceVolumeWatch.start()
        // What an earlier process shared out, once per process - HERE because every door a share
        // comes in by (`onCreate`, `onNewIntent`) has been passed by the first resume, so a share
        // being taken back keeps its token and file (IncomingShare.sweepSharedOutOnce).
        IncomingShare.sweepSharedOutOnce(this)
        // Off the main thread; the page is told once the fresh snapshot is on disk, so a permission
        // answered in the system dialog or a switch flipped in the settings reaches the server now.
        NotificationDeliveryState.writeAsync(this) {
            runOnUiThread {
                try {
                    liveWebView?.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('canari:notification-state'));", null
                    )
                } catch (e: Exception) {
                    Log.w("MainActivity", "notification-state event failed: ${e.javaClass.simpleName}") // log-safe: class name only
                }
            }
        }
        MlsBackgroundWorker.resetFailureFlag(this)
        OutboxRetryWorker.resetFailureFlag(this)
        // The mail watch, from durable state: a copy sealed and nobody watching resumes the native
        // watcher now, the one moment a foreground start is always allowed (MailWatchService.onAppOnScreen).
        MailWatchService.onAppOnScreen(this)
        // No replay of a held frame runs beside the app's engine ([HeldFrameWorker]): its jobs are
        // cancelled, its frames KEPT (an app opened offline drains nothing) and handed back at onPause.
        // Off the main thread (a file read and a WorkManager call), AFTER `isInForeground = true`
        // above, so a push holding a frame meanwhile sees the app in front.
        val appContext = applicationContext
        Thread({
            try {
                HeldFrameWorker.takenOverByApp(appContext)
            } catch (e: Exception) {
                Log.e("MainActivity", "onResume: the held-frame replays were not cancelled: ${e.javaClass.simpleName}")
            }
        }, "canari-held-frames-takeover").start()
        // Opening the app does NOT clear message, mention or reaction banners (owner, 2026-11-21):
        // each goes with its conversation, when it is read or ended. What the open app takes over
        // - the rings, the wake notice - is retired here.
        CanariFirebaseMessagingService.retireTakenOverNotifications(this)
        // The notification plugin's empty "Default" channel, created at its load (see the helper).
        CanariApplication.removePluginDefaultChannel(this)
        val opening = resumeOpening
        resumeOpening = null
        Log.d("MainActivity", "onResume: opens a link=${opening != null}")
        pushForeground(true, opening)
        // A call service start refused while the activity was not resumed may be asked again now.
        // AFTER `isInForeground = true` above: the OffScreenGate's contract (call/OngoingCall.kt).
        CallBridge.onActivityResumed()
        // The call's proximity lock darkens only the call's own screen (AFTER the flag above).
        CallForegroundService.appOnScreenChanged(true)
        Log.d("MainActivity", "onResume: isInForeground=true, worker failure flag reset")
        // Migrates pending_push_secret.txt → Keystore on first foreground resume after
        // FCM registration (store_push_secret writes the file during the live session;
        // no-op after migration since processPendingPushSecret deletes the file).
        Thread {
            val app = application as? CanariApplication ?: return@Thread
            app.checkKeystoreHealth(adoptionFailed = app.processPendingPushSecret())
        }.start()
    }

    override fun onPause() {
        super.onPause()
        isInForeground = false
        // No stale camera flag survives the app leaving the screen: the page re-arms it on its return
        // if its camera is still live (`cameraHardware.svelte.ts`).
        applyCameraArmed(false, "onPause")
        deviceVolumeWatch.stop()
        pushForeground(false)
        CallForegroundService.appOnScreenChanged(false)
        Log.d("MainActivity", "onPause: isInForeground=false")
        // THE OUTBOX GOES BACK TO THE RETRY WORKER: a run that found the app in front ended its
        // request, so an entry the page has not sent gets a fresh one now (off the main thread: it
        // reads the mirror).
        val appContext = applicationContext
        Thread({
            try {
                OutboxRetryWorker.enqueueIfMirrorHolds(appContext)
            } catch (e: Exception) {
                Log.e("MainActivity", "onPause: the outbox retry was not handed back - the next push or boot drains it: ${e.javaClass.simpleName}")
            }
            // The frames held for the network go back to their replays, as the outbox does.
            try {
                HeldFrameWorker.handBack(appContext)
            } catch (e: Exception) {
                Log.e("MainActivity", "onPause: the held frames were not handed back - the next push of each conversation re-enqueues it: ${e.javaClass.simpleName}")
            }
        }, "canari-outbox-handback").start()
        abandonTurn(TurnAbandon.PAUSED)
        CookieManager.getInstance().flush()
    }

    override fun onStop() {
        super.onStop()
        // The in-app ring is the on-screen app's. Off screen the call rings on as the native CallStyle
        // ring, and the page starts the player again when it is back (`utils/callRing.ts`) - unless
        // the SCREEN went off: the power button silences a ring, as it does the system's own, and
        // the call stays answerable on the page. The screen is held on while it rings, so only the
        // user turns it off.
        val screenOff = !(getSystemService(POWER_SERVICE) as PowerManager).isInteractive
        CallRingPlayer.leftScreen(screenOff)
        abandonTurn(TurnAbandon.STOPPED)
        CookieManager.getInstance().flush()
    }

    /** Keeps this window on while the in-app ring plays ([CallRingPlayer.screenHold]). */
    private val ringScreenHold: (Boolean) -> Unit = { on ->
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        Log.i("MainActivity", "screen held on for the ring: $on")
    }

    /**
     * THE WEBVIEW DIES WITH THE ACTIVITY THAT OWNS IT, BECAUSE NOTHING ELSE KILLS IT.
     *
     * Some configuration changes cannot be declared in `configChanges` at all. Switching the
     * navigation mode (gestural <-> 3-button) swaps a system overlay, and a System WebView update
     * swaps the WebView's resources: both change the app's asset paths, `Config changes=80000000`
     * (`ActivityInfo.CONFIG_ASSETS_PATHS`, a hidden bit no manifest can name), so Android relaunches
     * the activity in the SAME process. wry then builds a NEW WebView for the new activity
     * (`android_setup` re-sends `CreateWebView`) and loads the app again - and nobody ever calls
     * `destroy()` on the old one: `WryActivity.onDestroy` only tells Rust, and Rust only drops its
     * own maps.
     *
     * MEASURED ON A Mi 9T, Android 16, `1.2.7-alpha.1`, 2026-10-14: every navigation-mode switch
     * left one more `attached:false` page in CDP (four after three switches), each a LIVE JS context
     * - it answered `Runtime.evaluate` and still HELD the Web Locks it had taken. Holding the
     * unsent-salon-text owner lock, the orphan made three refused texts unreachable to the visible
     * page (`[SALON-UNSENT] 3 entr(y/ies) kept: a live sibling tab owns them`), and the lock logic was
     * right to refuse: by every fact the browser has, that page is alive. It is also a second
     * running copy of the app over the same storage. So the fix is here, not in the lock: the page
     * stops existing when its activity does.
     *
     * After `super.onDestroy()`, so wry and the plugins have seen the destruction first. Removed from
     * its parent first, because `WebView.destroy()` must be called on a WebView outside the view
     * system.
     */
    override fun onDestroy() {
        super.onDestroy()
        SaveDocumentBridge.unregister(this)
        bridgeIo.shutdown()
        ringerReceiver?.let {
            try {
                unregisterReceiver(it)
            } catch (e: Exception) {
                Log.w("MainActivity", "onDestroy: the ringer watch was already gone: ${e.javaClass.simpleName}") // log-safe: class name only
            }
            ringerReceiver = null
        }
        if (CallRingPlayer.screenHold === ringScreenHold) CallRingPlayer.screenHold = null
        val webView = liveWebView ?: run {
            Log.d("MainActivity", "onDestroy: no WebView was ever created, nothing to destroy")
            return
        }
        liveWebView = null
        if (pageWebView === webView) pageWebView = null
        // A call lives in this page: with the page gone, its service must not hold the microphone,
        // the audio mode and a wake lock for a call that no longer exists.
        CallBridge.detach(webView)
        CallForegroundService.stopForPageGone(this)
        // The mail watcher lives in this page too: with it gone, the service holds nothing.
        // Only when THIS WebView was the page: a relaunched activity's page already attached, and an
        // old page's going is not the watch's.
        if (MailWatchBridge.detach(webView)) MailWatchService.stopForPageGone(this)
        Log.d(
            "MainActivity",
            "onDestroy: destroying the WebView (changingConfigurations=$isChangingConfigurations, finishing=$isFinishing)"
        )
        (webView.parent as? ViewGroup)?.removeView(webView)
        webView.destroy()
    }
}
