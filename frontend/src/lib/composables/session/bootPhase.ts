/**
 * The boot phase of a session: `signed-out`, `localReady` (the device key is known, the store is
 * open and the MLS state is loaded, but the login is not live) and `mlsReady` (what `isLoggedIn`
 * has always meant). Design: docs/wiki/frontend/local-ready-boot-design.md, section 2.1.
 *
 * THE PHASE HAS AN OWNER, the login that entered it. `handlePinSubmit` can start a second login
 * beside a running one, so a login's OWN exit may drop the phase only while it still owns it:
 * a stale login stopping after a newer one reached `localReady` must leave the newer one's rows
 * alone (design test 0). A GLOBAL exit (sign-out, expiry, lost session, wipe) drops it whoever
 * owns it, through {@link BootPhaseState.dropAll}.
 *
 * Plain state, no reactivity: the session composable mirrors `onChange` into a `$state`, so the
 * machine is the same code in the app and in a test.
 */
import { Log } from '$lib/utils/Log';

/** The three values of the boot phase. */
export type BootPhase = 'signed-out' | 'localReady' | 'mlsReady';

/** The phase machine; see the module comment. */
export interface BootPhaseState {
  /** The current phase. */
  phase(): BootPhase;
  /** The login that entered the phase, or null while signed out. */
  owner(): number | null;
  /** True when `loginId` entered the phase and it has not been dropped or taken over since. */
  owns(loginId: number): boolean;
  /** A login reached `localReady`: it becomes the owner, whatever an overlapping login held. */
  enterLocalReady(loginId: number): void;
  /** The session is live (`mlsReady`); the owner is kept. */
  goLive(): void;
  /**
   * A login's own exit: drops `localReady` to `signed-out` ONLY while `loginId` owns it.
   * Returns whether it dropped. A live (`mlsReady`) phase is never dropped here - that is
   * `setIsLoggedIn(false)`, a global write.
   */
  dropLocalReadyOf(loginId: number): boolean;
  /** A global exit: `signed-out` from either phase, whoever owned it. */
  dropAll(): void;
}

/** Makes the machine; `onChange` is told of every change of phase, for the reactive mirror. */
export function createBootPhase(onChange: (phase: BootPhase) => void = () => {}): BootPhaseState {
  let phase: BootPhase = 'signed-out';
  let owner: number | null = null;
  const set = (next: BootPhase, why: string): void => {
    if (phase === next) return;
    Log.d('BOOT_PHASE', `${phase} -> ${next} (${why}, owner=${owner})`);
    phase = next;
    onChange(next);
  };
  return {
    phase: () => phase,
    owner: () => owner,
    owns: (loginId) => phase !== 'signed-out' && owner === loginId,
    enterLocalReady(loginId) {
      owner = loginId;
      set('localReady', `login ${loginId} holds the key, the store and the MLS state`);
    },
    goLive() {
      set('mlsReady', 'the session is live');
    },
    dropLocalReadyOf(loginId) {
      if (phase !== 'localReady' || owner !== loginId) {
        Log.d(
          'BOOT_PHASE',
          `login ${loginId} exit leaves the phase alone (phase=${phase}, owner=${owner})`
        );
        return false;
      }
      owner = null;
      set('signed-out', `login ${loginId} stopped before going live`);
      return true;
    },
    dropAll() {
      owner = null;
      set('signed-out', 'a global exit');
    },
  };
}
