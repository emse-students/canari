import { ForbiddenException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { lockMediaReferences } from './media-delete-outbox';
import { mediaUrl } from './service-urls';
import { internalAreaRefusal } from '../common/internal-refusal-codes';
import { associationRefusal } from '../common/association-refusal-codes';

const logger = new Logger('PublicMediaOwnership');

/**
 * Which of `mediaIds` is NOT a public image `ownerId` uploaded (`POST media/internal/owned-public`):
 * the proof a row that stores a client-named PUBLIC image id needs, since ids are not
 * secrets and the row's later replacement queues the object for deletion.
 *
 * An answer that is not an answer (media-service down, a non-2xx, a malformed body) THROWS the 503
 * the client retries: a picture is never stored on trust. The same rule chat-delivery asks for a
 * group picture ({@link MediaService.ownedPublicBy} is the one implementation).
 */
export async function refusedPublicMediaOf(mediaIds: string[], ownerId: string): Promise<string[]> {
  const unique = [...new Set(mediaIds)];
  logger.log(`[PUBLIC_MEDIA] checking ${unique.length} id(s) for ${ownerId.slice(0, 8)}...`);
  let owned: unknown;
  try {
    const res = await fetch(mediaUrl('media/internal/owned-public'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
      },
      body: JSON.stringify({ mediaIds: unique, ownerId }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`media-service answered ${res.status}`);
    owned = ((await res.json()) as { owned?: unknown }).owned;
    if (!Array.isArray(owned)) throw new Error('media-service answered no owned list');
  } catch (err) {
    logger.error(
      `[PUBLIC_MEDIA] ownership could not be read, the change is refused: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    throw new ServiceUnavailableException(internalAreaRefusal('IMAGE_UNCHECKABLE'));
  }
  const ownedSet = new Set(owned as string[]);
  return unique.filter((id) => !ownedSet.has(id));
}

/**
 * THE CITATION OF A CLIENT-NAMED PUBLIC IMAGE, for a writer that has a transaction: lock, then
 * cite, then (the caller) write. Takes the media-ref locks in ONE sorted batch
 * ({@link lockMediaReferences}), then asks media-service for ownership, which is also the CITATION
 * CALL of the delete protocol (it clears a reservation a drain made for the id). Throws the 403 when
 * any id is not the actor's upload and the 503 when media-service gave no answer; either rolls the
 * caller's transaction back, so nothing is stored on an unverified id and no queued delete is ever
 * dropped by a refused request.
 */
export async function citePublicMediaInTx(
  manager: Pick<EntityManager, 'query'>,
  log: Pick<Logger, 'log' | 'debug' | 'warn'>,
  mediaIds: string[],
  actorId: string,
  what: string
): Promise<void> {
  await lockMediaReferences(manager, log, mediaIds);
  const refused = await refusedPublicMediaOf(mediaIds, actorId);
  if (refused.length > 0) {
    log.warn(`[PUBLIC_MEDIA] ${what}: image refused, not uploaded by the actor`);
    throw new ForbiddenException(associationRefusal('IMAGE_NOT_YOURS'));
  }
}
