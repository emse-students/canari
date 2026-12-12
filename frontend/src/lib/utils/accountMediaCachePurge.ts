import { isTauriRuntime } from '$lib/utils/openExternal';
import { clearMediaCache } from '$lib/utils/deviceStorage';
import { otherAccountInLocalStorage, otherAccountOnInstall } from '$lib/utils/installAccounts';
import { dropIdleMediaBlobUrls } from '$lib/utils/mediaBlobCache';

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
 * THE ANSWER FAILS CLOSED, and is read from the WIDEST source: every per-account `localStorage` key
 * family (not the device-id key alone, so an account that signed in without recording a device id
 * counts), plus the native side on Tauri. An unreadable store or an unanswerable native call means
 * "another account may be here", logged at warn, and the caches are kept.
 *
 * The idle in-memory blob URLs (decrypted and raw media) are revoked with the buckets; the logo pool
 * keeps nothing idle (`evictDelayMs: 0`), and a URL still held is dropped by its holder on release.
 *
 * @param tag the caller's log tag
 * @returns whether the caches were emptied (false: another account here, nothing was touched)
 * @throws when a bucket could not be deleted, so the caller's step reports the failure
 */
export async function purgeMediaCachesOfAccount(userId: string, tag: string): Promise<boolean> {
  console.log(`${tag} deciding whether the device media caches can be emptied`);
  // FAIL CLOSED: any doubt is "shared". The ledger holds sole copies, so emptying it for the wrong
  // reason is unrecoverable, while keeping it only costs bytes the cap already bounds.
  const storageShared = otherAccountInLocalStorage(userId, tag);
  const nativeShared = isTauriRuntime() ? await otherAccountOnInstall(userId, tag) : false;
  const shared = storageShared || nativeShared;
  if (shared) {
    console.log(
      `${tag} another account lives on this install - the media caches are device-wide and unattributed, KEPT (capped)`
    );
    return false;
  }
  await clearMediaCache();
  dropIdleMediaBlobUrls();
  console.log(`${tag} media caches emptied (ciphertexts, ledger, association logos)`);
  return true;
}
