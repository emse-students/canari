/**
 * A BACKGROUND LAUNCH OF THE iOS APP MUST NOT REGISTER (content-free push WP-W5, docs/wiki/protocols/
 * content-free-push.md section 3.2).
 *
 * `POST /mls/push/register` means "the app is open": the server answers it by deleting every push
 * envelope of the device (`sweepDeviceEnvelopes`), because an open app has the authoritative lists.
 * On Android a push never starts the WebView, so that holds by construction. On iOS a silent push
 * can launch the whole process in the background; a registration from THAT launch would sweep the
 * envelopes the notification extension has not fetched yet (answered `gone`, drawn "already
 * received"), a notice lost for good.
 *
 * So on iOS the registration waits until the app is on screen: it is held, not dropped, and goes out
 * on the screen edge that brings it to the front. No timer, no retry: the event IS the proof.
 *
 * THE FACT IS THE NATIVE ONE (`isAppOnScreen` / `onAppScreenChange`, `appForeground.ts`), never
 * `document.visibilityState`: WKWebView reports `visible` on a background launch (read on the iPhone,
 * 1.11.3-alpha.1: visibilityState visible while the shell said on screen false), so a gate on the
 * document never held. The mail watch decides from the same fact.
 * Android and the desktop have no such launch, so nothing waits there.
 */

import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';

/** The slice of the on-screen fact the gate reads, so a test drives it without a WebView. */
export interface OnScreenSource {
  /** Whether the app is really on screen (native state first, page visibility second). */
  isOnScreen(): boolean;
  /** Subscribes to every on-screen edge; returns the unsubscribe. */
  onChange(listener: (onScreen: boolean) => void): () => void;
}

/** The production source: ONE fact shared with the mail watch (`appForeground.ts`). */
export const nativeOnScreen: OnScreenSource = {
  isOnScreen: isAppOnScreen,
  onChange: onAppScreenChange,
};

/** Whether a registration on [platform] must wait for the app to be on screen first. */
export function registrationWaitsForForeground(
  platform: 'android' | 'ios',
  source: Pick<OnScreenSource, 'isOnScreen'> = nativeOnScreen
): boolean {
  return platform === 'ios' && !source.isOnScreen();
}

/**
 * Resolves at once where a registration may go out, and on the first on-screen edge that brings the
 * app to the front on iOS, where the process may have been launched in the background. Logged on
 * both branches that decide: the held one and the release.
 *
 * @param platform - The push platform of this build.
 * @param source - The on-screen fact (injected by tests).
 */
export function whenRegistrationMayGoOut(
  platform: 'android' | 'ios',
  source: OnScreenSource = nativeOnScreen
): Promise<void> {
  if (!registrationWaitsForForeground(platform, source)) return Promise.resolve();
  console.info(
    '[Push] iOS registration held - the app is not on screen (native state); ' +
      'a background launch must not register, it goes out when the app comes to the front'
  );
  return new Promise<void>((resolve) => {
    const off = source.onChange((onScreen) => {
      if (!onScreen) return;
      off();
      console.info('[Push] the app is on screen - the held iOS registration goes out');
      resolve();
    });
  });
}
