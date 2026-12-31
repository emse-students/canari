/// <reference types="jest" />

import { Logger, ServiceUnavailableException } from '@nestjs/common';
import * as pg from 'pg';
import { DataSource } from 'typeorm';
import {
  BoundedPool,
  DB_ACQUIRE_TIMEOUT_MS,
  DB_POOL_MAX,
  NAMED_SEND_MAX_CONCURRENT,
  PoolExhaustedError,
  classifyAcquireError,
  dbPoolExtra,
  typeOrmPoolOptions,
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

describe('the acquire timeout is typed where the connection is acquired', () => {
  afterEach(() => jest.restoreAllMocks());

  it('answers 503 with the pool size in ONE log line, and passes every other error through', () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const timeout = new Error('timeout exceeded when trying to connect');
    const typed = classifyAcquireError(timeout, {
      options: { max: 7 },
      waitingCount: 5,
      totalCount: 7,
    });
    expect(typed).toBeInstanceOf(PoolExhaustedError);
    expect(typed).toBeInstanceOf(ServiceUnavailableException);
    expect((typed as PoolExhaustedError).getStatus()).toBe(503);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain('max=7');
    const refused = new Error('connect ECONNREFUSED');
    expect(classifyAcquireError(refused, { options: { max: 7 } })).toBe(refused);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('BoundedPool hands TypeORM the typed error through the callback form it uses', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(pg.Pool.prototype, 'connect').mockImplementation(function (
      this: unknown,
      cb?: unknown
    ) {
      (cb as (e: Error) => void)(new Error('timeout exceeded when trying to connect'));
    } as never);
    const pool = new BoundedPool({ max: 2, connectionTimeoutMillis: 5 });
    const err = await new Promise<unknown>((resolve) => {
      (pool as unknown as { connect: (cb: (e: unknown) => void) => void }).connect(resolve);
    });
    expect(err).toBeInstanceOf(PoolExhaustedError);
  });

  it('extra.max and connectionTimeoutMillis REACH the pool TypeORM builds', async () => {
    jest.spyOn(pg.Pool.prototype, 'connect').mockImplementation(function (
      this: unknown,
      cb?: unknown
    ) {
      (cb as (e: null, c: unknown, done: () => void) => void)(
        null,
        { on: () => undefined },
        () => undefined
      );
    } as never);
    const source = new DataSource({
      type: 'postgres',
      url: 'postgres://u:p@127.0.0.1:1/db',
      ...typeOrmPoolOptions(),
    } as never);
    const pool = (await (
      source.driver as unknown as {
        createPool: (o: unknown, c: unknown) => Promise<{ options: Record<string, unknown> }>;
      }
    ).createPool(source.options, source.options)) as { options: Record<string, unknown> } & {
      end: () => Promise<void>;
    };
    expect(pool.options.max).toBe(DB_POOL_MAX);
    expect(pool.options.connectionTimeoutMillis).toBe(DB_ACQUIRE_TIMEOUT_MS);
    expect(pool).toBeInstanceOf(BoundedPool);
    await pool.end();
  });
});
