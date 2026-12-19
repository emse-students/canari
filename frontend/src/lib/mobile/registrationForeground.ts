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
 * THE FACT IS THE NATIVE ONE (`readAppScreenState` / `onAppForegroundChange`, `appForeground.ts`), never
 * `document.visibilityState`: WKWebView reports `visible` on a background launch (read on the iPhone,
 * 1.11.3-alpha.1: visibilityState visible while the shell said on screen false), so a gate on the
 * document never held. The mail watch decides from the same fact.
 *
 * UNKNOWN HOLDS. Until the shell has published `window.__canariForeground` the state is `'unknown'`
 * (the shell's first publish is at the end of the page load, and a page can run before it); the other
 * readers default that to "on screen", which would let a background launch register. Here only an
 * exact `true` lets the registration out, and the shell's first publish (`canari_ios.mm`,
 * `CanariEnsureLoadObserver`) guarantees the event that ends the wait - never a timer.
 * Android and the desktop have no such launch, so nothing waits there.
 */

import {
  onAppForegroundChange,
  readAppScreenState,
  type AppScreenState,
} from '$lib/utils/appForeground';

/** The slice of the native on-screen fact the gate reads, so a test drives it without a WebView. */
export interface OnScreenSource {
  /** The native state: `true`, `false`, or `'unknown'` while the shell has not spoken. */
  state(): AppScreenState;
  /** Subscribes to every state the shell publishes; returns the unsubscribe. */
  onChange(listener: () => void): () => void;
}

/** The production source: the shell's own flag and event (`appForeground.ts`). */
const nativeOnScreen: OnScreenSource = {
  state: readAppScreenState,
  onChange: (listener) => onAppForegroundChange(() => listener()),
};

/** Whether a registration on [platform] must wait: on iOS, unless the app is exactly on screen. */
export function registrationWaitsForForeground(
  platform: 'android' | 'ios',
  source: Pick<OnScreenSource, 'state'> = nativeOnScreen
): boolean {
  return platform === 'ios' && source.state() !== true;
}

/**
 * The wait already held for a source: `startPushService` is started from more than one place (the
 * layout once the session is up, the session restore), so two registrations can be held at once.
 * They share ONE wait - one listener, one held line, one release line - instead of each adding its
 * own (read on the iPhone, 1.11.3-alpha.2: the release line printed twice in the same millisecond).
 */
const heldWaits = new WeakMap<OnScreenSource, Promise<void>>();

/**
 * Resolves at once where a registration may go out, and on the first shell publish that leaves the
 * state exactly `true` on iOS, where the process may have been launched in the background. Logged
 * on both branches that decide: the held one (with `false` or `unknown` as its own reason) and the
 * release. Concurrent callers on one source share the same held wait, so each is logged once.
 *
 * @param platform - The push platform of this build.
 * @param source - The on-screen fact (injected by tests).
 */
export function whenRegistrationMayGoOut(
  platform: 'android' | 'ios',
  source: OnScreenSource = nativeOnScreen
): Promise<void> {
  if (!registrationWaitsForForeground(platform, source)) return Promise.resolve();
  const sharing = heldWaits.get(source);
  if (sharing) return sharing;
  const why =
    source.state() === 'unknown'
      ? 'the shell has not published the app state yet (unknown)'
      : 'the app is not on screen (native state)';
  console.info(
    `[Push] iOS registration held - ${why}; ` +
      'a background launch must not register, it goes out when the app comes to the front'
  );
  const wait = new Promise<void>((resolve) => {
    const off = source.onChange(() => {
      if (source.state() !== true) return;
      off();
      heldWaits.delete(source);
      console.info('[Push] the app is on screen - the held iOS registration goes out');
      resolve();
    });
  });
  heldWaits.set(source, wait);
  return wait;
}
