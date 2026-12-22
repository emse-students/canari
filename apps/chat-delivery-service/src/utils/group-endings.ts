import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { GroupEndingReason } from '../entities/group-ending.entity';

const logger = new Logger('GroupEndings');

/** The most rows one read serves; `more` tells the device to ask again after it acknowledged. */
export const ENDED_FEED_PAGE = 500;

/** One conversation the feed says ended for the person. */
export interface EndedGroupEntry {
  groupId: string;
  reason: GroupEndingReason;
}

/** What `GET mls/users/:userId/ended-groups` answers. */
export interface EndedFeed {
  entries: EndedGroupEntry[];
  /** The highest ending id this answer covers (a decimal string); what the device acknowledges. */
  through: string;
  /** True when rows beyond this page remain: acknowledge, then ask again. */
  more: boolean;
  /** How many rows above the cursor this answer covers, dropped ones included: 0 owes no acknowledgement. */
  pending: number;
}

/**
 * Records, in the caller's transaction, that every ADMITTED member of `groupIds` just lost the
 * conversation to a deletion. Must run BEFORE the group's owned rows (the roster) are deleted: the
 * roster is where "who was a member" is read from. A seat still awaiting admission holds no banner
 * and is not recorded.
 *
 * @returns how many rows were written, for the caller's log line
 */
export async function recordGroupDeletions(
  manager: EntityManager,
  groupIds: string[]
): Promise<number> {
  if (groupIds.length === 0) return 0;
  // An INSERT answers its RETURNING rows (a DELETE or UPDATE answers `[rows, count]`).
  const rows = (await manager.query(
    `INSERT INTO dm_group_endings ("userId", "groupId", "reason")
     SELECT m."userId", m."groupId"::text, 'deleted'
       FROM dm_group_members m
      WHERE m."groupId" = ANY($1::uuid[]) AND m."awaitingAdmission" IS NOT TRUE
  RETURNING id`,
    [groupIds]
  )) as unknown[];
  logger.log(`[ENDINGS] deleted groups=${groupIds.length} recorded=${rows.length}`);
  return rows.length;
}

/**
 * Records, in the caller's transaction, that `userId`'s admitted seat in `groupId` is being removed
 * (an exclusion, or their own leave: the reader drops the second through the dismissal marker). Run
 * BEFORE the roster row is deleted.
 *
 * @returns how many rows were written (0 for a seat that never held a banner)
 */
export async function recordSeatRemoval(
  manager: EntityManager,
  groupId: string,
  userId: string
): Promise<number> {
  const rows = (await manager.query(
    `INSERT INTO dm_group_endings ("userId", "groupId", "reason")
     SELECT m."userId", m."groupId"::text, 'excluded'
       FROM dm_group_members m
      WHERE m."groupId" = $1::uuid AND m."userId" = $2 AND m."awaitingAdmission" IS NOT TRUE
  RETURNING id`,
    [groupId, userId]
  )) as unknown[];
  logger.log(
    `[ENDINGS] excluded group=${groupId} user=${userId.slice(0, 8)} recorded=${rows.length}`
  );
  return rows.length;
}

/**
 * The endings this DEVICE has not consumed, one per conversation, minus what no longer ended.
 *
 * A device's FIRST read creates its cursor at the person's current head and serves nothing: a
 * device that never held a banner is owed none of the past. After that the answer is every row
 * above the cursor. A row is dropped from the ANSWER (and still covered by `through`) when
 * - the person is a member of that group again (a Welcome re-admission: the conversation lives), or
 * - the person dismissed it themselves (their own device already purged it).
 *
 * Reading moves nothing: only {@link acknowledgeEndedFeed} advances the cursor.
 */
export async function readEndedFeed(
  manager: EntityManager,
  userId: string,
  deviceId: string
): Promise<EndedFeed> {
  logger.debug(`[ENDINGS] read user=${userId.slice(0, 8)} device=${deviceId.slice(0, 8)}`);
  await manager.query(
    `INSERT INTO dm_ended_feed_cursors ("userId", "deviceId", "ackedThrough")
     SELECT $1::varchar, $2::varchar, COALESCE(MAX(id), 0) FROM dm_group_endings WHERE "userId" = $1::varchar
     ON CONFLICT ("userId", "deviceId") DO NOTHING`,
    [userId, deviceId]
  );
  const [cursor] = (await manager.query(
    `SELECT "ackedThrough" FROM dm_ended_feed_cursors WHERE "userId" = $1 AND "deviceId" = $2`,
    [userId, deviceId]
  )) as Array<{ ackedThrough: string }>;
  const acked = String(cursor?.ackedThrough ?? '0');
  const rows = (await manager.query(
    `SELECT e.id, e."groupId", e."reason",
            EXISTS (SELECT 1 FROM dm_group_members m
                     WHERE m."userId" = e."userId" AND m."groupId"::text = e."groupId") AS "memberAgain",
            EXISTS (SELECT 1 FROM dm_user_dismissed_groups d
                     WHERE d."userId" = e."userId" AND d."groupId" = e."groupId") AS "dismissed"
       FROM dm_group_endings e
      WHERE e."userId" = $1 AND e.id > $2::bigint
      ORDER BY e.id
      LIMIT ${ENDED_FEED_PAGE + 1}`,
    [userId, acked]
  )) as Array<{
    id: string;
    groupId: string;
    reason: GroupEndingReason;
    memberAgain: boolean;
    dismissed: boolean;
  }>;
  const more = rows.length > ENDED_FEED_PAGE;
  const page = more ? rows.slice(0, ENDED_FEED_PAGE) : rows;
  const through = page.length > 0 ? String(page[page.length - 1].id) : acked;
  const served = new Map<string, EndedGroupEntry>();
  for (const r of page) {
    if (r.memberAgain || r.dismissed) {
      logger.debug(
        `[ENDINGS] drop group=${r.groupId} memberAgain=${r.memberAgain} dismissed=${r.dismissed}`
      );
      served.delete(r.groupId);
      continue;
    }
    served.set(r.groupId, { groupId: r.groupId, reason: r.reason });
  }
  logger.log(
    `[ENDINGS] served user=${userId.slice(0, 8)} rows=${page.length} entries=${served.size} through=${through} more=${more}`
  );
  return { entries: [...served.values()], through, more, pending: page.length };
}

/**
 * Advances a device's cursor to `through` (never backwards, never past the person's newest ending,
 * so a stray value cannot skip rows that do not exist yet), then prunes the rows every device of the
 * person has consumed.
 *
 * @returns the cursor after the call
 */
export async function acknowledgeEndedFeed(
  manager: EntityManager,
  userId: string,
  deviceId: string,
  through: string
): Promise<string> {
  logger.log(
    `[ENDINGS] ack user=${userId.slice(0, 8)} device=${deviceId.slice(0, 8)} through=${through}`
  );
  const [rows] = (await manager.query(
    `UPDATE dm_ended_feed_cursors c
        SET "ackedThrough" = GREATEST(c."ackedThrough",
              LEAST($3::bigint, (SELECT COALESCE(MAX(id), 0) FROM dm_group_endings WHERE "userId" = $1))),
            "updatedAt" = now()
      WHERE c."userId" = $1 AND c."deviceId" = $2
  RETURNING c."ackedThrough"`,
    [userId, deviceId, through]
  )) as [Array<{ ackedThrough: string }>, number];
  const after = String(rows[0]?.ackedThrough ?? '0');
  await manager.query(
    `DELETE FROM dm_group_endings
      WHERE "userId" = $1
        AND id <= (SELECT MIN("ackedThrough") FROM dm_ended_feed_cursors WHERE "userId" = $1)`,
    [userId]
  );
  return after;
}
