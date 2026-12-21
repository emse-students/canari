import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { SealedStateRecord } from './entities/sealed-state-record.entity';

const log = new Logger('SealedStateDeletion');

/**
 * Deletes a community's sealed state records (migration 220: no foreign key, so named by hand).
 *
 * LOCK ORDER (sealed-names E1b, the one order): the plaintext rows BEFORE `sealed_state_records` -
 * the workspace row, then every salon row in id order, then the records. A record's confirm holds
 * the workspace or salon row `FOR SHARE` and then locks its record, so deleting the records first
 * and the rows after was a 40P01 cycle. Both locks are `FOR UPDATE` because the deletion removes
 * those rows in the same transaction. The caller holds the community removal lock already.
 */
export async function deleteCommunitySealedStateRecords(
  mgr: EntityManager,
  workspaceId: string
): Promise<void> {
  log.debug(
    `deleteCommunitySealedStateRecords workspace=${workspaceId}: locking rows then records`
  );
  await mgr.query(`SELECT 1 FROM channel_workspaces WHERE "id" = $1 FOR UPDATE`, [workspaceId]);
  await mgr.query(`SELECT 1 FROM channels WHERE "workspaceId" = $1 ORDER BY "id" FOR UPDATE`, [
    workspaceId,
  ]);
  await mgr.delete(SealedStateRecord, { workspaceId });
}

/** A salon's sealed record: the salon row `FOR UPDATE` first (the one lock order), then the records. */
export async function deleteSalonSealedStateRecords(
  mgr: EntityManager,
  channelId: string
): Promise<void> {
  log.debug(`deleteSalonSealedStateRecords channel=${channelId}: locking row then records`);
  await mgr.query(`SELECT 1 FROM channels WHERE "id" = $1 FOR UPDATE`, [channelId]);
  await mgr.delete(SealedStateRecord, { channelId });
}
