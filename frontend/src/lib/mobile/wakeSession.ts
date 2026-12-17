import { isAndroidTauriRuntime } from '$lib/utils/appVersion';

/**
 * THE PAGE'S HALF OF WHAT LETS THE APP'S OPENING SETTLE A HELD ENVELOPE WAKE (Android, backlog
 * "push payloads", WP-W4). A resume alone proves nothing - the app may have opened offline, or
 * stopped at the PIN gate - so the native side settles a held visible envelope only when the page
 * says its push registration, which sweeps the server's envelopes, was ANSWERED in the same
 * foreground session (`MainActivity.WakeSessionBridge`, `HeldFrames.sessionProven`).
 *
 * `beginWakeSession` is asked BEFORE the registration is sent and returns the native session
 * number; `proveWakeSession` is called ONLY when the server answered it. No bridge (iOS, desktop,
 * an older build), a refused call or a refusal answer leaves the wake held for its replay, said.
 */

/** `window.canariWakes` on Android (`MainActivity.onWebViewCreate`). */
interface AndroidWakesBridge {
  begin(): number;
  proven(begun: number): boolean;
}

type WakesWindow = Window & { canariWakes?: AndroidWakesBridge };

/** The foreground session a registration begins in, or null where there is nothing to prove. Never throws. */
export function beginWakeSession(): number | null {
  if (!isAndroidTauriRuntime()) return null;
  const bridge = (window as WakesWindow).canariWakes;
  if (!bridge) {
    console.warn('[Push] window.canariWakes is absent - held envelope wakes will replay');
    return null;
  }
  try {
    const session = Number(bridge.begin());
    console.info(`[Push] wake session ${session} begun`);
    return Number.isFinite(session) ? session : null;
  } catch (err) {
    console.warn('[Push] canariWakes.begin failed - held envelope wakes will replay', err);
    return null;
  }
}

/**
 * Tells the native side this registration was answered in session [begun]; true when it accepted
 * the proof (same session, in front, phone unlocked) and settled what the app now shows. Never throws.
 */
export function proveWakeSession(begun: number | null): boolean {
  if (begun === null) return false;
  const bridge = (window as WakesWindow).canariWakes;
  if (!bridge) return false;
  try {
    const accepted = bridge.proven(begun) === true;
    console.info(
      `[Push] wake session ${begun} proof ${accepted ? 'accepted' : 'refused, wakes stay held'}`
    );
    return accepted;
  } catch (err) {
    console.warn('[Push] canariWakes.proven failed - held envelope wakes will replay', err);
    return false;
  }
}
