import type { PinCheckAnswer } from './pinUnlock';

/**
 * RE-SEALING THIS DEVICE'S HISTORY AFTER ITS ACCOUNT'S PIN WAS RESET ELSEWHERE (owner, 2026-12-02,
 * principle 2 of the charter: the essential is never lost).
 *
 * A "forgot PIN" reset on another device deletes the account's salt; the next PIN chosen mints a new
 * one. On a PIN-derived build (web, desktop) this device's stores are sealed under a key derived
 * from the OLD salt, which no PIN can derive again - so at its next lock everything it holds becomes
 * unopenable. While it is still UNLOCKED it holds that old key in memory: told by the server
 * (`pin_reset_elsewhere`), it asks for the NEW PIN, proves it with the server, derives the new key
 * from the new salt, and moves every store from the in-memory key to it - the PIN change's own path
 * (`performPinChange`), with the old key taken from memory instead of from an old PIN.
 *
 * The steps are injected so the decisions are tested on their own (`pinResetReseal.test.ts`).
 */
export interface ResealSteps {
  /** `pin-status`: whether the account holds a PIN again (chosen on the other device). */
  pinRegistered: () => Promise<boolean>;
  /** `GET pin-salt`: the account's salt now. Asked only once a PIN is registered (it writes otherwise). */
  fetchSalt: () => Promise<string>;
  /** The verifier of the typed PIN under `salt`. */
  computeVerifier: (salt: string) => Promise<string>;
  /** `pin-check` with intent `unlock`: never registers, so a typo can never become the PIN. */
  checkPin: (verifier: string, salt: string) => Promise<PinCheckAnswer['status']>;
  /** The device key the typed PIN derives under `salt`. */
  deriveNewKey: (salt: string) => Promise<string>;
  /** The key this unlocked session holds in memory - the OLD one every store is sealed under. */
  currentKey: () => string;
  /** Moves every store from `oldKey` to `newKey` (`performPinChange` through the live session). */
  reseal: (oldKey: string, newKey: string) => Promise<void>;
  /** Records the salt the stores are now sealed under (`pinSaltSealedUnder.ts`). */
  recordSalt: (salt: string) => Promise<void>;
  log: (msg: string) => void;
}

/**
 * What {@link resealAfterResetElsewhere} did: `resealed`; `pin_not_chosen` - no PIN on the account
 * yet (the other device has not chosen it), nothing moved; `pin_mismatch` - the typed PIN is not the
 * new one, nothing moved; `salt_moved` - the salt changed between the read and the check (another
 * reset), nothing moved, asked again; `not_needed` - the new PIN derives the key the state is
 * already sealed under (a re-seal that finished in another way, or a frame received twice).
 */
export type ResealOutcome =
  | 'resealed'
  | 'not_needed'
  | 'pin_not_chosen'
  | 'pin_mismatch'
  | 'salt_moved';

/** Runs the re-seal - see {@link ResealSteps}. Nothing moves before the server accepted the PIN. */
export async function resealAfterResetElsewhere(steps: ResealSteps): Promise<ResealOutcome> {
  steps.log(
    '[PIN_RESEAL] the account PIN was reset elsewhere - re-sealing this device under the new one'
  );
  if (!(await steps.pinRegistered())) {
    steps.log('[PIN_RESEAL] no PIN chosen on the account yet - nothing moved');
    return 'pin_not_chosen';
  }
  const salt = await steps.fetchSalt();
  const status = await steps.checkPin(await steps.computeVerifier(salt), salt);
  if (status === 'not-set') {
    steps.log('[PIN_RESEAL] the server holds no PIN any more - nothing moved');
    return 'pin_not_chosen';
  }
  if (status === 'stale-salt') {
    steps.log('[PIN_RESEAL] the salt moved between the read and the check - nothing moved');
    return 'salt_moved';
  }
  if (status !== 'ok') {
    steps.log(`[PIN_RESEAL] the server answered ${status} - not the new PIN, nothing moved`);
    return 'pin_mismatch';
  }
  const newKey = await steps.deriveNewKey(salt);
  const oldKey = steps.currentKey();
  if (newKey === oldKey) {
    steps.log('[PIN_RESEAL] the state is already sealed under the new PIN - nothing to move');
    await recordSaltLogged(steps, salt);
    return 'not_needed';
  }
  await steps.reseal(oldKey, newKey);
  await recordSaltLogged(steps, salt);
  steps.log('[PIN_RESEAL] complete - this device keeps its history under the new PIN');
  return 'resealed';
}

/**
 * Records the salt once the stores are under it. A failed record does NOT undo a finished move: it is
 * accused, and only costs the gate its "reset elsewhere" reading until the next unlock writes it.
 */
async function recordSaltLogged(steps: ResealSteps, salt: string): Promise<void> {
  try {
    await steps.recordSalt(salt);
  } catch (e) {
    steps.log(
      `[PIN_RESEAL] ERROR: the salt the state is now sealed under was not recorded: ${String(e)}`
    );
  }
}
