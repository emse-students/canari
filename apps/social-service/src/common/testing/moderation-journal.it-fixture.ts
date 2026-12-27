import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The migrations that build the journal, in order: the table, then the community widening. */
const JOURNAL_MIGRATIONS = ['195_moderation_journal.sql', '257_community_moderation_journal.sql'];

/**
 * THE MODERATION JOURNAL'S TABLE FOR AN INTEGRATION SUITE: migrations 195 and 257 themselves, run on
 * the suite's connection (its search path), so a suite whose code path takes a moderation act - which
 * journals itself in the act's transaction (`moderation/moderation-journal.ts`) - builds the very
 * table production has, its CHECKs, its community column and its partial indexes included.
 *
 * Without the files' `SET lock_timeout`: it is a SESSION setting, and on a suite's pooled connection
 * it would outlive the migration and cut short a later statement that waits on a lock by design.
 */
export async function createModerationJournal(db: {
  query: (sql: string) => Promise<unknown>;
}): Promise<void> {
  for (const file of JOURNAL_MIGRATIONS) {
    const sql = readFileSync(join(__dirname, '..', '..', 'migrations', file), 'utf8').replace(
      /^SET lock_timeout = '5s';$/m,
      ''
    );
    await db.query(sql);
  }
}
