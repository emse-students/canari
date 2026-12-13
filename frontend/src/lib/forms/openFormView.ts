import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { gotoAppPath } from '$lib/navigation/gotoAppPath';
import { Log } from '$lib/utils/Log';

/**
 * The fill page's link with the page the reader came from as `?redirect=`: the fill page's Back arrow
 * (`leaveForm`) goes there instead of the feed. Used where the page is navigated to in place (the
 * native shell), where Back is the only way out; a new tab has no use for it.
 */
export function formViewHrefFrom(href: string, from: string): string {
  return `${href}${href.includes('?') ? '&' : '?'}redirect=${encodeURIComponent(from)}`;
}

/**
 * Opens a form's fill page (`formViewHref`) from the manager. On the web it is a new tab; in the
 * native shell the WebView opens no window for `window.open` (WKWebView: no navigation, no error),
 * so the in-app path is navigated to in place and the Back arrow returns to `from` (the manager or
 * the editor it was opened from, carried as `?redirect=`).
 */
export function openFormView(href: string, from?: string): void {
  if (isTauriRuntime()) {
    Log.d('forms.view', 'native shell: opening the form in place');
    void gotoAppPath(from ? formViewHrefFrom(href, from) : href);
    return;
  }
  window.open(href, '_blank', 'noopener');
}
