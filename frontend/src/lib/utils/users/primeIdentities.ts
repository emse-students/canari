import { avatarPhotoPresence } from '$lib/utils/avatarPresence';
import { Log } from '$lib/utils/Log';
import { isUuidLike } from '$lib/utils/uuidShape';
import { resolveUserDisplayName } from './displayName';

/**
 * THE ONE OWNER OF "WHO ARE THESE PEOPLE" AT BOOT.
 *
 * WHY (owner's Firefox console, production 1.6.8, 2026-11-09): a cold boot sent ten
 * `GET /api/users/batch` and ten `GET /api/users/avatar-presence`, each pair for a different handful
 * of ids. Both endpoints already coalesce the asks of ONE turn of the event loop; the ten pairs are
 * ten turns, because every surface (a conversation tile, a member row) asks for its own person when
 * IT mounts. A wider window would be a clock; the cure is to ask once, from the place that already
 * KNOWS the whole list: the restore that has just seeded every conversation row.
 *
 * It asks through the very functions each surface uses ({@link resolveUserDisplayName},
 * {@link avatarPhotoPresence}), so the rules those hold - a cached name is not asked again, an id in
 * flight is joined, 100 ids at most per request - apply unchanged, and a surface that mounts after
 * this call JOINS what is in flight or finds the answer in. Nothing is stored here.
 *
 * Call it synchronously with the whole list: the two coalescers send everything asked in one turn
 * as one request per 100 ids.
 *
 * @param ids user ids, in any case, duplicates and non-users tolerated
 * @param owner who asks, for the log line
 * @returns how many distinct ids were asked about
 */
export function primeIdentities(ids: Iterable<string>, owner: string): number {
  const distinct = new Set<string>();
  let skipped = 0;
  for (const raw of ids) {
    const id = raw.trim().toLowerCase();
    // A group id, the system sender or an empty string is no account: asking could only 404.
    if (!isUuidLike(id)) {
      skipped++;
      continue;
    }
    distinct.add(id);
  }
  if (distinct.size === 0) {
    Log.d('PrimeIdentities', `${owner}: nobody to ask about (${skipped} id(s) are not accounts)`);
    return 0;
  }
  Log.d(
    'PrimeIdentities',
    `${owner}: asking once for ${distinct.size} account(s) (${skipped} id(s) are not accounts)`
  );
  for (const id of distinct) {
    // Never throws (a refusal resolves to a label), but an escape would be an unhandled rejection
    // out of a boot path: it is logged, not swallowed.
    resolveUserDisplayName(id).catch((e: unknown) => {
      Log.d('PrimeIdentities', `${owner}: the name of one account did not resolve: ${String(e)}`);
    });
    avatarPhotoPresence(id).catch((e: unknown) => {
      Log.d('PrimeIdentities', `${owner}: the photo of one account was not told: ${String(e)}`);
    });
  }
  return distinct.size;
}
