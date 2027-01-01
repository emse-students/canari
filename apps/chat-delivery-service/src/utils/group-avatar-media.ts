import { ConflictException, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { Group } from '../entities/group.entity';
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

/** The timeout of every call this service makes to media-service or social-service (ms). */
export const AVATAR_CALL_TIMEOUT_MS = 5_000;

/**
 * The write of the group row must START within this long of the pin request starting (ms); a write
 * that would start later is refused before it runs ({@link writeGroupImageBounded}).
 */
export const AVATAR_WRITE_START_BUDGET_MS = 10_000;

/** The write's own statement timeout (ms), set in its transaction. */
export const AVATAR_WRITE_STATEMENT_TIMEOUT_MS = 5_000;

/**
 * The statements of the bounded write that each may take up to the statement timeout: `SET LOCAL`,
 * the locking `SELECT`, the `UPDATE` and the `COMMIT` (BEGIN and the wait for a connection fall inside the start budget).
 */
export const AVATAR_WRITE_STATEMENTS = 4;

/**
 * THE LONGEST A WRITER IS DESIGNED TO HOLD A PIN, derived from the bounds above and never from a
 * guess: the pin call and BEGIN fall inside the start budget, each of the write's statements is
 * bounded by the statement timeout, and the release by its call timeout.
 */
export const AVATAR_WRITER_MAX_LIFETIME_MS =
  AVATAR_WRITE_START_BUDGET_MS +
  AVATAR_WRITE_STATEMENTS * AVATAR_WRITE_STATEMENT_TIMEOUT_MS +
  AVATAR_CALL_TIMEOUT_MS;

/** Slack added on top of the lifetime before the reaper may act (clock and scheduling noise). */
export const AVATAR_PIN_REAP_MARGIN_MS = 10_000;

/**
 * A pin older than this is eligible for the reaper (ms): lifetime plus margin. The bounds make a
 * live writer outliving it a defect, and the writer's own revert on a lost pin is the backstop.
 */
export const AVATAR_PIN_REAP_AFTER_MS = AVATAR_WRITER_MAX_LIFETIME_MS + AVATAR_PIN_REAP_MARGIN_MS;

/**
 * Writes the group's picture inside the pin's proven lifetime: refused before it runs when the pin
 * request started more than {@link AVATAR_WRITE_START_BUDGET_MS} ago (the wait for a connection
 * counts), and bounded by a statement timeout once it runs. So a write can only land while its pin
 * is still guaranteed to stand ({@link AVATAR_WRITER_MAX_LIFETIME_MS}).
 */
export async function writeGroupImageBounded(
  manager: EntityManager,
  groupId: string,
  mediaId: string,
  pinStartedAt: number // a performance.now() reading
): Promise<LockedPicture | null> {
  logger.log(`[GROUP_AVATAR] writing ${mediaId} on group ${groupId}`);
  return manager.transaction(async (tx) => {
    const age = performance.now() - pinStartedAt;
    if (age > AVATAR_WRITE_START_BUDGET_MS) {
      logger.warn(
        `[GROUP_AVATAR] the write of ${mediaId} would start ${age} ms after its pin, refused`
      );
      throw new ServiceUnavailableException('The image change took too long, try again');
    }
    await tx.query(`SET LOCAL statement_timeout = ${AVATAR_WRITE_STATEMENT_TIMEOUT_MS}`);
    const previous = await lockPicture(tx, groupId);
    await tx.update(
      Group,
      { id: groupId },
      // DATED BY THE SERVER'S CLOCK, the one the frames' receipts use: the list then serves a date
      // every device compares to its own (an older client's set outranks the frames before it and
      // yields to the ones after), and a dated statement can never be outranked by an undated row.
      { imageMediaId: mediaId, imageSealed: false, imageAt: String(Date.now()) }
    );
    return previous;
  });
}

/** The picture a group row held at the instant a write took its lock. */
export interface LockedPicture {
  id: string | null;
  sealed: boolean;
  at: number | null;
}

/**
 * Reads the row's picture UNDER THE ROW LOCK (`FOR UPDATE`), in the write's own transaction: the
 * unlocked read a handler makes first is stale by the time a pin call and a write later, and the
 * picture to release (or to put back) is the one the row ACTUALLY held when this write replaced it.
 * `null` when the row is not there (or the driver answered no rows).
 */
async function lockPicture(
  tx: Pick<EntityManager, 'query'>,
  groupId: string
): Promise<LockedPicture | null> {
  const rows = (await tx.query(
    'SELECT "imageMediaId", "imageSealed", "imageAt" FROM "dm_groups" WHERE "id" = $1 FOR UPDATE',
    [groupId]
  )) as Array<{
    imageMediaId: string | null;
    imageSealed: boolean;
    imageAt: string | number | null;
  }> | null;
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row) {
    logger.warn(`[GROUP_AVATAR] group ${groupId} has no row to lock`);
    return null;
  }
  return {
    id: row.imageMediaId ?? null,
    sealed: row.imageSealed === true,
    at: row.imageAt === null || row.imageAt === undefined ? null : Number(row.imageAt),
  };
}

/**
 * The write of an old-client statement that names NO new object (the same id again, or a removal),
 * under the row lock: returns the picture the row held when it was replaced, so the release (and a
 * revert) act on the true previous one. The same id keeps the kind it has (never turning an encrypted
 * picture public); a removal clears the kind and is dated now. A row whose picture is no longer the
 * id this statement names (a change landed meanwhile) is a conflict, never a write.
 */
export async function writeGroupImagePlain(
  manager: EntityManager,
  groupId: string,
  mediaId: string | null
): Promise<LockedPicture | null> {
  logger.log(`[GROUP_AVATAR] plain write of ${mediaId ?? 'a removal'} on group ${groupId}`);
  return manager.transaction(async (tx) => {
    const previous = await lockPicture(tx, groupId);
    if (mediaId !== null && previous && previous.id !== mediaId) {
      logger.warn(
        `[GROUP_AVATAR] group ${groupId}: the row no longer names ${mediaId}, nothing written`
      );
      throw new ConflictException('The picture changed meanwhile, try again');
    }
    await tx.update(
      Group,
      { id: groupId },
      {
        imageMediaId: mediaId,
        imageSealed: mediaId !== null && previous?.sealed === true,
        // A removal by an older client is a statement like any other: dated now, so the list says
        // when the picture went and a device holding a newer-dated one is told apart.
        ...(mediaId === null ? { imageAt: String(Date.now()) } : {}),
      }
    );
    return previous;
  });
}

/** How often the reaper runs (ms). */
export const AVATAR_PIN_REAP_EVERY_MS = 15 * 60_000;

/** One call of media-service's citation-pin route; an answer that is not an answer is a 503. */
async function pinRoute(
  body: Record<string, unknown>,
  what: string
): Promise<{ pinned?: unknown; released?: unknown; tombstoned?: unknown; pins?: unknown }> {
  try {
    const res = await fetch(mediaUrl('media/internal/citation-pin'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ holder: AVATAR_PIN_HOLDER, ...body }),
      signal: AbortSignal.timeout(AVATAR_CALL_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`media-service answered ${res.status}`);
    return (await res.json()) as {
      pinned?: unknown;
      released?: unknown;
      tombstoned?: unknown;
      pins?: unknown;
    };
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
 * then on: every drain rescans the groups) or the write failed. `held` is the normal answer.
 * `tombstoned` means the object was deleted meanwhile (an account erasure of the uploader is the
 * designed case), `lost` means the pin vanished with the object still live, which only a broken
 * bound explains; both make the caller take its write back. A release that cannot be made is the
 * 503 (the caller takes the write back too, and the reaper clears the pin).
 */
export async function releaseAvatarPin(
  mediaId: string,
  token: string
): Promise<'held' | 'tombstoned' | 'lost'> {
  logger.log(`[GROUP_AVATAR] releasing the pin of ${mediaId}`);
  const out = await pinRoute(
    { action: 'release', mediaIds: [mediaId], token },
    `the release of the pin of ${mediaId}`
  );
  if (Array.isArray(out.released) && out.released.includes(mediaId)) return 'held';
  return Array.isArray(out.tombstoned) && out.tombstoned.includes(mediaId) ? 'tombstoned' : 'lost';
}

/**
 * THE REAPER of abandoned pins: a request that died between pin and release (a crash, a restart)
 * leaves a pin that would keep the picture from ever being reclaimed. It lists only the pins older
 * than {@link AVATAR_PIN_REAP_AFTER_MS}, which exceeds {@link AVATAR_WRITER_MAX_LIFETIME_MS} by a
 * margin: the writer is dead by its own bounded timeouts, and a live one wrongly reaped reverts. The
 * group rows then say how the dead request ended: an id a group names is `committed` (the write
 * landed, the reference protects it), an id no group names is `abandoned` (the write never landed;
 * the daily reclaim finds the image).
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
      signal: AbortSignal.timeout(AVATAR_CALL_TIMEOUT_MS),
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

/** One JSON call to a media-service internal route, refused as a 503 the client retries. */
async function mediaInternalCall(
  path: string,
  body: Record<string, unknown>,
  what: string
): Promise<Record<string, unknown>> {
  try {
    const res = await fetch(mediaUrl(path), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AVATAR_CALL_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`media-service answered ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  } catch (err) {
    logger.error(
      `[GROUP_AVATAR] ${what} could not be done: ${err instanceof Error ? err.message : String(err)}`
    );
    throw new ServiceUnavailableException('The image could not be checked, try again');
  }
}

/**
 * SEALED PICTURE, step 1: true only when `userId` uploaded the encrypted object `mediaId` (a citation
 * call, as the public pin is). A group only ever names a picture its member put there: an id is not a
 * secret, and a group that names someone else's object would later release it.
 */
export async function ownsSealedImage(userId: string, mediaId: string): Promise<boolean> {
  logger.log(`[GROUP_AVATAR] checking the sealed picture ${mediaId} is ${userId.slice(0, 8)}...'s`);
  const out = await mediaInternalCall(
    'media/internal/owned',
    { mediaIds: [mediaId], ownerId: userId },
    `the ownership check of ${mediaId}`
  );
  return Array.isArray(out.owned) && out.owned.includes(mediaId);
}

/**
 * SEALED PICTURE, step 2 (BEFORE the row is written): classes the object `archive`, so the idle sweep
 * never takes a picture a group shows. Written first because a failure after the row would leave a
 * picture that vanishes after its idle window; the opposite failure leaves an archived object no row
 * cites, which {@link releaseSealedImage} or the next replace releases.
 */
export async function keepSealedImage(mediaId: string): Promise<void> {
  logger.log(`[GROUP_AVATAR] keeping the sealed picture ${mediaId} (archive)`);
  await mediaInternalCall(
    'media/internal/retention-class',
    { mediaIds: [mediaId], retentionClass: 'archive' },
    `the archive class of ${mediaId}`
  );
}

/**
 * Hands a sealed picture no group shows any more back to the idle clock (`ephemeral`): the object is
 * encrypted and private, so the public delete queue never applies; the idle sweep takes it once no
 * device has held it for the retention window. Best-effort and logged: the row change has committed.
 */
export async function releaseSealedImage(
  oldMediaId: string | null | undefined,
  newMediaId: string | null
): Promise<'released' | 'failed' | 'skipped'> {
  if (!oldMediaId || oldMediaId === newMediaId || !MEDIA_ID_SHAPE.test(oldMediaId)) {
    return 'skipped';
  }
  logger.log(
    `[GROUP_AVATAR] releasing the replaced sealed picture ${oldMediaId} to the idle clock`
  );
  try {
    await mediaInternalCall(
      'media/internal/retention-class',
      { mediaIds: [oldMediaId], retentionClass: 'ephemeral' },
      `the release of ${oldMediaId}`
    );
    return 'released';
  } catch {
    // mediaInternalCall logged at error; the object stays archived, listed by the next classification pass.
    return 'failed';
  }
}

/** What a dated picture statement is judged against: the row's picture and its date. */
export interface PictureStatement {
  id: string | null;
  at: number | null;
}

/**
 * THE ORDER OF PICTURE STATEMENTS, the one the devices apply (`groupImage.ts` on the client): the
 * later server time wins, a tie goes to the larger id, and a removal (no id) is the smallest. A row
 * with no date (a picture an older client set) is older than any dated statement.
 */
export function pictureStatementSupersedes(
  held: PictureStatement,
  next: PictureStatement
): boolean {
  if (held.at === null) return true;
  const at = next.at ?? 0;
  if (at !== held.at) return at > held.at;
  return (next.id ?? '') > (held.id ?? '');
}

/** The answer of {@link writeDatedGroupImage}: whether the row took it, and what it held before. */
export interface DatedImageWrite {
  applied: boolean;
  previous: { id: string | null; sealed: boolean; at: number | null } | null;
}

/**
 * THE ROW FOLLOWS THE FRAME, never the other way round. The client sends the group frame first and
 * states its server time `at` here; the row takes the statement only when it is NEWER than the one it
 * holds ({@link pictureStatementSupersedes}), read and written under the row lock. Devices order the
 * same statements by the same rule, so the picture a member shows and the picture the row names are
 * the same object whatever the interleaving of two setters, and a frame that never arrived leaves
 * the row untouched (it is written after the delivery, not before).
 */
export async function writeDatedGroupImage(
  manager: EntityManager,
  groupId: string,
  mediaId: string | null,
  sealed: boolean,
  at: number
): Promise<DatedImageWrite> {
  return manager.transaction(async (tx) => {
    const rows = (await tx.query(
      'SELECT "imageMediaId", "imageSealed", "imageAt" FROM "dm_groups" WHERE "id" = $1 FOR UPDATE',
      [groupId]
    )) as Array<{
      imageMediaId: string | null;
      imageSealed: boolean;
      imageAt: string | number | null;
    }>;
    const row = rows?.[0];
    if (!row) {
      logger.warn(`[GROUP_AVATAR] group ${groupId} has no row, the statement is dropped`);
      return { applied: false, previous: null };
    }
    const previous = {
      id: row.imageMediaId ?? null,
      sealed: row.imageSealed === true,
      at: row.imageAt === null || row.imageAt === undefined ? null : Number(row.imageAt),
    };
    if (!pictureStatementSupersedes(previous, { id: mediaId, at })) {
      logger.log(
        `[GROUP_AVATAR] group ${groupId}: the statement ${mediaId ?? 'removal'} at ${at} is older than the row's, kept out`
      );
      return { applied: false, previous };
    }
    await tx.query(
      'UPDATE "dm_groups" SET "imageMediaId" = $2, "imageSealed" = $3, "imageAt" = $4 WHERE "id" = $1',
      [groupId, mediaId, mediaId !== null && sealed, at]
    );
    return { applied: true, previous };
  });
}
