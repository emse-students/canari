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
 * So on iOS the registration waits until the page is visible: it is held, not dropped, and goes out
 * on the `visibilitychange` that makes the page visible. No timer, no retry: the event IS the proof.
 * Android and the desktop have no such launch, so nothing waits there.
 */

/** The slice of `Document` the gate reads, so a test drives it without a DOM. */
export interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/** Whether a registration on [platform] must wait for the page to be visible first. */
export function registrationWaitsForForeground(
  platform: 'android' | 'ios',
  doc: Pick<VisibilitySource, 'visibilityState'>
): boolean {
  return platform === 'ios' && doc.visibilityState !== 'visible';
}

/**
 * Resolves at once where a registration may go out, and on the first `visibilitychange` that leaves
 * the page visible on iOS, where the process may have been launched in the background. Logged on
 * both branches that decide: the held one (with the state it read) and the release.
 *
 * @param platform - The push platform of this build.
 * @param doc - The document (injected by tests).
 */
export function whenRegistrationMayGoOut(
  platform: 'android' | 'ios',
  doc: VisibilitySource = document
): Promise<void> {
  if (!registrationWaitsForForeground(platform, doc)) return Promise.resolve();
  console.info(
    `[Push] iOS registration held - the page is not visible (visibilityState=${doc.visibilityState}); ` +
      'a background launch must not register, it goes out when the app comes to the front'
  );
  return new Promise<void>((resolve) => {
    const onChange = (): void => {
      if (doc.visibilityState !== 'visible') return;
      doc.removeEventListener('visibilitychange', onChange);
      console.info('[Push] the page is visible - the held iOS registration goes out');
      resolve();
    };
    doc.addEventListener('visibilitychange', onChange);
  });
}
