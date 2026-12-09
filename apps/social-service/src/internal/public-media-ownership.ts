import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { mediaUrl } from './service-urls';

const logger = new Logger('PublicMediaOwnership');

/**
 * Which of `mediaIds` is NOT a public image `ownerId` uploaded (`POST media/internal/owned-public`,
 * read-only): the proof a row that stores a client-named PUBLIC image id needs, since ids are not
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
    throw new ServiceUnavailableException('The image could not be checked, try again');
  }
  const ownedSet = new Set(owned as string[]);
  return unique.filter((id) => !ownedSet.has(id));
}
