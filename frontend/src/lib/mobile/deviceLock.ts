import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';

/**
 * WHETHER THE PHONE IS UNLOCKED AND THE APP ACTIVE, READ NATIVELY AT THE MOMENT OF THE QUESTION
 * (owner decision of 2026-12-05: a call answered on the native ring may connect before the app's
 * lock only once the PHONE is unlocked - "téléphone déverrouillé").
 *
 * - Android: `window.canariDeviceLock.unlockedAndActive()` (`MainActivity.answerDeviceLock`, a Promise over the message port):
 *   `KeyguardManager.isDeviceLocked` is false and the activity is resumed.
 * - iOS: the `canariDeviceLock` reply handler (`canari_ios.mm`): `applicationState == Active` and
 *   `isProtectedDataAvailable`. A PushKit launch in the background, or a CallKit answer still on the
 *   lock screen, is neither.
 *
 * A missing bridge, a refused question or any other platform answers `false`, said: the call then
 * waits for the app's lock, as before. The fact is never inferred from a clock or an event order.
 */

/** `window.canariDeviceLock` on Android (`MainActivity.onWebViewCreate`). */
interface AndroidDeviceLockBridge {
  unlockedAndActive(): Promise<boolean>;
}

/** `window.webkit.messageHandlers.canariDeviceLock` on iOS: a reply handler, so `postMessage` resolves. */
interface IosReplyHandler {
  postMessage(body: unknown): Promise<unknown>;
}

type DeviceLockWindow = Window & {
  canariDeviceLock?: AndroidDeviceLockBridge;
  webkit?: { messageHandlers?: { canariDeviceLock?: IosReplyHandler } };
};

/**
 * True when the phone is unlocked and the app is the active app now. Never throws.
 *
 * @param log - where the answer and every refusal are said.
 */
export async function deviceUnlockedAndActive(log: (msg: string) => void): Promise<boolean> {
  const w = window as DeviceLockWindow;
  if (isAndroidTauriRuntime()) {
    const bridge = w.canariDeviceLock;
    if (!bridge) {
      log('[CALL_UNLOCK] ERROR window.canariDeviceLock is absent - the phone is read as locked');
      return false;
    }
    try {
      const unlocked = (await bridge.unlockedAndActive()) === true;
      log(`[CALL_UNLOCK] device lock (Android): unlockedAndActive=${unlocked}`);
      return unlocked;
    } catch (e) {
      log(
        `[CALL_UNLOCK] ERROR the device lock read failed (Android) - read as locked: ${String(e)}`
      );
      return false;
    }
  }
  if (isIosTauriRuntime()) {
    const handler = w.webkit?.messageHandlers?.canariDeviceLock;
    if (!handler) {
      log(
        '[CALL_UNLOCK] ERROR the canariDeviceLock handler is absent - the phone is read as locked'
      );
      return false;
    }
    try {
      const reply = (await handler.postMessage({})) as {
        active?: unknown;
        protectedData?: unknown;
      };
      const unlocked = reply?.active === true && reply?.protectedData === true;
      log(
        `[CALL_UNLOCK] device lock (iOS): active=${String(reply?.active)} protectedData=${String(reply?.protectedData)}`
      );
      return unlocked;
    } catch (e) {
      log(`[CALL_UNLOCK] ERROR the device lock read failed (iOS) - read as locked: ${String(e)}`);
      return false;
    }
  }
  return false;
}
