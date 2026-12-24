/**
 * Durability of the refresh cookie on Android.
 *
 * The refresh token is HttpOnly, so on Android it exists in exactly one place: the WebView's
 * Chromium cookie store. Chromium commits that store to disk on a timer, and the only thing that
 * forces it early is `CookieManager.flush()` - which the app calls from `onPause`/`onStop`.
 *
 * A process death with no lifecycle callback (`am force-stop`, a crash, an OS kill, an APK
 * reinstall) therefore reverts the on-disk cookie to the generation BEFORE the last rotation. The
 * next cold start presents it, the server reads a replayed rotating token and revokes the session -
 * and the app is left looking signed in with an empty feed (WP-ANDROID-SESS-1).
 *
 * So every response that may have carried a `Set-Cookie` for `canari_refresh` is followed by an
 * explicit flush. See `docs/wiki/sessions.md`.
 */
import { invoke } from '@tauri-apps/api/core';

import { isAndroidTauriRuntime } from '$lib/utils/appVersion';

/**
 * Forces the Android WebView cookie jar to disk. No-op everywhere else.
 *
 * Awaited on purpose: returning before the bytes are written would leave the exact window this
 * closes. The flush is local I/O and costs a few milliseconds.
 */
export async function flushAndroidCookies(reason: string): Promise<void> {
  if (!isAndroidTauriRuntime()) return;
  try {
    const ok = await invoke<boolean>('flush_webview_cookies');
    if (ok) console.debug(`[Cookies] flushed after ${reason}`);
    else console.warn(`[Cookies] flush after ${reason} returned false - cookie may not be on disk`);
  } catch (e) {
    console.warn(`[Cookies] flush after ${reason} failed: ${String(e)}`);
  }
}

/** The refresh cookie's name, the twin of `REFRESH_COOKIE` in `apps/core-service/src/auth/auth.controller.ts`. */
export const REFRESH_COOKIE_NAME = 'canari_refresh';

/**
 * The value of `name` in a raw `Cookie` header string (`a=1; b=2`), or `null`. Pure.
 */
export function cookieValueOf(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value.length > 0 ? value : null;
  }
  return null;
}

/**
 * Reads the refresh cookie of the session that is signing out, out of the WebView jar (the page
 * cannot: it is HttpOnly). Android only; `null` when the jar holds none or could not be read.
 * Throws nothing: an unreadable jar is logged and read as "no credential to park".
 */
export async function readAndroidRefreshCookie(logoutUrl: string): Promise<string | null> {
  if (!isAndroidTauriRuntime()) return null;
  try {
    const raw = await invoke<string | null>('read_webview_cookies', { url: logoutUrl });
    const value = cookieValueOf(raw, REFRESH_COOKIE_NAME);
    console.debug(`[Cookies] sign-out read: ${value ? 'a refresh cookie' : 'no refresh cookie'}`);
    return value;
  } catch (e) {
    console.warn(`[Cookies] the refresh cookie could not be read for the sign-out: ${String(e)}`);
    return null;
  }
}

/**
 * Expires the refresh cookie in the WebView jar, with the attributes the server issues it with
 * (`Path=/api/auth; Secure; SameSite=None`, host-only), once its value is parked elsewhere.
 * Never throws; `false` when the jar was not told.
 */
export async function expireAndroidRefreshCookie(logoutUrl: string): Promise<boolean> {
  if (!isAndroidTauriRuntime()) return true;
  try {
    const ok = await invoke<boolean>('expire_webview_cookie', {
      url: logoutUrl,
      setCookie: `${REFRESH_COOKIE_NAME}=; Max-Age=0; Path=/api/auth; Secure; SameSite=None`,
    });
    if (!ok) console.warn('[Cookies] the jar refresh cookie was NOT expired after parking');
    return ok;
  } catch (e) {
    console.warn(`[Cookies] expiring the jar refresh cookie failed: ${String(e)}`);
    return false;
  }
}
