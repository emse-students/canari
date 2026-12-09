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
 * Did `userId` upload the public image `mediaId`? Asked of media-service before a group stores the
 * id, so a group only ever names a picture its member put there. THE ASK IS ALSO A CITATION:
 * media-service clears any delete reservation on the id when it answers, which is why the caller
 * asks it a second time AFTER the write (this service holds no lock the delete queue shares). An answer that is not an answer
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
