import { signOutByChoice } from '$lib/stores/auth';
import { Log } from '$lib/utils/Log';

/**
 * Whether a chosen sign-out is running, from ANY surface. ONE flag for the whole app: on /settings
 * the navbar control and the hub row are both on screen, and a tap on each must not start two
 * logouts (nor two "mails are owed" confirmations).
 */
let running = $state(false);

/**
 * THE ONE DOUBLE-TAP GUARD OF EVERY CONTROL A PERSON SIGNS OUT WITH (dashboard, settings hub, navbar).
 *
 * A sign-out can wait up to the logout deadline (30 s) for the server's revocation, so a second tap
 * - on the same control or on another one - must not send a second logout. Every surface reads the
 * same module-level flag, and the decision lives here once instead of three copies
 * (docs/wiki/frontend/section-navigation.md).
 *
 * @param tag Log tag naming the surface, for the ignored-tap and failure lines.
 */
export function createGuardedSignOut(tag: string) {
  return {
    /** A chosen sign-out is running (from any surface): the control shows busy. */
    get busy(): boolean {
      return running;
    },
    /**
     * Signs out unless one is already running; the flag always clears. Never rejects: a failure
     * is logged here, so a caller's `void run()` cannot leave an unhandled rejection.
     */
    async run(): Promise<void> {
      if (running) {
        Log.d(tag, 'sign-out ignored: one is already running');
        return;
      }
      running = true;
      try {
        await signOutByChoice();
      } catch (error) {
        Log.w(tag, 'chosen sign-out failed', error);
      } finally {
        running = false;
      }
    },
  };
}
