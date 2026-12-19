/**
 * NOTHING OF A SCREEN THAT HOLDS THIS IN THE APP SWITCHER: the referents' space holds it while it is
 * open (docs/wiki/vss-referents-space.md, "The screens"). Android makes the window `FLAG_SECURE`
 * (`MainActivity`, `canariPrivacyScreen`), which also refuses screenshots; iOS lays an opaque cover
 * over the window before the switcher's snapshot (`canari_ios.mm`, `canariPrivacyScreen`). The web
 * build has neither, and needs neither: the space never opens there.
 *
 * Logged at debug only: a line saying the space was opened is a line the exportable log must not keep.
 */
import { Log } from '$lib/utils/Log';

type AndroidBridge = { set: (hold: boolean) => void };
type IosHandler = { postMessage: (message: { hold: boolean }) => void };

function androidBridge(): AndroidBridge | undefined {
  return (globalThis as unknown as { canariPrivacyScreen?: AndroidBridge }).canariPrivacyScreen;
}

function iosHandler(): IosHandler | undefined {
  return (
    globalThis as unknown as {
      webkit?: { messageHandlers?: { canariPrivacyScreen?: IosHandler } };
    }
  ).webkit?.messageHandlers?.canariPrivacyScreen;
}

/**
 * Holds the privacy screen, or lets it go. A phone build without either bridge is a defect and says so;
 * a release with nothing to release is not.
 */
export function setPrivacyScreen(hold: boolean): void {
  const android = androidBridge();
  const ios = iosHandler();
  if (android) android.set(hold);
  else if (ios) ios.postMessage({ hold });
  else {
    if (hold) Log.w('PRIVACY', 'no privacy screen bridge in this build - the switcher may show it');
    return;
  }
  Log.d('PRIVACY', hold ? 'privacy screen held' : 'privacy screen released');
}
