/**
 * The rows of a TypeORM `query()` answer: an `UPDATE ... RETURNING` answers `[rows, affectedCount]`,
 * where a `SELECT` answers the rows alone - read by shape, as `openings/opening-reminders.ts` does.
 * A leaf module, imported by the bell's gates and the claims alike without a cycle.
 */
export function rowsOf<T>(result: unknown): T[] {
  if (!Array.isArray(result)) return [];
  if (result.length === 2 && Array.isArray(result[0]) && typeof result[1] === 'number') {
    return result[0] as T[];
  }
  return result as T[];
}
