import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * THE MODERATION JOURNAL'S TABLE FOR AN INTEGRATION SUITE: migration 195 itself, run on the suite's
 * connection (its search path), so a suite whose code path takes a moderation act - which journals
 * itself in the act's transaction (`moderation/moderation-journal.ts`) - builds the very table
 * production has, its CHECKs and its partial unique index included.
 *
 * Without the file's `SET lock_timeout`: it is a SESSION setting, and on a suite's pooled connection
 * it would outlive the migration and cut short a later statement that waits on a lock by design.
 */
export async function createModerationJournal(db: {
  query: (sql: string) => Promise<unknown>;
}): Promise<void> {
  const sql = readFileSync(
    join(__dirname, '..', '..', 'migrations', '195_moderation_journal.sql'),
    'utf8'
  ).replace(/^SET lock_timeout = '5s';$/m, '');
  await db.query(sql);
}
