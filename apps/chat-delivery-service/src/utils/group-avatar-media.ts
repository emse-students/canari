import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { mediaUrl, socialUrl } from '../internal/service-urls';

const logger = new Logger('GroupAvatar');

/** The media id shape a group stores (mirrors `setGroupImage`'s own check). */
const MEDIA_ID_SHAPE = /^[a-zA-Z0-9_-]{1,128}$/;

const headers = () => ({
  'content-type': 'application/json',
  'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
});

/**
 * Tells social-service's delete queue that `mediaId` is about to be cited by a group, BEFORE the
 * ownership check and the write: it takes the per-id lock the queue's drain takes (so a delete in
 * progress on that id finishes first) and un-queues the id. The caller then asks
 * {@link uploadedByCaller}, which finds a deleted object gone, and writes only if it still exists.
 * An answer that is not an answer is the 503 the client retries - a picture is never stored on a
 * claim that was not made.
 */
export async function claimAvatarReference(mediaId: string): Promise<void> {
  logger.log(`[GROUP_AVATAR] claiming ${mediaId} against the delete queue`);
  try {
    const res = await fetch(socialUrl('internal/media/claim-references'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ mediaIds: [mediaId] }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`social-service answered ${res.status}`);
  } catch (err) {
    logger.error(
      `[GROUP_AVATAR] ${mediaId} could not be claimed against the delete queue, the change is refused: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    throw new ServiceUnavailableException('The image could not be checked, try again');
  }
}

/**
 * Did `userId` upload the public image `mediaId`? Asked of media-service before a group stores the
 * id, so a group only ever names a picture its member put there. An answer that is not an answer
 * (media-service down, a 5xx, a malformed body) is the 503 the client retries - never a guess.
 */
export async function uploadedByCaller(userId: string, mediaId: string): Promise<boolean> {
  logger.log(`[GROUP_AVATAR] checking that ${userId.slice(0, 8)}... uploaded ${mediaId}`);
  let owned: unknown;
  try {
    const res = await fetch(mediaUrl('media/internal/owned-public'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ mediaIds: [mediaId], ownerId: userId }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`media-service answered ${res.status}`);
    owned = ((await res.json()) as { owned?: unknown }).owned;
  } catch (err) {
    logger.error(
      `[GROUP_AVATAR] ownership of ${mediaId} could not be read, the change is refused: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    throw new ServiceUnavailableException('The image could not be checked, try again');
  }
  return Array.isArray(owned) && owned.includes(mediaId);
}

/**
 * Hands the avatar a group no longer uses to social-service's delete queue. THIS SERVICE NEVER
 * DELETES: it names the id, and the queue's drain decides - it reads every reference itself (every
 * table of social-service and every group picture, this service's included) and only an id nothing
 * cites any more goes. So the replaced id is queued after the change committed, whatever else may
 * cite it.
 *
 * A failure is logged at error and swallowed: the replace has committed and must answer well; the
 * image stays stored and the daily reclaim lists it again.
 */
export async function queueAvatarRelease(
  oldMediaId: string | null | undefined,
  newMediaId: string | null
): Promise<'queued' | 'failed' | 'skipped'> {
  if (!oldMediaId || oldMediaId === newMediaId || !MEDIA_ID_SHAPE.test(oldMediaId)) {
    return 'skipped';
  }
  logger.log(`[GROUP_AVATAR] queueing the replaced avatar ${oldMediaId} for the delete queue`);
  try {
    const res = await fetch(socialUrl('internal/media/queue-delete'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ mediaIds: [oldMediaId], reason: 'group picture replaced' }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`social-service answered ${res.status}`);
    return 'queued';
  } catch (err) {
    logger.error(
      `[GROUP_AVATAR] ${oldMediaId} NOT queued, the daily reclaim finds it: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return 'failed';
  }
}
