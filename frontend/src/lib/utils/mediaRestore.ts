/**
 * Puts back, from this device's own ciphertext copy, a media the server's RETENTION took
 * (owner, 2026-12-10, charter principle 2: the essential is never lost).
 *
 * WHY THE TOUCH IS THE TRIGGER. A media opened from the local cache never reaches the media route,
 * so no `410` is ever seen by a device that holds the copy. The one request such a device makes is
 * the cache-hit report (`mediaTouch.ts`), and the server answers it with `restorable`: the ids whose
 * tombstone says TIME took them (`retention_expired`, `reel_expired`), read from the tombstone and
 * never from a message. A deliberate deletion is never in that list, so it stays gone.
 *
 * For each such id the copy is posted back under the SAME id (`POST /api/media/restore/:id`). The
 * server judges again (idempotent: a second upload for a restored id writes nothing). Every outcome
 * is logged once; a refusal changes nothing on screen: the media is simply not on the server, as it
 * was before, and the next day's report tries again.
 */
import { appendLog } from './sessionLog';
import { CIPHER_CACHE_NAME, cipherCacheKey } from './mediaCacheLedger';
import { MEDIA_REQUEST_BODY_BUDGET_BYTES } from './mediaRequestLimits';

/** What one id's attempt came to, for the log and the specs. */
export type RestoreOutcome =
  | 'restored'
  | 'already'
  | 'no-copy'
  | 'too-large'
  | 'refused'
  | 'failed';

/** Reads this device's copy of a media, or `null` when it holds none (or cannot be read). */
async function readLocalCopy(baseUrl: string, mediaId: string): Promise<ArrayBuffer | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const cache = await caches.open(CIPHER_CACHE_NAME);
    const hit = await cache.match(cipherCacheKey(baseUrl, mediaId));
    if (!hit) return null;
    const bytes = await hit.arrayBuffer();
    return bytes.byteLength > 0 ? bytes : null;
  } catch (err) {
    appendLog(`[MEDIA_RESTORE] ${mediaId}: the local copy could not be read: ${String(err)}`);
    return null;
  }
}

/**
 * Re-uploads the local copy of each id the server named restorable. Never throws: it runs after a
 * touch that already succeeded, and nothing rendering waits on it.
 *
 * @returns the outcome per id (the log carries the same)
 */
export async function restoreFromLocalCopies(
  mediaIds: string[],
  baseUrl: string,
  getToken: () => Promise<string>
): Promise<Record<string, RestoreOutcome>> {
  const outcomes: Record<string, RestoreOutcome> = {};
  appendLog(`[MEDIA_RESTORE] ${mediaIds.length} media taken by retention, checking local copies`);
  for (const mediaId of mediaIds) {
    outcomes[mediaId] = await restoreOne(mediaId, baseUrl, getToken);
  }
  return outcomes;
}

async function restoreOne(
  mediaId: string,
  baseUrl: string,
  getToken: () => Promise<string>
): Promise<RestoreOutcome> {
  const copy = await readLocalCopy(baseUrl, mediaId);
  if (!copy) {
    appendLog(`[MEDIA_RESTORE] ${mediaId}: no local copy, nothing to put back`);
    return 'no-copy';
  }
  if (copy.byteLength > MEDIA_REQUEST_BODY_BUDGET_BYTES) {
    // The restore route is a single request; a larger media stays "no longer available".
    appendLog(
      `[MEDIA_RESTORE] ${mediaId}: ${copy.byteLength} bytes is over one request, not restored`
    );
    return 'too-large';
  }
  try {
    const form = new FormData();
    form.append('file', new Blob([copy], { type: 'application/octet-stream' }), 'blob');
    const res = await fetch(
      `${baseUrl.replace(/\/$/, '')}/api/media/restore/${encodeURIComponent(mediaId)}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${await getToken()}` },
        body: form,
      }
    );
    if (!res.ok) {
      appendLog(`[MEDIA_RESTORE] ${mediaId}: refused by the server (${res.status}), left gone`);
      return 'refused';
    }
    const answer = (await res.json().catch(() => ({}))) as { restored?: boolean };
    if (answer.restored === false) {
      appendLog(`[MEDIA_RESTORE] ${mediaId}: the server already holds it`);
      return 'already';
    }
    appendLog(
      `[MEDIA_RESTORE] ${mediaId}: restored from the local copy (${copy.byteLength} bytes)`
    );
    return 'restored';
  } catch (err) {
    appendLog(`[MEDIA_RESTORE] ${mediaId}: the re-upload failed: ${String(err)}`);
    return 'failed';
  }
}
