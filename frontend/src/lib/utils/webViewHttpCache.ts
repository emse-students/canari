/**
 * Erasing what the WebView keeps of the answers it was given.
 *
 * Every read of a Canari origin goes through the WebView on a phone (`fetchRouting.ts`), so its HTTP
 * cache holds rosters, key packages and the like on disk. `caches.delete` does not reach it. The one
 * door Tauri offers is `clearAllBrowsingData`, and what it erases differs by engine: on ANDROID only
 * the HTTP cache, history and form data (`RustWebView.clearAllBrowsingData`); on iOS and desktop
 * EVERY WebView store, local storage and databases included.
 */
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { isAndroidTauriRuntime } from '$lib/utils/appVersion';
import { isTauriRuntime } from '$lib/utils/openExternal';

/**
 * Clears the WebView's HTTP cache where that can be done without destroying anything else.
 *
 * @param everythingIsGoing true for a factory wipe, which may take every WebView store with it.
 *   Otherwise only Android clears; elsewhere the cache is LEFT and said.
 * @throws when the engine refuses, for the caller to record. Does nothing on the web.
 */
export async function clearWebViewHttpCache(everythingIsGoing: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  if (!everythingIsGoing && !isAndroidTauriRuntime()) {
    console.debug(
      '[WEBVIEW] HTTP cache left: this engine cannot clear it without the other stores'
    );
    return;
  }
  console.debug(`[WEBVIEW] clearing the HTTP cache (factory wipe: ${everythingIsGoing})`);
  await getCurrentWebview().clearAllBrowsingData();
}
