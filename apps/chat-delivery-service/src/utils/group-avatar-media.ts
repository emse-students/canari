import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { mediaUrl, socialUrl } from '../internal/service-urls';

const logger = new Logger('GroupAvatar');

/** The media id shape a group stores (mirrors `setGroupImage`'s own check). */
const MEDIA_ID_SHAPE = /^[a-zA-Z0-9_-]{1,128}$/;

const headers = () => ({
  'content-type': 'application/json',
  'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
});

/** The holder name this service pins under in media-service. */
export const AVATAR_PIN_HOLDER = 'group-avatar';

/** A pin older than this is NOMINATED to the reaper (ms); each request is bounded by seconds. */
export const AVATAR_PIN_REAP_AFTER_MS = 15 * 60_000;

/** How often the reaper runs (ms). */
export const AVATAR_PIN_REAP_EVERY_MS = 15 * 60_000;

/** One call of media-service's citation-pin route; an answer that is not an answer is a 503. */
async function pinRoute(
  body: Record<string, unknown>,
  what: string
): Promise<{ pinned?: unknown; released?: unknown; pins?: unknown }> {
  try {
    const res = await fetch(mediaUrl('media/internal/citation-pin'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ holder: AVATAR_PIN_HOLDER, ...body }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`media-service answered ${res.status}`);
    return (await res.json()) as { pinned?: unknown; released?: unknown; pins?: unknown };
  } catch (err) {
    logger.error(
      `[GROUP_AVATAR] ${what} could not be done: ${err instanceof Error ? err.message : String(err)}`
    );
    throw new ServiceUnavailableException('The image could not be checked, try again');
  }
}

/**
 * PINS the public image `mediaId` for `token` BEFORE a group row is written (the first half of the
 * reserve-before-write protocol): true only when `userId` uploaded it and it is still stored. The
 * pin is also the ownership check, so a group only ever names a picture its member put there, and
 * while it stands no delete is reserved or applied for the id - the upload-to-reference gap is
 * closed, not healed. The caller releases it ({@link releaseAvatarPin}) once the row is written or
 * the write failed. An answer that is not an answer is the 503 the client retries - never a guess.
 */
export async function pinGroupAvatar(
  userId: string,
  mediaId: string,
  token: string
): Promise<boolean> {
  logger.log(`[GROUP_AVATAR] pinning ${mediaId} for ${userId.slice(0, 8)}...`);
  const out = await pinRoute(
    { action: 'pin', mediaIds: [mediaId], ownerId: userId, token },
    `the pin of ${mediaId}`
  );
  return Array.isArray(out.pinned) && out.pinned.includes(mediaId);
}

/**
 * Releases this call's pin once the group row is committed (the reference protects the object from
 * then on: every drain rescans the groups) or the write failed. FALSE means the pin was no longer
 * held - the reaper took it as abandoned - so the object may be gone and the caller must take its
 * write back. A release that cannot be made is the 503 (the caller takes the write back too, and
 * the reaper clears the pin).
 */
export async function releaseAvatarPin(mediaId: string, token: string): Promise<boolean> {
  logger.log(`[GROUP_AVATAR] releasing the pin of ${mediaId}`);
  const out = await pinRoute(
    { action: 'release', mediaIds: [mediaId], token },
    `the release of the pin of ${mediaId}`
  );
  return Array.isArray(out.released) && out.released.includes(mediaId);
}

/**
 * THE REAPER of abandoned pins: a request that died between pin and release (a crash, a restart)
 * leaves a pin that would keep the picture from ever being reclaimed. It lists the pins older than
 * {@link AVATAR_PIN_REAP_AFTER_MS} and decides each from the GROUP ROWS, the durable state: an id a
 * group names is `committed` (the write landed, the reference protects it), an id no group names is
 * `abandoned` (the write never landed; the daily reclaim finds the image). The age only nominates -
 * and a live request wrongly reaped notices at its own release (it reads FALSE) and takes its write
 * back, so a wrong guess costs one retry, never a dangling reference.
 *
 * `citedIds` answers which of the ids some group row names. Never throws: a failure is logged.
 */
export async function reapAvatarPins(
  citedIds: (ids: string[]) => Promise<Set<string>>
): Promise<{ committed: number; abandoned: number; failed: number }> {
  const summary = { committed: 0, abandoned: 0, failed: 0 };
  logger.log('[GROUP_AVATAR] reaping stale avatar pins');
  try {
    const listed = await pinRoute(
      { action: 'list', olderThanMs: AVATAR_PIN_REAP_AFTER_MS, limit: 200 },
      'the pin list'
    );
    const pins = (Array.isArray(listed.pins) ? listed.pins : []) as Array<{
      mediaId: string;
      token: string;
    }>;
    if (pins.length === 0) return summary;
    const cited = await citedIds(pins.map((p) => p.mediaId));
    for (const pin of pins) {
      try {
        await pinRoute(
          { action: 'release', mediaIds: [pin.mediaId], token: pin.token },
          `the reaping of ${pin.mediaId}`
        );
        if (cited.has(pin.mediaId)) {
          summary.committed += 1;
          logger.log(`[GROUP_AVATAR] ${pin.mediaId}: a group names it, pin released (committed)`);
        } else {
          summary.abandoned += 1;
          logger.warn(`[GROUP_AVATAR] ${pin.mediaId}: no group names it, pin released (abandoned)`);
        }
      } catch {
        // pinRoute already logged at error; the next run lists it again.
        summary.failed += 1;
      }
    }
  } catch {
    summary.failed += 1;
  }
  return summary;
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
