import { Logger } from '@nestjs/common';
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
