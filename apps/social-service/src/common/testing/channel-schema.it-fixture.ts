/**
 * THE SIDE TABLES A CHANNEL-SERVICE INTEGRATION SPEC MUST CREATE ITSELF - ONE LIST, FOR EVERY SPEC.
 *
 * These specs build their schema with `ds.synchronize()` over the entities they list, so a table that
 * only a migration creates is absent unless the spec applies it. `ChannelService` writes to each of
 * them on its send, read, leave and removal paths, so a spec that drives one of those paths needs all
 * of them: a table added here reaches every spec at once instead of failing each one separately with
 * `relation "..." does not exist` (the way migration 203 did, 2026-12-08).
 *
 * Add a migration to `CHANNEL_SIDE_TABLE_MIGRATIONS` when `ChannelService` starts writing to a table
 * that no entity of the specs declares. Every file is idempotent (`IF NOT EXISTS`), so applying the list
 * twice is harmless.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const read = (file: string): string =>
  readFileSync(join(__dirname, '..', '..', 'migrations', file), 'utf8');

/** `distribution_departures`: every removal's roster write records into it. */
export const DEPARTURES_MIGRATION = read('108_distribution_departures.sql');

/** `channel_unread_mentions`: written by a send, swept by a read, deleted by a leave. */
export const MENTIONS_MIGRATION = read('203_channel_unread_mentions.sql');

/** `media_delete_outbox`: a community image write claims its id (locks it, un-queues it) first. */
export const MEDIA_OUTBOX_MIGRATION = [
  read('205_media_delete_outbox.sql'),
  read('278_media_delete_outbox_cause.sql'),
].join('\n');

/** In dependency order. */
export const CHANNEL_SIDE_TABLE_MIGRATIONS = [
  DEPARTURES_MIGRATION,
  MENTIONS_MIGRATION,
  MEDIA_OUTBOX_MIGRATION,
];

/** Creates every side table in the spec's schema, after `ds.synchronize()` made channels and messages. */
export async function applyChannelSideTables(
  query: (sql: string) => Promise<unknown>
): Promise<void> {
  for (const sql of CHANNEL_SIDE_TABLE_MIGRATIONS) await query(sql);
}
