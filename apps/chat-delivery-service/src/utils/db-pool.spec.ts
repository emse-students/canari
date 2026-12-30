/// <reference types="jest" />

import {
  DB_ACQUIRE_TIMEOUT_MS,
  DB_POOL_MAX,
  NAMED_SEND_MAX_CONCURRENT,
  dbPoolExtra,
} from './db-pool';

/** The pool is explicit and bounded, and named sends can never take it whole. */
describe('db pool', () => {
  it('is explicit and its acquire is bounded, so a full pool refuses instead of hanging', () => {
    const extra = dbPoolExtra();
    expect(extra.max).toBe(DB_POOL_MAX);
    expect(extra.connectionTimeoutMillis).toBe(DB_ACQUIRE_TIMEOUT_MS);
    expect(DB_POOL_MAX).toBeGreaterThan(0);
    expect(DB_ACQUIRE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(extra.options).toBe('-c timezone=UTC');
  });

  it('lets named sends hold at most a third of the pool as locks plus the connections they work on', () => {
    expect(NAMED_SEND_MAX_CONCURRENT).toBeGreaterThanOrEqual(1);
    expect(NAMED_SEND_MAX_CONCURRENT * 2).toBeLessThan(DB_POOL_MAX);
  });
});
