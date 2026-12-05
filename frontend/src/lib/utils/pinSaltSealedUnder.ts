import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * WHICH PIN SALT THIS DEVICE'S LOCAL STATE IS SEALED UNDER, kept beside it (owner, 2026-12-02).
 *
 * On a PIN-derived build (web, desktop) the device key is PBKDF2 of the PIN with the SERVER's salt.
 * A PIN CHANGED elsewhere keeps the salt, so the old PIN still derives the old key here and the
 * "ancien PIN" recovery works. A PIN RESET elsewhere deletes the salt and the next PIN mints a new
 * one: the old key is underivable for good (the old salt is cached nowhere, on purpose), and the
 * recovery can only fail. The gate tells the two apart by comparing the salt this record names with
 * the account's salt now - {@link sealedStateCause}.
 *
 * The record is the fingerprint of the salt (`pinSaltFingerprint`, SHA-256 hex), never the salt, and
 * it is written only once a state OPENED under it (a session went live, or a re-seal finished), so a
 * reset that has not reached this device's state yet cannot overwrite it.
 */

/** Records that `userId`'s local state opened under the salt whose fingerprint is `saltFingerprint`. */
export function notePinSaltSealedUnder(
  storage: Pick<Storage, 'setItem'>,
  userId: string,
  saltFingerprint: string
): void {
  storage.setItem(ACCOUNT_KEY.pinSaltSealedUnder(userId), saltFingerprint);
}

/**
 * Drops `userId`'s record - the at-rest key settled on the hardware-held key, which no salt seals.
 */
export function forgetPinSaltSealedUnder(
  storage: Pick<Storage, 'removeItem'>,
  userId: string
): void {
  storage.removeItem(ACCOUNT_KEY.pinSaltSealedUnder(userId));
}

/** The fingerprint `userId`'s local state was last opened under, or `null` when none was recorded. */
export function readPinSaltSealedUnder(
  storage: Pick<Storage, 'getItem'>,
  userId: string
): string | null {
  return storage.getItem(ACCOUNT_KEY.pinSaltSealedUnder(userId));
}

/**
 * Why a state the accepted PIN does not open will not open, from the two salts:
 *
 * - `reset_elsewhere` - the state was sealed under ANOTHER salt: the account's PIN was reset since;
 *   no PIN can derive its key any more.
 * - `changed_elsewhere` - the same salt: the PIN was changed since (or the state is damaged); the old
 *   PIN may still open it.
 * - `unknown` - no record (a state sealed by a build before the record, or a record lost): the old
 *   reading holds, and the caller says it could not tell.
 */
export function sealedStateCause(
  recorded: string | null,
  current: string
): 'reset_elsewhere' | 'changed_elsewhere' | 'unknown' {
  if (recorded === null) return 'unknown';
  return recorded === current ? 'changed_elsewhere' : 'reset_elsewhere';
}
