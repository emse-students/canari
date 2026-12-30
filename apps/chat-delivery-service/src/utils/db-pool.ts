import { Logger, ServiceUnavailableException } from '@nestjs/common';
import * as pg from 'pg';
import { PG_SESSION_OPTIONS } from './pg-session-options';

const logger = new Logger('DbPool');

/** Reads a positive integer from the environment, or the default (an unusable value is logged). */
function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    logger.error(`[DB_POOL] ${name}=${raw} is not a positive integer, using ${fallback}`);
    return fallback;
  }
  return n;
}

/**
 * The size of the pool. EXPLICIT, because node-postgres defaults (10, and waiting for ever) made a
 * burst of sends a permanent outage: every route waited on a connection nobody would give back.
 */
export const DB_POOL_MAX = positiveIntEnv('DB_POOL_MAX', 20);

/**
 * How long a caller waits for a pooled connection before the pool refuses (ms): a full pool answers
 * with an error instead of hanging every route behind it.
 */
export const DB_ACQUIRE_TIMEOUT_MS = positiveIntEnv('DB_ACQUIRE_TIMEOUT_MS', 10_000);

/**
 * How many NAMED sends may run at once: a third of the pool. A named send holds its message's lock
 * on a connection of its own for its whole run (`takeSentFrameLock`) and needs a second one to do
 * its work, so N sends hold up to 2N connections; capped at a third, a burst (an outbox flush after
 * a restart) can never take the pool whole, whatever else is running, and the sends that wait are
 * answered 503 `send_busy` rather than hung.
 */
export const NAMED_SEND_MAX_CONCURRENT = Math.max(1, Math.floor(DB_POOL_MAX / 3));

/** How long a named send waits for a place before it is refused (ms). */
export const NAMED_SEND_QUEUE_TIMEOUT_MS = positiveIntEnv('NAMED_SEND_QUEUE_TIMEOUT_MS', 5_000);

/** The `extra` option of the TypeORM postgres driver (node-postgres pool options). */
export function dbPoolExtra(): Record<string, unknown> {
  return {
    options: PG_SESSION_OPTIONS,
    max: DB_POOL_MAX,
    connectionTimeoutMillis: DB_ACQUIRE_TIMEOUT_MS,
  };
}

/**
 * The pool had no connection to give within the acquire timeout: answered 503 (`db_pool_exhausted`),
 * never the 500 it used to reach the client as - a 500 is a failure the sender may park a message
 * for, a 503 is a refusal it retries.
 */
export class PoolExhaustedError extends ServiceUnavailableException {
  constructor(
    readonly poolMax: number,
    readonly waitingCount: number
  ) {
    super({ error: 'db_pool_exhausted' });
  }
}

/** node-postgres's own text for an acquire timeout: the only signal it gives, read here and nowhere else. */
const PG_ACQUIRE_TIMEOUT_MESSAGE = 'timeout exceeded when trying to connect';

/**
 * Types an acquire failure AT THE POINT THE CONNECTION IS ACQUIRED (the pool), so no other site has
 * to read prose: the pool's timeout becomes a {@link PoolExhaustedError}, with ONE log line naming
 * the pool's size and its queue. Any other error passes through untouched.
 */
export function classifyAcquireError(
  err: unknown,
  pool: { options?: { max?: number }; waitingCount?: number; totalCount?: number }
): unknown {
  if (!(err instanceof Error) || err.message !== PG_ACQUIRE_TIMEOUT_MESSAGE) return err;
  const max = pool.options?.max ?? DB_POOL_MAX;
  const waiting = pool.waitingCount ?? 0;
  logger.error(
    `[DB_POOL] no connection within ${DB_ACQUIRE_TIMEOUT_MS} ms: pool max=${max} total=${pool.totalCount ?? '?'} waiting=${waiting} - answered 503 db_pool_exhausted`
  );
  return new PoolExhaustedError(max, waiting);
}

/** The pg pool, acquiring through {@link classifyAcquireError} (callback form as TypeORM calls it, and promise form). */
export class BoundedPool extends (pg as unknown as { Pool: new (o?: unknown) => any }).Pool {
  connect(cb?: any): any {
    const base = (
      pg as unknown as { Pool: { prototype: { connect: (...a: unknown[]) => unknown } } }
    ).Pool.prototype.connect;
    if (typeof cb === 'function') {
      return base.call(this, (err: unknown, client: unknown, done: unknown) =>
        cb(err ? classifyAcquireError(err, this as never) : err, client, done)
      );
    }
    return (base.call(this) as Promise<unknown>).catch((err: unknown) => {
      throw classifyAcquireError(err, this as never);
    });
  }
}

/** The `driver` option of TypeORM's postgres type: node-postgres with {@link BoundedPool} for its Pool. */
export const BOUNDED_PG_DRIVER = Object.create(pg, {
  Pool: { value: BoundedPool, enumerable: true },
});

/** The pool options of the TypeORM postgres data source: the sized pool and the typed acquire. */
export function typeOrmPoolOptions(): { extra: Record<string, unknown>; driver: unknown } {
  return { extra: dbPoolExtra(), driver: BOUNDED_PG_DRIVER };
}
