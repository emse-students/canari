import { signOutByChoice } from '$lib/stores/auth';
import { Log } from '$lib/utils/Log';

/**
 * THE ONE DOUBLE-TAP GUARD OF EVERY CONTROL A PERSON SIGNS OUT WITH (dashboard, settings hub, navbar).
 *
 * A sign-out can wait up to the logout deadline (30 s) for the server's revocation, so a second tap
 * must not send a second logout. Each surface owns one guard (its own `busy`), and the decision
 * lives here once instead of three copies (docs/wiki/frontend/section-navigation.md).
 *
 * @param tag Log tag naming the surface, for the ignored-tap line.
 */
export function createGuardedSignOut(tag: string) {
  let busy = $state(false);
  return {
    /** A sign-out started from this surface is still running: the control shows busy. */
    get busy(): boolean {
      return busy;
    },
    /** Signs out unless one is already running from this surface; the flag always clears. */
    async run(): Promise<void> {
      if (busy) {
        Log.d(tag, 'sign-out ignored: one is already running');
        return;
      }
      busy = true;
      try {
        await signOutByChoice();
      } finally {
        busy = false;
      }
    },
  };
}
