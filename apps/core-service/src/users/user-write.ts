import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import type { User } from './entities/user.entity';

/**
 * The user row a write was aimed at is not there any more: it was read, then deleted before the
 * write landed. A TYPE, so a caller that has a better answer than a 404 (the sign-in, whose answer
 * is the erasure's refusal) tells it apart without reading a message.
 */
export class UserRowGoneError extends NotFoundException {
  constructor(readonly userId: string) {
    super(`User #${userId} not found`);
  }
}

/** A user is created under an id that already has a row: refused, and that row is left alone. */
export class UserIdTakenError extends ConflictException {
  constructor(readonly userId: string) {
    super(`User #${userId} already exists`);
  }
}

/**
 * Writes `changes` to the user `id` as ONE column-scoped `UPDATE` keyed by the id - never a `save`
 * of an entity read earlier.
 *
 * WHY NOT `save`: TypeORM's `save` of an entity it read diffs that in-memory copy against the row as
 * it stands NOW and writes every column where they differ, so a stale copy writes back every column
 * a concurrent writer changed since the read; and when the row was deleted meanwhile it INSERTS it
 * again, every column included. An `UPDATE` names only the columns this call owns, and touches only
 * a row that still exists.
 *
 * `affected !== 1` means the row is gone (or the id names none): {@link UserRowGoneError}, nothing
 * written, nothing inserted.
 *
 * An EMPTY `changes` writes nothing and answers at once (TypeORM refuses an `UPDATE` with no
 * column, with an untyped error that would surface as a 500).
 *
 * @param site the caller's name, for the log line that accuses a write which found no row.
 */
export async function updateUserColumns(
  repo: Pick<Repository<User>, 'update'>,
  id: string,
  changes: QueryDeepPartialEntity<User>,
  site: string,
  logger: Logger
): Promise<void> {
  if (Object.keys(changes as object).length === 0) {
    logger.debug(`[${site}] user=${id.slice(0, 8)} nothing to write`);
    return;
  }
  const result = await repo.update({ id }, changes);
  if (result.affected !== 1) {
    logger.warn(
      `[${site}] user row gone since its read user=${id.slice(0, 8)} affected=${result.affected ?? 'unknown'} - nothing written`
    );
    throw new UserRowGoneError(id);
  }
  logger.debug(
    `[${site}] user=${id.slice(0, 8)} columns=${Object.keys(changes as object).join(',')}`
  );
}

/** The jsonb and array columns need a cast on the parameter for a typed equality. */
const GUARD_CAST: Record<string, string> = { cursus: 'jsonb', posts: 'text[]' };

/**
 * Like {@link updateUserColumns}, but ONE guarded `UPDATE ... WHERE id = :id AND <each written
 * column> IS NOT DISTINCT FROM the value the caller READ`: a concurrent writer (a sign-in) that
 * changed one of those columns since the read makes the guard fail and nothing is overwritten.
 *
 * @param was the values the columns held when the caller read the row (same keys as `changes`).
 * @returns `written`, or `raced` when the row exists but a guarded column moved (the caller counts it
 * and the next run retries); throws {@link UserRowGoneError} when the row is gone.
 */
export async function updateUserColumnsIfUnchanged(
  repo: Pick<Repository<User>, 'createQueryBuilder' | 'count'>,
  id: string,
  changes: Record<string, unknown>,
  was: Record<string, unknown>,
  site: string,
  logger: Logger
): Promise<'written' | 'raced'> {
  const columns = Object.keys(changes);
  if (columns.length === 0) {
    logger.debug(`[${site}] user=${id.slice(0, 8)} nothing to write`);
    return 'written';
  }
  const qb = repo
    .createQueryBuilder()
    .update()
    .set(changes as QueryDeepPartialEntity<User>)
    .where('"id" = :id', { id });
  for (const column of columns) {
    const cast = GUARD_CAST[column];
    const value = column === 'cursus' ? JSON.stringify(was[column] ?? []) : (was[column] ?? null);
    const param = cast ? `CAST(:was_${column} AS ${cast})` : `:was_${column}`;
    qb.andWhere(`"${column}" IS NOT DISTINCT FROM ${param}`, { [`was_${column}`]: value });
  }
  const result = await qb.execute();
  if (result.affected === 1) {
    logger.debug(`[${site}] user=${id.slice(0, 8)} columns=${columns.join(',')}`);
    return 'written';
  }
  if ((await repo.count({ where: { id } })) === 0) {
    logger.warn(`[${site}] user row gone since its read user=${id.slice(0, 8)} - nothing written`);
    throw new UserRowGoneError(id);
  }
  logger.warn(
    `[${site}] user=${id.slice(0, 8)} changed since its read (columns=${columns.join(',')}) - nothing written, the next run retries`
  );
  return 'raced';
}
