/* THIS FILE IS AUTO-GENERATED. DO NOT MODIFY!! */

// Copyright 2020-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

@file:Suppress("unused", "SetJavaScriptEnabled")

package fr.emse.canari

import android.annotation.SuppressLint
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.*
import android.content.Context
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlin.collections.Map

@SuppressLint("RestrictedApi")
class RustWebView(context: Context, val initScripts: Array<String>, val id: String): WebView(context) {
    val isDocumentStartScriptEnabled: Boolean

    /**
     * Set by [destroy], never cleared. CANARI PATCH: a message the page posted just before its WebView
     * was destroyed (an activity recreated by a text-size change) still reaches [Ipc]'s listener
     * afterwards, and asking Chromium for the URL of a destroyed WebView logs a `cr_AwContents`
     * stack and answers nothing (Mi 9T, 2026-12-07). [Ipc] reads this and drops such a message.
     */
    @Volatile var isDestroyed = false
        private set

    private val droppedLogged = java.util.concurrent.atomic.AtomicBoolean(false)

    /**
     * CANARI PATCH: says ONCE per destroyed WebView (so once per activity recreation) why a call aimed
     * at it was dropped; the later ones are the same event and stay silent. A deterministic guard, not a timer.
     */
    fun logDroppedOnce(what: String) {
        if (droppedLogged.compareAndSet(false, true)) {
            android.util.Log.w("RustWebView", "$what from a destroyed WebView dropped (the activity was recreated); further drops of this WebView are not logged")
        }
    }

    init {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.setGeolocationEnabled(true)
        settings.databaseEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.javaScriptCanOpenWindowsAutomatically = true

        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            isDocumentStartScriptEnabled = true
            for (script in initScripts) {
                WebViewCompat.addDocumentStartJavaScript(this, script, setOf("*"));
            }
        } else {
          isDocumentStartScriptEnabled = false
        }

        
    }

    // CANARI PATCH: records the destroy for [isDestroyed] (read by Ipc.kt), then delegates.
    override fun destroy() {
        isDestroyed = true
        super.destroy()
    }

    fun loadUrlMainThread(url: String) {
        post {
          loadUrl(url)
        }
    }

    fun loadUrlMainThread(url: String, additionalHttpHeaders: Map<String, String>) {
        post {
          loadUrl(url, additionalHttpHeaders)
        }
    }

    override fun loadUrl(url: String) {
        if (!Rust.shouldOverride(id, url)) {
            super.loadUrl(url);
        }
    }

    override fun loadUrl(url: String, additionalHttpHeaders: Map<String, String>) {
        if (!Rust.shouldOverride(id, url)) {
            super.loadUrl(url, additionalHttpHeaders);
        }
    }

    fun loadHTMLMainThread(html: String) {
        post {
          // A null base URL gives about:blank, which IPC accepts as a request URI.
          super.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
        }
    }

    fun evalScript(id: Int, script: String) {
        post {
            super.evaluateJavascript(script) { result ->
                Rust.onEval(this.id, id, result)
            }
        }
    }

    fun clearAllBrowsingData() {
        try {
            super.getContext().deleteDatabase("webviewCache.db")
            super.getContext().deleteDatabase("webview.db")
            super.clearCache(true)
            super.clearHistory()
            super.clearFormData()
        } catch (ex: Exception) {
            Logger.error("Unable to create temporary media capture file: " + ex.message)
        }
    }

    fun getCookies(url: String): String {
        val cookieManager = CookieManager.getInstance()
        // `getCookie` returns null when the URL has no cookies
        return cookieManager.getCookie(url) ?: ""
    }

    // CANARI PATCH: let the soft keyboard commit rich content (a Gboard GIF) into the WebView.
    // Without this override the WebView advertises no image MIME type and Gboard answers "GIF not
    // available here". All the logic is in the non-generated `KeyboardMediaBridge` (same package);
    // this is the only hook. It lives HERE, in the template, because `gen/.../generated/` is
    // rewritten from this file by wry's build.rs on every Android build - an edit there is lost.
    // Guarded by .github/scripts/tests/android-keyboard-media-hook.test.mjs.
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val ic = super.onCreateInputConnection(outAttrs)
        return KeyboardMediaBridge.wrapInputConnection(this, ic, outAttrs)
    }

    
}
