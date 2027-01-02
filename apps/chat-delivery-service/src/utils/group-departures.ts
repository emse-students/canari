import type { EntityManager } from 'typeorm';

/** The most departures one group answers a roster read with, newest first. */
export const DEPARTURES_PER_GROUP = 50;

/** One self-leave as `POST mls/group-rosters` serves it. */
export interface ServedDeparture {
  userId: string;
  noticeId: string;
  /** Ms since the epoch. */
  leftAt: number;
}

/**
 * The self-leaves (`GroupDeparture`) of each of `groupIds` since `callerId`'s seat was created: a
 * person who joined later never saw the leaver, so no line is owed to them. Filtered and bounded in
 * SQL, so a long-lived group costs no more than {@link DEPARTURES_PER_GROUP} rows.
 */
export async function readDeparturesFor(
  manager: EntityManager,
  groupIds: string[],
  callerId: string
): Promise<Record<string, ServedDeparture[]>> {
  const departed: Record<string, ServedDeparture[]> = {};
  if (groupIds.length === 0) return departed;
  const rows = (await manager.query(
    `SELECT "groupId", "userId", "noticeId", "leftAt" FROM (
       SELECT d."groupId", d."userId", d."noticeId", d."leftAt",
              row_number() OVER (PARTITION BY d."groupId" ORDER BY d."leftAt" DESC) AS nth
         FROM dm_group_departures d
         JOIN dm_group_members m ON m."groupId" = d."groupId" AND m."userId" = $2
        WHERE d."groupId" = ANY($1::uuid[]) AND d."userId" <> $2 AND d."leftAt" > m."joinedAt"
     ) newest
     WHERE nth <= $3`,
    [groupIds, callerId, DEPARTURES_PER_GROUP]
  )) as Array<{ groupId: string; userId: string; noticeId: string; leftAt: Date }>;
  for (const row of rows) {
    (departed[row.groupId] ??= []).push({
      userId: row.userId,
      noticeId: row.noticeId,
      leftAt: row.leftAt.getTime(),
    });
  }
  return departed;
}
