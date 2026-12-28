import { isAndroidTauriRuntime } from '$lib/utils/appVersion';

/**
 * THE PAGE'S HALF OF WHAT LETS THE APP'S OPENING SETTLE A HELD ENVELOPE WAKE (Android, backlog
 * "push payloads", WP-W4). A resume alone proves nothing - the app may have opened offline, or
 * stopped at the PIN gate - so the native side settles a held visible envelope only when the page
 * says its push registration, which sweeps the server's envelopes, was ANSWERED in the same
 * foreground session (`MainActivity.WakeSessionBridge`, `HeldFrames.sessionProven`).
 *
 * `beginWakeSession` is AWAITED BEFORE the registration is sent (a Promise: the answer is the native
 * session number, so the begin always precedes the registration); `proveWakeSession` is called
 * ONLY when the server answered it. No bridge (iOS, desktop, an older build), a refused call or a refusal answer leaves the wake held for its replay, said.
 */

/** `window.canariWakes` on Android: two Promise requests on the origin-checked message port (`assets/canari-bridges.js`). */
interface AndroidWakesBridge {
  begin(): Promise<number>;
  proven(begun: number): Promise<boolean>;
}

type WakesWindow = Window & { canariWakes?: AndroidWakesBridge };

/** The foreground session a registration begins in, or null where there is nothing to prove. Never throws. */
export async function beginWakeSession(): Promise<number | null> {
  if (!isAndroidTauriRuntime()) return null;
  const bridge = (window as WakesWindow).canariWakes;
  if (!bridge) {
    console.warn('[Push] window.canariWakes is absent - held envelope wakes will replay');
    return null;
  }
  try {
    const session = Number(await bridge.begin());
    // The shell answers -1 when it could not read its hold sequence: nothing to prove, said by the shell.
    if (!Number.isFinite(session) || session < 0) {
      console.warn(
        `[Push] canariWakes.begin answered ${session} - held envelope wakes will replay`
      );
      return null;
    }
    console.info(`[Push] wake session ${session} begun`);
    return session;
  } catch (err) {
    console.warn('[Push] canariWakes.begin failed - held envelope wakes will replay', err);
    return null;
  }
}

/**
 * Tells the native side this registration was answered in session [begun]; true when it accepted
 * the proof (same session, in front, phone unlocked) and settled what the app now shows. Never throws.
 */
export async function proveWakeSession(begun: number | null): Promise<boolean> {
  if (begun === null) return false;
  const bridge = (window as WakesWindow).canariWakes;
  if (!bridge) return false;
  try {
    const accepted = (await bridge.proven(begun)) === true;
    console.info(
      `[Push] wake session ${begun} proof ${accepted ? 'accepted' : 'refused, wakes stay held'}`
    );
    return accepted;
  } catch (err) {
    console.warn('[Push] canariWakes.proven failed - held envelope wakes will replay', err);
    return false;
  }
}
