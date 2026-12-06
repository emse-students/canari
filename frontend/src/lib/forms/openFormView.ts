import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { gotoAppPath } from '$lib/navigation/gotoAppPath';
import { Log } from '$lib/utils/Log';

/**
 * Opens a form's fill page (`formViewHref`) from the manager. On the web it is a new tab; in the
 * native shell the WebView opens no window for `window.open` (WKWebView: no navigation, no error),
 * so the in-app path is navigated to in place and the Back arrow returns to the manager.
 */
export function openFormView(href: string): void {
  if (isTauriRuntime()) {
    Log.d('forms.view', 'native shell: opening the form in place');
    void gotoAppPath(href);
    return;
  }
  window.open(href, '_blank', 'noopener');
}
