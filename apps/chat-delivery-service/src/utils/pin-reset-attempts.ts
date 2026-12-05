import type { Queryable } from './report-accusations';

/**
 * Deletes the PIN reset attempts (`pin_reset_attempt`, migration 060) recorded before the retention
 * window, and returns how many went.
 *
 * An attempt's fate matters while the attempt can still arrive or be settled: a request in flight
 * lives seconds, and a page that is gone settles its reset at the account's next sign-in. Past the
 * window a deleted row changes nothing a client can meet: a late `pin-reset` of a pruned attempt is
 * still conditional on a salt the reset deleted (`superseded`), and a settle that fences a pruned
 * `applied` attempt reads the salt changed and commits, as it would have. The prune is storage
 * hygiene on the database's clock, never a correctness path.
 */
export async function deletePinResetAttemptsPastRetention(
  db: Queryable,
  retentionMs: number
): Promise<number> {
  // TypeORM answers a DELETE on PostgreSQL as `[rows, rowCount]`.
  const [, removed] = (await db.query(
    `DELETE FROM pin_reset_attempt WHERE "createdAt" < now() - make_interval(secs => $1)`,
    [retentionMs / 1000]
  )) as [unknown[], number];
  return removed;
}
