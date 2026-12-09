import { Logger } from '@nestjs/common';
import { mediaUrl } from '../internal/service-urls';

const logger = new Logger('GroupAvatar');

/** The media id shape a group stores (mirrors `setGroupImage`'s own check). */
const MEDIA_ID_SHAPE = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * Deletes the stored image a group avatar no longer uses (owner, 2026-12-09: a replaced public
 * image is deleted, never left in the bucket).
 *
 * `oldMediaId` is the id THIS group's row stored, never one a client named, and it is deleted only
 * when `stillCited` (a count of groups still storing it) says none does. The media-service route is
 * allowlisted to public assets, so anything else is refused there.
 *
 * A failure is logged at error and swallowed: the replace has already committed and must answer
 * well. It is not lost - the id is now cited by no row, which is exactly what social-service's daily
 * reclaim (`MediaDeleteOutbox.reclaimPublicImages`) lists and queues.
 */
export async function releaseGroupAvatar(
  oldMediaId: string | null | undefined,
  newMediaId: string | null,
  stillCited: (mediaId: string) => Promise<number>
): Promise<'released' | 'kept' | 'failed' | 'skipped'> {
  if (!oldMediaId || oldMediaId === newMediaId || !MEDIA_ID_SHAPE.test(oldMediaId)) {
    return 'skipped';
  }
  logger.log(`[GROUP_AVATAR] releasing the replaced avatar ${oldMediaId}`);
  try {
    if ((await stillCited(oldMediaId)) > 0) {
      logger.warn(`[GROUP_AVATAR] ${oldMediaId} is still stored by another group - kept`);
      return 'kept';
    }
    const res = await fetch(mediaUrl('media/internal/public-asset-delete'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
      },
      body: JSON.stringify({ mediaIds: [oldMediaId] }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`media-service answered ${res.status}`);
    logger.log(`[GROUP_AVATAR] ${oldMediaId} delete confirmed`);
    return 'released';
  } catch (err) {
    logger.error(
      `[GROUP_AVATAR] ${oldMediaId} NOT deleted, the daily reclaim finds it: ${
        err instanceof Error ? err.message : String(err)
      }`
    );
    return 'failed';
  }
}
