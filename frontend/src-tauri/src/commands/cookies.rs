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

/// The only URL whose cookies these commands touch: the logout route of one of OUR estates. The
/// page names the estate (it differs per build), Rust checks it against this list, so the commands
/// are not a general read or write of the WebView jar (an XSS must not reach a cookie of another
/// host or path).
const LOGOUT_PATH: &str = "/api/auth/logout";
pub(crate) const ESTATE_HOSTS: [&str; 3] =
    ["canari.emse.fr", "canari-emse.fr", "dev.canari-emse.fr"];
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const REFRESH_COOKIE: &str = "canari_refresh";
/// The `Set-Cookie` line that expires the refresh cookie with the attributes the server issues it
/// with (host-only, `Path=/api/auth`).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const EXPIRE_REFRESH_COOKIE: &str =
    "canari_refresh=; Max-Age=0; Path=/api/auth; Secure; SameSite=None";

/// True only for `https://<estate host>/api/auth/logout`, exactly.
fn is_estate_logout_url(url: &str) -> bool {
    ESTATE_HOSTS
        .iter()
        .any(|h| url == format!("https://{h}{LOGOUT_PATH}"))
}

/// The value of `name` in a raw `Cookie` header string (`a=1; b=2`), or `None`.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn cookie_value(header: &str, name: &str) -> Option<String> {
    header.split(';').find_map(|part| {
        let (k, v) = part.split_once('=')?;
        (k.trim() == name && !v.trim().is_empty()).then(|| v.trim().to_string())
    })
}

/// Runs `body` with the WebView's `CookieManager` (a framework class, reachable from a native
/// thread for the reason `flush_webview_cookies` documents), inside a local reference frame so no
/// local reference leaks. A pending Java exception is cleared on every failure path by `body`
/// through [`clear_exception`]. `None` when no manager could be had.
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
    let framed = env.with_local_frame(16, |env| -> Result<Option<T>, jni::errors::Error> {
        let class = match env.find_class("android/webkit/CookieManager") {
            Ok(c) => c,
            Err(e) => {
                clear_exception(env);
                log::warn!("[Cookies] {what}: find_class(CookieManager) failed: {e}");
                return Ok(None);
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
                clear_exception(env);
                log::warn!("[Cookies] {what}: CookieManager.getInstance() failed: {e}");
                return Ok(None);
            }
        };
        Ok(body(env, &manager))
    });
    match framed {
        Ok(v) => v,
        Err(e) => {
            log::warn!("[Cookies] {what}: the local frame failed: {e}");
            None
        }
    }
}

/// Clears a pending Java exception so the next JNI call on this thread is legal. Logged when one was pending.
#[cfg(target_os = "android")]
fn clear_exception(env: &mut jni::JNIEnv) {
    if env.exception_check().unwrap_or(false) {
        log::warn!("[Cookies] a Java exception was pending - cleared");
        let _ = env.exception_clear();
    }
}

/// The value of the refresh cookie the WebView jar would send to `url` (an estate's logout URL,
/// checked against an allowlist), or `None` when the jar holds none, the URL is not ours, or the jar
/// could not be read. ONLY `canari_refresh` is returned, never the rest of the `Cookie` string.
///
/// Read ONLY at sign-out, so the credential of the session that signs out can be parked in the
/// protected store file and presented to `/logout` by a retry (`docs/wiki/account-restore.md`). The
/// page cannot read an HttpOnly cookie, so this is the one route to it. Off Android: always `None`.
#[tauri::command]
pub(crate) fn read_webview_refresh_cookie(url: String) -> Option<String> {
    log::debug!("[Cookies] read_webview_refresh_cookie for the sign-out");
    if !is_estate_logout_url(&url) {
        log::warn!("[Cookies] read refused: the url is not an estate logout url");
        return None;
    }
    #[cfg(target_os = "android")]
    {
        with_cookie_manager("read cookie", |env, manager| {
            let jurl = match env.new_string(&url) {
                Ok(s) => s,
                Err(e) => {
                    clear_exception(env);
                    log::warn!("[Cookies] read cookie: new_string failed: {e}");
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
                    clear_exception(env);
                    log::warn!("[Cookies] CookieManager.getCookie() failed: {e}");
                    return None;
                }
            };
            if value.is_null() {
                log::debug!("[Cookies] read cookie: the jar holds none for this url");
                return None;
            }
            let value = jni::objects::JString::from(value);
            let read = env.get_string(&value).map(String::from);
            match read {
                Ok(s) => cookie_value(&s, REFRESH_COOKIE),
                Err(e) => {
                    clear_exception(env);
                    log::warn!("[Cookies] read cookie: get_string failed: {e}");
                    None
                }
            }
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        None
    }
}

/// Expires the refresh cookie in the WebView jar (the cookie line is fixed in Rust) for an
/// estate's logout URL, then flushes the jar to disk. Returns `true` once the jar has been told and
/// flushed. Off Android: `true` (nothing to do). A URL that is not an estate's: `false`.
#[tauri::command]
pub(crate) fn expire_webview_refresh_cookie(url: String) -> bool {
    log::debug!("[Cookies] expire_webview_refresh_cookie");
    if !is_estate_logout_url(&url) {
        log::warn!("[Cookies] expire refused: the url is not an estate logout url");
        return false;
    }
    #[cfg(target_os = "android")]
    {
        with_cookie_manager("expire cookie", |env, manager| {
            let (jurl, jcookie) =
                match (env.new_string(&url), env.new_string(EXPIRE_REFRESH_COOKIE)) {
                    (Ok(u), Ok(c)) => (u, c),
                    (Err(e), _) | (_, Err(e)) => {
                        clear_exception(env);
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
                clear_exception(env);
                log::warn!("[Cookies] CookieManager.setCookie() failed: {e}");
                return None;
            }
            match env.call_method(manager, "flush", "()V", &[]) {
                Ok(_) => Some(true),
                Err(e) => {
                    clear_exception(env);
                    log::warn!("[Cookies] CookieManager.flush() failed: {e}");
                    None
                }
            }
        })
        .unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_estate_logout_url_is_accepted() {
        assert!(is_estate_logout_url(
            "https://canari.emse.fr/api/auth/logout"
        ));
        assert!(is_estate_logout_url(
            "https://dev.canari-emse.fr/api/auth/logout"
        ));
        assert!(!is_estate_logout_url(
            "https://evil.example/api/auth/logout"
        ));
        assert!(!is_estate_logout_url(
            "https://canari.emse.fr/api/auth/refresh"
        ));
        assert!(!is_estate_logout_url(
            "https://canari.emse.fr.evil.example/api/auth/logout"
        ));
        assert!(!is_estate_logout_url(
            "http://canari.emse.fr/api/auth/logout"
        ));
    }

    #[test]
    fn only_the_named_cookie_is_returned() {
        assert_eq!(
            cookie_value("a=1; canari_refresh=tok.en=; b=2", REFRESH_COOKIE).as_deref(),
            Some("tok.en=")
        );
        assert_eq!(cookie_value("xcanari_refresh=1", REFRESH_COOKIE), None);
        assert_eq!(cookie_value("canari_refresh=", REFRESH_COOKIE), None);
    }
}
