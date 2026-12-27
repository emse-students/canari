import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The migration that gave a nickname report its carried text (and the nickname its clear revision). */
const REPORT_CARRY_MIGRATION = '259_community_nickname_revision_and_report_carry.sql';

/**
 * MIGRATION 259 FOR AN INTEGRATION SUITE THAT BUILDS ITS SCHEMA BY HAND: the `carriedText` column of
 * `content_reports` (and `nicknameRev` of `channel_members`), run from the migration file itself.
 *
 * The report entity names `carriedText` in every SELECT TypeORM builds, so any suite that creates
 * `content_reports` itself and then reads reports through `ModerationService` or the entity fails
 * with "column r.carriedText does not exist" unless it applies this. Call it AFTER the suite created
 * `content_reports` and `channel_members` (the migration alters both).
 *
 * Without the file's `SET lock_timeout`: it is a SESSION setting, and on a suite's pooled connection
 * it would outlive the migration and cut short a later statement that waits on a lock by design.
 */
export async function applyReportCarryMigration(db: {
  query: (sql: string) => Promise<unknown>;
}): Promise<void> {
  const sql = readFileSync(
    join(__dirname, '..', '..', 'migrations', REPORT_CARRY_MIGRATION),
    'utf8'
  ).replace(/^SET lock_timeout = '5s';$/m, '');
  await db.query(sql);
}
