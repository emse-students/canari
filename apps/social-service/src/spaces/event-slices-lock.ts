/**
 * THE ONE LOCK THAT SERIALISES EVERYTHING THAT DECIDES OR MOVES AN EVENT'S SPACE SLICES (WP-E).
 *
 * A decision names a governor (a foreign key that takes `KEY SHARE` on it), a governor change locks the
 * events of its spaces, an association delete locks the association and then its events: three families
 * of writers that each took their row locks in an order of their own and crossed (`40P01`), one path
 * after another. The cure is not a better order for each path but one transaction-scoped ADVISORY lock,
 * taken FIRST - before any row lock - by every transaction that decides a slice or changes which spaces
 * an event reaches. Those are rare human actions, so serialising them costs nothing measurable, and no
 * cycle can form among them by construction. The row locks stay, for correctness against every OTHER
 * writer, and are always taken UNDER this lock.
 *
 * Who takes it (`event-slices-lock.spec.ts` enumerates every caller of a slice writer, across files, and fails on one whose own transaction does not take it first):
 * validation, rejection, a date move and an edit (`AssociationsService.withEventLock`), a move decision,
 * a governor designated or an audience edited (`SpacesService`), a couple attached or detached
 * (`GridService`), an association deleted (`AssociationsService.remove`), a co-organiser accepted
 * (`CoorganisationService.lockFirst`), and the account erasure.
 */

/** The advisory-lock key of "event slices": the only one of its kind in the application. */
export const EVENT_SLICES_LOCK_KEY = 7_261_000_001;

/** The statement behind {@link lockEventSlices}. */
export const EVENT_SLICES_LOCK_SQL = 'SELECT pg_advisory_xact_lock($1::bigint)';

/**
 * Takes the event-slices lock for the rest of the transaction `db` runs in. THE FIRST STATEMENT of
 * every such transaction. Waiting here holds nothing, so it can never be part of a cycle.
 */
export async function lockEventSlices(db: {
  query: (sql: string, params?: unknown[]) => Promise<unknown>;
}): Promise<void> {
  await db.query(EVENT_SLICES_LOCK_SQL, [EVENT_SLICES_LOCK_KEY]);
}
