import { isTauriRuntime } from '$lib/utils/openExternal';
import { clearMediaCache } from '$lib/utils/deviceStorage';
import { otherAccountOnInstall, recordedDeviceIds } from '$lib/utils/installAccounts';

/**
 * Empties the device's media caches (the encrypted-media ciphertext bucket, its ledger and the
 * association-logo bucket) when ONE account leaves the install: its deletion, or the revocation of
 * its device. A sign-out keeps them on purpose, like the rest of the state.
 *
 * WHY IT IS ALL-OR-NOTHING AND NOT SCOPED. Both buckets are keyed by a content (an encrypted media
 * id, a public logo id) and the ledger records bytes and times, never an owner: no entry can be
 * attributed to an account after the fact. So the purge runs only when NO other account lives on
 * the install, and is skipped (said, never silent) otherwise - another account keeps its cache,
 * which the member's cap and the logo cap keep bounded. User avatars are not in Cache Storage
 * (`userAvatarCache.ts` retired that bucket), so there is nothing of them to purge here.
 *
 * A cache is re-fetchable, EXCEPT a ciphertext the server no longer holds (the ledger's sole
 * copies): for a deleted or revoked account nobody can open it again, so dropping it is the point.
 *
 * @param tag the caller's log tag
 * @returns whether the caches were emptied (false: another account here, nothing was touched)
 * @throws when a bucket could not be deleted, so the caller's step reports the failure
 */
export async function purgeMediaCachesOfAccount(userId: string, tag: string): Promise<boolean> {
  console.log(`${tag} deciding whether the device media caches can be emptied`);
  const shared = isTauriRuntime()
    ? await otherAccountOnInstall(userId, tag)
    : recordedDeviceIds().some(([id]) => id !== userId);
  if (shared) {
    console.log(
      `${tag} another account lives on this install - the media caches are device-wide and unattributed, KEPT (capped)`
    );
    return false;
  }
  await clearMediaCache();
  console.log(`${tag} media caches emptied (ciphertexts, ledger, association logos)`);
  return true;
}
