//! Durability of the WebView cookie jar (Android).
//!
//! The refresh token is an HttpOnly cookie, so on Android it lives in exactly one place: the
//! WebView's Chromium cookie store. Chromium writes that store to disk LAZILY - a `Set-Cookie`
//! processed now reaches `app_webview/Default/Cookies` seconds later, on a commit timer.
//!
//! That is fine until the process dies without a lifecycle callback (`am force-stop`, a crash, an
//! OS kill, an APK reinstall). `MainActivity.onPause`/`onStop` call `CookieManager.flush()`, but
//! none of them runs in that case, so the next cold start reads a cookie one ROTATION behind the
//! one the server has already handed out. Presenting it is a replay, and the server answers a
//! replay by revoking the session outright - the app then looks signed in and shows nothing
//! (WP-ANDROID-SESS-1, proven on prod 2026-08-06 against the server's own session row).
//!
//! So the rotation is flushed the moment it happens, from the one place that knows it happened.

/// Forces the WebView cookie jar to disk. Returns `false` if the flush could not be performed.
///
/// No-op (and `true`) off Android, but for two DIFFERENT reasons, and only one of them is settled:
///
/// - Web has no WebView cookie jar of its own, and desktop is not subject to a kill without
///   lifecycle callbacks. Nothing to do on either.
/// - **iOS is an open question, not a decision.** `WKHTTPCookieStore` has no flush API at all, so
///   there is nothing to call even if the same window exists - and it plausibly does: a suspended
///   app swiped from the switcher is terminated without `applicationWillTerminate`, which is
///   exactly the shape that rewound Android's jar by one rotation (WP-ANDROID-SESS-1). It has never
///   been observed on hardware. Recorded as `check P` in `docs/wiki/device-verification.md`; do not
///   read this no-op as evidence that iOS is safe.
#[tauri::command]
pub(crate) fn flush_webview_cookies() -> bool {
    #[cfg(target_os = "android")]
    {
        let Some(vm) = crate::android_java_vm() else {
            log::warn!("[Cookies] no JavaVM cached - flush skipped");
            return false;
        };
        let mut env = match vm.attach_current_thread() {
            Ok(env) => env,
            Err(e) => {
                log::warn!("[Cookies] attach_current_thread failed: {e}");
                return false;
            }
        };
        // `android.webkit.CookieManager` is a FRAMEWORK class, which is what makes this reachable
        // at all: a native thread has no Java frames on its stack, so `FindClass` falls back to
        // the system class loader - it finds boot-classpath classes and would NOT find one of
        // ours. Hence the framework call here rather than a helper in `MainActivity`.
        let class = match env.find_class("android/webkit/CookieManager") {
            Ok(c) => c,
            Err(e) => {
                log::warn!("[Cookies] find_class(CookieManager) failed: {e}");
                return false;
            }
        };
        let manager = match env
            .call_static_method(
                &class,
                "getInstance",
                "()Landroid/webkit/CookieManager;",
                &[],
            )
            .and_then(|v| v.l())
        {
            Ok(m) => m,
            Err(e) => {
                log::warn!("[Cookies] CookieManager.getInstance() failed: {e}");
                return false;
            }
        };
        // `flush()` is documented as blocking until the write is done, which is the whole point:
        // returning before the bytes are on disk would leave exactly the window this closes.
        match env.call_method(&manager, "flush", "()V", &[]) {
            Ok(_) => {
                log::debug!("[Cookies] cookie jar flushed to disk");
                true
            }
            Err(e) => {
                log::warn!("[Cookies] CookieManager.flush() failed: {e}");
                false
            }
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        true
    }
}

/// Runs `body` with the WebView's `CookieManager` (a framework class, reachable from a native
/// thread for the reason `flush_webview_cookies` documents). `None` when no manager could be had.
#[cfg(target_os = "android")]
fn with_cookie_manager<T>(
    what: &str,
    body: impl FnOnce(&mut jni::JNIEnv, &jni::objects::JObject) -> Option<T>,
) -> Option<T> {
    let Some(vm) = crate::android_java_vm() else {
        log::warn!("[Cookies] no JavaVM cached - {what} skipped");
        return None;
    };
    let mut env = match vm.attach_current_thread() {
        Ok(env) => env,
        Err(e) => {
            log::warn!("[Cookies] {what}: attach_current_thread failed: {e}");
            return None;
        }
    };
    let class = match env.find_class("android/webkit/CookieManager") {
        Ok(c) => c,
        Err(e) => {
            log::warn!("[Cookies] {what}: find_class(CookieManager) failed: {e}");
            return None;
        }
    };
    let manager = match env
        .call_static_method(
            &class,
            "getInstance",
            "()Landroid/webkit/CookieManager;",
            &[],
        )
        .and_then(|v| v.l())
    {
        Ok(m) => m,
        Err(e) => {
            log::warn!("[Cookies] {what}: CookieManager.getInstance() failed: {e}");
            return None;
        }
    };
    body(&mut env, &manager)
}

/// The raw `Cookie` header string the WebView jar would send to `url` (`a=1; b=2`), HttpOnly cookies
/// included, or `None` when the jar holds none or could not be read.
///
/// Read ONLY at sign-out, so the credential of the session that signs out can be parked in the
/// protected store file and presented to `/logout` by a retry (`docs/wiki/sessions.md`). The page
/// cannot read an HttpOnly cookie, so this is the one route to it. Off Android: always `None`.
#[tauri::command]
pub(crate) fn read_webview_cookies(url: String) -> Option<String> {
    #[cfg(target_os = "android")]
    {
        log::debug!("[Cookies] read_webview_cookies for the sign-out");
        with_cookie_manager("read cookies", |env, manager| {
            let jurl = match env.new_string(&url) {
                Ok(s) => s,
                Err(e) => {
                    log::warn!("[Cookies] read cookies: new_string failed: {e}");
                    return None;
                }
            };
            let value = match env
                .call_method(
                    manager,
                    "getCookie",
                    "(Ljava/lang/String;)Ljava/lang/String;",
                    &[(&jurl).into()],
                )
                .and_then(|v| v.l())
            {
                Ok(v) => v,
                Err(e) => {
                    log::warn!("[Cookies] CookieManager.getCookie() failed: {e}");
                    return None;
                }
            };
            if value.is_null() {
                log::debug!("[Cookies] read cookies: the jar holds none for this url");
                return None;
            }
            let value = jni::objects::JString::from(value);
            let read = env.get_string(&value).map(String::from);
            match read {
                Ok(s) => Some(s),
                Err(e) => {
                    log::warn!("[Cookies] read cookies: get_string failed: {e}");
                    None
                }
            }
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = url;
        None
    }
}

/// Expires one cookie in the WebView jar: `set_cookie` is a `Set-Cookie` line that matches the
/// attributes the cookie was issued with (`Max-Age=0`), applied to `url`, then flushed to disk.
/// Returns `true` once the jar has been told and flushed. Off Android: `true` (nothing to do).
#[tauri::command]
pub(crate) fn expire_webview_cookie(url: String, set_cookie: String) -> bool {
    #[cfg(target_os = "android")]
    {
        log::debug!("[Cookies] expire_webview_cookie");
        with_cookie_manager("expire cookie", |env, manager| {
            let (jurl, jcookie) = match (env.new_string(&url), env.new_string(&set_cookie)) {
                (Ok(u), Ok(c)) => (u, c),
                (Err(e), _) | (_, Err(e)) => {
                    log::warn!("[Cookies] expire cookie: new_string failed: {e}");
                    return None;
                }
            };
            if let Err(e) = env.call_method(
                manager,
                "setCookie",
                "(Ljava/lang/String;Ljava/lang/String;)V",
                &[(&jurl).into(), (&jcookie).into()],
            ) {
                log::warn!("[Cookies] CookieManager.setCookie() failed: {e}");
                return None;
            }
            match env.call_method(manager, "flush", "()V", &[]) {
                Ok(_) => Some(true),
                Err(e) => {
                    log::warn!("[Cookies] CookieManager.flush() failed: {e}");
                    None
                }
            }
        })
        .unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (url, set_cookie);
        true
    }
}
